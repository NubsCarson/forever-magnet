use std::{
    io::SeekFrom,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, uri::Authority},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use futures::StreamExt;
use librqbit::{
    AddTorrent, AddTorrentOptions, Api as TorrentApi, DhtSessionConfig, ListenerOptions, Session,
    SessionOptions, SessionPersistenceConfig, TorrentMetadata,
    api::{ApiTorrentListOpts, TorrentDetailsResponse, TorrentIdOrHash, TorrentStats},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Serialize;
use serde_json::json;
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::{Api, ApiError, Shared, archive::TorrentLayout, bad, range, unavailable};

const MAX_METAINFO: usize = 4 * 1024 * 1024;
const MAX_MAGNET: usize = 32 * 1024;
const VIDEO_DEMUXERS: &str = "mov,matroska,avi,mpeg,mpegts,ogg,flv";

#[derive(Clone)]
pub struct Workspace {
    api: TorrentApi,
    http: SocketAddr,
    origin: HeaderValue,
    media_slots: Arc<Semaphore>,
}

pub struct SeedSource {
    pub id: TorrentIdOrHash,
    pub name: String,
    pub metadata: Arc<TorrentMetadata>,
}

impl Workspace {
    pub async fn start(
        root: PathBuf,
        port: u16,
        dht: bool,
        http: SocketAddr,
        origin: HeaderValue,
    ) -> Result<Self> {
        let downloads = root.join("downloads");
        tokio::fs::create_dir_all(&downloads).await?;
        let root = tokio::fs::canonicalize(root).await?;
        let session = Session::new_with_opts(
            root.join("downloads"),
            SessionOptions {
                listen: Some(ListenerOptions {
                    listen_addr: (std::net::Ipv4Addr::UNSPECIFIED, port).into(),
                    ..ListenerOptions::default()
                }),
                persistence: Some(SessionPersistenceConfig::Json {
                    folder: Some(root.join("session")),
                }),
                dht: dht.then(|| DhtSessionConfig {
                    persistence: None,
                    ..DhtSessionConfig::default()
                }),
                disable_local_service_discovery: !dht,
                ..SessionOptions::default()
            },
        )
        .await
        .context("Start the torrent workspace")?;

        Ok(Self {
            api: TorrentApi::new(session, None),
            http,
            origin,
            media_slots: Arc::new(Semaphore::new(2)),
        })
    }

    pub async fn stop(&self) {
        self.api.session().stop().await;
    }

    pub fn dht(&self) -> Option<librqbit::dht::Dht> {
        self.api.session().get_dht().cloned()
    }

    pub fn seed_source(&self, hash: &str) -> Api<SeedSource> {
        let id = identify(hash)?;
        let handle = self.api.session().get(id).ok_or_else(|| {
            ApiError(
                StatusCode::NOT_FOUND,
                "Torrent is not in this workspace".into(),
            )
        })?;
        if !handle.stats().finished || handle.only_files().is_some() {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "Download all torrent files before creating a forever seed".into(),
            ));
        }
        let metadata = handle.with_metadata(Arc::clone).map_err(unavailable)?;
        Ok(SeedSource {
            id,
            name: handle.name().unwrap_or_else(|| "torrent".into()),
            metadata,
        })
    }

    pub async fn snapshot(&self, source: &SeedSource, target: &std::path::Path) -> Result<()> {
        let mut output = tokio::fs::File::create(target).await?;
        for (index, file) in source.metadata.file_infos.iter().enumerate() {
            if file.len == 0 {
                continue;
            }
            let mut reader: Box<dyn tokio::io::AsyncRead + Unpin + Send> = if file.attrs.padding {
                Box::new(tokio::io::repeat(0).take(file.len))
            } else {
                Box::new(self.api.api_stream(source.id, index).await?.take(file.len))
            };
            anyhow::ensure!(
                tokio::io::copy(&mut reader, &mut output).await? == file.len,
                "Torrent file ended before its declared length"
            );
        }
        output.write_all(&source.metadata.info_bytes).await?;
        output.flush().await?;
        Ok(())
    }

    pub fn routes(self) -> Router<Shared> {
        Router::new()
            .route(
                "/api/torrents",
                get(list)
                    .post(add)
                    .layer(DefaultBodyLimit::max(MAX_METAINFO + 65536)),
            )
            .route("/api/torrents/{id}", get(details))
            .route("/api/torrents/{id}/pause", post(pause))
            .route("/api/torrents/{id}/resume", post(resume))
            .route("/api/torrents/{id}/files/{index}/stream", get(stream))
            .route("/api/torrents/{id}/files/{index}/download", get(download))
            .route(
                "/api/torrents/{id}/files/{index}/compatible",
                get(compatible),
            )
            .with_state(self.clone())
            .route("/api/torrents/{id}/snapshot", get(import_snapshot))
            .route(
                "/api/torrents/{id}/forever",
                get(crate::publish::forever_status).post(crate::publish::forever_seed),
            )
            .layer(middleware::from_fn_with_state(
                self.clone(),
                check_local_request,
            ))
    }
}

