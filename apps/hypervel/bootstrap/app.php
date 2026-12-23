<?php

declare(strict_types=1);

use Hypervel\Foundation\Application;
use Hypervel\Foundation\Configuration\Exceptions;
use Hypervel\Foundation\Configuration\Middleware;
use Hypervel\Support\Facades\Route;

return Application::configure(basePath: dirname(__DIR__))
    // Registering the routes through "using" keeps them out of the "web" and "api" middleware groups.
    ->withRouting(using: fn () => Route::group([], base_path('routes/benchmark.php')))
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->use([]);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(fn () => true);
    })->create();
