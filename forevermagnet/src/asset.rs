use std::sync::Arc;

use anyhow::{Context, Result, ensure};
use bytes::Bytes;
use forevermagnet_codec::{self as codec, BLOCK};
use moka::future::Cache;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use sha2::Sha256;

use crate::{
    archive::{self, TorrentLayout},
    iq::{Iq, PublicationFee},
    torrent,
};

pub const PIECE: usize = BLOCK;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Manifest {
    pub version: u8,
    pub name: String,
    pub mime: String,
    pub bytes: u64,
    pub sha256: String,
    pub pieces: Vec<Piece>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub torrent: Option<TorrentRef>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TorrentRef {
    pub info_bytes: u64,
    pub info_hash: String,
}

fn is_zero(value: &u8) -> bool {
    *value == 0
}

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Piece {
    pub signature: String,
    pub sha1: String,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub deflate: bool,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub codec: u8,
}

pub struct Asset {
    pub signature: String,
    pub manifest: Manifest,
    pub info: Bytes,
    pub hash: [u8; 20],
    pub piece_length: u64,
    pub torrent_pieces: usize,
    pub single_file: bool,
}

impl Manifest {
    pub fn archive_size(&self) -> Option<u64> {
        self.bytes.checked_add(
            self.torrent
                .as_ref()
                .map_or(0, |reference| reference.info_bytes),
        )
    }

    pub fn block_size(&self, index: usize) -> usize {
        (self.archive_size().unwrap() - index as u64 * PIECE as u64).min(PIECE as u64) as usize
    }
}

pub fn filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .take(120)
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches([' ', '.']);
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned.into()
    }
}

pub fn check_signature(value: &str) -> Result<()> {
    ensure!(
        (64..=88).contains(&value.len()) && bs58::decode(value).into_vec()?.len() == 64,
        "Invalid IQ signature"
    );
    Ok(())
}

pub struct Store {
    iq: Iq,
    assets: Cache<String, Arc<Asset>>,
    hashes: Cache<[u8; 20], String>,
    blocks: Cache<(String, usize), Bytes>,
}

impl Store {
    pub fn new(iq: Iq) -> Self {
        Self {
            iq,
            assets: Cache::new(128),
            hashes: Cache::new(512),
            blocks: Cache::builder()
                .max_capacity(64 * 1024 * 1024)
                .weigher(|_: &(String, usize), bytes: &Bytes| bytes.len() as u32)
                .build(),
        }
    }

    pub fn iq(&self) -> &Iq {
        &self.iq
    }

    pub async fn signature_for_hash(&self, hash: &[u8; 20]) -> Option<String> {
        self.hashes.get(hash).await
    }

    pub async fn load(&self, signature: &str) -> Result<Arc<Asset>> {
        let asset = self
            .assets
            .try_get_with(signature.to_owned(), async {
                self.read_asset(signature).await.map(Arc::new)
            })
            .await
            .map_err(|e| anyhow::anyhow!("{e:#}"))?;
        self.hashes.insert(asset.hash, signature.to_owned()).await;
        Ok(asset)
    }

    pub async fn slice(&self, asset: &Asset, start: u64, end: u64) -> Result<Bytes> {
        ensure!(
            start < end && end <= asset.manifest.bytes,
            "Invalid asset byte range"
        );
        let index = (start / PIECE as u64) as usize;
        let data = self.block(&asset.signature, &asset.manifest, index).await?;
        let start_in_block = (start % PIECE as u64) as usize;
        let length = (end - start).min((data.len() - start_in_block) as u64) as usize;
        Ok(data.slice(start_in_block..start_in_block + length))
    }

    async fn block(&self, signature: &str, manifest: &Manifest, index: usize) -> Result<Bytes> {
        self.blocks
            .try_get_with(
                (signature.to_owned(), index),
                read_block(&self.iq, manifest, index),
            )
            .await
            .map_err(|e| anyhow::anyhow!("{e:#}"))
    }