async fn import_snapshot(State(state): State<Shared>, Path(id): Path<String>) -> Api<Response> {
    let workspace = state
        .workspace
        .as_ref()
        .context("Torrent workspace is unavailable")
        .map_err(unavailable)?;
    let source = workspace.seed_source(&id)?;
    let layout = TorrentLayout::parse(&source.metadata.info_bytes)
        .map_err(|error| bad(error.to_string()))?;
    if hex::encode(layout.hash) != id.to_ascii_lowercase() {
        return Err(bad(
            "The downloaded metadata does not match the requested infohash",
        ));
    }
    if layout.bytes > state.publisher.max_upload as u64 {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "The torrent exceeds the configured import limit".into(),
        ));
    }
    let temp = tempfile::NamedTempFile::new().map_err(|error| unavailable(error.into()))?;
    workspace
        .snapshot(&source, temp.path())
        .await
        .map_err(unavailable)?;
    let file = tokio::fs::File::open(temp.path())
        .await
        .map_err(|error| unavailable(error.into()))?;
    let info_length = source.metadata.info_bytes.len();
    let length = layout.bytes + info_length as u64;
    if file
        .metadata()
        .await
        .map_err(|error| unavailable(error.into()))?
        .len()
        != length
    {
        return Err(bad("The torrent snapshot has an unexpected length"));
    }
    let stream = futures::stream::unfold(
        (ReaderStream::new(file), temp),
        |(mut reader, temp)| async { reader.next().await.map(|chunk| (chunk, (reader, temp))) },
    );
    Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, length)
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-fm-info-length", info_length)
        .body(Body::from_stream(stream))
        .map_err(|error| unavailable(error.into()))
}

async fn check_local_request(State(state): State<Workspace>, req: Request, next: Next) -> Response {
    // The download library and data are shared by this machine. Check Host as
    // well as Origin so a rebinding or cross-site form can't operate the client.
    let valid_host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<Authority>().ok())
        .is_some_and(|host| {
            host.port_u16().unwrap_or(80) == state.http.port()
                && (host.host().eq_ignore_ascii_case("localhost")
                    || host
                        .host()
                        .trim_matches(['[', ']'])
                        .parse::<IpAddr>()
                        .is_ok_and(|ip| ip.is_loopback()))
        });
    let valid_origin = req
        .headers()
        .get(header::ORIGIN)
        .is_none_or(|origin| origin == state.origin);
    if !valid_host || !valid_origin {
        return ApiError(
            StatusCode::FORBIDDEN,
            "Torrent workspace requires the local ForeverMagnet origin".into(),
        )
        .into_response();
    }
    next.run(req).await
}

fn torrent_error(error: librqbit::ApiError) -> ApiError {
    ApiError(error.status(), error.to_string())
}

fn identify(id: &str) -> Api<TorrentIdOrHash> {
    if id.len() != 40 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(bad("Invalid torrent infohash"));
    }
    TorrentIdOrHash::parse(id).map_err(|_| bad("Invalid torrent infohash"))
}

#[derive(Serialize)]
struct Item {
    info_hash: String,
    name: Option<String>,
    stats: Option<TorrentStats>,
}

impl From<TorrentDetailsResponse> for Item {
    fn from(details: TorrentDetailsResponse) -> Self {
        Self {
            info_hash: details.info_hash,
            name: details.name,
            stats: details.stats,
        }
    }
}

#[derive(Serialize)]
struct ItemFile {
    index: usize,
    name: String,
    bytes: u64,
    stream: bool,
    compatible: bool,
}

