ARG PHP_BASE=benchmark-php-swoole
FROM ${PHP_BASE}

COPY apps/symfony-swoole/composer.json apps/symfony-swoole/composer.lock ./
RUN --mount=type=cache,target=/root/.composer/cache \
    composer install --no-dev --no-scripts --no-autoloader --no-interaction --prefer-dist
COPY apps/symfony-swoole/ ./
RUN composer dump-autoload --no-dev --optimize
# Git does not keep empty directories, and both are needed at startup.
RUN mkdir -p public var

COPY docker/entrypoint.sh /entrypoint.sh
# A worker is blocked while a request waits, so one per CPU would leave the CPU idle.
ENV WORKERS_PER_CPU=4
ENV APP_ENV=prod APP_DEBUG=0
ENTRYPOINT ["/entrypoint.sh"]
CMD ["sh", "-c", "php bin/console cache:warmup && exec php bin/console swoole:server:run"]
