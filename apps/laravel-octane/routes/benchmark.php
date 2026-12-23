<?php

use App\Http\Controllers\BenchmarkController;
use Illuminate\Support\Facades\Route;

Route::get('/json', [BenchmarkController::class, 'json']);
Route::get('/slow', [BenchmarkController::class, 'slow']);

Route::get('/api/v1/chirps', [BenchmarkController::class, 'ormIndex']);
Route::get('/api/v1/chirps/{chirp}', [BenchmarkController::class, 'ormShow']);

Route::get('/api/v1/query/chirps', [BenchmarkController::class, 'queryIndex']);
Route::get('/api/v1/query/chirps/{chirp}', [BenchmarkController::class, 'queryShow']);
