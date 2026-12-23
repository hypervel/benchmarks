//! Simulates a slow upstream: every request to `/` answers after a fixed delay.

use std::env;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use tokio::net::TcpSocket;
use tokio::signal::unix::{SignalKind, signal};

const DEFAULT_DELAY_MS: u64 = 5_000;
const PORT: u16 = 9100;
/// The kernel caps this at net.core.somaxconn.
const LISTEN_BACKLOG: u32 = 65_535;

#[derive(Serialize)]
struct Reply {
    status: &'static str,
    delay_ms: u64,
}

async fn slow(State(delay_ms): State<u64>) -> Json<Reply> {
    tokio::time::sleep(Duration::from_millis(delay_ms)).await;

    Json(Reply { status: "ok", delay_ms })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let delay_ms = match env::var("SLOW_DELAY_MS") {
        Ok(value) => value.parse()?,
        Err(_) => DEFAULT_DELAY_MS,
    };

    let socket = TcpSocket::new_v4()?;
    socket.set_reuseaddr(true)?;
    socket.bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, PORT)))?;
    let listener = socket.listen(LISTEN_BACKLOG)?;

    let app = Router::new()
        .route("/", get(slow))
        .route("/health", get(async || "ok"))
        .with_state(delay_ms);

    let mut terminate = signal(SignalKind::terminate())?;
    tokio::select! {
        result = axum::serve(listener, app) => result?,
        _ = terminate.recv() => {}
    }

    Ok(())
}
