#!/bin/sh
# Gives each container a throwaway key and the same number of workers per CPU.
set -eu

WORKERS_PER_CPU=2

random_key() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }

export APP_KEY="${APP_KEY:-base64:$(random_key)}"
export APP_SECRET="${APP_SECRET:-$(random_key)}"
export SERVER_WORKERS="${SERVER_WORKERS:-$(( ${APP_CPUS:-1} * WORKERS_PER_CPU ))}"
export SERVER_REACTORS="${SERVER_REACTORS:-${APP_CPUS:-1}}"
# The worker threads of Laravel Go and Laravel Rust.
export GOMAXPROCS="$SERVER_WORKERS" TOKIO_WORKER_THREADS="$SERVER_WORKERS"

exec "$@"
