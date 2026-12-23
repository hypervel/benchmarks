import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter, Gauge, Trend } from 'k6/metrics';
import { setTimeout } from 'k6/timers';

const BASE_URL = __ENV.BASE_URL;
const SCENARIO = __ENV.SCENARIO;
const PROFILE = __ENV.PROFILE || 'max';
const VUS = Number(__ENV.VUS || 128);
const DURATION_SECONDS = Number(__ENV.DURATION || 15);
const RATE = Number(__ENV.RATE || 200);
const RAMP_TO = Number(__ENV.RAMP_TO || 10000);

const SLOW_DELAY_MS = Number(__ENV.SLOW_DELAY_MS || 5000);
// One virtual user holds many requests open, because a virtual user per request needs far more memory.
const SLOW_REQUESTS_PER_VU = 100;
// The first requests are spread over one delay and need another one to finish. After that the load is steady.
const SLOW_RAMP_MS = 2 * SLOW_DELAY_MS;
const SLOW_TOTAL_MS = SLOW_RAMP_MS + DURATION_SECONDS * 1000;
// Below this share of the QPS that the load allows, the target no longer keeps up.
const KEPT_UP_SHARE = 0.9;
// The ramp reports its best window without failures, as Laravel's benchmark does. An average over the whole ramp would
// say more about the ramp than about the target.
const WINDOW_SECONDS = 10;
const SEGMENTS = 3;
const CHIRPS = 200;
const PER_PAGE = 50;
const HOT_CHIRPS = 20;

/** The chirp of the i-th detail read. As in Laravel's benchmark: four of five reads hit the 20 latest rows, the fifth the
 * first two pages. */
const chirpId = (i) => {
  const pool = i % 5 < 4 ? HOT_CHIRPS : 2 * PER_PAGE;
  return CHIRPS - (Math.floor(i / 5) % pool);
};

const ormMix = () => {
  // Laravel's traffic mix: 50% latest page, 20% next page, 10% previous page, 20% detail.
  const i = exec.scenario.iterationInTest;
  const slot = i % 10;
  if (slot < 5) return '/api/v1/chirps';
  if (slot < 7) return '/api/v1/chirps?page=2';
  if (slot < 8) return '/api/v1/chirps?page=1';
  // Two of ten requests are detail reads. Count only those, or the share of the latest rows changes.
  return `/api/v1/chirps/${chirpId(Math.floor(i / 10) * 2 + slot - 8)}`;
};

const paths = {
  json: () => '/json',
  'orm-list': () => '/api/v1/chirps',
  'orm-show': () => `/api/v1/chirps/${chirpId(exec.scenario.iterationInTest)}`,
  'orm-mix': ormMix,
  'qb-list': () => '/api/v1/query/chirps',
  'qb-show': () => `/api/v1/query/chirps/${chirpId(exec.scenario.iterationInTest)}`,
  'slow-io': () => '/slow',
};
const path = paths[SCENARIO];
if (!BASE_URL || !path) {
  throw new Error(`Set BASE_URL and SCENARIO to one of: ${Object.keys(paths).join(', ')}`);
}

const isSlow = SCENARIO === 'slow-io';
const isRamp = !isSlow && PROFILE === 'ramp';
const WINDOWS = isRamp ? Math.floor(DURATION_SECONDS / WINDOW_SECONDS) : 0;
if (isRamp && WINDOWS === 0) {
  throw new Error(`The ramp needs at least ${WINDOW_SECONDS} seconds`);
}
const profiles = {
  max: { executor: 'constant-vus', vus: VUS, duration: `${DURATION_SECONDS}s`, gracefulStop: '5s' },
  steady: {
    executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: `${DURATION_SECONDS}s`,
    preAllocatedVUs: 200, maxVUs: 1500, gracefulStop: '5s',
  },
  ramp: {
    executor: 'ramping-arrival-rate', startRate: 1, timeUnit: '1s',
    stages: [{ duration: `${DURATION_SECONDS}s`, target: RAMP_TO }],
    preAllocatedVUs: 200, maxVUs: 1500, gracefulStop: '5s',
  },
  // Here VUS is the number of open requests, see holdRequestsOpen().
  slow: {
    executor: 'per-vu-iterations', vus: Math.ceil(VUS / SLOW_REQUESTS_PER_VU), iterations: 1,
    maxDuration: `${SLOW_TOTAL_MS}ms`, gracefulStop: '0s',
  },
};
const profile = profiles[isSlow ? 'slow' : PROFILE];
if (!profile) {
  throw new Error(`Unknown PROFILE: ${PROFILE}`);
}

