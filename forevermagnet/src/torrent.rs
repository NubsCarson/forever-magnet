// Modified for Forever Magnet. See the repository NOTICE.
use std::{collections::HashMap, net::SocketAddr, sync::Arc, time::Duration};

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};

use crate::{
    State,
    asset::{Asset, Manifest, PIECE},
};

const METADATA_BLOCK: usize = 16 * 1024;
const PEER_IO_TIMEOUT: Duration = Duration::from_secs(15);
const PEER_ID: &[u8; 20] = b"-FM0100-ForeverMagnt";

fn string(output: &mut Vec<u8>, value: &[u8]) {
    output.extend_from_slice(format!("{}:", value.len()).as_bytes());
    output.extend_from_slice(value);
}

pub fn info(manifest: &Manifest) -> Result<Vec<u8>> {
    let mut hashes = Vec::with_capacity(manifest.pieces.len() * 20);
    for piece in &manifest.pieces {
        hashes.extend(hex::decode(&piece.sha1)?);
    }
    let mut out = format!("d6:lengthi{}e4:name", manifest.bytes).into_bytes();
    string(&mut out, manifest.name.as_bytes());
    out.extend_from_slice(format!("12:piece lengthi{PIECE}e6:pieces").as_bytes());
    string(&mut out, &hashes);
    out.push(b'e');
    Ok(out)
}

pub fn urls(base: &str, asset: &Asset) -> (String, String) {
    (
        format!("{base}/announce/{}", asset.signature),
        format!("{base}/api/seed/{}/file", asset.signature),
    )
}

pub fn magnet(base: &str, asset: &Asset) -> String {
    let (announce, file) = urls(base, asset);
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query
        .append_pair("dn", &asset.manifest.name)
        .append_pair("tr", &announce);
    if asset.single_file {
        query.append_pair("ws", &file);
    }
    let query = query.finish();
    format!("magnet:?xt=urn:btih:{}&{query}", hex::encode(asset.hash))
}

pub fn metafile(base: &str, asset: &Asset) -> Vec<u8> {
    let (announce, file) = urls(base, asset);
    let mut out = b"d8:announce".to_vec();
    string(&mut out, announce.as_bytes());
    out.extend(b"4:info");
    out.extend_from_slice(&asset.info);
    if asset.single_file {
        out.extend_from_slice(b"8:url-listl");
        string(&mut out, file.as_bytes());
        out.push(b'e');
    }
    out.push(b'e');
    out
}

pub fn announce(address: SocketAddr) -> Vec<u8> {
    let mut out = b"d8:completei1e10:incompletei0e8:intervali60e".to_vec();
    let mut peer = match address {
        SocketAddr::V4(v4) => {
            out.extend(b"5:peers");
            v4.ip().octets().to_vec()
        }
        SocketAddr::V6(v6) => {
            out.extend(b"5:peers0:6:peers6");
            v6.ip().octets().to_vec()
        }
    };
    peer.extend(address.port().to_be_bytes());
    string(&mut out, &peer);
    out.push(b'e');
    out
}

#[derive(Deserialize)]
struct Extensions {
    #[serde(default)]
    m: HashMap<String, u8>,
}
#[derive(Deserialize)]
struct MetadataRequest {
    msg_type: u8,
    piece: usize,
}

async fn send(socket: &mut TcpStream, id: u8, payload: &[u8]) -> Result<()> {
    timeout(PEER_IO_TIMEOUT, async {
        socket.write_u32((1 + payload.len()) as u32).await?;
        socket.write_u8(id).await?;
        socket.write_all(payload).await
    })
    .await
    .context("Writing the peer message timed out")??;
    Ok(())
}

