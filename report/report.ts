/** Turns one result directory into report.md, results.csv and results.json. */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Above this share of its CPU limit, a helper service is assumed to hold the target back. */
const SATURATED_SHARE = 0.85;
/** Below this share of its CPU limit under full load, the target was waiting for something else. */
const BUSY_SHARE = 0.9;
/** Largest accepted QPS difference between the first and last third of a run. */
const MAX_DRIFT = 0.1;
const MIB = 1024 * 1024;
const HELPERS = ["mysql", "k6", "slow-service"] as const;

interface Sample {
  role: string;
  at_ms: number;
  cpu_limit: number;
  cpu_total_ns: number;
  throttled_periods: number;
  total_periods: number;
  memory_bytes: number;
}

interface Load {
  scenario: string;
  profile: string;
  vus: number;
  seconds: number;
  requests: number;
  failed: number;
  dropped: number;
  qps: number;
  /** Not set by slow-io. */
  segment_requests?: number[];
  /** Set by slow-io only. */
  qps_limit?: number;
  /** Set by steady only: the requests per second that k6 sent. */
  rate?: number;
  /** Whether the target kept up with the load. Not set by max, which has no fixed load. */
  kept_up?: boolean;
  /** The time that the results describe. Missing in results of older versions. */
  window_ms?: [number, number];
  latency_ms: { avg: number; p50: number; p95: number; p99: number; max: number };
}

interface Usage {
  cpu_limit: number;
  cpu_avg: number;
  cpu_peak: number;
  throttled_share: number;
  memory_avg_mib: number;
  memory_peak_mib: number;
}

