FROM golang:1.27.4-trixie AS build
WORKDIR /src
COPY apps/laravel-go/go.mod apps/laravel-go/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/laravel-go/*.go ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /app .

FROM debian:trixie-20261218-slim
WORKDIR /srv
COPY docker/entrypoint.sh /entrypoint.sh
# A worker serves other requests while one waits, so one per CPU can use all of it.
ENV WORKERS_PER_CPU=1
COPY --from=build /app /usr/local/bin/app
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
ENV APP_ENV=production APP_DEBUG=false LOG_LEVEL=warn SERVER_HOST=0.0.0.0 SERVER_PORT=8000
ENTRYPOINT ["/entrypoint.sh"]
CMD ["app"]
