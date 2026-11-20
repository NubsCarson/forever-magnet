use std::{
    fs::File,
    io::{BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use forevermagnet_codec as codec;
use serde::Deserialize;
use sha1::{Digest, Sha1};
use sha2::Sha256;
use tokio::io::AsyncReadExt;

use crate::{
    asset::{self, Manifest, PIECE, Piece, TorrentRef},
    iq::{Iq, PublicationFee},
};

pub const MAX_INFO: usize = 4 * 1024 * 1024;

pub struct TorrentLayout {
    pub hash: [u8; 20],
    pub bytes: u64,
    pub piece_length: u64,
    pub hashes: Vec<[u8; 20]>,
    pub single_file: bool,
}

#[derive(Deserialize)]
struct InfoVersion {
    #[serde(rename = "meta version")]
    version: Option<u64>,
}

impl TorrentLayout {
    pub fn parse(info: &[u8]) -> Result<Self> {
        ensure!(
            (1..=MAX_INFO).contains(&info.len()),
            "Torrent metadata exceeds the seed limit"
        );
        let version: InfoVersion = serde_bencode::from_bytes(info)?;
        ensure!(
            version.version.is_none(),
            "Forever seeds support public BitTorrent v1 torrents"
        );
        let mut wrapped = Vec::from(&b"d4:info"[..]);
        wrapped.extend_from_slice(info);
        wrapped.push(b'e');
        let parsed =
            librqbit::torrent_from_bytes(&wrapped).context("Invalid BitTorrent v1 metadata")?;
        let info = parsed.info.data;
        ensure!(
            !info.private,
            "Private torrents cannot be published as public seeds"
        );
        let piece_length = u64::from(info.piece_length);
        let bytes = match (info.length, &info.files) {
            (Some(bytes), None) => Some(bytes),
            (None, Some(files)) => files
                .iter()
                .try_fold(0u64, |size, file| size.checked_add(file.length)),
            _ => None,
        }
        .context("Invalid torrent file lengths")?;
        ensure!(
            piece_length > 0 && bytes > 0,
            "Invalid torrent piece length or payload size"
        );
        let hashes = info.pieces.as_ref().as_chunks::<20>();
        ensure!(
            hashes.1.is_empty() && hashes.0.len() as u64 == bytes.div_ceil(piece_length),
            "Invalid torrent piece hashes"
        );
        let hashes = hashes.0.to_vec();
        let single_file = info.length.is_some();
        let validated = info.validate()?;
        ensure!(
            validated
                .iter_file_details()
                .all(|file| !file.attrs().symlink),
            "Torrents containing symbolic links are unsupported"
        );
        Ok(Self {
            hash: parsed.info_hash.0,
            bytes,
            piece_length,
            hashes,
            single_file,
        })
    }
}

pub struct Archive {
    manifest: Manifest,
    data: PathBuf,
    sizes: Vec<usize>,
    framed: bool,
}

impl Archive {
    fn new(
        data: PathBuf,
        name: &str,
        bytes: u64,
        torrent: Option<TorrentRef>,
        framed: bool,
    ) -> Self {
        let name = asset::filename(name);
        let mime = if torrent.is_some() {
            "application/octet-stream".into()
        } else {
            mime_guess::from_path(&name)
                .first_or_octet_stream()
                .to_string()
        };
        Self {
            manifest: Manifest {
                version: 3,
                name,
                mime,
                bytes,
                sha256: String::new(),
                pieces: Vec::new(),
                torrent,
            },
            data,
            sizes: Vec::new(),
            framed,
        }
    }

    fn record_block(&mut self, original: &[u8], format: u8, size: usize) {
        self.sizes.push(size);
        self.manifest.pieces.push(Piece {
            signature: "1".repeat(88),
            sha1: hex::encode(Sha1::digest(original)),
            sha256: hex::encode(Sha256::digest(original)),
            deflate: false,
            codec: format,
        });
    }

    pub fn prepare_file(directory: &Path, name: &str, max_upload: u64) -> Result<Self> {
        let path = directory.join("source");
        let mut input = BufReader::new(File::open(&path)?);
        let mut header = [0; codec::HEADER];
        input.read_exact(&mut header)?;
        ensure!(&header[..4] == codec::MAGIC, "Invalid packed file header");
        let bytes = u64::from_le_bytes(header[4..].try_into()?);
        ensure!(
            (1..=max_upload).contains(&bytes),
            "File exceeds the upload limit or is empty"
        );
        let mut archive = Self::new(path, name, bytes, None, true);
        let mut digest = Sha256::new();
        for start in (0..bytes).step_by(PIECE) {
            let length = (bytes - start).min(PIECE as u64) as usize;
            let mut header = [0; codec::FRAME_HEADER];
            input.read_exact(&mut header)?;
            let size = u32::from_le_bytes(header[1..].try_into()?) as usize;
            ensure!((1..=length).contains(&size), "Invalid packed block length");
            let mut stored = vec![0; size];
            input.read_exact(&mut stored)?;
            let original = codec::unpack(header[0], stored, length)?;
            digest.update(&original);
            archive.record_block(&original, header[0], size);
        }
        let mut extra = [0; 1];
        ensure!(
            input.read(&mut extra)? == 0,
            "Unexpected data after the last archive block"
        );
        archive.manifest.sha256 = hex::encode(digest.finalize());
        Ok(archive)
    }

    pub fn input_bytes(&self) -> u64 {
        self.manifest.bytes
    }

    pub fn prepare(
        directory: &Path,
        name: &str,
        info: &[u8],
        layout: TorrentLayout,
    ) -> Result<Self> {
        let archive_size = layout.bytes + info.len() as u64;
        let mut input = BufReader::new(File::open(directory.join("source"))?);
        let path = directory.join("blocks");
        let mut output = BufWriter::new(File::create(&path)?);
        let reference = TorrentRef {
            info_bytes: info.len() as u64,
            info_hash: hex::encode(layout.hash),
        };
        let mut archive = Self::new(path, name, layout.bytes, Some(reference), false);
        let mut global_hash = Sha256::new();
        let mut piece_hash = Sha1::new();
        let mut remaining = layout.bytes;
        let mut piece_remaining = layout.piece_length.min(remaining);
        let mut piece_index = 0;
        let mut buffer = vec![0; PIECE];
        for start in (0..archive_size).step_by(PIECE) {
            let length = (archive_size - start).min(PIECE as u64) as usize;
            let block = &mut buffer[..length];
            input.read_exact(block)?;
            let mut payload = &block[..remaining.min(length as u64) as usize];
            global_hash.update(payload);
            while !payload.is_empty() {
                let read = piece_remaining.min(payload.len() as u64);
                let (part, rest) = payload.split_at(read as usize);
                piece_hash.update(part);
                payload = rest;
                remaining -= read;
                piece_remaining -= read;
                if piece_remaining == 0 {
                    let actual: [u8; 20] = piece_hash.finalize_reset().into();
                    ensure!(
                        actual == layout.hashes[piece_index],
                        "Downloaded files changed or failed verification at torrent piece {piece_index}"
                    );
                    piece_index += 1;
                    piece_remaining = layout.piece_length.min(remaining);
                }
            }

            let (format, stored) = codec::pack(block)?;
            output.write_all(&stored)?;
            archive.record_block(block, format, stored.len());
        }
        output.flush()?;
        archive.manifest.sha256 = hex::encode(global_hash.finalize());
        Ok(archive)
    }

    pub fn object_sizes(&self) -> Result<Vec<usize>> {
        let mut sizes = self.sizes.clone();
        sizes.push(serde_json::to_vec(&self.manifest)?.len());
        Ok(sizes)
    }

    pub async fn publish(
        mut self,
        iq: &Iq,
        mut fee: PublicationFee,
        progress: impl Fn(usize),
    ) -> Result<String> {
        let mut input = tokio::io::BufReader::new(tokio::fs::File::open(self.data).await?);
        let mut header = [0; codec::HEADER];
        if self.framed {
            input.read_exact(&mut header).await?;
        }
        let mut data = Vec::new();
        for (index, (block, size)) in self.manifest.pieces.iter_mut().zip(self.sizes).enumerate() {
            if self.framed {
                input.read_exact(&mut header[..codec::FRAME_HEADER]).await?;
            }
            data.resize(size, 0);
            input.read_exact(&mut data).await?;
            block.signature = asset::put_verified(iq, &data, &mut fee).await?;
            progress(index + 1);
        }
        asset::put_verified(iq, &serde_json::to_vec(&self.manifest)?, &mut fee).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_upload_rejects_extra_data_and_excessive_expansion() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("source");
        let mut packed = codec::MAGIC.to_vec();
        packed.extend(3u64.to_le_bytes());
        packed.push(codec::RAW);
        packed.extend(3u32.to_le_bytes());
        packed.extend(b"abc");
        std::fs::write(&path, &packed)?;
        assert_eq!(
            Archive::prepare_file(directory.path(), "file.bin", 3)?.input_bytes(),
            3
        );
        assert!(Archive::prepare_file(directory.path(), "file.bin", 2).is_err());

        packed.push(0);
        std::fs::write(path, packed)?;
        assert!(Archive::prepare_file(directory.path(), "file.bin", 3).is_err());
        Ok(())
    }

    #[test]
    fn archive_checks_original_pieces_across_storage_block_boundaries() -> Result<()> {
        let payload = vec![42; PIECE + 100];
        let piece_length = 512 * 1024;
        let mut info = format!(
            "d6:lengthi{}e4:name4:test12:piece lengthi{piece_length}e6:pieces20:",
            payload.len()
        )
        .into_bytes();
        info.extend_from_slice(&Sha1::digest(&payload));
        info.push(b'e');
        let layout = TorrentLayout::parse(&info)?;
        assert_eq!(layout.hash, <[u8; 20]>::from(Sha1::digest(&info)));

        let directory = tempfile::tempdir()?;
        let source = directory.path().join("source");
        let mut original = payload;
        original.extend_from_slice(&info);
        std::fs::write(&source, &original)?;
        let archive = Archive::prepare(directory.path(), "test", &info, layout)?;
        assert_eq!(archive.sizes.len(), 2);
        let mut packed = std::fs::read(&archive.data)?.into_iter();
        let mut recovered = Vec::new();
        for (piece, stored_size) in archive.manifest.pieces.iter().zip(archive.sizes) {
            let stored: Vec<_> = packed.by_ref().take(stored_size).collect();
            assert_ne!(piece.codec, codec::RAW);
            let expected = if recovered.is_empty() {
                PIECE
            } else {
                original.len() - PIECE
            };
            recovered.extend(codec::unpack(piece.codec, stored, expected)?);
        }
        assert_eq!(recovered, original);

        original[PIECE + 1] ^= 1;
        std::fs::write(&source, &original)?;
        let result = Archive::prepare(
            directory.path(),
            "test",
            &info,
            TorrentLayout::parse(&info)?,
        );
        assert!(matches!(result, Err(error) if error.to_string().contains("torrent piece 0")));
        Ok(())
    }
}
