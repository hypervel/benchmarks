FROM rust:1.99.1-slim-trixie AS build
WORKDIR /src
COPY services/slow-service/Cargo.toml services/slow-service/Cargo.lock ./
COPY services/slow-service/src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target \
    cargo build --release --locked && cp target/release/slow-service /app

FROM debian:trixie-20261218-slim
COPY --from=build /app /usr/local/bin/slow-service
CMD ["slow-service"]
