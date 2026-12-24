FROM rust:1.99.1-slim-trixie AS build
WORKDIR /src
COPY apps/laravel-rust/Cargo.toml apps/laravel-rust/Cargo.lock apps/laravel-rust/rust-toolchain.toml ./
COPY apps/laravel-rust/src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target \
    cargo build --release --locked && cp target/release/benchmark-laravel-rust /app

FROM debian:trixie-20261218-slim
WORKDIR /srv
COPY docker/entrypoint.sh /entrypoint.sh
# A worker serves other requests while one waits, so one per CPU can use all of it.
ENV WORKERS_PER_CPU=1
COPY --from=build /app /usr/local/bin/app
# The HTTP client refuses to start without CA certificates, even for plain HTTP.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
RUN mkdir -p storage public
ENV APP_ENV=production APP_DEBUG=false LOG_LEVEL=warn SERVER_HOST=0.0.0.0 SERVER_PORT=8000
ENTRYPOINT ["/entrypoint.sh"]
CMD ["app", "serve"]
