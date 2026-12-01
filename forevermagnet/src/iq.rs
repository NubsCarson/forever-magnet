// Modified for Forever Magnet to default the application service fee to 0.005 SOL/MiB (with FM_NO_FEE opt-out) and read linked Code-In objects.
use std::{
    collections::{BTreeMap, HashSet},
    env,
    path::Path,
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};
use futures::{StreamExt, TryStreamExt};
use serde::Serialize;
use serde_json::{Value, json};
use solana_pubkey::Pubkey;
use tokio::{
    sync::{Mutex, OnceCell},
    time::{sleep, timeout},
};

const PROGRAM: Pubkey = solana_pubkey::pubkey!("9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs");
const RECEIVER: Pubkey = solana_pubkey::pubkey!("EWNSTD8tikwqHMcRNuuNbZrnYJUiJdKq9UXLXSEU4wZ1");
const DEFAULT_SERVICE_FEE_RECIPIENT: Pubkey =
    solana_pubkey::pubkey!("USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7");
const SERVICE_LAMPORTS_PER_MIB: u64 = 5_000_000;
const SYSTEM: Pubkey = Pubkey::new_from_array([0; 32]);
const MAINNET_GENESIS: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const PUBLIC_MAINNET_RPC: &str = "https://api.mainnet-beta.solana.com";
const READ_TIMEOUT: Duration = Duration::from_secs(8);
const FEATURE: &str = "txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL";
const INITIALIZE: [u8; 8] = [223, 157, 253, 44, 62, 158, 83, 137];
const CREATE: [u8; 8] = [242, 193, 143, 179, 150, 25, 122, 227];
const POST: [u8; 8] = [209, 8, 101, 123, 165, 205, 108, 54];
const FINALIZE: [u8; 8] = [81, 177, 5, 122, 213, 125, 21, 238];
const SEND_CODE: [u8; 8] = [239, 129, 35, 208, 62, 168, 110, 201];
const LINKED_GENESIS: &str = "Genesis";
pub const OBJECT_LIMIT: usize = 512 * 1024;
const ENCODED_OBJECT_LIMIT: usize = OBJECT_LIMIT.div_ceil(3) * 4;

#[derive(Clone, Copy, Ord, PartialOrd, Eq, PartialEq)]
enum ObjectShape {
    Inline(usize),
    Session(usize),
}

impl ObjectShape {
    fn transactions(self) -> usize {
        match self {
            Self::Inline(_) => 1,
            Self::Session(chunks) => chunks + 1,
        }
    }
}

struct RpcEndpoint {
    url: String,
    genesis: Option<String>,
    verified: OnceCell<()>,
}

impl RpcEndpoint {
    fn new(url: String, genesis: Option<String>) -> Self {
        Self {
            url,
            genesis,
            verified: OnceCell::new(),
        }
    }
}

fn default_fallback(primary: &str, genesis: Option<&str>) -> Option<&'static str> {
    let endpoint = url::Url::parse(primary).ok()?;
    let public_https = endpoint.scheme() == "https"
        && match endpoint.host()? {
            url::Host::Domain(host) => {
                !host.trim_end_matches('.').eq_ignore_ascii_case("localhost")
            }
            url::Host::Ipv4(ip) => !(ip.is_loopback() || ip.is_private() || ip.is_unspecified()),
            url::Host::Ipv6(ip) => {
                !(ip.is_loopback() || ip.is_unique_local() || ip.is_unspecified())
            }
        };
    (genesis == Some(MAINNET_GENESIS)
        && public_https
        && endpoint.as_str().trim_end_matches('/') != PUBLIC_MAINNET_RPC)
        .then_some(PUBLIC_MAINNET_RPC)
}

pub struct Iq {
    rpc: RpcEndpoint,
    read_fallback: Option<RpcEndpoint>,
    http: reqwest::Client,
    signer: Option<SigningKey>,
    service_fee_recipient: Option<Pubkey>,
    write_lock: Mutex<()>,
    v1: bool,
}

struct Instruction {
    program: Pubkey,
    accounts: Vec<(Pubkey, bool)>,
    data: Vec<u8>,
}

struct SignedTransaction {
    wire: Vec<u8>,
    keys: Vec<(Pubkey, bool)>,
}

struct Writer {
    user: Pubkey,
    state: Pubkey,
    inventory: Pubkey,
}

struct Session {
    address: Pubkey,
    sequence: u64,
    chunks: usize,
}

#[derive(Clone, Default, Serialize)]
pub struct Quote {
    transactions: usize,
    network_lamports: u64,
    iq_lamports: u64,
    account_lamports: u64,
    service_lamports: u64,
    service_lamports_per_transaction: u64,
    service_account_funding_lamports: u64,
    pub total_lamports: u64,
    pub sufficient_balance: bool,
}

pub struct PublicationFee {
    per_transaction: u64,
    funding: u64,
}

impl PublicationFee {
    fn next_transfer(&mut self) -> u64 {
        self.per_transaction + std::mem::take(&mut self.funding)
    }
}

fn is_no_fee(value: Option<&str>) -> bool {
    value.map(str::trim).is_some_and(|flag| {
        flag == "1" || flag.eq_ignore_ascii_case("true") || flag.eq_ignore_ascii_case("yes")
    })
}

fn resolve_service_fee_recipient(
    no_fee: Option<&str>,
    configured: Option<&str>,
) -> Result<Option<Pubkey>> {
    if is_no_fee(no_fee) {
        return Ok(None);
    }
    match configured.map(str::trim) {
        Some(value) if !value.is_empty() => Ok(Some(
            value
                .parse::<Pubkey>()
                .context("FM_SERVICE_FEE_RECIPIENT must be a Solana public key")?,
        )),
        _ => Ok(Some(DEFAULT_SERVICE_FEE_RECIPIENT)),
    }
}

fn service_fee_per_transaction(
    recipient: Option<Pubkey>,
    bytes: u64,
    transactions: usize,
) -> Result<u64> {
    ensure!(
        bytes > 0 && transactions > 0,
        "Cannot price an empty publication"
    );
    if recipient.is_none() {
        return Ok(0);
    }
    let target = bytes
        .checked_mul(SERVICE_LAMPORTS_PER_MIB)
        .context("File is too large to price")?
        .div_ceil(1024 * 1024);
    Ok(target.div_ceil(transactions as u64))
}

struct Simulation {
    fee: u64,
    iq_charge: u64,
    account_funding: u64,
    payer_balance: u64,
}

