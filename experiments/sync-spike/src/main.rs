//! Measures how fast matrix-rust-sdk (SyncService + RoomListService, SQLite stores) brings a seeded account up to date.
//!
//! Subcommands:
//! - `login`: password login with a fixed device ID, writes the session as JSON.
//! - `run`: restores a session, starts sync and reports, as one JSON line, when each milestone of the manifest was
//!   reached: first live response, joined room count, target rooms' latest events, the decrypted sentinel.
//! - `send`: a second device that sends messages (encrypted where the room is) and prints their event IDs.

use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use matrix_sdk::{
    Client, SessionMeta, SessionTokens,
    authentication::matrix::MatrixSession,
    config::SyncSettings,
    ruma::{OwnedDeviceId, OwnedEventId, OwnedRoomId, OwnedUserId, events::room::message::RoomMessageEventContent},
};
use matrix_sdk_ui::{room_list_service::State as RoomListState, sync_service::SyncService};
use serde::{Deserialize, Serialize};

#[derive(Parser)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Login {
        #[arg(long)]
        hs: String,
        #[arg(long)]
        user: String,
        #[arg(long)]
        password: String,
        #[arg(long)]
        device_id: String,
        #[arg(long)]
        out: PathBuf,
    },
    Run {
        #[arg(long)]
        hs: String,
        #[arg(long)]
        session: PathBuf,
        #[arg(long)]
        store: PathBuf,
        #[arg(long)]
        manifest: PathBuf,
        #[arg(long, default_value = "run")]
        label: String,
        #[arg(long, default_value_t = 120)]
        timeout_s: u64,
        /// Keep syncing this long after every milestone was reached, so stores settle before the clean stop.
        #[arg(long, default_value_t = 3000)]
        settle_ms: u64,
    },
    Send {
        #[arg(long)]
        hs: String,
        #[arg(long)]
        session: PathBuf,
        #[arg(long)]
        store: PathBuf,
        /// JSON file: list of room IDs.
        #[arg(long)]
        rooms: PathBuf,
        #[arg(long, default_value_t = 1)]
        count: usize,
        #[arg(long, default_value = "msg")]
        prefix: String,
        /// Start a new outbound room key in every room before sending.
        #[arg(long)]
        rotate: bool,
    },
}

#[derive(Serialize, Deserialize)]
struct SavedSession {
    user_id: OwnedUserId,
    device_id: OwnedDeviceId,
    access_token: String,
}

/// What the account must look like when a run counts as current. Written by the seeding script.
#[derive(Deserialize)]
struct Manifest {
    joined_rooms: usize,
    targets: Vec<Target>,
    sentinel: Sentinel,
}

#[derive(Deserialize)]
struct Target {
    room_id: OwnedRoomId,
    latest_event_id: OwnedEventId,
}

#[derive(Deserialize)]
struct Sentinel {
    room_id: OwnedRoomId,
    event_id: OwnedEventId,
    body: String,
}

#[derive(Serialize, Default)]
struct Milestones {
    store_ready_ms: Option<f64>,
    sync_started_ms: Option<f64>,
    first_live_response_ms: Option<f64>,
    rooms_20_ms: Option<f64>,
    all_rooms_ms: Option<f64>,
    targets_current_ms: Option<f64>,
    sentinel_decrypted_ms: Option<f64>,
    done_ms: Option<f64>,
}

fn ms(since: Instant) -> f64 {
    (since.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0
}

/// CPU seconds (user, system) and peak resident set size in KiB of this process.
fn resource_usage() -> (f64, f64, i64) {
    // SAFETY: getrusage only writes into the struct we pass.
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
    let secs = |t: libc::timeval| t.tv_sec as f64 + t.tv_usec as f64 / 1e6;
    (secs(usage.ru_utime), secs(usage.ru_stime), usage.ru_maxrss)
}

fn dir_size(path: &PathBuf) -> u64 {
    std::fs::read_dir(path)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| match e.metadata() {
                    Ok(m) if m.is_dir() => dir_size(&e.path()),
                    Ok(m) => m.len(),
                    Err(_) => 0,
                })
                .sum()
        })
        .unwrap_or(0)
}

async fn build_client(hs: &str, store: &PathBuf) -> Result<Client> {
    Ok(Client::builder()
        .homeserver_url(hs)
        .sqlite_store(store, None)
        .sliding_sync_version_builder(matrix_sdk::sliding_sync::VersionBuilder::Discover)
        .build()
        .await?)
}

