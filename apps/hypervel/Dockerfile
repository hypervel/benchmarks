ARG PHP_BASE=benchmark-php-swoole
FROM ${PHP_BASE}

COPY apps/hypervel/composer.json apps/hypervel/composer.lock ./
RUN --mount=type=cache,target=/root/.composer/cache \
    composer install --no-dev --no-scripts --no-autoloader --no-interaction --prefer-dist
COPY apps/hypervel/ ./
RUN composer dump-autoload --no-dev --optimize

COPY docker/entrypoint.sh /entrypoint.sh
# A worker serves other requests while one waits, so one per CPU can use all of it.
ENV WORKERS_PER_CPU=1
ENV APP_ENV=production APP_DEBUG=false LOG_CHANNEL=stderr LOG_LEVEL=warning CACHE_STORE=array QUEUE_CONNECTION=sync DB_CONNECTION=mysql \
    HTTP_SERVER_PORT=8000 SERVER_MAX_REQUESTS=0
ENTRYPOINT ["/entrypoint.sh"]
CMD ["sh", "-c", "php artisan config:cache && php artisan route:cache && exec php artisan serve"]
