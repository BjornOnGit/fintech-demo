FROM php:8.5-cli

# bcmath: fund pricing maths. pdo_pgsql: Postgres. redis: phpredis. pcntl: queue worker signals.
COPY --from=ghcr.io/mlocati/php-extension-installer:latest /usr/bin/install-php-extensions /usr/local/bin/
RUN install-php-extensions bcmath pdo_pgsql redis pcntl \
    && apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && rm -rf /var/lib/apt/lists/*

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /var/www/html

# Dependencies first, so this layer is reused until composer.json or composer.lock change.
COPY composer.json composer.lock ./
RUN composer install --no-dev --no-scripts --no-autoloader --no-interaction --prefer-dist

COPY . .
RUN composer dump-autoload --optimize --no-dev --no-scripts \
    && mkdir -p storage/app/public storage/framework/cache/data storage/framework/sessions \
        storage/framework/views storage/logs bootstrap/cache \
    && chown -R www-data:www-data storage bootstrap/cache

# The built-in server can handle several requests at once with workers.
ENV PHP_CLI_SERVER_WORKERS=4

USER www-data
EXPOSE 8000

# The same command `php artisan serve` runs, without its habit of dropping environment variables:
# the router file runs from the public directory and logs every request to stderr (docker logs).
CMD ["sh", "-c", "cd public && exec php -S 0.0.0.0:8000 ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php"]