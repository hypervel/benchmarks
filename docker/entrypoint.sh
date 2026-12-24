#!/bin/sh
# Gives each container a throwaway key and its workers. The Dockerfile of each app sets WORKERS_PER_CPU.
set -eu

GO_MEMORY_PERCENT=80

random_key() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }

export APP_KEY="${APP_KEY:-base64:$(random_key)}"
export APP_SECRET="${APP_SECRET:-$(random_key)}"
export SERVER_WORKERS="${SERVER_WORKERS:-$(( ${APP_CPUS:-1} * WORKERS_PER_CPU ))}"
export SERVER_REACTORS="${SERVER_REACTORS:-${APP_CPUS:-1}}"
# The worker threads of Laravel Go and Laravel Rust.
export GOMAXPROCS="$SERVER_WORKERS" TOKIO_WORKER_THREADS="$SERVER_WORKERS"

# Go does not see the memory limit of the container, so its heap can grow past it before a collection starts. The rest
# is for memory that Go does not manage, mostly the buffers of open sockets.
memory_limit=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo max)
if [ "$memory_limit" != max ]; then
  export GOMEMLIMIT="${GOMEMLIMIT:-$(( memory_limit / 100 * GO_MEMORY_PERCENT ))}"
fi

exec "$@"
