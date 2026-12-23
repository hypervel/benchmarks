<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Support\Facades\Route;

return Application::configure(basePath: dirname(__DIR__))
    // Registering the routes through "using" keeps them out of the "web" and "api" middleware groups.
    ->withRouting(using: fn () => Route::group([], base_path('routes/benchmark.php')))
    ->withMiddleware(function (Middleware $middleware): void {
        // use([]) falls back to Laravel's default stack, so remove each default instead.
        $middleware->remove($middleware->getGlobalMiddleware());
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(fn () => true);
    })->create();