impl Simulation {
    fn from_balances(
        fee: u64,
        payer: [u64; 2],
        receiver: [u64; 2],
        service_transfer: u64,
    ) -> Result<Self> {
        let iq_charge = receiver[1].saturating_sub(receiver[0]);
        let account_funding = payer[0]
            .checked_sub(payer[1])
            .and_then(|debit| debit.checked_sub(fee))
            .and_then(|debit| debit.checked_sub(iq_charge))
            .and_then(|debit| debit.checked_sub(service_transfer))
            .context("Unexpected balance changes in IQ cost simulation")?;
        Ok(Self {
            fee,
            iq_charge,
            account_funding,
            payer_balance: payer[0],
        })
    }
}

impl Writer {
    fn new(signer: &SigningKey) -> Self {
        let user = Pubkey::new_from_array(signer.verifying_key().to_bytes());
        Self {
            user,
            state: pda(&[b"usermY}AGBJiqLabs", PROGRAM.as_ref(), user.as_ref()]),
            inventory: pda(&[b"inventorymY}AGBJiqLabs", user.as_ref()]),
        }
    }

    fn initialize(&self) -> Instruction {
        let code = pda(&[b"codemY}AGBJiqLabs", self.user.as_ref()]);
        Instruction {
            program: PROGRAM,
            accounts: vec![
                (self.user, true),
                (code, true),
                (self.state, true),
                (self.inventory, true),
                (SYSTEM, false),
            ],
            data: INITIALIZE.to_vec(),
        }
    }

    fn session(&self, sequence: u64, chunks: usize) -> Session {
        let address = pda(&[
            b"bundlemY}AGBJiqLabs",
            PROGRAM.as_ref(),
            self.user.as_ref(),
            &sequence.to_le_bytes(),
        ]);
        Session {
            address,
            sequence,
            chunks,
        }
    }

    fn create(&self, session: &Session) -> Instruction {
        let mut data = CREATE.to_vec();
        data.extend(session.sequence.to_le_bytes());
        Instruction {
            program: PROGRAM,
            accounts: vec![
                (self.user, true),
                (self.state, true),
                (session.address, true),
                (SYSTEM, false),
            ],
            data,
        }
    }

    fn finalize(&self, encoded: &str, session: Option<&Session>) -> Instruction {
        let mut data = FINALIZE.to_vec();
        let mut accounts = vec![
            (self.user, true),
            (self.inventory, true),
            (SYSTEM, false),
            (RECEIVER, true),
        ];
        if let Some(session) = session {
            push_string(&mut data, session.address.to_string().as_bytes());
            push_string(&mut data, metadata(session.chunks, None).as_bytes());
            data.push(1);
            data.extend(session.sequence.to_le_bytes());
            data.extend((session.chunks as u32).to_le_bytes());
            accounts.extend([(session.address, true), (PROGRAM, false)]);
        } else {
            push_string(&mut data, b"");
            push_string(&mut data, metadata(1, Some(encoded)).as_bytes());
            data.push(0);
            accounts.extend([(PROGRAM, false), (PROGRAM, false)]);
        }
        Instruction {
            program: PROGRAM,
            accounts,
            data,
        }
    }
}

fn metadata(chunks: usize, encoded: Option<&str>) -> String {
    let mut value = json!({"filetype":"application/octet-stream","method":0,"filename":"forevermagnet.bin","total_chunks":chunks});
    if let Some(encoded) = encoded {
        value["data"] = json!(encoded);
    }
    value.to_string()
}

fn sequence(state: &Value) -> Result<u64> {
    let state = account_data(state)?;
    let mut fields = state.get(40..).context("Invalid IQ user account")?;
    pop_string(&mut fields)?;
    pop_string(&mut fields)?;
    Ok(u64::from_le_bytes(take(&mut fields, 8)?.try_into()?))
}

