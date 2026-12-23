<?php

declare(strict_types=1);

namespace App\Controller;

use App\Entity\Chirp;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Doctrine\DBAL\Query\QueryBuilder as DbalQueryBuilder;
use Doctrine\ORM\Mapping\ClassMetadata;
use Doctrine\ORM\Query;
use Doctrine\ORM\QueryBuilder;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

final class BenchmarkController extends AbstractController
{
    private const int PER_PAGE = 50;

    /**
     * The registry is what clears the entity manager between requests, and Symfony only resets services that exist.
     * Injecting the entity manager directly would keep entities in memory and skip queries.
     */
    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly Connection $connection,
        private readonly string $slowServiceUrl,
    ) {
    }

    #[Route('/json', methods: ['GET'])]
    public function message(): JsonResponse
    {
        return new JsonResponse(['message' => 'Hello, World!']);
    }

    #[Route('/slow', methods: ['GET'])]
    public function slow(): JsonResponse
    {
        $body = file_get_contents($this->slowServiceUrl);

        return new JsonResponse(json_decode($body, true, flags: JSON_THROW_ON_ERROR));
    }

    #[Route('/api/v1/chirps', methods: ['GET'])]
    public function ormIndex(Request $request): JsonResponse
    {
        $page = max(1, $request->query->getInt('page', 1));
        $total = $this->doctrine->getRepository(Chirp::class)->count();
        $chirps = $this->withAuthor(
            $this->chirps()
                ->orderBy('chirp.id', 'DESC')
                ->setFirstResult(($page - 1) * self::PER_PAGE)
                ->setMaxResults(self::PER_PAGE)
        )->getResult();
        $lastPage = max(1, (int) ceil($total / self::PER_PAGE));
        $url = $request->getSchemeAndHttpHost() . $request->getPathInfo();

        return $this->json([
            'current_page' => $page,
            'data' => $chirps,
            'per_page' => self::PER_PAGE,
            'total' => $total,
            'last_page' => $lastPage,
            'next_page_url' => $page < $lastPage ? $url . '?page=' . ($page + 1) : null,
            'prev_page_url' => $page > 1 ? $url . '?page=' . ($page - 1) : null,
        ]);
    }

    #[Route('/api/v1/chirps/{chirp}', methods: ['GET'])]
    public function ormShow(int $chirp): JsonResponse
    {
        $entity = $this->withAuthor(
            $this->chirps()->where('chirp.id = :id')->setParameter('id', $chirp)
        )->getOneOrNullResult();

        return $this->json($entity ?? throw $this->createNotFoundException());
    }

    #[Route('/api/v1/query/chirps', methods: ['GET'])]
    public function queryIndex(): JsonResponse
    {
        $rows = $this->chirpRows()
            ->orderBy('chirps.id', 'DESC')
            ->setMaxResults(self::PER_PAGE)
            ->fetchAllAssociative();

        return new JsonResponse($rows);
    }

    #[Route('/api/v1/query/chirps/{chirp}', methods: ['GET'])]
    public function queryShow(int $chirp): JsonResponse
    {
        $row = $this->chirpRows()
            ->where('chirps.id = :id')
            ->setParameter('id', $chirp, ParameterType::INTEGER)
            ->setMaxResults(1)
            ->fetchAssociative();

        return new JsonResponse($row ?: throw $this->createNotFoundException());
    }

    private function chirps(): QueryBuilder
    {
        return $this->doctrine->getManager()->createQueryBuilder()
            ->select('chirp')
            ->from(Chirp::class, 'chirp');
    }

    /**
     * Loads the authors with one extra "IN (...)" query, as with('author') does in the Laravel family.
     */
    private function withAuthor(QueryBuilder $builder): Query
    {
        return $builder->getQuery()->setFetchMode(Chirp::class, 'author', ClassMetadata::FETCH_EAGER);
    }

    private function chirpRows(): DbalQueryBuilder
    {
        return $this->connection->createQueryBuilder()
            ->select('chirps.id', 'chirps.text', 'chirps.author_id', 'authors.username')
            ->from('chirps')
            ->innerJoin('chirps', 'authors', 'authors', 'authors.id = chirps.author_id');
    }
}
