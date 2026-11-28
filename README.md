# Fintech Demo: a wallet that never loses or invents money

A small but complete money-movement system: a **Laravel wallet core** with a double-entry ledger, a **Node/TypeScript USSD service** that lets a customer check a balance and send money from a feature phone, and a **Node/TypeScript payment gateway** that fronts multiple payment providers. A mutual-fund units ledger completes the picture.

Everything runs locally. Telcos and payment providers are simulated, so you can run the whole thing on a laptop with no accounts or API keys.

> **Status: work in progress.** The wallet core and the USSD service are finished. The gateway service is partly built. The fund ledger and the full Docker deployment are planned. [Project status](#project-status) says exactly what works today.

---

## Why this project exists

Most demo apps show that a developer can make screens. This one shows the part of fintech that is hard and unglamorous: **moving money correctly when the network is unreliable.**

Real systems get duplicate webhooks, retried requests, dropped USSD sessions, two people paying the same account at once, and providers that time out after they have already taken the money. The goal here is a system where:

- a retry never moves money twice,
- a duplicate callback never credits twice,
- concurrent requests never overdraw an account,
- a timeout never makes the system lie about what happened,
- and every one of those claims is covered by a test.

I wrote the architecture and a 120-task build plan first, then built it one task at a time. Each task is a small commit (`T##: title`), written test-first, so the git history shows how the system grew.

## What it demonstrates

| Skill | Where to look |
|---|---|
| **Ledger design.** Double-entry records, integer money, append-only entries | `laravel-wallet/app/Services/LedgerService.php`, `app/Support/Money.php` |
| **Concurrency control.** Row locks in a fixed order, a database `CHECK` as a backstop | `LedgerService.php`, `tests/Feature/ConcurrencyTest.php` |
| **Idempotency.** Key claimed before the handler runs, only 2xx stored, mismatches rejected | `app/Http/Middleware/EnsureIdempotency.php`, `tests/Feature/IdempotencyTest.php` |
| **Service boundaries.** Only the wallet touches balances, the others call its API with a service token | `ussd-service/src/clients/walletClient.ts` |
| **Defensive HTTP clients.** Typed errors, timeouts, no redirects, response validation | `ussd-service/src/clients/walletClient.ts` |
| **Stateful protocol handling.** USSD menus over a stateless callback, duplicate-callback guard | `ussd-service/src/menu/`, `src/session/dedupeGuard.ts` |
| **Integration design.** Adapter interface, status normalisation, transition rules, provider failover | `gateway-service/src/adapters/`, `src/core/status.ts`, `src/core/router.ts` |
| **Database discipline.** Migrations, unique constraints as the source of truth, `bigint` handling | `gateway-service/migrations/`, `src/*Repository.ts` |
| **Testing strategy.** Real Postgres, isolated schemas, fake clocks, concurrency tests | `gateway-service/tests/`, `laravel-wallet/tests/` |
| **Honest engineering.** Known limitations are written down, not hidden | [Known limitations](#known-limitations) |

### A 10-minute tour for a reviewer

1. Read [System architecture](#system-architecture) and [Technical choices and trade-offs](#technical-choices-and-trade-offs).
2. Open `LedgerService.php` and `EnsureIdempotency.php`. They are the heart of the money-safety story.
3. Run the wallet and USSD tests (see [Testing](#testing)).
4. Run `scripts/ussd-sim.sh` to watch a full USSD transfer, then re-run it with the same `SESSION_ID` to see that a replay doesn't send money twice.
5. Skim the commit history: one small, tested commit per task.

---

## Project status

| Part | State | Notes |
|---|---|---|
| Repo, Docker (Postgres 16, Redis 7), env template | Done | |
| **Wallet core** (Laravel 12) | Done | Accounts, double-entry ledger, transfers, idempotency, service-token auth, funding credit endpoint, async notifications |
| **USSD service** (Node, TypeScript) | Done | Balance and transfer flows, Redis sessions, duplicate-callback guard, simulator script. The "Buy units" menu item is a placeholder |
| **Gateway service** | In progress | Done: config, database and migrations, repositories, status rules, adapter interface, two mock providers, router with failover, `POST /charges`. Next: verify route, webhook signatures, webhook processor, wallet funding call, mock controls |
| **Mutual fund units ledger** | Planned | Funds, NAVs, orders, unit entries, holdings, pricing, redemption |
| **Full Docker deployment, end-to-end scripts** | Planned | Dockerfiles, one-command `docker compose up`, three end-to-end scripts |

The full task list is in [`fintech-demo-build-plan.md`](fintech-demo-build-plan.md).

---

## Quick start

### Prerequisites

PHP 8.2+ with Composer and the `phpredis` extension (developed on PHP 8.5), Node.js 22.12+, and Docker with the Compose plugin.

### 1. Infrastructure and environment

```bash
git clone <this-repo> fintech-demo && cd fintech-demo
cp .env.example .env              # then edit the values, see "Configuration"
docker compose up -d postgres redis
```

This creates three databases: `wallet`, `wallet_test` and `gateway`.

### 2. Wallet (port 8000)

```bash
cd laravel-wallet
composer install
cp .env.example .env              # use the SAME SERVICE_TOKEN as the root .env
php artisan key:generate
php artisan migrate
php artisan db:seed --class=SystemAccountsSeeder
php artisan serve                 # http://localhost:8000
```

### 3. USSD service (port 3001)

```bash
cd ussd-service
npm install
npm run dev                       # reads ../.env
```

### 4. Gateway service (port 3002)

```bash
cd gateway-service
npm install
npm run migrate                   # applies the numbered SQL files in migrations/
npm run dev
```

### 5. Try it

```bash
scripts/ussd-sim.sh               # a complete USSD transfer, step by step
SESSION_ID=<same-id> scripts/ussd-sim.sh   # replay the same session: still one transfer
curl -i -X POST http://localhost:3002/charges -H 'Content-Type: application/json' \
  -d '{"reference":"try-1","amountMinor":100000,"currency":"NGN"}'
```

### Configuration

| Variable | Used by | Purpose |
|---|---|---|
| `DB_*` | wallet | Wallet database connection |
| `DATABASE_URL` | gateway | Gateway database connection (the `gateway` database) |
| `REDIS_URL` | wallet, ussd | Sessions, duplicate guard, job queue |
| `SERVICE_TOKEN` | wallet, ussd, gateway | Shared secret for service-to-service calls. Must be identical everywhere |
| `WEBHOOK_SECRET` | gateway | HMAC secret for verifying provider webhooks |
| `WALLET_URL` | ussd, gateway | Where the wallet API lives |
| `USSD_PORT`, `GATEWAY_PORT` | ussd, gateway | Listening ports (3001, 3002) |
| `PRIMARY_PROVIDER` | gateway | Optional. Which provider takes new charges. Defaults to `mockpaya` |

---

## System architecture

### The shape of the system

```mermaid
flowchart LR
    subgraph Outside["Outside world (simulated locally)"]
        Telco["USSD gateway or telco<br/>scripts/ussd-sim.sh"]
        PayA["MockPayA"]
        PayB["MockPayB"]
    end
    subgraph Edge["Node.js and TypeScript edge services"]
        USSD["ussd-service<br/>:3001"]
        GW["gateway-service<br/>:3002"]
    end
    subgraph Core["PHP and Laravel core"]
        Wallet["laravel-wallet :8000<br/>accounts, ledger, transfers"]
        Worker["queue worker<br/>notifications"]
    end
    subgraph State["State"]
        PGW[("Postgres<br/>wallet DB")]
        PGG[("Postgres<br/>gateway DB")]
        Redis[("Redis")]
    end
    Telco -->|"POST /ussd"| USSD
    USSD -->|"HTTP, service token,<br/>Idempotency-Key"| Wallet
    GW -->|"charge, verify"| PayA
    GW -->|"charge, verify"| PayB
    PayA -.->|"signed webhooks (in progress)"| GW
    PayB -.->|"signed webhooks (in progress)"| GW
    GW -.->|"funding credit (in progress)"| Wallet
    USSD -->|"sessions, dedupe"| Redis
    Wallet -->|"job queue"| Redis
    Worker --> Redis
    Wallet --> PGW
    GW --> PGG
```

Solid arrows work today. Dashed arrows are the parts still being built.

### How the services talk to each other

| From | To | How | Why |
|---|---|---|---|
| Telco | `ussd-service` | `POST /ussd`, answered with `CON ...` (continue) or `END ...` (finish) | The standard USSD callback shape |
| `ussd-service` | `laravel-wallet` | HTTP/JSON, `Authorization: Bearer <service token>` where required, `Idempotency-Key` on every transfer | The wallet is the only thing allowed to move money |
| `gateway-service` | `laravel-wallet` | HTTP/JSON with the service token, one internal endpoint: funding credit | A confirmed payment becomes a ledger entry, exactly once |
| `gateway-service` | Payment providers | Through an adapter interface (`charge`, `verify`, ...) | Each provider speaks a different dialect; the rest of the system sees one |
| Payment providers | `gateway-service` | Signed webhooks | Providers tell us when a payment settles |
| Wallet | Redis queue | Notification job, dispatched after commit | A failed notification must never undo a transfer |

Three rules keep the design simple:

1. **Only the wallet owns balances.** The Node services never touch the wallet database. They call its API.
2. **Every money-moving call carries a unique reference.** That reference is the idempotency key, so retrying never repeats the effect.
3. **Webhooks and USSD callbacks are untrusted and repeatable.** Both are deduplicated.

### Flow A: a USSD transfer (built)

```mermaid
sequenceDiagram
    autonumber
    participant T as Telco (simulator)
    participant U as ussd-service
    participant R as Redis
    participant W as laravel-wallet
    participant D as Postgres (wallet)
    T->>U: POST /ussd with sessionId, phone, text = 2*0809...*1000*1
    U->>R: SET NX dedupe key for this session, TTL 120 s
    alt key already claimed
        R-->>U: not set
        U-->>T: the stored answer, or "Request already received"
    else first delivery
        U->>W: POST /api/transfers, Idempotency-Key = ussd-sessionId-transfer
        W->>D: lock both accounts (lowest id first), write debit and credit, commit
        W-->>U: 201 transfer
        U->>R: store the answer
        U-->>T: END Transfer successful
    end
```

The telco resends the whole accumulated input (`text`) on every step, so each step simply reads the entries in order. Nothing executes until the final confirm. If the session drops before confirm, the Redis state expires and nothing happened.

There are **two independent guards** against a duplicate confirm: the Redis `SET NX` marker stops the second callback before it reaches the wallet, and the wallet's own idempotency key stops it even if Redis forgot.

### Flow B: funding through a payment provider (partly built)

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller
    participant G as gateway-service
    participant P as Mock provider
    participant GD as Postgres (gateway)
    participant W as laravel-wallet
    participant WD as Postgres (wallet)
    C->>G: POST /charges with reference, amount, currency
    G->>P: charge using the same reference
    G->>GD: insert the charge as pending (unique reference)
    G-->>C: 201 with the reference
    Note over P,WD: Everything below is still in progress
    P->>G: POST /webhooks/provider (signed)
    G->>G: verify the HMAC signature
    G->>GD: store the raw event (unique provider and event id)
    G-->>P: 200 at once, duplicates also get 200
    G->>GD: match the pending charge, check amount, currency and status change
    G->>W: POST /api/internal/funding/credit with the reference
    W->>WD: insert transfer with unique reference and ledger entries, one transaction
    W-->>G: 200 (a repeat returns the original, no second credit)
```

Duplicates are stopped in three places: a unique index on `(provider, event_id)` rejects a repeated webhook, the status rules refuse to move a settled charge backwards, and the wallet's unique funding reference makes the credit happen once even if everything upstream misbehaves.

### Where state lives

| State | Location | Notes |
|---|---|---|
| Balances, ledger, transfers, idempotency records | Postgres `wallet` database | Only Laravel reads and writes it. The ledger is append-only |
| Raw webhook events, gateway transactions | Postgres `gateway` database | Owned by `gateway-service` |
| USSD session and confirm state | Redis, `ussd:session:{sessionId}`, TTL about 120 s | Temporary by design |
| USSD duplicate guard | Redis, `ussd:dedupe:{sessionId}:{step}`, short TTL | `SET NX` |
| Notification jobs | Redis queue | Run by a Laravel worker |

### API surface

**Wallet (`:8000`)**: `POST /api/accounts` · `GET /api/accounts/{id}` · `GET /api/accounts/by-owner/{ownerRef}` · `GET /api/accounts/{id}/entries` · `POST /api/transfers` (requires `Idempotency-Key`) · `GET /api/transfers/{reference}` · `POST /api/internal/funding/credit` (service token) · `GET /up`

Errors are always `{ "message": "...", "code": "..." }` with stable codes such as `insufficient_funds`, `idempotency_key_required`, `idempotency_key_mismatch`, `idempotency_key_in_flight` and `reference_conflict`.

**USSD service (`:3001`)**: `POST /ussd` · `GET /health`

**Gateway (`:3002`)**: `GET /health` · `POST /charges` (built). Planned: charge verification, `POST /webhooks/{provider}`, dev-only controls that fire duplicate and out-of-order webhooks.

---

## Infrastructure architecture

> **This is the target deployment.** Today the repository ships Docker Compose for Postgres and Redis only, and the three services run on the host. Dockerfiles and the full Compose file are the next delivery phase. This section describes how I would run it on a server, and the choices are deliberate: one machine, one network, one public door.

### The picture

```mermaid
flowchart TB
    Telco["Telco USSD gateway"]
    Providers["Payment providers"]
    Clients["API clients"]
    Store[("Object storage<br/>off-host backups")]
    subgraph Host["One VM (for example Ubuntu 24.04 LTS, 2 vCPU, 4 GB)"]
        FW["Firewall: ports 80 and 443 only"]
        Proxy["Caddy or nginx<br/>TLS, rate limits, IP allow-lists"]
        subgraph Net["Docker network: backend (no published ports)"]
            USSD["ussd-service :3001"]
            GW["gateway-service :3002"]
            Wallet["laravel-wallet :8000"]
            Worker["queue worker"]
            PG[("Postgres 16<br/>databases: wallet, gateway")]
            Redis[("Redis 7<br/>append-only file on")]
        end
        Vol[("Named volumes<br/>pgdata, redisdata")]
    end
    Telco -->|"HTTPS /ussd"| FW
    Providers -->|"HTTPS /webhooks/*"| FW
    Clients -->|"HTTPS /charges"| FW
    FW --> Proxy
    Proxy -->|"/ussd"| USSD
    Proxy -->|"/webhooks, /charges"| GW
    USSD -->|"http://wallet:8000"| Wallet
    GW -->|"http://wallet:8000"| Wallet
    GW -->|"outbound HTTPS"| Providers
    Wallet --> PG
    GW --> PG
    Worker --> PG
    USSD --> Redis
    Wallet --> Redis
    Worker --> Redis
    PG --- Vol
    Redis --- Vol
    PG -.->|"nightly dump"| Store
```

### The design in four sentences

1. **One public door.** Only the reverse proxy publishes ports. It terminates TLS and routes just three paths: `/ussd` to the USSD service, and `/webhooks/*` and `/charges` to the gateway.
2. **The wallet has no public route at all.** It is reachable only from inside the Docker network, and only the USSD and gateway services call it, with the service token. The most sensitive component is the least exposed.
3. **Containers find each other by name.** On a Compose network a service is reachable at its service name, so `WALLET_URL=http://wallet:8000`, `DATABASE_URL=postgres://...@postgres:5432/gateway` and `REDIS_URL=redis://redis:6379`. Nothing is hard-coded to an IP address.
4. **State sits on named volumes** and is backed up off the machine, so the containers themselves can be thrown away and rebuilt.

### Setting up the server

Steps for a fresh Ubuntu 24.04 VM (a 2 vCPU, 4 GB instance is plenty for a demo):

```bash
# 1. Harden the machine: key-only SSH, a non-root deploy user, a firewall
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
sudo apt-get install -y unattended-upgrades

# 2. Install Docker Engine with the Compose plugin (from Docker's apt repository)

# 3. Fetch the code and create the production environment
git clone <this-repo> /opt/fintech-demo && cd /opt/fintech-demo
cp .env.example .env              # then replace every secret:
openssl rand -hex 32              # use for SERVICE_TOKEN, WEBHOOK_SECRET, DB passwords

# 4. Start everything
docker compose up -d --build

# 5. One-off setup (the first time, and after each release that adds migrations)
docker compose exec wallet php artisan migrate --force
docker compose exec wallet php artisan db:seed --class=SystemAccountsSeeder --force
docker compose exec gateway npm run migrate

# 6. Check health
curl -fsS https://demo.example.com/ussd -o /dev/null -w '%{http_code}\n'
docker compose ps
```

A sketch of the Compose file I would use (illustrative: the images arrive with the Dockerfiles):

```yaml
services:
  proxy:
    image: caddy:2
    ports: ["80:80", "443:443"]            # the only published ports
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile:ro", "caddy_data:/data"]
    depends_on: [ussd, gateway]
  wallet:
    build: ./laravel-wallet
    env_file: .env
    expose: ["8000"]                        # visible to other containers, not the host
    depends_on: { postgres: { condition: service_healthy }, redis: { condition: service_started } }
    healthcheck: { test: ["CMD", "curl", "-f", "http://localhost:8000/up"] }
  queue:
    build: ./laravel-wallet
    command: php artisan queue:work --tries=3
    env_file: .env
    depends_on: [wallet]
  ussd:
    build: ./ussd-service
    env_file: .env
    expose: ["3001"]
    depends_on: [wallet, redis]
  gateway:
    build: ./gateway-service
    env_file: .env
    expose: ["3002"]
    depends_on: { postgres: { condition: service_healthy }, wallet: { condition: service_started } }
  postgres:
    image: postgres:16
    volumes: ["pgdata:/var/lib/postgresql/data", "./db-init:/docker-entrypoint-initdb.d:ro"]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U postgres"] }
  redis:
    image: redis:7
    command: redis-server --appendonly yes   # keep queued jobs across restarts
    volumes: ["redisdata:/data"]
volumes: { pgdata: {}, redisdata: {}, caddy_data: {} }
```

And the proxy, which is the whole public surface:

```
demo.example.com {
    handle /ussd*      { reverse_proxy ussd:3001 }
    handle /webhooks/* { reverse_proxy gateway:3002 }
    handle /charges*   { reverse_proxy gateway:3002 }   # see the note on authentication below
    handle             { respond 404 }
}
```

### Operational decisions

| Concern | Choice |
|---|---|
| **Secrets** | Environment file on the server, generated with `openssl rand -hex 32`, never committed. Next step up: Docker secrets or a cloud secret manager, with rotation |
| **Webhook trust** | The provider's request is checked with an HMAC signature before anything is stored. The proxy can also allow-list the provider's IP ranges |
| **Telco trust** | `/ussd` can be restricted to the telco's IP ranges at the proxy |
| **Gateway `/charges`** | **Not authenticated yet.** Until service-token checks are added, keep it off the public proxy or restrict it by IP |
| **Migrations** | Run once per release, before the new containers take traffic. They must be backward compatible so old and new code can overlap briefly |
| **Health checks** | The wallet answers `/up`, the Node services answer `/health`. Compose waits on database health before starting dependants |
| **Backups** | Nightly `pg_dump` of both databases to object storage, plus a periodic restore test. A backup you have never restored is a hope, not a backup |
| **Redis durability** | Append-only file on, because the Laravel queue lives there. Sessions are disposable, queued notifications are not |
| **Updates** | `git pull && docker compose up -d --build`. The Node services are stateless and restart in seconds |

### How it would grow

The Node services keep no state in memory that matters, so they scale horizontally behind a load balancer. The wallet scales the same way, because correctness is enforced by the database (row locks, unique constraints), not by process memory. The first steps from demo to production are: managed Postgres with a read replica and PgBouncer, a separate Redis for sessions and for the queue, and a second host behind a load balancer. (One caveat: the gateway's provider-health state is per process, see [Known limitations](#known-limitations).)

---

## Technical choices and trade-offs

### Principles

1. **Make the database the referee.** Unique constraints and row locks decide races. Application checks are a convenience, never the only defence.
2. **Retries must be safe by construction.** Every money-moving call has a reference, and every reference is idempotent.
3. **Be explicit about unknowns.** When the system can't tell whether money moved, it says so. It never guesses.
4. **Keep the money path small and boring.** Anything fancy lives at the edges.
5. **Prove it with tests.** A safety property that isn't tested is just a belief.

### Decision log

| Decision | Why | Trade-off accepted |
|---|---|---|
| **Laravel for the wallet, Node/TypeScript for the edge** | The ledger is the part that must be boring and correct. Laravel gives mature transactions, migrations, queues and testing. USSD and gateway code is I/O-heavy and shaped by external payloads, where TypeScript's types and fast test runs help | Two languages and two toolchains to maintain, in exchange for each piece using the right tool |
| **Separate services, not a monolith** | Clear ownership: only the wallet can change a balance. A bug in the USSD menu can't corrupt the ledger | Network hops, more moving parts, and a retry story is required between services |
| **Double-entry ledger** | Every transfer writes a debit and a credit, so the books always balance and any balance can be re-derived from entries | More rows and slightly more complex reads than a single `balance` column (which is also kept, for speed) |
| **Money as integers in kobo, never floats** | Floats cannot represent most decimal amounts exactly. Integers can | Amounts must be converted at the edges. The gateway also converts Postgres `bigint` (returned as a string by the driver) and refuses values a JavaScript number can't hold exactly |
| **Pessimistic locking, always in ascending account-id order** | A fixed lock order means two opposite transfers can't deadlock. A database `CHECK` (`allow_negative OR balance_minor >= 0`) backs it up | Hot accounts serialise their writes. Fine for a wallet, and the safe choice for money |
| **Idempotency middleware that claims the key first** | The key is inserted (unique) before the handler runs, so a duplicate request can't start a second run. Only 2xx responses are stored, failures release the key so the caller can retry. Same key with a different body is a 422 | A crashed request leaves its key locked (no expiry yet). Documented below |
| **Reference doubles as the idempotency key** | One concept for callers. `ussd-{sessionId}-transfer` is both the transfer reference and the key | A same-reference race on `POST /api/transfers` is not closed separately. A deliberate decision, since clients send the same value for both |
| **Funding credit keyed by a unique reference** | A duplicate webhook can't credit twice, even if every upstream guard fails. A replay with a different amount or account is a 409, not silently accepted | The caller must always supply a stable reference |
| **Postgres unique indexes as the dedupe authority** | `(provider, event_id)` for webhook events and `reference` for charges survive restarts and work across several instances. Inserts use `ON CONFLICT DO NOTHING`, so a race has exactly one winner | One database round-trip per event instead of an in-memory check |
| **Redis for USSD state, with TTLs** | Sessions are short-lived and disposable. `SET NX` gives a cheap, atomic duplicate guard | Losing Redis loses in-flight sessions. That is safe, because nothing executes before confirm and the wallet's idempotency key is the second guard |
| **Timeout means "status unknown", not "failed"** | A transfer that timed out may have gone through. Telling the customer to check their balance is truthful. "Failed" would invite a duplicate | Slightly less tidy wording for the user. Honesty beats tidiness when money is involved |
| **Adapter interface plus normalised statuses** | The rest of the gateway sees three statuses (`pending`, `success`, `failed`) whatever the provider calls them. Adding a provider means writing one adapter | The mapping is lossy, so the provider's raw status word is kept in its own column |
| **Status transition rules** | A settled charge never goes back to `pending`, so a late or out-of-order webhook can't undo a success | Same-state "transitions" are ignored too. A repeated `success` is a no-op |
| **Provider failover: 3 consecutive failures, cooldown, then one trial** | A simple circuit breaker keeps charges flowing when one provider is down, and a single failed trial re-trips it so a broken provider isn't hammered | State is in memory and per process. And failover with real providers needs care (see below) |
| **Webhook body stored as `text`, not `jsonb`** | The HMAC signature is computed over the exact bytes received. `jsonb` would normalise whitespace and key order and break re-verification | Querying fields inside the payload needs a cast |
| **Raw SQL with thin repositories, not an ORM, in the gateway** | The SQL is visible and reviewable, and there is very little of it | Manual row-to-object mapping |
| **A small custom migration runner** | About 40 lines of code, one transaction per file, and a tracking table. No framework to learn | No rollbacks and no advisory lock. Acceptable for a demo, not for a team |
| **In-process mock providers and telco** | The whole system runs offline with no sandbox accounts, so a reviewer can run it in minutes | Not proof against real provider quirks. The adapter boundary is where real ones would plug in |
| **Tests run against a real Postgres in throwaway schemas** | Constraints, locks and `ON CONFLICT` behave exactly as in production, which mocks can't show | Slower tests and a running database required |
| **Test-first, one small task per commit** | Every behaviour has a test that failed first. The history is easy to review | Slower to start than writing code freely |

### Known limitations

These are real, and I would rather you read them here than discover them:

- **Idempotency keys have no stale-lock expiry.** A request that crashes mid-flight leaves its key locked until cleaned up.
- **A transfer reference containing `/` cannot be fetched** with `GET /api/transfers/{reference}`. The gateway avoids the problem by restricting charge references to URL-safe characters.
- **The gateway's `/charges` has no authentication yet.** The service token exists in the configuration but is not checked there.
- **Provider health is held in memory, per process.** With several gateway instances each one learns separately.
- **Failover across real providers could double-charge** if the first provider took the payment and then timed out. The mocks de-duplicate by reference, real providers may not.
- **An orphaned charge is possible** if the gateway database write fails after the provider accepted the charge. A reconciliation job would catch it (see below).
- **Everything external is simulated.** No real telco or payment provider has been connected.

---

## Testing

```bash
# Wallet: unit and feature tests, including the concurrency tests. Uses the wallet_test database.
cd laravel-wallet && php artisan test

# USSD service: needs Redis running
cd ussd-service && npm test && npx tsc --noEmit

# Gateway: needs Postgres running and DATABASE_URL set (the root .env is read automatically)
cd gateway-service && npm test && npx tsc --noEmit
```

What the tests prove:

- **Wallet:** a transfer succeeds, insufficient funds is rejected, ledger debits equal credits, the same idempotency key returns the same response, the same key with a different body returns 422, and parallel debits on one account never overdraw it.
- **USSD:** the menu flows, a duplicate confirm callback executes once, an expired session returns a safe message, and the wallet client handles every failure type (timeout, unreachable, 4xx, 5xx, malformed response).
- **Gateway:** migrations apply once and only once, repositories behave under simultaneous inserts (one winner), status rules cover every pair, both providers normalise to the same statuses, failover and recovery are checked with a fake clock, and `POST /charges` is checked for validation, repeats, conflicts, simultaneous requests and provider failures.

The gateway tests create a temporary schema for each run and drop it afterwards, so they never touch real data. They run one file at a time, so on a slow disk the suite can take a minute or more.

---

## Repository layout

```
fintech-demo/
├── docker-compose.yml          Postgres and Redis today, the full stack in the delivery phase
├── .env.example
├── db-init/                    creates the wallet, wallet_test and gateway databases
├── laravel-wallet/             the source of truth for money
│   ├── app/Http/Controllers/Api/      accounts, transfers, internal funding credit
│   ├── app/Http/Middleware/           EnsureIdempotency, ServiceTokenAuth
│   ├── app/Services/                  LedgerService, TransferService (FundService planned)
│   ├── app/Jobs/                      SendTransactionNotification
│   └── tests/Feature/
├── ussd-service/               USSD menus, Redis sessions, wallet client
│   ├── src/menu/  src/session/  src/clients/walletClient.ts
│   └── tests/
├── gateway-service/            payment gateway
│   ├── src/adapters/                  GatewayAdapter, MockPayA, MockPayB
│   ├── src/core/                      status rules, provider router
│   ├── src/routes/                    charges (webhooks and verify planned)
│   ├── migrations/                    numbered SQL files
│   └── tests/
├── scripts/                    ussd-sim.sh and, later, the end-to-end scripts
├── fintech-demo-architecture.md
└── fintech-demo-build-plan.md
```

---

## What I would add with more time

**Finish the story**
- **Webhook pipeline:** signature verification, the processor, the wallet funding call and dev-only controls for duplicate, delayed and out-of-order webhooks.
- **Mutual fund units ledger:** NAV publishing, order pricing with exact decimals, redemption, and a "Buy units" USSD flow.
- **One-command deployment:** Dockerfiles, the full Compose file and three end-to-end scripts, including "fire the same webhook four times and see one credit".

**Money-safety hardening**
- **Payouts with timeout handling:** on a timeout, stay `pending`, ask the provider for the status with the same reference, and never send a new payout.
- **Daily reconciliation:** compare wallet funding entries with gateway transactions and report matched, missing in wallet and missing in gateway.
- **Stale-lock expiry** for idempotency keys, and closing the same-reference race on transfers.
- **Retry with backoff and a dead-letter queue** for failed webhook processing (the `attempts` column is already there).
- **A transactional outbox** so events and notifications can never be lost between the database commit and the queue.
- **Property-based tests** that throw random sequences of operations at the ledger and assert the books always balance.

**Security**
- **Authentication on every gateway route**, mutual TLS between services, and per-service tokens instead of one shared secret.
- **Replay protection on webhooks** (signed timestamps) and IP allow-lists at the proxy.
- **Secrets from a manager** (not an environment file), with rotation, plus an audit log of who did what.

**Operations and scale**
- **Observability:** structured logs with a request id carried across services, metrics (transfer latency, failures, queue depth), traces, and alerts.
- **CI pipeline:** run all three test suites on every push, with container image builds and a security scan.
- **Infrastructure as code** (Terraform) and a path to Kubernetes, managed Postgres with a replica and PgBouncer, and separate Redis instances.
- **Shared provider health** (in Redis) so every gateway instance agrees on which provider is down.
- **Load tests** (k6) with numbers published for transfers per second under contention.

**Product**
- **Multi-currency with FX**, a trial-balance report, an admin UI, and real telco and provider sandbox integrations behind the existing adapter boundary.

---

## Documentation

- [`fintech-demo-architecture.md`](fintech-demo-architecture.md): the full design, component by component, with failure rules and the demo script.
- [`fintech-demo-build-plan.md`](fintech-demo-build-plan.md): the 120-task plan the commit history follows.