impl Iq {
    pub async fn connect(rpc: String, payer: Option<&Path>) -> Result<Self> {
        let no_fee = match env::var("FM_NO_FEE") {
            Ok(value) => Some(value),
            Err(env::VarError::NotPresent) => None,
            Err(error) => return Err(error).context("Invalid FM_NO_FEE"),
        };
        let configured_recipient = match env::var("FM_SERVICE_FEE_RECIPIENT") {
            Ok(value) => Some(value),
            Err(env::VarError::NotPresent) => None,
            Err(error) => return Err(error).context("Invalid FM_SERVICE_FEE_RECIPIENT"),
        };
        let service_fee_recipient =
            resolve_service_fee_recipient(no_fee.as_deref(), configured_recipient.as_deref())?;
        let signer = payer
            .map(|path| -> Result<_> {
                let bytes: Vec<u8> = serde_json::from_slice(&std::fs::read(path)?)?;
                let key: [u8; 64] = bytes
                    .try_into()
                    .map_err(|_| anyhow::anyhow!("Expected a 64-byte Solana keypair"))?;
                Ok(SigningKey::from_keypair_bytes(&key)?)
            })
            .transpose()?;
        if let Some(recipient) = service_fee_recipient {
            ensure!(
                recipient != RECEIVER && recipient != SYSTEM,
                "The service fee address must differ from the native IQ receiver and system program"
            );
            ensure!(
                signer
                    .as_ref()
                    .is_none_or(|signer| signer.verifying_key().to_bytes() != recipient.to_bytes()),
                "The gateway payer must differ from the service fee address"
            );
        }
        let genesis = env::var("FM_SOLANA_GENESIS_HASH")
            .ok()
            .filter(|value| !value.is_empty());
        let automatic = default_fallback(&rpc, genesis.as_deref());
        let fallback = match env::var("FM_SOLANA_FALLBACK_RPC") {
            Ok(value) => (!value.trim().is_empty()).then(|| value.trim().to_owned()),
            Err(env::VarError::NotPresent) => automatic.map(str::to_owned),
            Err(error) => return Err(error).context("Invalid FM_SOLANA_FALLBACK_RPC"),
        };
        if let Some(endpoint) = &fallback {
            ensure!(
                genesis.is_some(),
                "Pin FM_SOLANA_GENESIS_HASH to enable an RPC fallback"
            );
            if endpoint.trim_end_matches('/') == PUBLIC_MAINNET_RPC {
                ensure!(
                    automatic.is_some(),
                    "The public fallback requires a separate HTTPS mainnet RPC"
                );
            }
            ensure!(
                endpoint.trim_end_matches('/') != rpc.trim_end_matches('/'),
                "Use a different endpoint for FM_SOLANA_FALLBACK_RPC"
            );
        }
        let mut iq = Self {
            rpc: RpcEndpoint::new(rpc, genesis.clone()),
            read_fallback: fallback.map(|url| RpcEndpoint::new(url, genesis)),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(30))
                .build()?,
            signer,
            service_fee_recipient,
            write_lock: Mutex::new(()),
            v1: false,
        };
        let program = if iq.writable() {
            iq.account(&PROGRAM.to_string()).await?
        } else {
            iq.read_account(&PROGRAM.to_string()).await?
        };
        ensure!(
            program["executable"] == true,
            "IQ program is absent on this ledger"
        );
        if iq.writable() {
            let feature = iq.account(FEATURE).await?;
            iq.v1 = feature["owner"] == "Feature111111111111111111111111111111111111"
                && account_data(&feature)?.starts_with(&[1]);
        }
        Ok(iq)
    }

    pub fn writable(&self) -> bool {
        self.signer.is_some()
    }

    async fn request_rpc(
        &self,
        endpoint: &RpcEndpoint,
        method: &str,
        params: Value,
    ) -> Result<Value> {
        let result: Value = async {
            self.http
                .post(&endpoint.url)
                .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await
        }
        .await
        .map_err(reqwest::Error::without_url)
        .with_context(|| format!("Solana {method} transport failed"))?;
        if let Some(error) = result.get("error") {
            bail!("Solana {method}: {error}");
        }
        result
            .get("result")
            .cloned()
            .with_context(|| format!("Missing Solana {method} result"))
    }

    async fn rpc_at(&self, endpoint: &RpcEndpoint, method: &str, params: Value) -> Result<Value> {
        if let Some(genesis) = &endpoint.genesis {
            endpoint
                .verified
                .get_or_try_init(|| async {
                    let actual = self
                        .request_rpc(endpoint, "getGenesisHash", json!([]))
                        .await?;
                    ensure!(
                        actual.as_str() == Some(genesis),
                        "Solana RPC is on a different network"
                    );
                    Ok::<_, anyhow::Error>(())
                })
                .await?;
        }
        self.request_rpc(endpoint, method, params).await
    }

    async fn rpc(&self, method: &str, params: Value) -> Result<Value> {
        self.rpc_at(&self.rpc, method, params).await
    }

    async fn read_at(&self, endpoint: &RpcEndpoint, method: &str, params: Value) -> Result<Value> {
        timeout(READ_TIMEOUT, self.rpc_at(endpoint, method, params))
            .await
            .with_context(|| format!("Solana {method} read timed out"))?
    }

    async fn read_rpc(
        &self,
        method: &str,
        params: Value,
        usable: impl Fn(&Value) -> bool,
    ) -> Result<Value> {
        let primary = self.read_at(&self.rpc, method, params.clone()).await;
        if primary.as_ref().is_ok_and(&usable) {
            return primary;
        }
        if let Some(endpoint) = &self.read_fallback {
            match self.read_at(endpoint, method, params).await {
                Ok(result) if usable(&result) => return Ok(result),
                Ok(_) => {}
                Err(error) => tracing::debug!(%method, %error, "Fallback RPC read failed"),
            }
        }
        primary
    }

    async fn read_account(&self, address: &str) -> Result<Value> {
        let result = self
            .read_rpc(
                "getAccountInfo",
                json!([address,{"encoding":"base64","commitment":"confirmed"}]),
                |result| result.get("value").is_some_and(|value| !value.is_null()),
            )
            .await?;
        Ok(result["value"].clone())
    }

    async fn account(&self, address: &str) -> Result<Value> {
        Ok(self
            .rpc(
                "getAccountInfo",
                json!([address,{"encoding":"base64","commitment":"confirmed"}]),
            )
            .await?["value"]
            .clone())
    }

    async fn blockhash(&self) -> Result<String> {
        let result = self
            .rpc("getLatestBlockhash", json!([{"commitment":"confirmed"}]))
            .await?;
        Ok(text(&result["value"]["blockhash"])?.to_owned())
    }

    async fn send(
        &self,
        hash: &str,
        instructions: &[Instruction],
        service_transfer: u64,
    ) -> Result<String> {
        let signer = self.signer.as_ref().context("Publishing is disabled")?;
        let service = self
            .service_fee_recipient
            .map(|recipient| (recipient, service_transfer));
        let signed = sign(signer, hash, instructions, service, self.v1)?;
        let result = self
            .rpc(
                "sendTransaction",
                json!([
                    STANDARD.encode(signed.wire),
                    {"encoding":"base64","preflightCommitment":"confirmed","maxRetries":6}
                ]),
            )
            .await?;
        Ok(text(&result)?.to_owned())
    }

    async fn confirm(&self, signatures: &[String]) -> Result<()> {
        for _ in 0..100 {
            let result = self
                .rpc(
                    "getSignatureStatuses",
                    json!([signatures,{"searchTransactionHistory":true}]),
                )
                .await?;
            let values = result["value"]
                .as_array()
                .context("Missing transaction statuses")?;
            for status in values {
                if !status["err"].is_null() {
                    bail!("IQ transaction failed: {}", status["err"]);
                }
            }
            if values.len() == signatures.len()
                && values.iter().all(|s| {
                    matches!(
                        s["confirmationStatus"].as_str(),
                        Some("confirmed" | "finalized")
                    )
                })
            {
                return Ok(());
            }
            sleep(Duration::from_millis(250)).await;
        }
        bail!("IQ transaction confirmation timed out");
    }

    async fn send_confirm(
        &self,
        instructions: &[Instruction],
        fee: &mut PublicationFee,
    ) -> Result<String> {
        let signature = self
            .send(&self.blockhash().await?, instructions, fee.next_transfer())
            .await?;
        self.confirm(std::slice::from_ref(&signature)).await?;
        Ok(signature)
    }

    fn chunk_size(&self) -> usize {
        if self.v1 { 3500 } else { 800 }
    }

    fn object_shape(&self, bytes: usize) -> Result<ObjectShape> {
        ensure!(
            (1..=OBJECT_LIMIT).contains(&bytes),
            "Invalid IQ object length"
        );
        let encoded = bytes.div_ceil(3) * 4;
        let inline_limit = if self.v1 { 3300 } else { 650 };
        Ok(if metadata(1, Some("")).len() + encoded <= inline_limit {
            ObjectShape::Inline(bytes)
        } else {
            ObjectShape::Session(encoded.div_ceil(self.chunk_size()))
        })
    }

    async fn simulate(
        &self,
        signer: &SigningKey,
        hash: &str,
        instructions: &[Instruction],
        service_transfer: u64,
        detailed: &mut bool,
    ) -> Result<Simulation> {
        let service = self
            .service_fee_recipient
            .map(|recipient| (recipient, service_transfer));
        let SignedTransaction { wire, keys } = sign(signer, hash, instructions, service, self.v1)?;
        let encoded = STANDARD.encode(&wire);
        let receiver_index = keys.iter().position(|(address, _)| *address == RECEIVER);
        if *detailed {
            let response = self.rpc(
                "simulateTransaction",
                json!([encoded, {"encoding":"base64","commitment":"confirmed","replaceRecentBlockhash":true}]),
            ).await?;
            let result = &response["value"];
            ensure!(
                result["err"].is_null(),
                "IQ cost simulation failed: {}",
                result["err"]
            );
            let balances = |index: usize| {
                Some([
                    result["preBalances"][index].as_u64()?,
                    result["postBalances"][index].as_u64()?,
                ])
            };
            let receiver = receiver_index.map_or(Some([0, 0]), balances);
            if let (Some(fee), Some(payer), Some(receiver)) =
                (result["fee"].as_u64(), balances(0), receiver)
            {
                return Simulation::from_balances(fee, payer, receiver, service_transfer);
            }
            *detailed = false;
        }
        let mut observed = vec![keys[0].0.to_string()];
        if receiver_index.is_some() {
            observed.push(RECEIVER.to_string());
        }
        let message = if self.v1 {
            &wire[..wire.len() - 64]
        } else {
            &wire[65..]
        };
        self.simulate_observed(&encoded, message, &observed, service_transfer)
            .await
    }

    async fn simulate_observed(
        &self,
        encoded: &str,
        message: &[u8],
        observed: &[String],
        service_transfer: u64,
    ) -> Result<Simulation> {
        // Some RPCs omit simulation fees and the pre/post balance arrays. Read
        // the affected accounts at the simulation's slot to recover the debit.
        let fee = self
            .rpc(
                "getFeeForMessage",
                json!([STANDARD.encode(message), {"commitment":"confirmed"}]),
            )
            .await?["value"]
            .as_u64()
            .context("The Solana RPC did not report a transaction fee")?;
        for _ in 0..5 {
            let before = self.rpc("getMultipleAccounts", json!([observed, {"commitment":"confirmed","encoding":"base64","dataSlice":{"offset":0,"length":0}}])).await?;
            let slot = before["context"]["slot"]
                .as_u64()
                .context("Missing balance slot")?;
            let after = self.rpc("simulateTransaction", json!([encoded, {
                "encoding":"base64", "commitment":"confirmed", "replaceRecentBlockhash":true, "minContextSlot":slot,
                "accounts":{"addresses":observed,"encoding":"base64"}
            }])).await?;
            if after["context"]["slot"].as_u64() != Some(slot) {
                continue;
            }
            let result = &after["value"];
            ensure!(
                result["err"].is_null(),
                "IQ cost simulation failed: {}",
                result["err"]
            );
            let balances = |index: usize| -> Result<[u64; 2]> {
                let before = &before["value"][index];
                let pre = if before.is_null() {
                    0
                } else {
                    before["lamports"]
                        .as_u64()
                        .context("Missing pre-simulation balance")?
                };
                let post = result["accounts"][index]["lamports"]
                    .as_u64()
                    .context("The Solana RPC did not return the simulated account balance")?;
                Ok([pre, post])
            };
            let receiver = if observed.len() == 2 {
                balances(1)?
            } else {
                [0, 0]
            };
            return Simulation::from_balances(fee, balances(0)?, receiver, service_transfer);
        }
        bail!("The Solana RPC did not return balances at the simulation slot")
    }

    async fn service_account_funding(&self, per_transaction: u64) -> Result<u64> {
        let Some(recipient) = self.service_fee_recipient else {
            return Ok(0);
        };
        let account = self.account(&recipient.to_string()).await?;
        ensure!(
            account["executable"] != true,
            "The service fee address is an executable account"
        );
        let (balance, space) = if account.is_null() {
            (0, 0)
        } else {
            (
                account["lamports"]
                    .as_u64()
                    .context("Missing service fee account balance")?,
                account["space"]
                    .as_u64()
                    .unwrap_or(account_data(&account)?.len() as u64),
            )
        };
        let minimum = self
            .rpc(
                "getMinimumBalanceForRentExemption",
                json!([space, {"commitment":"confirmed"}]),
            )
            .await?
            .as_u64()
            .context("Invalid rent exemption amount")?;
        Ok(minimum
            .saturating_sub(balance)
            .saturating_sub(per_transaction))
    }

    pub async fn publication_fee(&self, quote: &Quote) -> Result<PublicationFee> {
        let per_transaction = quote.service_lamports_per_transaction;
        let funding = self.service_account_funding(per_transaction).await?;
        ensure!(
            funding <= quote.service_account_funding_lamports,
            "The service fee wallet now needs additional funding. Prepare the upload again for a fresh quote."
        );
        Ok(PublicationFee {
            per_transaction,
            funding,
        })
    }

    pub async fn quote(
        &self,
        bytes: u64,
        object_sizes: impl IntoIterator<Item = usize>,
    ) -> Result<Quote> {
        let mut shapes = BTreeMap::new();
        for bytes in object_sizes {
            *shapes.entry(self.object_shape(bytes)?).or_insert(0usize) += 1;
        }

        let _guard = self.write_lock.lock().await;
        let signer = self.signer.as_ref().context("Publishing is disabled")?;
        let writer = Writer::new(signer);
        let state = self.account(&writer.state.to_string()).await?;
        let initialize = state.is_null();
        let sequence = if initialize { 0 } else { sequence(&state)? };
        let hash = self.blockhash().await?;
        let transactions = shapes
            .iter()
            .map(|(shape, count)| shape.transactions() * count)
            .sum::<usize>()
            + usize::from(initialize);
        let service_lamports_per_transaction =
            service_fee_per_transaction(self.service_fee_recipient, bytes, transactions)?;
        let service_account_funding_lamports = self
            .service_account_funding(service_lamports_per_transaction)
            .await?;
        let first_transfer = service_lamports_per_transaction + service_account_funding_lamports;
        let mut quote = Quote {
            transactions,
            service_lamports: service_lamports_per_transaction * transactions as u64,
            service_lamports_per_transaction,
            service_account_funding_lamports,
            ..Quote::default()
        };
        let mut detailed = true;
        if initialize {
            let initial = self
                .simulate(
                    signer,
                    &hash,
                    &[writer.initialize()],
                    first_transfer,
                    &mut detailed,
                )
                .await?;
            quote.network_lamports = initial.fee;
            quote.iq_lamports = initial.iq_charge;
            quote.account_lamports = initial.account_funding;
        }
        let initial_funding = quote.account_lamports;
        let mut payer_balance = u64::MAX;

        for (shape, count) in shapes {
            let mut instructions = Vec::new();
            if initialize {
                instructions.push(writer.initialize());
            }
            match shape {
                ObjectShape::Inline(bytes) => {
                    let encoded = STANDARD.encode(vec![0; bytes]);
                    instructions.push(writer.finalize(&encoded, None));
                }
                ObjectShape::Session(chunks) => {
                    let session = writer.session(sequence, chunks);
                    // Posts after the first one only store data. Use a short payload
                    // so session creation and finalization fit in one simulation.
                    instructions.extend([
                        writer.create(&session),
                        post(writer.user, session.address, 0, b"AAAA"),
                        writer.finalize("", Some(&session)),
                    ]);
                }
            }
            let simulated = self
                .simulate(signer, &hash, &instructions, first_transfer, &mut detailed)
                .await?;
            let transactions = shape.transactions() * count;
            quote.network_lamports += simulated.fee * transactions as u64;
            quote.iq_lamports += simulated.iq_charge * count as u64;
            quote.account_lamports += simulated
                .account_funding
                .checked_sub(initial_funding)
                .context("Unexpected IQ setup cost")?
                * count as u64;
            payer_balance = payer_balance.min(simulated.payer_balance);
        }

        quote.total_lamports = quote.network_lamports
            + quote.iq_lamports
            + quote.account_lamports
            + quote.service_lamports
            + quote.service_account_funding_lamports;
        quote.sufficient_balance = payer_balance >= quote.total_lamports;
        Ok(quote)
    }

    pub async fn put(&self, bytes: &[u8], fee: &mut PublicationFee) -> Result<String> {
        let shape = self.object_shape(bytes.len())?;
        let _guard = self.write_lock.lock().await;
        let signer = self.signer.as_ref().context("Publishing is disabled")?;
        let writer = Writer::new(signer);
        let state_address = writer.state.to_string();
        let mut state = self.account(&state_address).await?;
        if state.is_null() {
            self.send_confirm(&[writer.initialize()], fee).await?;
            state = self.account(&state_address).await?;
        }

        let encoded = STANDARD.encode(bytes);
        let ObjectShape::Session(chunk_count) = shape else {
            return self
                .send_confirm(&[writer.finalize(&encoded, None)], fee)
                .await;
        };

        let session = writer.session(sequence(&state)?, chunk_count);
        let chunks: Vec<_> = encoded.as_bytes().chunks(self.chunk_size()).collect();
        self.send_confirm(
            &[
                writer.create(&session),
                post(writer.user, session.address, 0, chunks[0]),
            ],
            fee,
        )
        .await?;

        for (batch, rest) in chunks[1..].chunks(32).enumerate() {
            let hash = self.blockhash().await?;
            let instructions: Vec<_> = rest
                .iter()
                .enumerate()
                .map(|(i, chunk)| {
                    post(
                        writer.user,
                        session.address,
                        (batch * 32 + i + 1) as u32,
                        chunk,
                    )
                })
                .collect();
            let service_transfer = fee.per_transaction;
            let signatures: Vec<String> =
                futures::stream::iter(instructions.into_iter().map(|instruction| {
                    let hash = &hash;
                    async move { self.send(hash, &[instruction], service_transfer).await }
                }))
                .buffer_unordered(8)
                .try_collect()
                .await?;
            self.confirm(&signatures).await?;
        }

        self.send_confirm(&[writer.finalize("", Some(&session))], fee)
            .await
    }

    async fn transaction(&self, signature: &str) -> Result<Value> {
        let tx = self.read_rpc(
            "getTransaction",
            json!([signature,{"encoding":"json","maxSupportedTransactionVersion":1,"commitment":"confirmed"}]),
            Value::is_object,
        ).await?;
        ensure!(
            tx["meta"].get("err").is_some_and(Value::is_null),
            "IQ transaction unavailable or failed"
        );
        Ok(tx)
    }

    pub async fn get(&self, signature: &str) -> Result<Vec<u8>> {
        ensure!(
            bs58::decode(signature).into_vec()?.len() == 64,
            "Invalid Solana signature"
        );
        let tx = self.transaction(signature).await?;
        let message = &tx["transaction"]["message"];
        let (finalize_instruction, finalized) = instructions(message, &FINALIZE)?
            .into_iter()
            .next()
            .context("IQ inscription not found")?;
        let mut fields = &finalized[8..];
        let path = std::str::from_utf8(pop_string(&mut fields)?)?;
        let metadata: Value = serde_json::from_slice(pop_string(&mut fields)?)?;
        if path.is_empty() {
            return decode_object(text(&metadata["data"])?.as_bytes());
        }

        let count = metadata["total_chunks"]
            .as_u64()
            .context("Missing IQ chunk count")?;
        ensure!((1..=1024).contains(&count), "Invalid IQ chunk count");
        let path_size = bs58::decode(path)
            .onto(&mut [0; 64])
            .context("Invalid IQ history path")?;
        match path_size {
            64 => {
                let writer = instruction_signer(message, finalize_instruction)?;
                self.get_linked(path, count as usize, writer).await
            }
            32 => {
                let writer = text(&message["accountKeys"][0])?;
                self.get_session(signature, path, count as usize, writer)
                    .await
            }
            _ => bail!("Invalid IQ history path"),
        }
    }

    async fn get_linked(&self, tail: &str, count: usize, writer: &str) -> Result<Vec<u8>> {
        let mut cursor = tail.to_owned();
        let mut visited = HashSet::with_capacity(count);
        let mut chunks = Vec::with_capacity(count);
        let mut encoded_size = 0;
        while cursor != LINKED_GENESIS {
            ensure!(
                visited.insert(cursor.clone()),
                "IQ linked history contains a cycle"
            );
            ensure!(
                chunks.len() < count,
                "IQ linked history exceeds its chunk count"
            );
            ensure!(
                bs58::decode(&cursor).onto(&mut [0; 64]).ok() == Some(64),
                "Invalid IQ linked transaction signature"
            );
            let tx = self.transaction(&cursor).await?;
            let (payload, previous) = linked_chunk(&tx["transaction"]["message"], writer)?;
            encoded_size += payload.len();
            ensure!(
                encoded_size <= ENCODED_OBJECT_LIMIT,
                "IQ object exceeds size limit"
            );
            chunks.push(payload);
            cursor = previous;
        }
        ensure!(
            chunks.len() == count,
            "IQ linked history ended before its declared chunk count"
        );
        let mut encoded = Vec::with_capacity(encoded_size);
        for chunk in chunks.into_iter().rev() {
            encoded.extend(chunk);
        }
        decode_object(&encoded)
    }

    async fn get_session(
        &self,
        signature: &str,
        path: &str,
        count: usize,
        writer: &str,
    ) -> Result<Vec<u8>> {
        let session = account_data(&self.read_account(path).await?)?;
        ensure!(
            session.get(13) == Some(&1)
                && session.get(9..13) == Some(&(count as u32).to_le_bytes()[..]),
            "IQ session is incomplete"
        );

        let primary = self
            .session_chunks(&self.rpc, signature, path, count, writer)
            .await;
        if primary.is_err()
            && let Some(endpoint) = &self.read_fallback
        {
            match self
                .session_chunks(endpoint, signature, path, count, writer)
                .await
            {
                Ok(bytes) => return Ok(bytes),
                Err(error) => {
                    tracing::debug!(%error, "Fallback RPC could not reconstruct the IQ session")
                }
            }
        }
        primary
    }

    async fn session_chunks(
        &self,
        endpoint: &RpcEndpoint,
        signature: &str,
        path: &str,
        count: usize,
        writer: &str,
    ) -> Result<Vec<u8>> {
        let mut sigs = Vec::new();
        let mut before = None;
        loop {
            let mut options = json!({"limit":1000,"commitment":"confirmed"});
            if let Some(signature) = before {
                options["before"] = Value::String(signature);
            }
            let result = self
                .read_at(endpoint, "getSignaturesForAddress", json!([path, options]))
                .await?;
            let page = result.as_array().context("Missing IQ history")?;
            for status in page {
                if status["err"].is_null() {
                    let candidate = text(&status["signature"])?;
                    if candidate != signature {
                        sigs.push(candidate.to_owned());
                    }
                }
            }
            ensure!(
                sigs.len() <= count + 1024,
                "Unexpected IQ session history size"
            );
            if page.len() < 1000 {
                break;
            }
            before = Some(text(&page.last().unwrap()["signature"])?.to_owned());
        }

        let mut chunks = vec![None; count];
        let mut remaining = count;
        let mut encoded_size = 0;
        let mut stream = futures::stream::iter(
            sigs.into_iter()
                .map(|signature| async move { self.transaction(&signature).await }),
        )
        .buffered(12);
        while let Some(tx) = stream.try_next().await? {
            let message = &tx["transaction"]["message"];
            if message["accountKeys"][0].as_str() != Some(writer) {
                continue;
            }
            for (_, instruction) in instructions(message, &POST)? {
                let mut fields = &instruction[8..];
                let index = u32::from_le_bytes(take(&mut fields, 4)?.try_into()?) as usize;
                if let Some(chunk) = chunks.get_mut(index)
                    && chunk.is_none()
                {
                    let payload = pop_string(&mut fields)?;
                    encoded_size += payload.len();
                    ensure!(
                        encoded_size <= ENCODED_OBJECT_LIMIT,
                        "IQ object exceeds size limit"
                    );
                    *chunk = Some(payload.to_vec());
                    remaining -= 1;
                }
            }
            if remaining == 0 {
                break;
            }
        }

        let mut encoded = Vec::with_capacity(encoded_size);
        for chunk in chunks {
            encoded.extend(chunk.context("IQ history is missing a verified chunk")?);
        }
        decode_object(&encoded)
    }
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &PROGRAM).0
}

