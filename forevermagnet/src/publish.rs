use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, State as AppState},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use forevermagnet_codec::{FRAME_HEADER, HEADER};
use moka::future::Cache;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::{
    io::AsyncWriteExt,
    sync::{OwnedSemaphorePermit, RwLock, Semaphore, oneshot},
};
use uuid::Uuid;

use crate::{
    Api, ApiError, Shared, State,
    archive::{Archive, TorrentLayout},
    asset::PIECE,
    bad,
    iq::Quote,
    unavailable,
    workspace::{SeedSource, Workspace},
};

const REVIEW_WINDOW: Duration = Duration::from_secs(15 * 60);

pub struct Publisher {
    jobs: Cache<Uuid, JobEntry>,
    slot: Arc<Semaphore>,
    pub max_upload: usize,
    token: Option<String>,
}

type JobEntry = Arc<RwLock<UploadJob>>;

struct UploadJob {
    view: Job,
    decision: Option<oneshot::Sender<Decision>>,
}

#[derive(Clone, Serialize)]
struct Job {
    phase: Phase,
    done: usize,
    total: usize,
    input_bytes: u64,
    output_bytes: u64,
    quote: Option<Quote>,
    signature: Option<String>,
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Verifying,
    Archiving,
    Quoting,
    Review,
    Inscribing,
    Ready,
    Cancelled,
    Failed,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Publish,
    Cancel,
}

enum Source {
    Packed(String),
    Torrent {
        workspace: Workspace,
        source: SeedSource,
        layout: TorrentLayout,
    },
}

impl Publisher {
    pub fn new(max_upload: usize, token: Option<String>) -> Self {
        Self {
            jobs: Cache::builder()
                .max_capacity(128)
                .time_to_live(Duration::from_secs(86400))
                .build(),
            slot: Arc::new(Semaphore::new(1)),
            max_upload,
            token,
        }
    }

    pub fn token_required(&self) -> bool {
        self.token.is_some()
    }

    fn authorize(&self, writable: bool, headers: &HeaderMap) -> Api<()> {
        if !writable {
            return Err(ApiError(
                StatusCode::SERVICE_UNAVAILABLE,
                "This gateway is serving downloads only".into(),
            ));
        }
        if let Some(token) = &self.token
            && headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                != Some(token)
        {
            return Err(ApiError(
                StatusCode::UNAUTHORIZED,
                "Upload token required".into(),
            ));
        }
        Ok(())
    }

    fn acquire(&self) -> Api<OwnedSemaphorePermit> {
        self.slot.clone().try_acquire_owned().map_err(|_| {
            ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Another upload is being prepared, reviewed, or published".into(),
            )
        })
    }

    async fn job(&self, id: &str) -> Api<JobEntry> {
        let id = Uuid::parse_str(id).map_err(|_| bad("Invalid upload ID"))?;
        self.jobs
            .get(&id)
            .await
            .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Upload not found".into()))
    }
}

pub fn routes(max_upload: usize) -> Router<Shared> {
    Router::new()
        .route(
            "/api/uploads",
            post(upload).layer(DefaultBodyLimit::max(packed_limit(max_upload) + 65_536)),
        )
        .route("/api/jobs/{id}", get(job))
        .route("/api/jobs/{id}/decision", post(decide))
}

fn packed_limit(bytes: usize) -> usize {
    bytes + bytes.div_ceil(PIECE) * FRAME_HEADER + HEADER
}

