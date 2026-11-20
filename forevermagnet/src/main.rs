// Modified for Forever Magnet. See the repository NOTICE.
mod archive;
mod asset;
mod iq;
mod publish;
mod registry;
mod torrent;
mod workspace;

use std::{env, net::SocketAddr, path::PathBuf, sync::Arc};

use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, RawQuery, State as AppState},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde_json::json;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;

use asset::{PIECE, Store};
use iq::Iq;
use publish::Publisher;
use registry::Registry;

pub struct State {
    store: Store,
    publisher: Publisher,
    public_url: String,
    peer_address: SocketAddr,
    workspace: Option<workspace::Workspace>,
    seeds: Registry,
}

type Shared = Arc<State>;
type Api<T> = std::result::Result<T, ApiError>;

struct ApiError(StatusCode, String);

fn bad(message: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, message.into())
}
fn unavailable(error: anyhow::Error) -> ApiError {
    ApiError(StatusCode::BAD_GATEWAY, error.to_string())
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}

async fn config(AppState(state): AppState<Shared>) -> impl IntoResponse {
    Json(
        json!({"writable":state.store.iq().writable(), "max_upload_bytes":state.publisher.max_upload,
            "upload_token_required":state.publisher.token_required(), "torrent_workspace":state.workspace.is_some()}),
    )
}

async fn details(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
) -> Api<impl IntoResponse> {
    let asset = state.store.load(&id).await.map_err(unavailable)?;
    let file = asset
        .single_file
        .then(|| torrent::urls(&state.public_url, &asset).1);
    Ok(Json(json!({
        "signature": id, "name":asset.manifest.name, "mime":asset.manifest.mime, "bytes":asset.manifest.bytes,
        "pieces":asset.torrent_pieces, "info_hash":hex::encode(asset.hash), "sha256":asset.manifest.sha256,
        "magnet":torrent::magnet(&state.public_url, &asset), "file":file,
        "torrent":format!("{}/api/seed/{}/torrent", state.public_url, id),
    })))
}

async fn metafile(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
) -> Api<impl IntoResponse> {
    let asset = state.store.load(&id).await.map_err(unavailable)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-bittorrent"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=forevermagnet.torrent",
            ),
        ],
        torrent::metafile(&state.public_url, &asset),
    ))
}

async fn announce(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
    RawQuery(query): RawQuery,
) -> impl IntoResponse {
    let hash = query
        .as_deref()
        .unwrap_or("")
        .split('&')
        .filter_map(|field| field.split_once('='))
        .find(|(key, _)| *key == "info_hash")
        .map(|(_, value)| percent_decode_str(&value.replace('+', " ")).collect::<Vec<_>>());
    let body = match state.store.load(&id).await {
        Ok(asset) if hash.as_deref() == Some(&asset.hash) => torrent::announce(state.peer_address),
        _ => b"d14:failure reason15:Unknown torrente".to_vec(),
    };
    ([(header::CONTENT_TYPE, "text/plain")], body)
}

fn range(value: Option<&HeaderValue>, total: u64) -> Option<(u64, u64)> {
    let Some(value) = value else {
        return Some((0, total));
    };
    let (first, last) = value
        .to_str()
        .ok()?
        .strip_prefix("bytes=")?
        .split_once('-')?;
    if first.is_empty() {
        let suffix: u64 = last.parse().ok()?;
        return (suffix > 0).then_some((total.saturating_sub(suffix), total));
    }
    let start: u64 = first.parse().ok()?;
    let end = if last.is_empty() {
        total
    } else {
        last.parse::<u64>().ok()?.saturating_add(1).min(total)
    };
    (start < end).then_some((start, end))
}

async fn file(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Api<Response> {
    let asset = state.store.load(&id).await.map_err(unavailable)?;
    if !asset.single_file {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Download this archive with a BitTorrent client".into(),
        ));
    }
    let total = asset.manifest.bytes;
    let mut response = Response::builder().header(header::ACCEPT_RANGES, "bytes");
    let requested = headers.get(header::RANGE);
    let Some((start, end)) = range(requested, total) else {
        return response
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(Body::empty())
            .map_err(|e| unavailable(e.into()));
    };
    if requested.is_some() {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{total}", end - 1),
        );
    }
    let mime = asset.manifest.mime.clone();
    let filename = utf8_percent_encode(&asset.manifest.name, NON_ALPHANUMERIC);
    let disposition = format!("attachment; filename*=UTF-8''{filename}");
    let body = async_stream::stream! {
        let mut cursor = start;
        while cursor < end {
            match state.store.slice(&asset, cursor, end).await {
                Ok(data) => {
                    cursor += data.len() as u64;
                    yield Ok::<_, std::io::Error>(data);
                }
                Err(error) => { yield Err(std::io::Error::other(error)); break; }
            }
        }
    };
    response
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(header::CONTENT_LENGTH, end - start)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "sandbox")
        .body(Body::from_stream(body))
        .map_err(|e| unavailable(e.into()))
}