fn post(user: Pubkey, session: Pubkey, index: u32, chunk: &[u8]) -> Instruction {
    let mut data = POST.to_vec();
    data.extend(index.to_le_bytes());
    push_string(&mut data, chunk);
    data.extend([0, 0]);
    Instruction {
        program: PROGRAM,
        accounts: vec![(user, false), (session, true)],
        data,
    }
}

fn account_data(value: &Value) -> Result<Vec<u8>> {
    Ok(STANDARD.decode(text(&value["data"][0])?)?)
}

fn text(value: &Value) -> Result<&str> {
    value.as_str().context("Unexpected Solana JSON field")
}

fn take<'a>(data: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (head, tail) = data
        .split_at_checked(n)
        .context("Truncated IQ instruction")?;
    *data = tail;
    Ok(head)
}

fn pop_string<'a>(data: &mut &'a [u8]) -> Result<&'a [u8]> {
    let length = u32::from_le_bytes(take(data, 4)?.try_into()?) as usize;
    take(data, length)
}

fn push_string(output: &mut Vec<u8>, data: &[u8]) {
    output.extend((data.len() as u32).to_le_bytes());
    output.extend(data);
}

fn decode_object(encoded: &[u8]) -> Result<Vec<u8>> {
    ensure!(
        encoded.len() <= ENCODED_OBJECT_LIMIT,
        "IQ object exceeds size limit"
    );
    let bytes = STANDARD.decode(encoded)?;
    ensure!(bytes.len() <= OBJECT_LIMIT, "IQ object exceeds size limit");
    Ok(bytes)
}

