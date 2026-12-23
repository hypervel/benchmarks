/** Checks that a running target answers every benchmark route with the reference data. */

const base = Bun.argv[2];
const skipSlow = Bun.argv[3] === "--skip-slow";
const PER_PAGE = 50;
const CHIRPS = 200;
const AUTHORS = 10;
const SLOW_DELAY_MS = Number(Bun.env.SLOW_DELAY_MS);
const SLOW_CLIENT_TIMEOUT_MS = SLOW_DELAY_MS + 10_000;

/** Set only by default global middleware, so their absence shows that the stack is empty. */
const MIDDLEWARE_HEADERS = [
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "access-control-allow-origin",
  "set-cookie",
];

const row = (id: number) => {
  const authorId = ((id - 1) % AUTHORS) + 1;
  return { id, text: `Chirp ${id}`, author_id: authorId, username: `author${authorId}` };
};
const page = (number: number) =>
  Array.from({ length: PER_PAGE }, (_, i) => row(CHIRPS - (number - 1) * PER_PAGE - i));

/** Reduces an ORM record to the shared fields; frameworks format timestamps and envelopes differently. */
const flatten = (chirp: any) => ({
  id: chirp.id,
  text: chirp.text,
  author_id: chirp.author_id,
  username: chirp.author.username,
});

let failures = 0;

function expect(name: string, actual: unknown, expected: unknown): void {
  if (Bun.deepEquals(actual, expected)) {
    console.log(`ok   ${name}`);
    return;
  }
  failures++;
  console.error(`FAIL ${name}\n     expected ${JSON.stringify(expected)}\n     actual   ${JSON.stringify(actual)}`);
}

async function get(path: string) {
  const response = await fetch(base + path, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(SLOW_CLIENT_TIMEOUT_MS),
  });
  const text = await response.text();
  expect(`${path} answers 200`, response.status, 200);
  expect(`${path} has no middleware headers`, MIDDLEWARE_HEADERS.filter((name) => response.headers.has(name)), []);

  return { text, body: response.ok ? JSON.parse(text) : null };
}

expect("/json bytes", (await get("/json")).text, '{"message":"Hello, World!"}');
expect("query list bytes", (await get("/api/v1/query/chirps")).text, JSON.stringify(page(1)));
expect("query detail bytes", (await get("/api/v1/query/chirps/7")).text, JSON.stringify(row(7)));

for (const number of [1, 2]) {
  const { body } = await get(`/api/v1/chirps?page=${number}`);
  expect(`orm page ${number} rows`, body?.data.map(flatten), page(number));
  expect(`orm page ${number} total`, body?.total, CHIRPS);
}
const detail = await get("/api/v1/chirps/7");
expect("orm detail", detail.body && flatten(detail.body), row(7));
expect("missing chirp answers 404", (await fetch(`${base}/api/v1/chirps/99999`)).status, 404);

if (!skipSlow) {
  const startedAt = performance.now();
  expect("/slow body", (await get("/slow")).body, { status: "ok", delay_ms: SLOW_DELAY_MS });
  expect("/slow waits for the upstream", performance.now() - startedAt >= SLOW_DELAY_MS, true);
}

process.exit(failures > 0 ? 1 : 0);