const directory = Bun.argv[2];
const readJson = <T>(...path: string[]): T => JSON.parse(readFileSync(join(directory, ...path), "utf8")) as T;
const subdirectories = (...path: string[]) =>
  readdirSync(join(directory, ...path), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
const readSamples = (path: string[], prefix: string): Sample[] =>
  readdirSync(join(directory, ...path))
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .flatMap((name) => readJson<{ samples: Sample[] }>(...path, name).samples);

const readText = (...path: string[]): string | null => {
  const file = join(directory, ...path);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
};

const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** CPU is in cores: 1.0 means one fully used core. */
function usageOf(samples: Sample[], role: string): Usage | null {
  const own = samples.filter((sample) => sample.role === role).sort((a, b) => a.at_ms - b.at_ms);
  if (own.length < 2) {
    return null;
  }
  const [first, last] = [own[0], own[own.length - 1]];
  const cores = (from: Sample, to: Sample) =>
    (to.cpu_total_ns - from.cpu_total_ns) / ((to.at_ms - from.at_ms) * 1e6);
  const steps = own.slice(1).map((sample, i) => [own[i], sample] as const);
  // The first and last sample may be taken only milliseconds from a neighbour; such a pair says nothing about a peak.
  const peaks = steps.filter(([from, to]) => to.at_ms - from.at_ms >= 500).map(([from, to]) => cores(from, to));
  const periods = last.total_periods - first.total_periods;
  const memory = own.map((sample) => sample.memory_bytes / MIB);

  return {
    cpu_limit: last.cpu_limit,
    cpu_avg: cores(first, last),
    cpu_peak: Math.max(...peaks, cores(first, last)),
    throttled_share: periods > 0 ? (last.throttled_periods - first.throttled_periods) / periods : 0,
    memory_avg_mib: average(memory),
    memory_peak_mib: Math.max(...memory),
  };
}

/**
 * The repeat with the median QPS, so every reported number comes from one real run. Under a steady load every target has
 * the same QPS, so there the CPU decides.
 */
function medianRun<T extends { load: Load; usage: Record<string, Usage | null> }>(runs: T[]): T {
  const key = ({ load, usage }: T) => (load.profile === "steady" ? (usage.app?.cpu_avg ?? 0) : load.qps);
  return runs.toSorted((a, b) => key(a) - key(b))[Math.floor((runs.length - 1) / 2)];
}

const { versions, ...meta } = readJson<Record<string, unknown> & { versions?: Record<string, string> }>("meta.json");
/** By role, as reported by the machine that runs it. */
const cpus: Record<string, number> = {};

const rows = subdirectories().flatMap((target) => {
  const idleSamples = readSamples([target], "idle-");
  const idle = usageOf(idleSamples, "app");

  return subdirectories(target).map((name) => {
    const runs = subdirectories(target, name).map((repeat) => {
      const samples = readSamples([target, name, repeat], "stats");
      const load = readJson<Load>(target, name, repeat, "k6.json");
      const [from, to] = load.window_ms ?? [-Infinity, Infinity];
      const steady = samples.filter((sample) => sample.at_ms >= from && sample.at_ms <= to);
      const usage = Object.fromEntries(["app", ...HELPERS].map((role) => [role, usageOf(steady, role)]));
      const restarted = Number(readFileSync(join(directory, target, name, repeat, "restarted"), "utf8"));
      return { load, usage, restarted };
    });
    const { load, usage, restarted } = medianRun(runs);
    for (const [role, used] of Object.entries(usage)) {
      if (used) cpus[role] = used.cpu_limit;
    }
    const rangeOf = (values: (number | undefined)[]) => {
      const known = values.filter((value) => value !== undefined);
      return { min: Math.min(...known), max: Math.max(...known) };
    };
    const qpsRange = rangeOf(runs.map((run) => run.load.qps));
    const cpuRange = rangeOf(runs.map((run) => run.usage.app?.cpu_avg));
    const p99Range = rangeOf(runs.map((run) => run.load.latency_ms.p99));
    const connections = runs.map((_, i) => readText(target, name, subdirectories(target, name)[i], "mysql-connections"));

    const notes: string[] = [];
    for (const helper of HELPERS) {
      const used = usage[helper];
      if (used && used.cpu_avg >= SATURATED_SHARE * used.cpu_limit) {
        notes.push(`${helper} saturated: lower bound`);
      }
    }
    if (load.profile === "max" && usage.app && usage.app.cpu_avg < BUSY_SHARE * usage.app.cpu_limit) {
      notes.push("target was not limited by its CPU");
    }
    if (load.profile === "steady" && load.kept_up === false) {
      notes.push("target could not keep up with the rate: do not compare its latency");
    }
    if (load.profile === "ramp" && load.qps === 0) {
      notes.push("every window had failed requests");
    }
    if (load.profile === "ramp" && load.kept_up) {
      notes.push("kept up until the end of the ramp: lower bound");
    }
    if (restarted > 0) {
      notes.push(`${restarted} processes restarted during the run`);
    }
    if (load.profile === "max" && load.segment_requests) {
      const drift = load.segment_requests.at(-1)! / load.segment_requests[0] - 1;
      if (Math.abs(drift) > MAX_DRIFT) {
        notes.push(`QPS drifted ${(drift * 100).toFixed(0)}% during the run`);
      }
    }

    return {
      target,
      scenario: load.scenario,
      profile: load.profile,
      seconds: load.seconds,
      vus: load.vus,
      rate: load.rate ?? null,
      qps: load.qps,
      qps_min: qpsRange.min,
      qps_max: qpsRange.max,
      cpu_min: cpuRange.min,
      cpu_max: cpuRange.max,
      p99_min: p99Range.min,
      p99_max: p99Range.max,
      mysql_connections: Math.max(...connections.map(Number)) || null,
      ...load.latency_ms,
      qps_limit: load.qps_limit ?? null,
      kept_up: load.kept_up ?? null,
      failed: load.failed,
      dropped: load.dropped,
      idle_memory_mib: idle?.memory_avg_mib ?? null,
      app: usage.app,
      mysql_cpu: usage.mysql?.cpu_avg ?? null,
      k6_cpu: usage.k6?.cpu_avg ?? null,
      slow_service_cpu: usage["slow-service"]?.cpu_avg ?? null,
      qps_per_core: usage.app && usage.app.cpu_avg > 0 ? load.qps / usage.app.cpu_avg : null,
      notes,
    };
  });
});

const number = (value: number | null | undefined, digits = 0) =>
  value == null || Number.isNaN(value) ? "–" : value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const percent = (cores: number | null | undefined) => (cores == null ? "–" : `${number(cores * 100)}%`);

function table(header: string[], body: string[][]): string {
  return [header, header.map((_, i) => (i === 0 ? "---" : "---:")), ...body].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

const isSlow = (row: { scenario: string }) => row.scenario === "slow-io";

type Row = (typeof rows)[number];

/** Every target gets the same rate, so the question is what that costs: latency, CPU and memory. */
function steadySection(group: Row[]): string {
  const [{ scenario, rate, seconds }] = group;
  const body = group
    .toSorted((a, b) => (a.app?.cpu_avg ?? 0) - (b.app?.cpu_avg ?? 0))
    .map((row) => [
      row.target,
      number(row.p50, 1),
      number(row.p95, 1),
      number(row.p99, 1),
      `${number(row.p99_min, 1)}–${number(row.p99_max, 1)}`,
      number(row.failed + row.dropped),
      percent(row.app?.cpu_avg),
      `${percent(row.cpu_min)}–${percent(row.cpu_max)}`,
      percent(row.app?.cpu_peak),
      number(row.idle_memory_mib),
      number(row.app?.memory_avg_mib),
      number(row.app?.memory_peak_mib),
      row.notes.join("; ") || "–",
    ]);

  return `## steady: ${scenario}

${number(rate)} requests per second for ${seconds} s. Each line is the repeat with the median CPU.

${table(
    ["Target", "p50 ms", "p95 ms", "p99 ms", "p99 range", "Not served", "CPU avg", "CPU range", "CPU peak", "Idle MiB",
      "Avg MiB", "Peak MiB", "Notes"],
    body,
  )}`;
}

/** The highest throughput: under full load, or in the best window of a ramp. */
function throughputSection(group: Row[]): string {
  const [{ scenario, profile, seconds, vus }] = group;
  const load = profile === "ramp"
    ? `A rising rate for ${seconds} s. QPS, latency, CPU and memory are those of the best 10 s without a failed request; "Not served" covers the whole ramp.`
    : `${number(vus)} virtual users for ${seconds} s.`;
  const body = group
    .toSorted((a, b) => b.qps - a.qps)
    .map((row) => [
      row.target,
      number(row.qps),
      `${number(row.qps_min)}–${number(row.qps_max)}`,
      number(row.p50, 1),
      number(row.p95, 1),
      number(row.p99, 1),
      number(row.failed + row.dropped),
      percent(row.app?.cpu_avg),
      percent(row.app?.cpu_peak),
      percent(row.app?.throttled_share),
      number(row.idle_memory_mib),
      number(row.app?.memory_avg_mib),
      number(row.app?.memory_peak_mib),
      number(row.qps_per_core),
      percent(row.mysql_cpu),
      percent(row.k6_cpu),
      row.notes.join("; ") || "–",
    ]);

  return `## ${profile}: ${scenario}\n\n${load}\n\n${table(
    ["Target", "QPS", "Range", "p50 ms", "p95 ms", "p99 ms", "Not served", "CPU avg", "CPU peak", "Throttled",
      "Idle MiB", "Avg MiB", "Peak MiB", "QPS per core", "MySQL CPU", "k6 CPU", "Notes"],
    body,
  )}`;
}

const sections = [...Map.groupBy(rows.filter((row) => !isSlow(row)), ({ profile, scenario }) => `${profile} ${scenario}`)]
  .map(([, group]) => (group[0].profile === "steady" ? steadySection(group) : throughputSection(group)));

/** The open requests rise until a target falls behind, so its best step is its highest QPS. */
function slowSection(slowRows: Row[]): string {
  const steps = [...new Set(slowRows.map((row) => row.vus))].sort((a, b) => a - b);
  const targets = [...Map.groupBy(slowRows, ({ target }) => target).values()]
    .map((group) => ({ group, best: group.reduce((best, row) => (row.qps > best.qps ? row : best)) }))
    .sort((a, b) => b.best.qps - a.best.qps);

  const maximum = targets.map(({ group, best }) => {
    const notes = group.every((row) => row.kept_up) ? ["kept up at every step: lower bound", ...best.notes] : best.notes;

    return [
      best.target,
      number(best.qps, 1),
      `${number(best.qps_min, 1)}–${number(best.qps_max, 1)}`,
      number(best.vus),
      number(best.p50),
      number(best.p99),
      number(best.failed),
      percent(best.app?.cpu_avg),
      percent(best.app?.cpu_peak),
      number(best.idle_memory_mib),
      number(best.app?.memory_peak_mib),
      percent(best.slow_service_cpu),
      percent(best.k6_cpu),
      notes.join("; ") || "–",
    ];
  });
  const perStep = targets.map(({ group, best }) => [
    best.target,
    ...steps.map((vus) => number(group.find((row) => row.vus === vus)?.qps, 1)),
  ]);
  const limitOf = (vus: number) => slowRows.find((row) => row.vus === vus)!.qps_limit;

  return `## slow-io: highest QPS

${table(
    ["Target", "Max QPS", "Range", "Open requests", "p50 ms", "p99 ms", "Failed", "CPU avg", "CPU peak", "Idle MiB",
      "Peak MiB", "Slow service CPU", "k6 CPU", "Notes"],
    maximum,
  )}

### QPS by number of open requests

"Limit" is the QPS of a target that never blocks: open requests ÷ delay. A target is not tested further once it falls
behind that limit by more than 10%.

${table(["Target", ...steps.map((vus) => `${number(vus)} open (limit ${number(limitOf(vus))})`)], perStep)}`;
}

const slowRows = rows.filter(isSlow);
if (slowRows.length > 0) {
  sections.push(slowSection(slowRows));
}

/** What each target ran with. Older results do not have it. */
function setupSection(): string {
  // A run that was stopped early has no results for its last targets.
  const measured = Object.entries(versions ?? {}).filter(([target]) => rows.some((row) => row.target === target));
  const body = measured.map(([target, version]) => {
    const connections = rows.filter((row) => row.target === target).map((row) => row.mysql_connections ?? 0);
    return [target, version, readText(target, "workers") ?? "–", number(Math.max(...connections) || null)];
  });

  return table(["Target", "Version", "Workers", "MySQL connections"], body);
}

const markdown = `# Benchmark report

${Object.entries({ ...meta, cpus }).map(([key, value]) => `- ${key}: ${typeof value === "object" ? JSON.stringify(value) : value}`).join("\n")}
${versions ? `\n${setupSection()}\n\n"MySQL connections" is the highest number that a target had open after a run. "–" means not known, as in distributed mode.\n` : ""}
CPU is a percentage of one core. Unless a section says otherwise, each line is the repeat with the median QPS; "Range" covers all repeats.
"Not served" counts failed and dropped requests. "Throttled" is the share of scheduler periods in which
the container hit its CPU limit. "Lower bound" means the target could have served more, because a helper service was saturated.
"Not limited by its CPU" means something else held the target back, such as k6 or workers that all wait for MySQL.

${sections.join("\n\n")}
`;

const csvColumns = ["target", "scenario", "profile", "seconds", "vus", "rate", "qps", "qps_min", "qps_max", "cpu_min", "cpu_max",
  "p99_min", "p99_max", "mysql_connections", "avg", "p50", "p95", "p99", "max", "failed",
  "dropped", "qps_limit", "kept_up", "idle_memory_mib", "mysql_cpu", "k6_cpu", "slow_service_cpu", "qps_per_core"] as const;
const appColumns = ["cpu_avg", "cpu_peak", "throttled_share", "memory_avg_mib", "memory_peak_mib"] as const;
const csv = [
  [...csvColumns, ...appColumns, "notes"].join(","),
  ...rows.map((row) =>
    [...csvColumns.map((column) => row[column] ?? ""), ...appColumns.map((column) => row.app?.[column] ?? ""),
      JSON.stringify(row.notes.join("; "))].join(","),
  ),
].join("\n");

writeFileSync(join(directory, "report.md"), markdown);
writeFileSync(join(directory, "results.csv"), `${csv}\n`);
writeFileSync(join(directory, "results.json"), `${JSON.stringify({ meta: { ...meta, versions, cpus }, rows }, null, 2)}\n`);
console.log(markdown);