async fn restore(client: &Client, session: &PathBuf) -> Result<()> {
    let saved: SavedSession = serde_json::from_slice(&std::fs::read(session)?)?;
    client
        .restore_session(MatrixSession {
            meta: SessionMeta {
                user_id: saved.user_id,
                device_id: saved.device_id,
            },
            tokens: SessionTokens {
                access_token: saved.access_token,
                refresh_token: None,
            },
        })
        .await?;
    Ok(())
}

async fn login(hs: String, user: String, password: String, device_id: String, out: PathBuf) -> Result<()> {
    let client = Client::builder().homeserver_url(&hs).build().await?;
    let response = client
        .matrix_auth()
        .login_username(&user, &password)
        .device_id(&device_id)
        .initial_device_display_name("sync spike")
        .send()
        .await?;
    let saved = SavedSession {
        user_id: response.user_id,
        device_id: response.device_id,
        access_token: response.access_token,
    };
    std::fs::write(&out, serde_json::to_vec_pretty(&saved)?)?;
    println!(
        "{}",
        serde_json::json!({ "device_id": saved.device_id, "user_id": saved.user_id })
    );
    Ok(())
}

/// Whether the room's event cache holds `event_id`, and if `body` is given, whether it was decrypted to that body.
async fn has_event(client: &Client, room_id: &OwnedRoomId, event_id: &OwnedEventId, body: Option<&str>) -> bool {
    if client.get_room(room_id).is_none() {
        return false;
    }
    let Some(event_cache) = client.event_cache() else {
        return false;
    };
    let Ok((cache, _handles)) = event_cache.room(room_id).await else {
        return false;
    };
    let Ok(Some(event)) = cache.find_event(event_id).await else {
        return false;
    };
    match body {
        None => true,
        Some(body) => {
            if event.encryption_info().is_none() {
                return false;
            }
            let content: Option<serde_json::Value> = event.raw().get_field("content").ok().flatten();
            content
                .and_then(|c| c.get("body").and_then(|b| b.as_str()).map(|b| b == body))
                .unwrap_or(false)
        }
    }
}