fn player_types(name: &str) -> (Option<&'static str>, bool) {
    let extension = std::path::Path::new(name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("");
    let mime = match extension.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => ("video/mp4", true),
        "webm" => ("video/webm", true),
        "mkv" => ("video/x-matroska", true),
        "mov" => ("video/quicktime", true),
        "avi" => ("video/x-msvideo", true),
        "ts" | "m2ts" => ("video/mp2t", true),
        "mpg" | "mpeg" => ("video/mpeg", true),
        "ogv" => ("video/ogg", true),
        "flv" => ("video/x-flv", true),
        "mp3" => ("audio/mpeg", false),
        "m4a" => ("audio/mp4", false),
        "aac" => ("audio/aac", false),
        "ogg" | "opus" => ("audio/ogg", false),
        "wav" => ("audio/wav", false),
        "flac" => ("audio/flac", false),
        _ => return (None, false),
    };
    (Some(mime.0), mime.1)
}

async fn list(State(workspace): State<Workspace>) -> Json<Vec<Item>> {
    let list = workspace
        .api
        .api_torrent_list_ext(ApiTorrentListOpts { with_stats: true });
    let mut items = list.torrents;
    items.sort_by_key(|item| item.id);
    Json(items.into_iter().rev().map(Item::from).collect())
}

async fn details(
    State(workspace): State<Workspace>,
    Path(id): Path<String>,
) -> Api<impl IntoResponse> {
    let id = identify(&id)?;
    let mut details = workspace
        .api
        .api_torrent_details(id)
        .map_err(torrent_error)?;
    details.stats = Some(workspace.api.api_stats_v1(id).map_err(torrent_error)?);
    let files: Vec<_> = details
        .files
        .take()
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .filter(|(_, file)| file.included && !file.attributes.padding && !file.attributes.symlink)
        .map(|(index, file)| {
            let (mime, compatible) = player_types(&file.name);
            ItemFile {
                index,
                name: file.name,
                bytes: file.length,
                stream: mime.is_some(),
                compatible,
            }
        })
        .collect();
    Ok(Json(json!({"torrent":Item::from(details), "files":files})))
}

async fn add(State(workspace): State<Workspace>, mut form: Multipart) -> Api<impl IntoResponse> {
    let mut input = None;
    while let Some(field) = form.next_field().await.map_err(|e| bad(e.to_string()))? {
        if input.is_some() {
            return Err(bad("Submit a single magnet or .torrent file"));
        }
        input = Some(match field.name() {
            Some("magnet") => {
                let magnet = field.text().await.map_err(|e| bad(e.to_string()))?;
                let magnet = magnet.trim();
                if magnet.len() > MAX_MAGNET || !magnet.starts_with("magnet:?") {
                    return Err(bad("Paste a BitTorrent magnet link"));
                }
                AddTorrent::from_url(magnet.to_owned())
            }
            Some("file") => {
                let data = field.bytes().await.map_err(|e| bad(e.to_string()))?;
                if data.is_empty() || data.len() > MAX_METAINFO {
                    return Err(bad("Choose a .torrent file up to 4 MiB"));
                }
                AddTorrent::from_bytes(data)
            }
            _ => return Err(bad("Submit a magnet link or .torrent file")),
        });
    }
    let input = input.ok_or_else(|| bad("Submit a magnet link or .torrent file"))?;
    let output = timeout(
        Duration::from_secs(90),
        workspace.api.api_add_torrent(
            input,
            Some(AddTorrentOptions {
                sub_folder: Some(Uuid::new_v4().to_string()),
                ..AddTorrentOptions::default()
            }),
        ),
    )
    .await
    .map_err(|_| {
        ApiError(
            StatusCode::GATEWAY_TIMEOUT,
            "Torrent metadata was unavailable from peers. Try again when a peer is online.".into(),
        )
    })?
    .map_err(torrent_error)?;
    Ok((StatusCode::CREATED, Json(Item::from(output.details))))
}

