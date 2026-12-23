# Shared runtime for every PHP target, so PHP, Swoole and extension versions are identical.
FROM phpswoole/swoole:6.3.2-php8.5

# Override when deb.debian.org is unreachable, e.g. http://ftp.tw.debian.org/debian
ARG DEBIAN_MIRROR=""

RUN set -eux; \
    if [ -n "$DEBIAN_MIRROR" ]; then \
        find /etc/apt -name '*.sources' -o -name 'sources.list' | xargs -r sed -i "s#http://deb.debian.org/debian\$#$DEBIAN_MIRROR#; s#http://deb.debian.org/debian #$DEBIAN_MIRROR #"; \
    fi; \
    apt-get update || [ -n "$DEBIAN_MIRROR" ]; \
    apt-get install -y --no-install-recommends libicu-dev libgmp-dev; \
    docker-php-ext-install -j"$(nproc)" pcntl intl gmp; \
    rm -rf /var/lib/apt/lists/*

COPY docker/php.ini /usr/local/etc/php/conf.d/zz-benchmark.ini

ENTRYPOINT []
WORKDIR /app