async fn run(
    hs: String,
    session: PathBuf,
    store: PathBuf,
    manifest: PathBuf,
    label: String,
    timeout_s: u64,
    settle_ms: u64,
) -> Result<()> {
    let t0 = Instant::now();
    let manifest: Manifest = serde_json::from_slice(&std::fs::read(&manifest)?)?;
    let store_existed = store.join("matrix-sdk-state.sqlite3").exists();

    let client = build_client(&hs, &store).await?;
    restore(&client, &session).await?;
    let mut m = Milestones {
        store_ready_ms: Some(ms(t0)),
        ..Default::default()
    };

    let sync_service = SyncService::builder(client.clone())
        .with_share_pos(true)
        .build()
        .await?;
    let room_list_state = sync_service.room_list_service().state();
    let mut pending_targets: HashSet<usize> = (0..manifest.targets.len()).collect();
    let deadline = t0 + Duration::from_secs(timeout_s);
    // Rooms whose event cache changed since the last look. Checking only those keeps the probe from reading the
    // store for every target every tick; a full check every 250 ms is the fallback.
    let mut cache_updates = client
        .event_cache()
        .context("event cache is off")?
        .subscribe_to_room_generic_updates();
    let mut last_full_check: Option<Instant> = None;
    let mut states_seen: Vec<String> = Vec::new();
    sync_service.start().await;
    m.sync_started_ms = Some(ms(t0));
    loop {
        let mut dirty: HashSet<OwnedRoomId> = HashSet::new();
        while let Ok(update) = cache_updates.try_recv() {
            dirty.insert(update.room_id);
        }
        let full = last_full_check.is_none_or(|t| t.elapsed() >= Duration::from_millis(250));
        if full {
            last_full_check = Some(Instant::now());
        }
        let state = room_list_state.get();
        let state_name = format!("{state:?}");
        if states_seen.last() != Some(&state_name) {
            states_seen.push(state_name);
        }
        if m.first_live_response_ms.is_none() && !matches!(state, RoomListState::Init) {
            m.first_live_response_ms = Some(ms(t0));
        }
        let joined = client.joined_rooms().len();
        if m.rooms_20_ms.is_none() && joined >= 20.min(manifest.joined_rooms) {
            m.rooms_20_ms = Some(ms(t0));
        }
        if m.all_rooms_ms.is_none() && joined >= manifest.joined_rooms {
            m.all_rooms_ms = Some(ms(t0));
        }
        if !pending_targets.is_empty() {
            let mut reached = Vec::new();
            for &i in &pending_targets {
                let t = &manifest.targets[i];
                if !full && !dirty.contains(&t.room_id) {
                    continue;
                }
                if has_event(&client, &t.room_id, &t.latest_event_id, None).await {
                    reached.push(i);
                }
            }
            for i in reached {
                pending_targets.remove(&i);
            }
            if pending_targets.is_empty() {
                m.targets_current_ms = Some(ms(t0));
            }
        }
        if m.sentinel_decrypted_ms.is_none() && (full || dirty.contains(&manifest.sentinel.room_id)) {
            let s = &manifest.sentinel;
            if has_event(&client, &s.room_id, &s.event_id, Some(&s.body)).await {
                m.sentinel_decrypted_ms = Some(ms(t0));
            }
        }
        let all = [
            m.first_live_response_ms,
            m.all_rooms_ms,
            m.targets_current_ms,
            m.sentinel_decrypted_ms,
        ];
        if all.iter().all(Option::is_some) {
            m.done_ms = all.iter().flatten().cloned().reduce(f64::max);
            break;
        }
        if Instant::now() > deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (user_cpu_at_done, sys_cpu_at_done, _) = resource_usage();

    tokio::time::sleep(Duration::from_millis(settle_ms)).await;
    sync_service.stop().await;
    let stopped_ms = ms(t0);
    let (user_cpu, sys_cpu, max_rss_kib) = resource_usage();

    let missing_targets: Vec<String> = pending_targets
        .iter()
        .map(|&i| manifest.targets[i].room_id.to_string())
        .collect();
    let result = serde_json::json!({
        "arm": "rust",
        "label": label,
        "store_existed": store_existed,
        "milestones": m,
        "joined_rooms": client.joined_rooms().len(),
        "missing_targets": missing_targets,
        "room_list_states": states_seen,
        "cpu_s_at_done": ((user_cpu_at_done + sys_cpu_at_done) * 1000.0).round() / 1000.0,
        "cpu_user_s": (user_cpu * 1000.0).round() / 1000.0,
        "cpu_sys_s": (sys_cpu * 1000.0).round() / 1000.0,
        "max_rss_mib": (max_rss_kib as f64 / 1024.0 * 10.0).round() / 10.0,
        "stopped_ms": stopped_ms,
        "store_bytes": dir_size(&store),
    });
    println!("{result}");
    if m.done_ms.is_none() {
        bail!("not current after {timeout_s} s");
    }
    Ok(())
}

async fn send(
    hs: String,
    session: PathBuf,
    store: PathBuf,
    rooms: PathBuf,
    count: usize,
    prefix: String,
    rotate: bool,
) -> Result<()> {
    let room_ids: Vec<OwnedRoomId> = serde_json::from_slice(&std::fs::read(&rooms)?)?;
    let client = build_client(&hs, &store).await?;
    restore(&client, &session).await?;
    // A regular sync so the device knows its rooms, their members and their encryption state.
    client
        .sync_once(SyncSettings::default().timeout(Duration::from_secs(0)))
        .await?;
    let mut sent: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for room_id in &room_ids {
        let room = client
            .get_room(room_id)
            .with_context(|| format!("not in room {room_id}"))?;
        if rotate {
            room.discard_room_key().await?;
        }
        let mut ids = Vec::new();
        for i in 0..count {
            let body = format!("{prefix} {i}");
            let response = room.send(RoomMessageEventContent::text_plain(body)).await?;
            ids.push(response.response.event_id.to_string());
        }
        sent.insert(room_id.to_string(), ids);
    }
    // Let the device upload anything still pending (keys, to-device) before it goes away.
    client
        .sync_once(SyncSettings::default().timeout(Duration::from_secs(0)))
        .await?;
    println!("{}", serde_json::to_string(&sent)?);
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_env("SPIKE_LOG"))
        .with_writer(std::io::stderr)
        .init();
    match Cli::parse().command {
        Command::Login {
            hs,
            user,
            password,
            device_id,
            out,
        } => login(hs, user, password, device_id, out).await,
        Command::Run {
            hs,
            session,
            store,
            manifest,
            label,
            timeout_s,
            settle_ms,
        } => run(hs, session, store, manifest, label, timeout_s, settle_ms).await,
        Command::Send {
            hs,
            session,
            store,
            rooms,
            count,
            prefix,
            rotate,
        } => send(hs, session, store, rooms, count, prefix, rotate).await,
    }
}