async fn peer(mut socket: TcpStream, state: Arc<State>) -> Result<()> {
    let mut handshake = [0u8; 68];
    timeout(Duration::from_secs(8), socket.read_exact(&mut handshake)).await??;
    ensure!(
        &handshake[..20] == b"\x13BitTorrent protocol",
        "Invalid BitTorrent handshake"
    );
    let hash: [u8; 20] = handshake[28..48].try_into()?;
    let signature = match state.seeds.find(&hash).await {
        Some(signature) => signature,
        None => state
            .store
            .signature_for_hash(&hash)
            .await
            .context("Unknown infohash")?,
    };
    let asset = state.store.load(&signature).await?;
    ensure!(
        asset.hash == hash,
        "Registered IQ seed has a different info hash"
    );
    tracing::debug!(%signature, "Serving BitTorrent peer from IQ");

    let extended = handshake[25] & 0x10 != 0;
    handshake[20..28].fill(0);
    handshake[25] = 0x10;
    handshake[48..].copy_from_slice(PEER_ID);
    timeout(PEER_IO_TIMEOUT, socket.write_all(&handshake))
        .await
        .context("Writing the peer handshake timed out")??;
    let pieces = asset.torrent_pieces;
    let mut bitfield = vec![255u8; pieces.div_ceil(8)];
    if !pieces.is_multiple_of(8) {
        *bitfield.last_mut().unwrap() = 255 << (8 - pieces % 8);
    }
    send(&mut socket, 5, &bitfield).await?;
    if extended {
        let mut extension = vec![0];
        extension.extend_from_slice(
            format!(
                "d1:md11:ut_metadatai1ee13:metadata_sizei{}ee",
                asset.info.len()
            )
            .as_bytes(),
        );
        send(&mut socket, 20, &extension).await?;
    }

    let mut metadata_id = None;
    let mut unchoked = false;
    loop {
        let length = timeout(Duration::from_secs(120), socket.read_u32()).await?? as usize;
        if length == 0 {
            continue;
        }
        ensure!(length <= 65536, "Oversized peer message");
        let mut message = vec![0; length];
        timeout(PEER_IO_TIMEOUT, socket.read_exact(&mut message)).await??;
        match message.as_slice() {
            [2] => {
                send(&mut socket, 1, &[]).await?;
                unchoked = true;
            }
            [3] if unchoked => {
                send(&mut socket, 0, &[]).await?;
                unchoked = false;
            }
            [6, request @ ..] if unchoked && request.len() == 12 => {
                let index = u32::from_be_bytes(request[..4].try_into()?) as usize;
                let offset = u32::from_be_bytes(request[4..8].try_into()?) as usize;
                let length = u32::from_be_bytes(request[8..].try_into()?) as usize;
                ensure!(
                    length > 0 && length <= METADATA_BLOCK && index < pieces,
                    "Invalid peer request"
                );
                let piece_start = index as u64 * asset.piece_length;
                let size = (asset.manifest.bytes - piece_start).min(asset.piece_length);
                ensure!(
                    (offset + length) as u64 <= size,
                    "Out-of-bounds peer request"
                );
                let mut cursor = piece_start + offset as u64;
                let end = cursor + length as u64;
                let mut response = Vec::with_capacity(8 + length);
                response.extend_from_slice(&request[..8]);
                while cursor < end {
                    let block = state.store.slice(&asset, cursor, end).await?;
                    response.extend_from_slice(&block);
                    cursor += block.len() as u64;
                }
                send(&mut socket, 7, &response).await?;
            }
            [20, 0, body @ ..] => {
                let extension: Extensions = serde_bencode::from_bytes(body)?;
                metadata_id = extension
                    .m
                    .get("ut_metadata")
                    .copied()
                    .filter(|&id| id != 0);
            }
            [20, 1, body @ ..] if metadata_id.is_some() => {
                let request: MetadataRequest = serde_bencode::from_bytes(body)?;
                if request.msg_type != 0 {
                    continue;
                }
                let mut response = vec![metadata_id.unwrap()];
                if let Some(start) = request
                    .piece
                    .checked_mul(METADATA_BLOCK)
                    .filter(|&start| start < asset.info.len())
                {
                    response.extend_from_slice(
                        format!(
                            "d8:msg_typei1e5:piecei{}e10:total_sizei{}ee",
                            request.piece,
                            asset.info.len()
                        )
                        .as_bytes(),
                    );
                    response.extend_from_slice(
                        &asset.info[start..(start + METADATA_BLOCK).min(asset.info.len())],
                    );
                } else {
                    response.extend_from_slice(
                        format!("d8:msg_typei2e5:piecei{}ee", request.piece).as_bytes(),
                    );
                }
                send(&mut socket, 20, &response).await?;
            }
            _ => {}
        }
    }
}

pub async fn serve(listener: TcpListener, state: Arc<State>) -> Result<()> {
    let permits = Arc::new(Semaphore::new(64));
    loop {
        let (socket, address) = listener.accept().await?;
        let Ok(permit) = permits.clone().try_acquire_owned() else {
            continue;
        };
        let state = state.clone();
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(error) = peer(socket, state).await {
                tracing::debug!(%address, %error, "BitTorrent peer disconnected");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asset::Piece;
    use bytes::Bytes;
    use sha1::{Digest, Sha1};

    #[test]
    fn magnet_and_torrent_use_the_same_info_and_loopback_announce_path() {
        let manifest = Manifest {
            version: 1,
            name: "clip.mkv".into(),
            mime: "video/x-matroska".into(),
            bytes: 3,
            sha256: String::new(),
            pieces: vec![Piece {
                signature: String::new(),
                sha1: "55".repeat(20),
                sha256: String::new(),
                deflate: false,
                codec: 0,
            }],
            torrent: None,
        };
        let info = Bytes::from(info(&manifest).unwrap());
        let asset = Asset {
            signature: "test-signature".into(),
            hash: Sha1::digest(&info).into(),
            info,
            manifest,
            piece_length: PIECE as u64,
            torrent_pieces: 1,
            single_file: true,
        };
        let base = "http://127.0.0.1:8686";
        let standard = metafile(base, &asset);
        assert!(standard.windows(asset.info.len()).any(|w| w == asset.info));
        let uri = url::Url::parse(&magnet(base, &asset)).unwrap();
        let query: HashMap<_, _> = uri.query_pairs().collect();
        assert_eq!(query["xt"], format!("urn:btih:{}", hex::encode(asset.hash)));
        assert_eq!(query["tr"], format!("{base}/announce/test-signature"));
        assert_eq!(query["ws"], format!("{base}/api/seed/test-signature/file"));
        assert!(
            standard
                .windows(b"8:url-list".len())
                .any(|key| key == b"8:url-list")
        );
    }
}
