use std::{collections::HashMap, io::Write, path::PathBuf};

use anyhow::{Result, ensure};
use futures::StreamExt;
use librqbit::dht::{Dht, Id20};
use tokio::sync::RwLock;

use crate::asset;

pub struct Registry {
    directory: PathBuf,
    records: RwLock<HashMap<[u8; 20], String>>,
    dht: Option<Dht>,
    port: u16,
}

impl Registry {
    pub async fn open(directory: PathBuf, dht: Option<Dht>, port: u16) -> Result<Self> {
        tokio::fs::create_dir_all(&directory).await?;
        let mut entries = tokio::fs::read_dir(&directory).await?;
        let mut records = HashMap::new();
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.extension().is_none_or(|extension| extension != "iq") {
                continue;
            }
            let Some(hash) = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .and_then(|s| hex::decode(s).ok())
                .and_then(|v| <[u8; 20]>::try_from(v).ok())
            else {
                continue;
            };
            let signature = tokio::fs::read_to_string(path).await?;
            asset::check_signature(&signature)?;
            records.insert(hash, signature);
        }
        let registry = Self {
            directory,
            records: RwLock::new(records),
            dht,
            port,
        };
        for &hash in registry.records.read().await.keys() {
            registry.advertise(hash);
        }
        Ok(registry)
    }

    pub async fn find(&self, hash: &[u8; 20]) -> Option<String> {
        self.records.read().await.get(hash).cloned()
    }

    pub async fn register(&self, hash: [u8; 20], signature: &str) -> Result<()> {
        let path = self.directory.join(format!("{}.iq", hex::encode(hash)));
        let mut records = self.records.write().await;
        if let Some(existing) = records.get(&hash) {
            ensure!(
                existing == signature,
                "A forever seed is already registered for this torrent"
            );
            return Ok(());
        }
        let mut entry = tempfile::NamedTempFile::new_in(&self.directory)?;
        entry.write_all(signature.as_bytes())?;
        entry.as_file().sync_all()?;
        entry.persist(path)?;
        records.insert(hash, signature.to_owned());
        self.advertise(hash);
        Ok(())
    }

    fn advertise(&self, hash: [u8; 20]) {
        if let Some(dht) = &self.dht {
            let mut peers = dht.get_peers(Id20::new(hash), Some(self.port));
            tokio::spawn(async move { while peers.next().await.is_some() {} });
        }
    }
}
