/**
 * Samples CPU and memory of the benchmark containers on this Docker host.
 *
 * POST /start  begins a new sampling session
 * POST /stop   ends it and returns the raw samples
 * GET  /health liveness
 */

const PORT = 9200;
const SAMPLE_INTERVAL_MS = 1_000;
const DOCKER_SOCKET = "/var/run/docker.sock";
const ROLE_LABEL = "benchmark.role";

interface Container {
  id: string;
  role: string;
  cpuLimit: number;
}

interface Sample {
  role: string;
  at_ms: number;
  /** CPUs the container may use. */
  cpu_limit: number;
  cpu_total_ns: number;
  throttled_periods: number;
  total_periods: number;
  memory_bytes: number;
}

interface Session {
  timer: Timer;
  containers: Container[];
  samples: Sample[];
}

let session: Session | null = null;
/** By container ID. A limit does not change while its container runs. */
const cpuLimits = new Map<string, number>();

async function docker<T>(path: string): Promise<T> {
  const response = await fetch(`http://docker${path}`, { unix: DOCKER_SOCKET });
  if (!response.ok) {
    throw new Error(`Docker API ${path} answered ${response.status}`);
  }

  return (await response.json()) as T;
}

async function listContainers(): Promise<Container[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: [ROLE_LABEL], status: ["running"] }));
  const containers = await docker<{ Id: string; Labels: Record<string, string> }[]>(
    `/containers/json?filters=${filters}`,
  );

  return Promise.all(
    containers.map(async ({ Id, Labels }) => ({ id: Id, role: Labels[ROLE_LABEL], cpuLimit: await cpuLimitOf(Id) })),
  );
}

async function cpuLimitOf(id: string): Promise<number> {
  const known = cpuLimits.get(id);
  if (known !== undefined) {
    return known;
  }
  const { HostConfig } = await docker<{ HostConfig: { NanoCpus: number } }>(`/containers/${id}/json`);
  const limit = HostConfig.NanoCpus / 1e9;
  cpuLimits.set(id, limit);

  return limit;
}

async function sampleContainer({ id, role, cpuLimit }: Container): Promise<Sample | null> {
  const stats = await docker<any>(`/containers/${id}/stats?stream=false&one-shot=true`);
  const memory = stats.memory_stats;
  if (memory?.usage === undefined) {
    return null; // The container stopped between listing and sampling.
  }

  return {
    role,
    at_ms: Date.parse(stats.read),
    cpu_limit: cpuLimit,
    cpu_total_ns: stats.cpu_stats.cpu_usage.total_usage,
    throttled_periods: stats.cpu_stats.throttling_data?.throttled_periods ?? 0,
    total_periods: stats.cpu_stats.throttling_data?.periods ?? 0,
    // Page cache that the kernel can reclaim is not the application's memory (same rule as "docker stats").
    memory_bytes: memory.usage - (memory.stats?.inactive_file ?? memory.stats?.total_inactive_file ?? 0),
  };
}

async function sample(current: Session): Promise<void> {
  const results = await Promise.allSettled(current.containers.map(sampleContainer));
  for (const result of results) {
    if (result.status === "fulfilled" && result.value) {
      current.samples.push(result.value);
    }
  }
}

async function start(): Promise<Response> {
  clearInterval(session?.timer);
  const current: Session = {
    timer: setInterval(async () => {
      try {
        // k6 starts after the session does, so look for new containers on every tick.
        current.containers = await listContainers();
        await sample(current);
      } catch (error) {
        // CPU counters are cumulative, so one missed sample does not distort the averages.
        console.error("sample skipped:", error);
      }
    }, SAMPLE_INTERVAL_MS),
    containers: await listContainers(),
    samples: [],
  };
  session = current;
  await sample(current);

  return Response.json({ containers: current.containers.map(({ role }) => role) });
}

async function stop(): Promise<Response> {
  if (session === null) {
    return Response.json({ error: "no session is running" }, { status: 409 });
  }

  const finished = session;
  session = null;
  clearInterval(finished.timer);
  await sample(finished);

  return Response.json({ samples: finished.samples });
}

Bun.serve({
  port: PORT,
  routes: {
    "/health": () => new Response("ok"),
    "/start": { POST: start },
    "/stop": { POST: stop },
  },
});

process.on("SIGTERM", () => process.exit(0));
console.log(`stats-agent listening on :${PORT}`);