// k6 only summarizes a tagged sub-metric that has a threshold, so declare ones that always pass.
const thresholds = {};
for (let i = 0; i < SEGMENTS; i++) {
  thresholds[`http_reqs{segment:${i}}`] = ['count>=0'];
}
for (let i = 0; i < WINDOWS; i++) {
  thresholds[`window_served{window:${i}}`] = ['count>=0'];
  thresholds[`window_failed{window:${i}}`] = ['count>=0'];
  thresholds[`window_latency{window:${i}}`] = ['max>=0'];
}

export const options = {
  scenarios: { load: profile },
  thresholds,
  // Keep every connection of a virtual user open between requests.
  batchPerHost: SLOW_REQUESTS_PER_VU,
  batch: SLOW_REQUESTS_PER_VU,
  discardResponseBodies: true,
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(50)', 'p(90)', 'p(95)', 'p(99)'],
  systemTags: ['status', 'error_code'],
};

const isOk = (response) => response.status === 200;
http.setResponseCallback(http.expectedStatuses(200));

const params = Array.from({ length: SEGMENTS }, (_, segment) => ({
  // The slow scenario ends before its timeout, so a request that waits in a queue counts as not served, not as failed.
  timeout: isSlow ? `${2 * SLOW_TOTAL_MS}ms` : '10s',
  redirects: 0,
  tags: { name: SCENARIO, segment: String(segment) },
  headers: { Accept: 'application/json' },
}));

const loadStarted = new Gauge('load_started');
const windowServed = new Counter('window_served');
const windowFailed = new Counter('window_failed');
const windowLatency = new Trend('window_latency', true);
const windowTags = Array.from({ length: WINDOWS }, (_, i) => ({ window: String(i) }));

/** Counts a response in the window in which it arrived. */
function recordWindow(response) {
  const tags = windowTags[Math.floor((Date.now() - exec.scenario.startTime) / 1000 / WINDOW_SECONDS)];
  if (!tags) return; // It arrived after the last full window.
  if (isOk(response)) {
    windowServed.add(1, tags);
    windowLatency.add(response.timings.duration, tags);
  } else {
    windowFailed.add(1, tags);
  }
}

const slowServed = new Counter('slow_served');
const slowFailed = new Counter('slow_failed');
const slowLatency = new Trend('slow_latency', true);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Keeps a fixed number of requests open and counts only those that finish while the load is steady. */
async function holdRequestsOpen() {
  const startedAt = exec.scenario.startTime;
  const first = (exec.vu.idInTest - 1) * SLOW_REQUESTS_PER_VU;
  const count = Math.min(SLOW_REQUESTS_PER_VU, VUS - first);

  await Promise.all(Array.from({ length: count }, async (_, i) => {
    await wait(((first + i) / VUS) * SLOW_DELAY_MS);
    for (;;) {
      const response = await http.asyncRequest('GET', BASE_URL + path(), null, params[0]);
      const elapsed = Date.now() - startedAt;
      if (elapsed >= SLOW_TOTAL_MS) return;
      if (elapsed >= SLOW_RAMP_MS) {
        if (isOk(response)) {
          slowServed.add(1);
          slowLatency.add(response.timings.duration);
        } else {
          slowFailed.add(1);
        }
      }
      // Without a pause, refused connections would turn into a busy loop.
      if (!isOk(response)) await wait(1000);
    }
  }));
}

