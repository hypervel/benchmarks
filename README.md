# Framework benchmark

Compares Hypervel 0.4, Laravel Octane, Symfony on Swoole, Laravel Rust and Laravel Go on the same routes, data and
hardware limits. Everything runs in Docker and is measured with [k6](https://k6.io).

The ORM scenarios follow the API, data set and traffic mix of
[laravel/laravel-framework-benchmarking-2026](https://github.com/laravel/laravel-framework-benchmarking-2026). The
code in this repository is a separate implementation.

## Targets

| Target | Stack |
| --- | --- |
| `hypervel` | Hypervel 0.4 (`0.4.x-dev`, pinned in `composer.lock`) |
| `laravel-octane` | Laravel 13 with Octane on Swoole |
| `symfony-swoole` | Symfony 8.2 with `swoole-bundle` |
| `laravel-rust` | Laravel Rust 0.5.0 |
| `laravel-go` | Laravel Go 0.5.0 |

The PHP targets share one base image: PHP 8.5, Swoole 6.3.2, OPcache and tracing JIT on.

## Scenarios

| Scenario | Route | Work |
| --- | --- | --- |
| `json` | `GET /json` | Encodes `{"message":"Hello, World!"}` |
| `orm-list` | `GET /api/v1/chirps` | ORM: count, 50 rows, authors with one `IN (...)` query |
| `orm-show` | `GET /api/v1/chirps/{id}` | ORM: one row and its author |
| `orm-mix` | the two routes above | Laravel's mix: 50% first page, 20% next, 10% previous, 20% detail (run by default with a steady load) |
| `qb-list` | `GET /api/v1/query/chirps` | Query builder: join, 50 rows |
| `qb-show` | `GET /api/v1/query/chirps/{id}` | Query builder: join, one row |
| `slow-io` | `GET /slow` | Highest QPS with a slow upstream: calls a Rust service that answers after 5 s; PHP uses `file_get_contents`, Rust and Go their framework's HTTP client |

## Quick start

You need Docker with at least 4 CPUs (8 recommended) and 8 GB of memory, bash and curl.

```sh
./bench build      # set DEBIAN_MIRROR=http://... if deb.debian.org is unreachable
./bench verify
./bench run --quick --target=hypervel,laravel-go --scenario=json,qb-list
./bench run        # everything, three repeats
```

Each run writes `report.md`, `results.csv`, `results.json` and the raw data to `results/<time>/`.
`./bench help` lists every option, and `./bench down` removes the containers on this machine.

## What each scenario tells you

### `json`: the base cost of the framework

The route does no I/O and almost no work, so the time goes to what every request pays: the HTTP server, routing,
creating the request and response, and calling the controller. Read it as the ceiling of a framework. No real route is
faster, and the extra time that one target needs here is part of every other route too.

It does not predict the gaps on other routes. Once a route queries a database, the cost of the ORM, the query builder
and the driver is added, and a gap can shrink or grow.

The fastest targets can also reach the limit of k6 before their own. The notes in the report show this, and the real
result is then higher.

### `orm-list`, `orm-show` and `orm-mix`: the ORM

**These scenarios mainly test the performance of the ORM itself**: Eloquent for `hypervel` and `laravel-octane`, and its
counterpart in the other targets. They do not test how fast a target reaches the database; `qb-list` and `qb-show` are
the better measure of that.

The routes measure the work around the SQL: building the query, turning rows into models, attaching the related
author and converting the models to JSON. MySQL has little to do, because the tables are small and every target runs the
same number of queries.

- `orm-list` creates 50 chirps and their authors per request, so it shows the cost **per model**.
- `orm-show` creates one chirp and one author, so it shows the cost **per query**.
- `orm-mix` combines both in the proportions of Laravel's own benchmark, as an estimate for a typical read-heavy API.
  By default it runs with a steady load, to show the latency, CPU and memory of ordinary traffic.

**The targets use different ORM implementations, and those differences strongly affect these results.** A gap here is not
a gap between the frameworks as a whole. Much of it can come from the models and their conversion to JSON, not from the
server or the database access. Read these results together with `qb-list` and `qb-show`, which leave the models out.

The ORMs differ in what they do for each model:

| Targets | Design | Effect |
| --- | --- | --- |
| `hypervel`, `laravel-octane` | Eloquent, an Active Record: each model is an object that holds its attributes in arrays and handles casts, change tracking, relations and events at run time | Flexible, but every model costs CPU time and memory |
| `symfony-swoole` | Doctrine, a Data Mapper: plain entities, filled and tracked by an entity manager | The entities are light, but tracking and Symfony Serializer add work |
| `laravel-rust`, `laravel-go` | Typed structs: a row is read straight into fields whose types are known at compile time | Very little work per model |

Rust and Go do not have Eloquent's dynamic attributes, even where their API looks similar, and they are compiled
languages. A gap between them and the PHP targets therefore also reflects Eloquent's flexibility and the language, and
does not show which ORM is better written.

### `qb-list` and `qb-show`: database access without models

One join, with rows returned as plain data. **These scenarios focus on the query builder and the database connection**:
building the SQL, the database driver and the connection handling. No models are created, so the cost of an ORM cannot
hide the differences there or be mistaken for slow database access.

Use these results, not the ORM ones, to judge how efficiently a target works with the database. A target can be slow in
`orm-list` only because its models are expensive, and still be fast here.

Compare them with the ORM scenarios of the same target to see what its models cost. This is only an estimate, because
the ORM routes also run more queries: 3 against 1 for the list, and 2 against 1 for one row.

### `slow-io`: real concurrency while waiting

Most web requests spend much of their time waiting: for a database, a cache or another service. This scenario takes
that to the extreme. Each request waits 5 seconds for another service and uses almost no CPU, so the result depends on
one question: **can a worker serve other requests while one is waiting?**

| Targets | While a request waits | Highest QPS |
| --- | --- | --- |
| `laravel-octane`, `symfony-swoole` | The worker is blocked | Workers ÷ 5, no matter how fast the code is |
| `hypervel`, `laravel-rust`, `laravel-go` | The worker continues with other requests, through coroutines, async tasks or goroutines | Limited only by CPU, memory and open connections |

A blocking target needs one worker, with its own memory, for each request that waits. One slow upstream can therefore
occupy every worker and stop routes that have nothing to do with it. `hypervel` runs the same `file_get_contents()` call
as the blocking PHP targets; Swoole's coroutine hooks make it non-blocking.

This scenario shows the limit of each concurrency model, not a speedup to expect. The more of its time an application
spends waiting, the more this scenario matters.

## Settings

CPU counts, memory limits, ports and hosts are environment variables. To keep them in a file, copy the example, which
lists all of them:

```sh
cp .env.example .env
```

`./bench` reads `.env` on every command. A variable set in the shell wins over the file. `ENV_FILE=path ./bench ...`
reads another file instead.

## Load profiles

`./bench run` measures two things for every target, three times each:

1. **`steady`** with `orm-mix`: what ordinary traffic costs.
2. **`max`** with every other scenario: the highest throughput. `slow-io` has its own load.

With `--scenario` alone, only `max` runs. `--profile` picks one profile.

| Profile | Load | Read it for | Measured time |
| --- | --- | --- | ---: |
| `steady` | 200 requests per second per CPU of the target (`--rate`) | Latency, CPU and memory at equal load. The rate is meant to stay below the limit of every target | 30 s |
| `max` | 128 virtual users per CPU of the target, without pause (`--vus`) | The highest QPS | 15 s |
| `ramp` | A rate that rises to 10,000 per CPU of the target (`--ramp-to`) | The highest QPS while traffic rises, measured as in Laravel's benchmark. Never runs by default | 300 s |

- **`steady` runs first** in each fresh container and also warms up at that rate, because full load raises the memory of
  a target for good. A target that cannot keep up with the rate gets a note: its latency is then mostly queueing.
- **`ramp`** reports its best 10 seconds without a failed request, as Laravel's benchmark does. An average over the
  whole ramp would say more about the ramp than about the target.
- **`slow-io`** always uses its own profile, because the 5 s delay limits QPS to open requests ÷ 5. It holds 16,000
  requests open, then 20,000, then 24,000. It stops when the target serves less than 90% of that limit; the best step
  is the target's highest QPS. One step at the maximum is not enough, because an overloaded target serves less.
  A target that never blocks climbs until its CPU or memory runs out, while a blocking one stays at workers ÷ 5. The
  first 10 seconds of each step are not counted.
  - Linux slows down with many more connections than 24,000 to one address, so no target can show more than 4,800 QPS.
    The report marks a target that still kept up there as a lower bound. For a target with 2 or more CPUs, consider
    `SLOW_DELAY_MS=1000`, which raises that limit to 24,000 QPS. In distributed mode, set the same value on the
    machines of the slow service and k6, or the report calculates the wrong limit.

In all-in-one mode, every repeat starts a fresh container, and so does every `slow-io` step. Distributed mode cannot
restart the target: it waits 10 seconds before each `slow-io` step, and the target may keep the memory it has used so
far. The other scenarios warm up for 10 seconds in both modes.

Before its first measurement, each target must answer the benchmark routes with the expected data, or the run stops.
This also works in distributed mode.

### Virtual users

A virtual user sends a request, waits for the response and sends the next one. In the `max` profile, `./bench` sets
their number from the CPUs of the target: **128 per CPU**, for every target. That is 128 per worker for a target that
does not block, and 32 for a blocking one.

| Target CPUs | Virtual users |
| ---: | ---: |
| 1 | 128 |
| 2 | 256 |
| 4 | 512 |
| 8 | 1,024 |

- **Why it follows the target:** the virtual users only have to keep every worker busy. A fixed number would give each
  worker of a larger target less work, until the target has idle CPU and the result is too low.
- **Why not more:** once the CPU is full, more virtual users only make requests wait longer. Latency in this profile is
  therefore mostly queueing, about virtual users ÷ QPS. Use `steady` to compare response times.
- **Why the CPUs of k6 do not change it:** they limit how many requests k6 can send, not how many the target needs. If
  k6 is too small, give it more CPUs, not more virtual users.

For `max` and `ramp`, `./bench` also prints a warning, and continues, when k6 has fewer CPUs than this:

| Scenarios in the run | CPUs for k6 |
| --- | --- |
| With `json` | 10 × the target's CPUs |
| Only ORM and query builder | 3 × the target's CPUs |

`json` needs more because a target does so little work there that k6 can need several times its CPU time for the same
request. The default all-in-one split gives k6 3 to 6 times the target's CPUs, and less on a machine with fewer than 8.
A run with `json` therefore always prints the warning there, and the results of fast targets may be lower bounds. To
measure them, use distributed mode with a larger k6 machine.

The table is a cautious estimate, above all for targets with several CPUs. The note `k6 saturated` in the report shows
whether k6 really was the limit.

`--vus=N` sets the number yourself. Compare results only when they used the same number of virtual users per CPU.

## All-in-one mode

`./bench run` starts one target at a time and gives every service its own CPUs, so they cannot take time from each
other. The split follows the number of CPUs that Docker has:

| Service | Share | 8 CPUs | 16 CPUs | 32 CPUs | Memory |
| --- | --- | --- | --- | --- | --- |
| Target | 1/8, at least 1 | `0` | `0-1` | `0-3` | 2 GB |
| MySQL 8.4 | half of the rest | `1-3` | `2-7` | `4-15` | 2 GB |
| k6 | half of the rest | `4-6` | `8-13` | `16-27` | 4 GB |
| Slow service, stats agent | 1/8, at least 1 | `7` | `14-15` | `28-31` | 1 GB and 256 MB |

The target gets the smallest share so that it, and not MySQL or k6, is the bottleneck. `APP_CPUS`, `MYSQL_CPUS`,
`K6_CPUS` and `AUX_CPUS` change the counts, and the others adapt. Set the matching `..._CPUSET` as well only to choose
the exact CPUs. Compare results only when the target had the same number of CPUs.

> On macOS, containers run in a virtual machine. Its CPUs are not pinned to physical cores, which may be performance
> or efficiency cores. Use a Mac to check that things work, and Linux for numbers you publish.

## Distributed mode

Run each role on its own machine, in one private network. **The ports have no authentication, and MySQL uses a known
password: never expose them to the internet.** Set `BIND_ADDRESS` to the private address of each machine, as below. The
default publishes the ports on every interface, and `ufw` or `firewalld` does not block ports that Docker publishes.

### Choose the machines

These sizes are enough for a target with 1 or 2 CPUs. Larger targets have not been tested in this mode.

| Role | Size |
| --- | --- |
| k6 | 12 CPUs |
| Target | 4 CPUs, 8 GB |
| MySQL | 4 CPUs, 8 GB |
| Slow service | 2 CPUs, or the MySQL machine |

- **The slow service can share the MySQL machine**, because they are never busy at the same time: `slow-io` does not use
  MySQL, and no other scenario calls the slow service.
- **Give the target fewer CPUs than its machine has**, with `APP_CPUS`. The rest handles the network and the system,
  which would otherwise take time from the target.
- **To see how a target scales**, change only `APP_CPUS` and `APP_CPUSET` and keep the machines.
- **Compare results only when all machines had the same size.** Other machines change the results, even when the target
  has the same number of CPUs.

Use the same operating system and CPU model everywhere, with dedicated CPUs.

### Prepare the machines

`setup-host.sh` installs Docker and tunes the network and system settings of a machine, so that the host does not limit
the results. Run it once on every machine, whatever its role:

```sh
sudo ./deploy/setup-host.sh
```

It works on Linux with systemd, and installs what is missing with `apt` or `dnf`, and Docker with the script from
`get.docker.com`. It ends with a summary that includes the address for `BIND_ADDRESS`.

| Setting | Value | Why |
| --- | --- | --- |
| Docker Engine, Compose, `curl`, `jq`, `iperf3` | Installed when missing | `./bench` needs the first three |
| MTU of the containers | Same as the private network | Docker uses 1,500. If the network allows less, large packets must be sent again |
| Tracked connections (`nf_conntrack_max`) | At least 262,144 | `slow-io` can need about 88,000 on the target. Linux allows 65,536 on machines with up to 4 GB |
| Packet backlog (`netdev_max_backlog`) | At least 16,384 | Thousands of connections open at once |
| Receive packet steering | On when the network card has fewer queues than the machine has CPUs | Otherwise a few CPUs handle all packets |
| Swap | Off | A service that runs out of memory should fail, not slow down |
| Automatic updates | Off | They would take CPU time during a run |

- **`--mtu=N`** also changes the MTU of the private interface. Use it when your provider asks for a value, for example
  `--mtu=1450` for a Vultr VPC.
- **`--interface=NAME`** is needed only when several interfaces have a private address.

Then measure the network with `iperf3 -s` on one machine and `iperf3 -c <address>` on another: `orm-list` sends about
13 KB per request, so a slow network can become the limit instead of the target.

### Run it

Build the images on every machine first. This example gives the target 2 CPUs.

```sh
# Machine 10.0.0.11
BIND_ADDRESS=10.0.0.11 ./bench up mysql
# Machine 10.0.0.12
BIND_ADDRESS=10.0.0.12 ./bench up slow-service
# Machine 10.0.0.10; repeat with another target to switch
APP_CPUS=2 APP_CPUSET=0-1 \
BIND_ADDRESS=10.0.0.10 DB_HOST=10.0.0.11 SLOW_SERVICE_URL=http://10.0.0.12:9100/ \
  ./bench up app hypervel
# Machine 10.0.0.13
BIND_ADDRESS=10.0.0.13 ./bench up loadgen
TARGET_URL=http://10.0.0.10:18000 \
STATS_URLS="http://10.0.0.10:19200 http://10.0.0.11:19200 http://10.0.0.12:19200 http://10.0.0.13:19200" \
  ./bench run-remote hypervel
```

`STATS_URLS` lists every machine once. It must include the target machine: `run-remote` reads the CPU count of the
target there to set the number of [virtual users](#virtual-users).

`run-remote` tests one target per call, measures everything once instead of three times, and writes a report for that
target only. Repeat the call to see how much the results vary, and compare the reports of the targets yourself.

It does not restart the target. A blocking target still works through abandoned requests after `slow-io`, so run
`./bench up app` again before the next call. Set `DB_PORT` on the MySQL and target machines if 3306 is taken.

Each role uses all CPUs of its machine, unless `APP_CPUS`, `MYSQL_CPUS`, `K6_CPUS` or `AUX_CPUS` says otherwise. The
stats agents report these limits, so the report can tell when a service is saturated. `./bench down` stops every role on
the machine where you run it.

## What the report shows

- **The header** records what was run: versions, workers, open MySQL connections, load settings and the commit of this
  repository. Distributed mode cannot read the workers and connections of a remote target and shows "–".
- **QPS** counts only `200` responses. **Not served** counts failed and dropped requests.
- **Ranges** cover all repeats. Under a steady load, trust a difference in p99 or CPU only when the ranges do not
  overlap.
- **CPU** is a percentage of one core, from the Docker API once per second, while the load runs. **Throttled** is the
  share of scheduler periods in which the container hit its limit.
- **Memory** excludes reclaimable page cache, as `docker stats` does. **Idle** is measured before the first request.
- **Notes** warn about results you should not take at face value:
  - MySQL, k6 or the slow service was saturated: the number is a lower bound.
  - The target was not limited by its CPU: something else held it back. If that was k6, the number is a lower bound. If
    all workers of a blocking target were waiting for MySQL, it is not: more load would only add latency.
  - Throughput drifted by more than 10%, or processes restarted. Distributed mode cannot see restarts. After a run, look
    for processes that ran out of memory on the target machine: `sudo journalctl -k | grep "Killed process"`.

## Same baseline for every target

`./bench verify` fails when a target breaks one of these rules. `./bench audit` prints the SQL, headers, sizes and
connections of each target, so you can compare them yourself.

- No global or route middleware. Rust and Go drop their default stack as well. Symfony has none; only the listeners
  that routing needs remain.
- ORM records are turned into JSON by the framework's own serialization, which is Symfony Serializer for Symfony.
- The query builder and JSON responses are byte-identical. ORM responses keep each framework's own envelope and
  timestamp format, so their sizes differ slightly (12.2–13.8 KB).
- Each route runs the same number of queries: 3, 2, 1 and 1.
- PHP targets run with the JIT on.

Frameworks, PHP and MySQL keep their defaults, except for these settings:

| Setting | Here | Why |
| --- | --- | --- |
| Workers | 1 per CPU, or 4 for blocking targets | See [Workers](#workers) |
| Swoole reactor threads | 1 per CPU | Same for every Swoole target. Octane starts one per worker by default |
| Octane task workers | `--task-workers=0` | Octane starts one per CPU by default; no other target has any. One idle task worker remains |
| Worker recycling (Hypervel, Octane) | Off | By default Hypervel restarts a worker after 100,000 requests and Octane after 500, so workers would restart again and again under load. The other targets never do |
| Octane `clear_opcache` | `false` | By default Octane resets OPcache when a worker starts. That kept most files out of OPcache and the JIT here |
| `SERVER_MAX_CONNECTIONS` (Rust, Go) | 100,000 | The default of 8,192 would cap `slow-io` at 1,638 QPS. Hypervel allows 100,000 coroutines |
| `GOMEMLIMIT` (Go) | 80% of the container memory | Go does not see the limit of the container, and with the higher connection limit above it could run out of memory before it collects garbage. The other 20% is for memory that Go does not manage, such as socket buffers. `GOGC` keeps its default |
| OPcache `file_update_protection` (PHP) | 0 | OPcache would skip the caches that are written at startup |
| OPcache `validate_timestamps` (PHP) | 0 | The code does not change while a container runs, as in production |
| OPcache sizes and `memory_limit` (PHP) | 256 MB for scripts, 32 MB for strings, 128 MB for the JIT, 30,000 files, 512 MB per process | Large enough that no limit affects a result |
| MySQL | No binary log, no performance schema, 512 MB buffer pool, 2,000 connections | MySQL is not under test, so it should use little CPU. The same for every target |
| Doctrine access (Symfony) | Through `ManagerRegistry` | An injected entity manager keeps entities between requests and skips a query |

### Workers

Every target gets the same CPUs and memory, and enough workers to use them. The number of workers differs, because a
worker does not mean the same everywhere:

| Targets | While a request waits | Workers per CPU |
| --- | --- | ---: |
| `hypervel`, `laravel-rust`, `laravel-go` | The worker serves other requests | 1 |
| `laravel-octane`, `symfony-swoole` | The worker is blocked | 4 |

- **One worker that never blocks can use a whole CPU.** More would only take turns on it. One per CPU is also the usual
  default of these runtimes.
- **A blocking worker leaves its CPU idle** while it waits for MySQL, so it needs others to fill the gap. How many
  depends on how long a request waits compared with its CPU time. MySQL is close and the queries are short here, so a
  few are enough. An application that waits longer needs more, and each one costs memory.
- **The numbers are the same in every scenario** and are not tuned for one of them.

A worker is a Swoole worker process, a Tokio worker thread, or one of the threads that `GOMAXPROCS` allows to run Go
code at the same time. `WORKERS_PER_CPU` in the Dockerfile of each app sets the number. `SERVER_WORKERS` replaces it
with a total for every target, for example to test other numbers. Compare results only when they used the same numbers.

## Open file limits

Containers get `nofile=1048576`, which is the kernel's default maximum (`fs.nr_open`). A container does not start on a
host where that maximum is lower. With 24,000 open requests in `slow-io`, a target holds about 48,000 sockets, and some
Linux hosts default to a soft limit of 1,024. The target and the slow service also raise `somaxconn`, and the target and
k6 widen the local port range. The target also reuses ports in `TIME_WAIT`, because Laravel Go closes most connections
to the slow service after one request.

## Layout

```text
apps/       one directory per framework
services/   slow-service (Rust) and stats-agent (Bun)
database/   schema and seed: 10 authors, 200 chirps
k6/         the workload
deploy/     compose files: services.yml plus all-in-one.yml or distributed.yml, and setup-host.sh
report/     verification and report scripts (Bun)
docker/     shared PHP image and entrypoint
```

The apps themselves use no `.env` file. Each container generates its own `APP_KEY` when it starts.