fn setting(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.to_owned())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "forevermagnet=info".into()),
        )
        .init();
    let address: SocketAddr = setting("FM_HTTP_BIND", "127.0.0.1:8686").parse()?;
    let bittorrent: SocketAddr = setting("FM_BT_BIND", "127.0.0.1:6889").parse()?;
    let advertised: SocketAddr = setting("FM_BT_PUBLIC", "127.0.0.1:6889").parse()?;
    let public_url = setting("FM_PUBLIC_URL", "http://127.0.0.1:8686");
    let url = url::Url::parse(&public_url)?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "FM_PUBLIC_URL must be an HTTP origin"
    );
    if url.scheme() == "https"
        && !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    {
        ensure!(
            advertised.port() != 0
                && !advertised.ip().is_unspecified()
                && !advertised.ip().is_loopback(),
            "A hosted HTTPS tracker requires a public FM_BT_PUBLIC address"
        );
    }
    let max_upload: usize = setting("FM_MAX_UPLOAD_BYTES", "104857600").parse()?;
    ensure!(
        (1..=PIECE * 2048).contains(&max_upload),
        "Invalid upload limit"
    );
    let payer = env::var_os("FM_IQ_KEYPAIR").map(PathBuf::from);
    let upload_token = env::var("FM_UPLOAD_TOKEN")
        .ok()
        .filter(|value| !value.is_empty());
    ensure!(
        address.ip().is_loopback() || payer.is_none() || upload_token.is_some(),
        "Set FM_UPLOAD_TOKEN for a network-accessible publisher"
    );
    let iq = Iq::connect(
        setting("FM_SOLANA_RPC", "http://127.0.0.1:8899"),
        payer.as_deref(),
    )
    .await?;
    let origin = HeaderValue::from_str(&setting("FM_UI_ORIGIN", "http://127.0.0.1:3000"))?;
    let use_dht = setting("FM_TORRENT_DHT", "1") != "0";
    let workspace = if address.ip().is_loopback() && setting("FM_TORRENT_WORKSPACE", "1") != "0" {
        Some(
            workspace::Workspace::start(
                setting("FM_TORRENT_DIR", ".localnet/torrents").into(),
                setting("FM_TORRENT_PORT", "6890").parse()?,
                use_dht,
                address,
                origin.clone(),
            )
            .await?,
        )
    } else {
        None
    };
    let dht = if use_dht && !advertised.ip().is_loopback() && !advertised.ip().is_unspecified() {
        match workspace.as_ref().and_then(workspace::Workspace::dht) {
            Some(dht) => Some(dht),
            None => Some(
                librqbit::dht::DhtBuilder::new()
                    .await
                    .context("Start IQ seed DHT")?,
            ),
        }
    } else {
        None
    };
    let seeds = Registry::open(
        setting("FM_SEED_DIR", ".localnet/iq-seeds").into(),
        dht,
        advertised.port(),
    )
    .await
    .context("Open the IQ seed registry")?;
    let state = Arc::new(State {
        store: Store::new(iq),
        publisher: Publisher::new(max_upload, upload_token),
        public_url: public_url.trim_end_matches('/').into(),
        peer_address: advertised,
        workspace: workspace.clone(),
        seeds,
    });

    let cors = CorsLayer::new()
        .allow_origin(origin)
        .allow_methods([Method::GET, Method::POST, Method::HEAD])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION, header::RANGE])
        .expose_headers([header::HeaderName::from_static("x-fm-info-length")]);
    let mut router = Router::new()
        .route("/api/config", get(config))
        .merge(publish::routes(max_upload))
        .route("/api/seed/{id}", get(details))
        .route("/api/seed/{id}/torrent", get(metafile))
        .route("/announce/{id}", get(announce))
        .route("/api/seed/{id}/file", get(file));
    if let Some(workspace) = &workspace {
        router = router.merge(workspace.clone().routes());
    }
    let router = router.layer(cors).with_state(state.clone());
    let peer_socket = TcpListener::bind(bittorrent)
        .await
        .context("Bind BitTorrent port")?;
    let http_socket = TcpListener::bind(address).await.context("Bind HTTP port")?;
    tracing::info!(http = %address, bittorrent = %bittorrent, "ForeverMagnet ready");
    let result = tokio::select! {
        result = torrent::serve(peer_socket, state) => result,
        result = axum::serve(http_socket, router) => result.map_err(Into::into),
        _ = shutdown() => Ok(()),
    };
    if let Some(workspace) = &workspace {
        workspace.stop().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_seed_byte_ranges_include_the_requested_final_byte() {
        let cross_piece = HeaderValue::from_static("bytes=262139-262157");
        let suffix = HeaderValue::from_static("bytes=-2");
        let invalid = HeaderValue::from_static("bytes=401-500");
        assert_eq!(range(Some(&cross_piece), 400_000), Some((262139, 262158)));
        assert_eq!(range(Some(&suffix), 400), Some((398, 400)));
        assert_eq!(range(Some(&invalid), 400), None);
    }
}
