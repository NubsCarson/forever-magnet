use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    ed25519_program, entrypoint,
    entrypoint::ProgramResult,
    hash::hashv,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::{
        instructions::{get_instruction_relative, load_current_index_checked},
        Sysvar,
    },
};

entrypoint!(process_instruction);

const CONFIG_LEN: usize = 200;
const STATE_LEN: usize = 1 + CONFIG_LEN + 8;
const MANIFEST: std::ops::Range<usize> = 0..32;
const CHAIN: std::ops::Range<usize> = 32..64;
const RECIPIENT: std::ops::Range<usize> = 64..96;
const PROBES: std::ops::Range<usize> = 96..192;
const REWARD: std::ops::Range<usize> = 192..200;
const DOMAIN: &[u8] = b"torrent-seed-availability/v1";
const SECONDS_PER_DAY: i64 = 86_400;

const WRONG_DAY: ProgramError = ProgramError::Custom(1);
const ALREADY_PAID: ProgramError = ProgramError::Custom(2);
const BAD_QUORUM: ProgramError = ProgramError::Custom(3);
const WRONG_RECIPIENT: ProgramError = ProgramError::Custom(4);

fn process_instruction(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let accounts = &mut accounts.iter();
    let campaign = next_account_info(accounts)?;
    if campaign.owner != program || !campaign.is_writable {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut state = campaign.try_borrow_mut_data()?;
    if state.len() != STATE_LEN {
        return Err(ProgramError::InvalidAccountData);
    }
    let (version, rest) = state.split_first_mut().unwrap();
    let (config, last_paid) = rest.split_at_mut(CONFIG_LEN);
    match data.split_first() {
        Some((0, input)) if input.len() == CONFIG_LEN => {
            if !campaign.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            if *version != 0 {
                return Err(ProgramError::AccountAlreadyInitialized);
            }
            let probes = &input[PROBES];
            if probes[..32] == probes[32..64]
                || probes[..32] == probes[64..]
                || probes[32..64] == probes[64..]
                || input[RECIPIENT] == campaign.key.to_bytes()
                || read_u64(&input[REWARD]) == 0
            {
                return Err(ProgramError::InvalidInstructionData);
            }
            config.copy_from_slice(input);
            last_paid.copy_from_slice(&i64::MIN.to_le_bytes());
            *version = 1;
        }
        Some((1, day_bytes)) if day_bytes.len() == 8 && *version == 1 => {
            let recipient = next_account_info(accounts)?;
            let instructions = next_account_info(accounts)?;
            if !recipient.is_writable || recipient.key.to_bytes() != config[RECIPIENT] {
                return Err(WRONG_RECIPIENT);
            }
            let day = read_i64(day_bytes);
            if day != Clock::get()?.unix_timestamp.div_euclid(SECONDS_PER_DAY) {
                return Err(WRONG_DAY);
            }
            if day <= read_i64(last_paid) {
                return Err(ALREADY_PAID);
            }
            let message = hashv(&[
                DOMAIN,
                program.as_ref(),
                campaign.key.as_ref(),
                &config[CHAIN],
                &config[MANIFEST],
                &config[RECIPIENT],
                day_bytes,
            ]);
            check_quorum(instructions, program, message.as_ref(), &config[PROBES])?;

            let reward = read_u64(&config[REWARD]);
            let remaining = campaign
                .lamports()
                .checked_sub(reward)
                .filter(|balance| {
                    *balance >= Rent::get().map_or(u64::MAX, |rent| rent.minimum_balance(STATE_LEN))
                })
                .ok_or(ProgramError::InsufficientFunds)?;
            let recipient_balance = recipient
                .lamports()
                .checked_add(reward)
                .ok_or(ProgramError::ArithmeticOverflow)?;
            **campaign.try_borrow_mut_lamports()? = remaining;
            **recipient.try_borrow_mut_lamports()? = recipient_balance;
            last_paid.copy_from_slice(day_bytes);
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    }
    Ok(())
}

fn check_quorum(
    instructions: &AccountInfo,
    program: &Pubkey,
    message: &[u8],
    probes: &[u8],
) -> ProgramResult {
    load_current_index_checked(instructions)?;
    if get_instruction_relative(0, instructions)?.program_id != *program {
        return Err(BAD_QUORUM);
    }
    let mut previous = None;
    for offset in [-2, -1] {
        let instruction = get_instruction_relative(offset, instructions).map_err(|_| BAD_QUORUM)?;
        let data = instruction.data;
        // Match web3.js's one-signature layout with all offsets local to this instruction.
        const HEADER: [u8; 16] = [
            1, 0, 48, 0, 255, 255, 16, 0, 255, 255, 112, 0, 32, 0, 255, 255,
        ];
        if instruction.program_id != ed25519_program::id()
            || data.len() != 144
            || data[..16] != HEADER
            || data[112..] != *message
        {
            return Err(BAD_QUORUM);
        }
        let key = &data[16..48];
        if previous == Some(<[u8; 32]>::try_from(key).unwrap())
            || !probes.chunks_exact(32).any(|probe| probe == key)
        {
            return Err(BAD_QUORUM);
        }
        previous = Some(key.try_into().unwrap());
    }
    Ok(())
}

fn read_i64(bytes: &[u8]) -> i64 {
    i64::from_le_bytes(bytes.try_into().unwrap())
}

fn read_u64(bytes: &[u8]) -> u64 {
    u64::from_le_bytes(bytes.try_into().unwrap())
}