    async fn read_asset(&self, signature: &str) -> Result<Asset> {
        check_signature(signature)?;
        let manifest: Manifest = serde_json::from_slice(&self.iq.get(signature).await?)?;
        let archive_size = manifest
            .archive_size()
            .context("Invalid ForeverMagnet size")?;
        ensure!(
            manifest.name == filename(&manifest.name)
                && manifest.bytes > 0
                && archive_size.div_ceil(PIECE as u64) == manifest.pieces.len() as u64
                && manifest.pieces.len() <= 4096
                && hex::decode(&manifest.sha256)?.len() == 32
                && manifest.mime.parse::<mime_guess::Mime>().is_ok(),
            "Invalid ForeverMagnet manifest"
        );
        for piece in &manifest.pieces {
            check_signature(&piece.signature)?;
            ensure!(
                hex::decode(&piece.sha1)?.len() == 20
                    && hex::decode(&piece.sha256)?.len() == 32
                    && piece.codec <= codec::BROTLI
                    && (!piece.deflate || piece.codec == codec::RAW),
                "Invalid piece digest"
            );
        }
        let (info, piece_length, torrent_pieces, single_file) =
            match (manifest.version, &manifest.torrent) {
                (1 | 3, None) => (
                    Bytes::from(torrent::info(&manifest)?),
                    PIECE as u64,
                    manifest.pieces.len(),
                    true,
                ),
                (2 | 3, Some(reference)) => {
                    ensure!(
                        (1..=archive::MAX_INFO as u64).contains(&reference.info_bytes),
                        "Invalid torrent metadata length"
                    );
                    let mut info = Vec::with_capacity(reference.info_bytes as usize);
                    let first = (manifest.bytes / PIECE as u64) as usize;
                    for index in first..manifest.pieces.len() {
                        let block = self.block(signature, &manifest, index).await?;
                        let offset = if index == first {
                            (manifest.bytes % PIECE as u64) as usize
                        } else {
                            0
                        };
                        info.extend_from_slice(&block[offset..]);
                    }
                    ensure!(
                        hex::encode(Sha1::digest(&info)) == reference.info_hash,
                        "Torrent info hash mismatch"
                    );
                    let layout = TorrentLayout::parse(&info)?;
                    ensure!(
                        layout.bytes == manifest.bytes,
                        "Torrent payload length mismatch"
                    );
                    (
                        Bytes::from(info),
                        layout.piece_length,
                        layout.hashes.len(),
                        layout.single_file,
                    )
                }
                _ => anyhow::bail!("Invalid ForeverMagnet manifest version"),
            };
        let hash = Sha1::digest(&info).into();
        Ok(Asset {
            signature: signature.to_owned(),
            manifest,
            info,
            hash,
            piece_length,
            torrent_pieces,
            single_file,
        })
    }
}

pub async fn put_verified(iq: &Iq, bytes: &[u8], fee: &mut PublicationFee) -> Result<String> {
    let signature = iq.put(bytes, fee).await?;
    ensure!(
        iq.get(&signature).await? == bytes,
        "IQ object readback differs"
    );
    Ok(signature)
}

async fn read_block(iq: &Iq, manifest: &Manifest, index: usize) -> Result<Bytes> {
    let part = manifest
        .pieces
        .get(index)
        .context("Storage block index out of range")?;
    let stored = iq.get(&part.signature).await?;
    let expected_length = manifest.block_size(index);
    let format = if part.deflate {
        codec::DEFLATE
    } else {
        part.codec
    };
    let bytes = codec::unpack(format, stored, expected_length)?;
    ensure!(
        hex::encode(Sha256::digest(&bytes)) == part.sha256
            && hex::encode(Sha1::digest(&bytes)) == part.sha1,
        "IQ block integrity check failed"
    );
    Ok(Bytes::from(bytes))
}