async fn upload(
    AppState(state): AppState<Shared>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Api<impl IntoResponse> {
    state
        .publisher
        .authorize(state.store.iq().writable(), &headers)?;
    let permit = state.publisher.acquire()?;
    let temp = tempfile::tempdir().map_err(|e| unavailable(e.into()))?;
    let mut upload = multipart
        .next_field()
        .await
        .map_err(|e| bad(e.to_string()))?
        .filter(|field| field.name() == Some("packed"))
        .ok_or_else(|| bad("Expected one packed file"))?;
    let name = upload.file_name().unwrap_or("file").to_owned();
    let mut target = tokio::fs::File::create(temp.path().join("source"))
        .await
        .map_err(|e| unavailable(e.into()))?;
    let limit = packed_limit(state.publisher.max_upload);
    let mut received = 0;
    while let Some(chunk) = upload.chunk().await.map_err(|e| bad(e.to_string()))? {
        received += chunk.len();
        if received > limit {
            return Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                "File exceeds the upload limit".into(),
            ));
        }
        target
            .write_all(&chunk)
            .await
            .map_err(|e| unavailable(e.into()))?;
    }
    drop(upload);
    if received <= HEADER
        || multipart
            .next_field()
            .await
            .map_err(|e| bad(e.to_string()))?
            .is_some()
    {
        return Err(bad("Expected one nonempty packed file"));
    }
    target.flush().await.map_err(|e| unavailable(e.into()))?;
    drop(target);

    Ok(enqueue(state, permit, temp, Source::Packed(name)).await)
}

fn info_hash(value: &str) -> Api<[u8; 20]> {
    if value.len() == 40
        && let Ok(hash) = hex::decode(value)
        && let Ok(hash) = hash.try_into()
    {
        return Ok(hash);
    }
    Err(bad("Invalid torrent info hash"))
}

pub async fn forever_status(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
) -> Api<Json<serde_json::Value>> {
    let signature = state.seeds.find(&info_hash(&id)?).await;
    Ok(Json(json!({"signature":signature})))
}

pub async fn forever_seed(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Api<impl IntoResponse> {
    state
        .publisher
        .authorize(state.store.iq().writable(), &headers)?;
    let hash = info_hash(&id)?;
    let permit = state.publisher.acquire()?;
    if let Some(signature) = state.seeds.find(&hash).await {
        return Ok((StatusCode::OK, Json(json!({"signature":signature}))));
    }
    let workspace = state
        .workspace
        .as_ref()
        .context("Torrent workspace is unavailable")
        .map_err(unavailable)?
        .clone();
    let source = workspace.seed_source(&id)?;
    let layout =
        TorrentLayout::parse(&source.metadata.info_bytes).map_err(|e| bad(e.to_string()))?;
    if layout.hash != hash {
        return Err(bad(
            "The downloaded metadata does not match the original info hash",
        ));
    }
    if layout.bytes > state.publisher.max_upload as u64 {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "This torrent exceeds the gateway's on-chain upload limit".into(),
        ));
    }
    let temp = tempfile::tempdir().map_err(|e| unavailable(e.into()))?;
    Ok(enqueue(
        state,
        permit,
        temp,
        Source::Torrent {
            workspace,
            source,
            layout,
        },
    )
    .await)
}

async fn enqueue(
    state: Shared,
    permit: OwnedSemaphorePermit,
    temp: tempfile::TempDir,
    source: Source,
) -> (StatusCode, Json<serde_json::Value>) {
    let (phase, input_bytes) = match &source {
        Source::Packed(_) => (Phase::Verifying, 0),
        Source::Torrent { layout, .. } => (Phase::Archiving, layout.bytes),
    };
    let id = Uuid::new_v4();
    let (decision, response) = oneshot::channel();
    let job = Arc::new(RwLock::new(UploadJob {
        view: Job {
            phase,
            done: 0,
            total: 0,
            input_bytes,
            output_bytes: 0,
            quote: None,
            signature: None,
            error: None,
            warning: None,
        },
        decision: Some(decision),
    }));
    state.publisher.jobs.insert(id, job.clone()).await;
    tokio::spawn(async move {
        let result = publish(&state, &job, temp.path().to_owned(), source, response).await;
        drop(temp);
        drop(permit);
        let mut job = job.write().await;
        job.decision.take();
        match result {
            Ok(Some(signature)) => {
                job.view.phase = Phase::Ready;
                job.view.signature = Some(signature);
            }
            Ok(None) => job.view.phase = Phase::Cancelled,
            Err(error) => {
                tracing::warn!(%id, error = format_args!("{error:#}"), "Upload failed");
                job.view.phase = Phase::Failed;
                job.view.error = Some(error.to_string());
            }
        }
    });
    (StatusCode::ACCEPTED, Json(json!({"job":id.to_string()})))
}

