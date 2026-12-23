<?php

// Prints the global and per-route middleware as JSON. Used by "./bench verify".

declare(strict_types=1);

use Illuminate\Contracts\Http\Kernel;
use Illuminate\Support\Facades\Route;

require __DIR__ . '/vendor/autoload.php';

$app = require __DIR__ . '/bootstrap/app.php';
$kernel = $app->make(Kernel::class);
$kernel->bootstrap();

$routes = [];
foreach (Route::getRoutes()->getRoutes() as $route) {
    $routes[$route->uri()] = $route->gatherMiddleware();
}

echo json_encode(['global' => $kernel->getGlobalMiddleware(), 'routes' => $routes], JSON_THROW_ON_ERROR), PHP_EOL;