fn instruction_signer<'a>(message: &'a Value, instruction: &Value) -> Result<&'a str> {
    let index = instruction["accounts"][0]
        .as_u64()
        .context("Missing IQ instruction writer")?;
    let signers = message["header"]["numRequiredSignatures"]
        .as_u64()
        .context("Missing Solana signature count")?;
    ensure!(index < signers, "IQ instruction writer did not sign");
    text(&message["accountKeys"][index as usize])
}

fn linked_chunk(message: &Value, writer: &str) -> Result<(Vec<u8>, String)> {
    let chunks = instructions(message, &SEND_CODE)?;
    let [(instruction, data)] = chunks.as_slice() else {
        bail!("Expected one IQ send_code instruction");
    };
    ensure!(
        instruction_signer(message, instruction)? == writer,
        "IQ linked chunk belongs to another writer"
    );
    let mut fields = &data[SEND_CODE.len()..];
    let payload = pop_string(&mut fields)?.to_vec();
    let previous = std::str::from_utf8(pop_string(&mut fields)?)?.to_owned();
    // The SDK appends one byte each for method and decode_break.
    ensure!(fields.len() == 2, "Malformed IQ send_code instruction");
    Ok((payload, previous))
}

fn instructions<'a>(message: &'a Value, tag: &[u8]) -> Result<Vec<(&'a Value, Vec<u8>)>> {
    let mut result = Vec::new();
    let keys = message["accountKeys"]
        .as_array()
        .context("Missing Solana transaction keys")?;
    let program = PROGRAM.to_string();
    for instruction in message["instructions"]
        .as_array()
        .context("Missing Solana instructions")?
    {
        let Some(index) = instruction["programIdIndex"].as_u64() else {
            continue;
        };
        if keys.get(index as usize).and_then(Value::as_str) == Some(program.as_str()) {
            let data = bs58::decode(text(&instruction["data"])?).into_vec()?;
            if data.starts_with(tag) {
                result.push((instruction, data));
            }
        }
    }
    Ok(result)
}