async fn pause(State(workspace): State<Workspace>, Path(id): Path<String>) -> Api<StatusCode> {
    workspace
        .api
        .api_torrent_action_pause(identify(&id)?)
        .await
        .map_err(torrent_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn resume(State(workspace): State<Workspace>, Path(id): Path<String>) -> Api<StatusCode> {
    workspace
        .api
        .api_torrent_action_start(identify(&id)?)
        .await
        .map_err(torrent_error)?;
    Ok(StatusCode::NO_CONTENT)
}

fn file_details(
    workspace: &Workspace,
    id: TorrentIdOrHash,
    index: usize,
) -> Api<librqbit::api::TorrentDetailsResponseFile> {
    workspace
        .api
        .api_torrent_details(id)
        .map_err(torrent_error)?
        .files
        .and_then(|files| files.into_iter().nth(index))
        .filter(|f| f.included && !f.attributes.padding && !f.attributes.symlink)
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Torrent file not found".into()))
}

async fn stream(
    State(workspace): State<Workspace>,
    Path((id, index)): Path<(String, usize)>,
    method: Method,
    headers: HeaderMap,
) -> Api<Response> {
    send_file(workspace, identify(&id)?, index, method, headers, false).await
}

async fn download(
    State(workspace): State<Workspace>,
    Path((id, index)): Path<(String, usize)>,
    method: Method,
    headers: HeaderMap,
) -> Api<Response> {
    send_file(workspace, identify(&id)?, index, method, headers, true).await
}

async fn send_file(
    workspace: Workspace,
    id: TorrentIdOrHash,
    index: usize,
    method: Method,
    headers: HeaderMap,
    attachment: bool,
) -> Api<Response> {
    let file = file_details(&workspace, id, index)?;
    let len = file.length;
    let range_header = headers.get(header::RANGE);
    let mut response = Response::builder()
        .header(header::ACCEPT_RANGES, "bytes")
        .header("x-content-type-options", "nosniff");
    let Some((start, end)) =
        range(range_header, len).filter(|(start, end)| range_header.is_none() || start < end)
    else {
        return response
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Body::empty())
            .map_err(|e| unavailable(e.into()));
    };
    if range_header.is_some() {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{len}", end - 1),
        );
    }
    let mime = if attachment {
        let name = file
            .components
            .last()
            .map(String::as_str)
            .unwrap_or("download");
        response = response.header(
            header::CONTENT_DISPOSITION,
            format!(
                "attachment; filename*=UTF-8''{}",
                utf8_percent_encode(name, NON_ALPHANUMERIC)
            ),
        );
        "application/octet-stream"
    } else {
        player_types(&file.name).0.ok_or_else(|| {
            ApiError(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "This file can be downloaded. The player supports audio and video.".into(),
            )
        })?
    };
    let body = if method == Method::HEAD || start == end {
        Body::empty()
    } else {
        let mut stream = workspace
            .api
            .api_stream(id, index)
            .await
            .map_err(torrent_error)?;
        stream
            .seek(SeekFrom::Start(start))
            .await
            .map_err(|e| unavailable(e.into()))?;
        Body::from_stream(ReaderStream::with_capacity(
            stream.take(end - start),
            64 * 1024,
        ))
    };
    response
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, end - start)
        .body(body)
        .map_err(|e| unavailable(e.into()))
}

async fn compatible(
    State(workspace): State<Workspace>,
    Path((id, index)): Path<(String, usize)>,
    method: Method,
) -> Api<impl IntoResponse> {
    let file = file_details(&workspace, identify(&id)?, index)?;
    if !player_types(&file.name).1 {
        return Err(ApiError(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Choose a video file for compatible playback".into(),
        ));
    }
    let headers = [
        (header::CONTENT_TYPE, "video/mp4"),
        (header::CACHE_CONTROL, "no-store"),
    ];
    if method == Method::HEAD {
        return Ok((headers, Body::empty()));
    }
    let permit = workspace.media_slots.try_acquire_owned().map_err(|_| {
        ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "Compatible playback is busy. Close another player and retry.".into(),
        )
    })?;
    let source = format!(
        "http://{}/api/torrents/{id}/files/{index}/stream",
        workspace.http
    );
    let mut process = Command::new("ffmpeg")
        .kill_on_drop(true)
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "http,tcp",
            "-format_whitelist",
            VIDEO_DEMUXERS,
            "-i",
        ])
        .arg(source)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-threads",
            "2",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-g",
            "48",
            "-c:a",
            "aac",
            "-movflags",
            "+frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Start FFmpeg for compatible playback")
        .map_err(unavailable)?;
    let output = process.stdout.take().expect("FFmpeg stdout is piped");
    let stream = async_stream::stream! {
        let _permit = permit;
        let mut output = ReaderStream::new(output);
        while let Some(chunk) = output.next().await { yield chunk; }
        match process.wait().await {
            Ok(status) if status.success() => {}
            Ok(_) => yield Err(std::io::Error::other("FFmpeg couldn't decode this video")),
            Err(error) => yield Err(error),
        }
    };
    Ok((headers, Body::from_stream(stream)))
}
