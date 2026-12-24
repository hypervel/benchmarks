ARG PHP_BASE=benchmark-php-swoole
FROM ${PHP_BASE}

COPY apps/laravel-octane/composer.json apps/laravel-octane/composer.lock ./
RUN --mount=type=cache,target=/root/.composer/cache \
    composer install --no-dev --no-scripts --no-autoloader --no-interaction --prefer-dist
COPY apps/laravel-octane/ ./
RUN composer dump-autoload --no-dev --optimize

COPY docker/entrypoint.sh /entrypoint.sh
# A worker is blocked while a request waits, so one per CPU would leave the CPU idle.
ENV WORKERS_PER_CPU=4
ENV APP_ENV=production APP_DEBUG=false LOG_CHANNEL=stderr LOG_LEVEL=warning CACHE_STORE=array QUEUE_CONNECTION=sync DB_CONNECTION=mysql
ENTRYPOINT ["/entrypoint.sh"]
CMD ["sh", "-c", "php artisan config:cache && php artisan route:cache && exec php artisan octane:start --server=swoole --host=0.0.0.0 --port=8000 --workers=$SERVER_WORKERS --task-workers=0"]
