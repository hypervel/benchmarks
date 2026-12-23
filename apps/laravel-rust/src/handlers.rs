use std::env;
use std::sync::LazyLock;

use laravel::db::{self, Builder, col};
use laravel::http::client;
use laravel::pagination::Paginator;
use laravel::prelude::*;
use serde::Serialize;

use crate::models::Chirp;

const PER_PAGE: u64 = 50;

static SLOW_SERVICE_URL: LazyLock<String> =
    LazyLock::new(|| env::var("SLOW_SERVICE_URL").unwrap_or_else(|_| "http://slow-service:9100/".into()));

#[derive(Serialize)]
pub struct Message {
    message: &'static str,
}

#[derive(db::FromRow, Serialize)]
pub struct ChirpRow {
    id: i64,
    text: String,
    author_id: i64,
    username: String,
}

pub async fn json() -> Json<Message> {
    Json(Message { message: "Hello, World!" })
}

pub async fn slow() -> laravel::Result<Json<serde_json::Value>> {
    let body = client::get(SLOW_SERVICE_URL.as_str()).await?.json()?;

    Ok(Json(body))
}

pub async fn orm_index() -> laravel::Result<Json<Paginator<Chirp>>> {
    let chirps = Chirp::query()
        .with(Chirp::author)
        .order_by(Chirp::id.desc())
        .paginate(PER_PAGE)
        .await?;

    Ok(Json(chirps))
}

pub async fn orm_show(mut chirp: Chirp) -> laravel::Result<Json<Chirp>> {
    chirp.load(Chirp::author).await?;

    Ok(Json(chirp))
}

pub async fn query_index() -> laravel::Result<Json<Vec<ChirpRow>>> {
    let rows = chirps().order_by(col("chirps.id").desc()).limit(PER_PAGE).get().await?;

    Ok(Json(rows))
}

pub async fn query_show(Params(chirp): Params<i64>) -> laravel::Result<Json<ChirpRow>> {
    let row = chirps().filter(col("chirps.id").eq(chirp)).first_or_fail().await?;

    Ok(Json(row))
}

fn chirps() -> Builder {
    db::table("chirps")
        .join("authors", col("authors.id").eq(col("chirps.author_id")))
        .select(("chirps.id", "chirps.text", "chirps.author_id", "authors.username"))
}