async fn publish(
    state: &State,
    job: &JobEntry,
    directory: std::path::PathBuf,
    source: Source,
    decision: oneshot::Receiver<Decision>,
) -> Result<Option<String>> {
    let (archive, original_hash) = match source {
        Source::Packed(name) => {
            let limit = state.publisher.max_upload as u64;
            (
                tokio::task::spawn_blocking(move || {
                    Archive::prepare_file(&directory, &name, limit)
                })
                .await??,
                None,
            )
        }
        Source::Torrent {
            workspace,
            source,
            layout,
        } => {
            tokio::time::timeout(
                Duration::from_secs(180),
                workspace.snapshot(&source, &directory.join("source")),
            )
            .await
            .context("Reading the downloaded torrent timed out")??;
            let hash = layout.hash;
            let archive = tokio::task::spawn_blocking(move || {
                Archive::prepare(
                    &directory,
                    &source.name,
                    &source.metadata.info_bytes,
                    layout,
                )
            })
            .await??;
            (archive, Some(hash))
        }
    };
    let sizes = archive.object_sizes()?;
    {
        let mut job = job.write().await;
        job.view.phase = Phase::Quoting;
        job.view.input_bytes = archive.input_bytes();
        job.view.output_bytes = sizes.iter().sum::<usize>() as u64;
        job.view.total = sizes.len();
    }
    let iq = state.store.iq();
    let quote = iq
        .quote(archive.input_bytes(), sizes)
        .await
        .context("Could not estimate the cost of publishing to IQ")?;
    {
        let mut job = job.write().await;
        job.view.phase = Phase::Review;
        job.view.quote = Some(quote.clone());
    }
    let decision = tokio::time::timeout(REVIEW_WINDOW, decision)
        .await
        .context("The estimate expired. Prepare the upload again for a fresh estimate.")??;
    if matches!(decision, Decision::Cancel) {
        return Ok(None);
    }

    let fee = iq.publication_fee(&quote).await?;
    job.write().await.view.phase = Phase::Inscribing;
    let signature = archive
        .publish(iq, fee, |done| {
            if let Ok(mut job) = job.try_write() {
                job.view.done = done;
            }
        })
        .await?;
    {
        let mut job = job.write().await;
        job.view.done = job.view.total;
    }
    let asset =
        state.store.load(&signature).await.with_context(|| {
            format!("Inscribed {signature}, but the gateway could not reload it")
        })?;
    if let Some(hash) = original_hash {
        ensure!(
            asset.hash == hash,
            "Published seed does not match the source torrent"
        );
        if let Err(error) = state.seeds.register(hash, &signature).await {
            tracing::warn!(%signature, %error, "Failed to remember IQ seed locally");
            job.write().await.view.warning = Some("The share link works. The gateway could not save this seed for automatic discovery.".into());
        }
    }
    Ok(Some(signature))
}

async fn job(AppState(state): AppState<Shared>, Path(id): Path<String>) -> Api<Json<Job>> {
    let job = state.publisher.job(&id).await?;
    let view = job.read().await.view.clone();
    Ok(Json(view))
}

async fn decide(
    AppState(state): AppState<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(decision): Json<Decision>,
) -> Api<StatusCode> {
    state
        .publisher
        .authorize(state.store.iq().writable(), &headers)?;
    let entry = state.publisher.job(&id).await?;
    let mut job = entry.write().await;
    let quote = job
        .view
        .quote
        .as_ref()
        .filter(|_| job.view.phase == Phase::Review)
        .ok_or_else(|| {
            ApiError(
                StatusCode::CONFLICT,
                "This upload is no longer awaiting review".into(),
            )
        })?;
    if matches!(decision, Decision::Publish) && !quote.sufficient_balance {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "The gateway wallet has insufficient SOL for this upload".into(),
        ));
    }
    job.decision
        .take()
        .ok_or_else(|| {
            ApiError(
                StatusCode::CONFLICT,
                "This upload has already been reviewed".into(),
            )
        })?
        .send(decision)
        .map_err(|_| ApiError(StatusCode::CONFLICT, "This estimate has expired".into()))?;
    Ok(StatusCode::ACCEPTED)
}
