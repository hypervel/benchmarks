<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Models\Chirp;
use Hypervel\Contracts\Pagination\LengthAwarePaginator;
use Hypervel\Database\Query\Builder;
use Hypervel\Http\JsonResponse;
use Hypervel\Support\Facades\DB;

class BenchmarkController
{
    private const int PER_PAGE = 50;

    public function json(): JsonResponse
    {
        return new JsonResponse(['message' => 'Hello, World!']);
    }

    public function ormIndex(): LengthAwarePaginator
    {
        return Chirp::with('author')->orderByDesc('id')->paginate(self::PER_PAGE);
    }

    /**
     * Implicit route binding needs the SubstituteBindings middleware, which these routes do not run.
     */
    public function ormShow(string $chirp): Chirp
    {
        return Chirp::with('author')->findOrFail((int) $chirp);
    }

    public function queryIndex(): JsonResponse
    {
        return new JsonResponse(
            $this->chirps()->orderByDesc('chirps.id')->limit(self::PER_PAGE)->get()
        );
    }

    public function queryShow(string $chirp): JsonResponse
    {
        $row = $this->chirps()->where('chirps.id', (int) $chirp)->first();

        abort_if($row === null, 404);

        return new JsonResponse($row);
    }

    public function slow(): JsonResponse
    {
        $body = file_get_contents(config('services.slow.url'));

        return new JsonResponse(json_decode($body, true, flags: JSON_THROW_ON_ERROR));
    }

    private function chirps(): Builder
    {
        return DB::table('chirps')
            ->join('authors', 'authors.id', '=', 'chirps.author_id')
            ->select(['chirps.id', 'chirps.text', 'chirps.author_id', 'authors.username']);
    }
}