function summarizeSlow(data) {
  const values = (name) => (data.metrics[name] || { values: {} }).values;
  const duration = values('slow_latency');
  const served = values('slow_served').count || 0;
  const failed = values('slow_failed').count || 0;
  const qps = served / DURATION_SECONDS;
  const qpsLimit = VUS / (SLOW_DELAY_MS / 1000);
  const endedAt = Date.now();

  return {
    scenario: SCENARIO,
    profile: 'slow',
    vus: VUS,
    seconds: DURATION_SECONDS,
    requests: served + failed,
    failed,
    dropped: 0,
    qps,
    // The highest QPS this many open requests can reach.
    qps_limit: qpsLimit,
    kept_up: qps >= KEPT_UP_SHARE * qpsLimit,
    window_ms: [endedAt - DURATION_SECONDS * 1000, endedAt],
    latency_ms: latencyOf(duration),
  };
}

const latencyOf = (values) => ({
  avg: values.avg, p50: values['p(50)'], p95: values['p(95)'], p99: values['p(99)'], max: values.max,
});

/** The window with the most responses, among those without a failure. */
function summarizeRamp(values, startedAt) {
  const windows = Array.from({ length: WINDOWS }, (_, i) => ({
    index: i,
    qps: (values(`window_served{window:${i}}`).count || 0) / WINDOW_SECONDS,
    failed: values(`window_failed{window:${i}}`).count || 0,
  }));
  const best = windows.filter(({ failed }) => failed === 0).reduce((a, b) => (b.qps > a.qps ? b : a), { index: 0, qps: 0 });
  const from = startedAt + best.index * WINDOW_SECONDS * 1000;
  // The rate in the middle of the last window.
  const lastRate = (RAMP_TO * (WINDOWS - 0.5) * WINDOW_SECONDS) / DURATION_SECONDS;

  return {
    qps: best.qps,
    kept_up: windows[WINDOWS - 1].qps >= KEPT_UP_SHARE * lastRate,
    window_ms: [from, from + WINDOW_SECONDS * 1000],
    latency_ms: latencyOf(values(`window_latency{window:${best.index}}`)),
  };
}

export default isSlow ? holdRequestsOpen : function () {
  if (__ITER === 0) loadStarted.add(exec.scenario.startTime);
  const segment = Math.min(SEGMENTS - 1, Math.floor(exec.scenario.progress * SEGMENTS));
  const response = http.get(BASE_URL + path(), params[segment]);
  check(response, { 'status is 200': isOk });
  if (isRamp) recordWindow(response);
};

export function handleSummary(data) {
  if (isSlow) {
    return { stdout: JSON.stringify(summarizeSlow(data)) };
  }

  const values = (name) => (data.metrics[name] || { values: {} }).values;
  const requests = values('http_reqs').count || 0;
  const failed = values('http_req_failed').passes || 0;
  const qps = (requests - failed) / DURATION_SECONDS;
  const startedAt = values('load_started').value;
  const result = isRamp ? summarizeRamp(values, startedAt) : {
    qps,
    ...(PROFILE === 'steady' && { rate: RATE, kept_up: qps >= KEPT_UP_SHARE * RATE }),
    // Without the start and the end of k6 itself, so the CPU of the target is averaged only over the load.
    window_ms: [startedAt, startedAt + DURATION_SECONDS * 1000],
    latency_ms: latencyOf(values('http_req_duration')),
  };

  return {
    stdout: JSON.stringify({
      scenario: SCENARIO,
      profile: PROFILE,
      vus: VUS,
      seconds: DURATION_SECONDS,
      requests,
      failed,
      dropped: values('dropped_iterations').count || 0,
      segment_requests: Array.from({ length: SEGMENTS }, (_, i) => values(`http_reqs{segment:${i}}`).count || 0),
      ...result,
    }),
  };
}