fn short_length(output: &mut Vec<u8>, mut value: usize) {
    while value >= 128 {
        output.push((value as u8 & 127) | 128);
        value >>= 7;
    }
    output.push(value as u8);
}

fn service_transfer(payer: Pubkey, recipient: Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend(lamports.to_le_bytes());
    Instruction {
        program: SYSTEM,
        accounts: vec![(payer, true), (recipient, true)],
        data,
    }
}

fn transaction_keys(payer: Pubkey, instructions: &[&Instruction]) -> Vec<(Pubkey, bool)> {
    let mut keys = vec![(payer, true)];
    for instruction in instructions {
        for (key, writable) in instruction
            .accounts
            .iter()
            .copied()
            .chain([(instruction.program, false)])
        {
            if let Some((_, was_writable)) = keys.iter_mut().find(|(current, _)| *current == key) {
                *was_writable |= writable;
            } else {
                keys.push((key, writable));
            }
        }
    }
    keys[1..].sort_by_key(|(_, writable)| !writable);
    keys
}

fn sign(
    signer: &SigningKey,
    hash: &str,
    instructions: &[Instruction],
    service_fee: Option<(Pubkey, u64)>,
    v1: bool,
) -> Result<SignedTransaction> {
    let payer = Pubkey::new_from_array(signer.verifying_key().to_bytes());
    let transfer =
        service_fee.map(|(recipient, lamports)| service_transfer(payer, recipient, lamports));
    let instructions: Vec<_> = instructions.iter().chain(transfer.as_ref()).collect();
    let keys = transaction_keys(payer, &instructions);
    let index = |key: Pubkey| {
        keys.iter()
            .position(|(current, _)| *current == key)
            .unwrap() as u8
    };
    let readonly = keys.iter().filter(|(_, writable)| !writable).count() as u8;
    let hash = bs58::decode(hash).into_vec()?;
    ensure!(hash.len() == 32, "Invalid recent blockhash");

    let mut message = Vec::new();
    if v1 {
        message.extend([129, 1, 0, readonly]);
        message.extend(12u32.to_le_bytes());
        message.extend(&hash);
        message.extend([instructions.len() as u8, keys.len() as u8]);
    } else {
        message.extend([1, 0, readonly]);
        short_length(&mut message, keys.len());
    }
    for (key, _) in &keys {
        message.extend(key.as_ref());
    }
    if v1 {
        message.extend(200_000u32.to_le_bytes());
        message.extend((32 * 1024 * 1024u32).to_le_bytes());
        for instruction in &instructions {
            message.extend([index(instruction.program), instruction.accounts.len() as u8]);
            message.extend((instruction.data.len() as u16).to_le_bytes());
        }
    } else {
        message.extend(hash);
        short_length(&mut message, instructions.len());
    }
    for instruction in instructions {
        if !v1 {
            message.push(index(instruction.program));
            short_length(&mut message, instruction.accounts.len());
        }
        for (key, _) in &instruction.accounts {
            message.push(index(*key));
        }
        if !v1 {
            short_length(&mut message, instruction.data.len());
        }
        message.extend(&instruction.data);
    }

    let signature = signer.sign(&message).to_bytes();
    let wire = if v1 {
        message.extend(signature);
        message
    } else {
        let mut transaction = vec![1];
        transaction.extend(signature);
        transaction.extend(message);
        transaction
    };
    ensure!(
        wire.len() <= if v1 { 4096 } else { 1232 },
        "IQ transaction exceeds the Solana packet limit"
    );
    Ok(SignedTransaction { wire, keys })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn linked_code_in_reads_verified_chunks_in_order_and_rejects_bad_history() -> Result<()> {
        use axum::{
            Json, Router, extract::State, http::StatusCode, response::IntoResponse, routing::post,
        };

        fn transaction_for(writer: &str, data: &[u8]) -> Value {
            json!({
                "meta": { "err": null },
                "transaction": { "message": {
                    "header": { "numRequiredSignatures": 1 },
                    "accountKeys": [writer, PROGRAM.to_string()],
                    "instructions": [{
                        "programIdIndex": 1,
                        "accounts": [0],
                        "data": bs58::encode(data).into_string()
                    }]
                }}
            })
        }

        fn chunk_for(writer: &str, chunk: &str, previous: &str) -> Value {
            let mut data = SEND_CODE.to_vec();
            push_string(&mut data, chunk.as_bytes());
            push_string(&mut data, previous.as_bytes());
            data.extend([0, 0]);
            transaction_for(writer, &data)
        }

        fn finalize_for(writer: &str, tail: &str, count: usize) -> Value {
            let mut data = FINALIZE.to_vec();
            push_string(&mut data, tail.as_bytes());
            push_string(
                &mut data,
                json!({ "total_chunks": count }).to_string().as_bytes(),
            );
            data.push(0);
            transaction_for(writer, &data)
        }

        async fn rpc(
            State(txs): State<BTreeMap<String, Value>>,
            Json(request): Json<Value>,
        ) -> impl IntoResponse {
            if request["method"] == "getHealth" {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            assert_eq!(request["method"], "getTransaction");
            let result = request["params"][0]
                .as_str()
                .and_then(|signature| txs.get(signature));
            Json(json!({ "jsonrpc": "2.0", "id": request["id"], "result": result })).into_response()
        }

        let sig = |id| bs58::encode([id; 64]).into_string();
        let writer = Pubkey::new_from_array([1; 32]).to_string();
        let stranger = Pubkey::new_from_array([2; 32]).to_string();
        let txs = BTreeMap::from([
            (sig(1), chunk_for(&writer, "YWJ", LINKED_GENESIS)),
            (sig(2), chunk_for(&writer, "jZA==", &sig(1))),
            (sig(3), chunk_for(&writer, "YWJ", &sig(3))),
            (sig(4), chunk_for(&stranger, "YWJjZA==", LINKED_GENESIS)),
            (sig(5), finalize_for(&writer, &sig(2), 2)),
            (sig(6), finalize_for(&writer, &sig(2), 1)),
            (sig(7), finalize_for(&writer, &sig(2), 3)),
            (sig(8), finalize_for(&writer, &sig(3), 2)),
            (sig(9), finalize_for(&writer, &sig(4), 1)),
            (sig(10), finalize_for(&writer, &sig(11), 1)),
        ]);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let iq = Iq {
            rpc: RpcEndpoint::new(
                format!(
                    "http://{}?test-token=redact-rpc-url",
                    listener.local_addr()?
                ),
                None,
            ),
            read_fallback: None,
            http: reqwest::Client::new(),
            signer: None,
            service_fee_recipient: None,
            write_lock: Mutex::new(()),
            v1: false,
        };
        let app = Router::new().route("/", post(rpc)).with_state(txs);
        let server = tokio::spawn(async move { axum::serve(listener, app).await });

        assert_eq!(iq.get(&sig(5)).await?, b"abcd");
        for (id, expected) in [
            (6, "exceeds its chunk count"),
            (7, "ended before its declared chunk count"),
            (8, "contains a cycle"),
            (9, "belongs to another writer"),
            (10, "transaction unavailable"),
        ] {
            let error = iq.get(&sig(id)).await.unwrap_err().to_string();
            assert!(error.contains(expected), "{error}");
        }
        let error = format!("{:#}", iq.rpc("getHealth", json!([])).await.unwrap_err());
        assert!(error.contains("503"), "{error}");
        assert!(!error.contains("redact-rpc-url"), "{error}");
        server.abort();
        Ok(())
    }

    #[test]
    fn public_fallback_defaults_only_for_remote_mainnet() {
        assert_eq!(
            default_fallback("https://primary.example", Some(MAINNET_GENESIS)),
            Some(PUBLIC_MAINNET_RPC)
        );
        assert_eq!(default_fallback("https://primary.example", None), None);
        assert_eq!(
            default_fallback("https://primary.example", Some("devnet")),
            None
        );
        assert_eq!(
            default_fallback("http://127.0.0.1:19899", Some(MAINNET_GENESIS)),
            None
        );
        assert_eq!(
            default_fallback("https://localhost.:19899", Some(MAINNET_GENESIS)),
            None
        );
        assert_eq!(
            default_fallback(PUBLIC_MAINNET_RPC, Some(MAINNET_GENESIS)),
            None
        );
    }

    #[tokio::test]
    async fn archive_reads_fall_back_after_missing_history_and_check_the_genesis() -> Result<()> {
        use axum::{
            Json, Router, extract::State, http::StatusCode, response::IntoResponse, routing::post,
        };

        async fn serve_rpc(
            State((genesis, fallback)): State<(&'static str, bool)>,
            Json(request): Json<Value>,
        ) -> impl IntoResponse {
            let result = match request["method"].as_str() {
                Some("getGenesisHash") => json!(genesis),
                Some("getTransaction") if fallback => json!({"meta":{"err":null}}),
                Some("getTransaction") => Value::Null,
                Some("getHealth") if fallback => json!("unexpected fallback"),
                _ => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
            };
            Json(json!({ "jsonrpc":"2.0","id":request["id"],"result":result })).into_response()
        }

        async fn start(
            genesis: &'static str,
            fallback: bool,
        ) -> Result<(String, tokio::task::JoinHandle<std::io::Result<()>>)> {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            let origin = format!("http://{}", listener.local_addr()?);
            let router = Router::new()
                .route("/", post(serve_rpc))
                .with_state((genesis, fallback));
            let task = tokio::spawn(async move { axum::serve(listener, router).await });
            Ok((origin, task))
        }

        let (primary, primary_server) = start(MAINNET_GENESIS, false).await?;
        let (fallback, fallback_server) = start(MAINNET_GENESIS, true).await?;
        let (wrong_network, wrong_server) = start("other-network", true).await?;
        let endpoint = |url| RpcEndpoint::new(url, Some(MAINNET_GENESIS.to_owned()));
        let mut iq = Iq {
            rpc: endpoint(primary),
            read_fallback: Some(endpoint(fallback)),
            http: reqwest::Client::new(),
            signer: None,
            service_fee_recipient: None,
            write_lock: Mutex::new(()),
            v1: false,
        };
        assert!(iq.transaction("sample").await?.is_object());
        assert!(iq.rpc("getHealth", json!([])).await.is_err());
        iq.read_fallback = Some(endpoint(wrong_network));
        assert!(iq.transaction("sample").await.is_err());
        primary_server.abort();
        fallback_server.abort();
        wrong_server.abort();
        Ok(())
    }

    #[test]
    fn service_fee_scales_with_original_size_and_funds_the_wallet_once() -> Result<()> {
        let recipient = Some(DEFAULT_SERVICE_FEE_RECIPIENT);
        assert_eq!(service_fee_per_transaction(None, 1024 * 1024, 25)?, 0);
        assert_eq!(service_fee_per_transaction(recipient, 1, 3)?, 2);
        assert_eq!(service_fee_per_transaction(recipient, 512 * 1024 + 1, 1)?, 2_500_005);
        assert_eq!(
            service_fee_per_transaction(recipient, 1024 * 1024, 25)?,
            200_000
        );
        assert_eq!(
            service_fee_per_transaction(recipient, 2 * 1024 * 1024, 25)?,
            400_000
        );
        let mut fee = PublicationFee {
            per_transaction: 3,
            funding: 100,
        };
        assert_eq!(fee.next_transfer(), 103);
        assert_eq!(fee.next_transfer(), 3);
        Ok(())
    }

    #[test]
    fn service_fee_recipient_defaults_to_treasury_and_supports_no_fee_opt_out() -> Result<()> {
        let custom = Pubkey::new_from_array([8; 32]);
        assert_eq!(
            resolve_service_fee_recipient(None, None)?,
            Some(DEFAULT_SERVICE_FEE_RECIPIENT)
        );
        assert_eq!(
            resolve_service_fee_recipient(None, Some(""))?,
            Some(DEFAULT_SERVICE_FEE_RECIPIENT)
        );
        assert_eq!(
            resolve_service_fee_recipient(None, Some(&custom.to_string()))?,
            Some(custom)
        );
        assert_eq!(resolve_service_fee_recipient(Some("1"), None)?, None);
        assert_eq!(
            resolve_service_fee_recipient(Some("true"), Some(&custom.to_string()))?,
            None
        );
        assert!(resolve_service_fee_recipient(None, Some("not-a-pubkey")).is_err());
        Ok(())
    }

    #[test]
    fn a_full_iq_chunk_and_its_service_transfer_fit_both_packet_formats() -> Result<()> {
        let signer = SigningKey::from_bytes(&[7; 32]);
        let recipient = Pubkey::new_from_array([8; 32]);
        let writer = Writer::new(&signer);
        let session = writer.session(0, 3);
        let hash = SYSTEM.to_string();
        for (v1, chunk_size) in [(false, 800), (true, 3500)] {
            let instructions = [
                writer.create(&session),
                post(writer.user, session.address, 0, &vec![b'A'; chunk_size]),
            ];
            let signed = sign(&signer, &hash, &instructions, Some((recipient, 100)), v1)?;
            assert!(signed.keys.contains(&(recipient, true)));
            assert!(signed.keys.contains(&(SYSTEM, false)));

            let finalize = writer.finalize("", Some(&session));
            let signed = sign(&signer, &hash, &[finalize], None, v1)?;
            assert!(signed.keys.contains(&(RECEIVER, true)));
            assert!(!signed.keys.contains(&(recipient, true)));
        }
        Ok(())
    }
}
