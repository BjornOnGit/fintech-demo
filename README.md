# Fintech Demo: a wallet that never loses or invents money

A small but complete money-movement system: a **Laravel wallet core** with a double-entry ledger, a **Node/TypeScript USSD service** that lets a customer check a balance and send money from a feature phone, and a **Node/TypeScript payment gateway** that fronts multiple payment providers and turns confirmed payments into wallet credits. A mutual-fund units ledger completes the picture.

Everything runs locally. Telcos and payment providers are simulated, so you can run the whole thing on a laptop with no accounts or API keys.

> **Status: feature complete.** The wallet core, the USSD service, the payment gateway, the mutual-fund units ledger and the one-command Docker deployment all work, and three end-to-end scripts prove the headline claims. What is left is a rehearsal of the demo. [Project status](#project-status) says exactly what works today.

---

## Why this project exists

Most demo apps show that a developer can make screens. This one shows the part of fintech that is hard and unglamorous: **moving money correctly when the network is unreliable.**

Real systems get duplicate webhooks, retried requests, dropped USSD sessions, two people paying the same account at once, and providers that time out after they have already taken the money. The goal here is a system where:

- a retry never moves money twice,
- a duplicate callback never credits twice,
- concurrent requests never overdraw an account,
- a late or out-of-order message never undoes a settled payment,
- a timeout never makes the system lie about what happened,
- and every one of those claims is covered by a test.

I wrote the architecture and a 120-task build plan first, then built it one task at a time. Each task is a small commit (`T##: title`), written test-first, so the git history shows how the system grew. For the safety-critical rules I also went one step further: I temporarily broke the code on purpose (for example, removing the clause that ignores duplicate events, or letting redirects through) to prove the tests really fail when the rule is broken.

## What it demonstrates

| Skill                                                                                                        | Where to look                                                                                 |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| **Ledger design.** Double-entry records, integer money, append-only entries                            | `laravel-wallet/app/Services/LedgerService.php`, `app/Support/Money.php`                  |
| **Concurrency control.** Row locks in a fixed order, a database `CHECK` as a backstop                | `LedgerService.php`, `tests/Feature/ConcurrencyTest.php`                                  |
| **Idempotency.** Key claimed before the handler runs, only 2xx stored, mismatches rejected             | `app/Http/Middleware/EnsureIdempotency.php`, `tests/Feature/IdempotencyTest.php`          |
| **Service boundaries.** Only the wallet touches balances, the others call its API with a service token | `ussd-service/src/clients/walletClient.ts`, `gateway-service/src/clients/walletClient.ts` |
| **Defensive HTTP clients.** Typed errors, timeouts, no redirects, response validation                  | both `walletClient.ts` files                                                                |
| **Stateful protocol handling.** USSD menus over a stateless callback, duplicate-callback guard         | `ussd-service/src/menu/`, `src/session/dedupeGuard.ts`                                    |
| **Webhook handling.** Signature over the raw bytes, store-then-acknowledge, dedupe by unique index     | `gateway-service/src/routes/webhooks.ts`, `src/core/signature.ts`                         |
| **Safe state machines.** Valid transitions only, enforced in one atomic database statement             | `gateway-service/src/core/status.ts`, `src/gatewayTransactionsRepository.ts`              |
| **Failure handling.** Atomic claim, wallet failure recorded, bounded retries, safe to repeat           | `gateway-service/src/core/webhookProcessor.ts`, `src/core/webhookRetry.ts`                |
| **Integration design.** Adapter interface, status normalisation, provider failover                     | `gateway-service/src/adapters/`, `src/core/router.ts`                                     |
| **Database discipline.** Migrations, unique constraints as the source of truth, `bigint` handling    | `gateway-service/migrations/`, `src/*Repository.ts`                                       |
| **Testing strategy.** Real Postgres, isolated schemas, fake clocks, concurrency tests, mutation checks | `gateway-service/tests/`, `laravel-wallet/tests/`                                         |
| **Exact decimal maths.** Fund units are `bcmath` strings truncated to 6 decimals, never floats           | `laravel-wallet/app/Services/FundService.php`                                             |
| **Fund units under concurrency.** Atomic holding upsert, a row lock per priced order, redemptions reserve units | `FundService.php`, `tests/Feature/Fund*Test.php`                                      |
| **Reproducible failure scenarios.** One script per scenario: duplicate webhook, replayed USSD confirm, fund flow | `scripts/e2e-*.sh`                                                                    |
| **Honest engineering.** Known limitations are written down, not hidden                                 | [Known limitations](#known-limitations)                                                        |

### A 10-minute tour for a reviewer

1. Read [System architecture](#system-architecture) and [Technical choices and trade-offs](#technical-choices-and-trade-offs).
2. Open `LedgerService.php` and `EnsureIdempotency.php`. They are the heart of the money-safety story.
3. Open `gateway-service/src/core/webhookProcessor.ts`, whose comments explain why the wallet is credited the way it is.
4. Run the tests (see [Testing](#testing)).
5. Start the stack with `docker compose up -d --build` and run the three end-to-end scripts under [Try it](#try-it): one payment webhook delivered four times credits the wallet once, a USSD transfer replayed from the start moves money once, and a fund purchase turns into exactly `amount / NAV` units.
6. Skim the commit history: one small, tested commit per task.

---

## Project status

| Part                                                 | State   | Notes                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo, Docker (Postgres 16, Redis 7), env template    | Done    |                                                                                                                                                                                                                                                                        |
| **Wallet core** (Laravel 13)                   | Done    | Accounts, double-entry ledger, transfers, idempotency, service-token auth, funding credit endpoint, async notifications                                                                                                                                                |
| **USSD service** (Node, TypeScript)            | Done    | Balance, transfer and buy-units flows, Redis sessions, duplicate-callback guard, simulator script                                                                                                                                                                       |
| **Gateway service** (Node, TypeScript)         | Done    | Charges with idempotent references, charge verification, two mock providers with failover, signed webhooks stored raw and deduplicated, a processor that validates events and credits the wallet, a retry script, and a dev-only control that fires duplicate webhooks |
| **Mutual fund units ledger** (Laravel)         | Done    | Funds, daily NAVs, subscription and redemption orders, a cutoff time, pricing with exact decimals, unit entries and holdings, a holdings endpoint                                                                                                                        |
| **Full Docker deployment, end-to-end scripts** | Done    | Dockerfiles, one-command `docker compose up`, three end-to-end scripts                                                                                                                                                                                                  |
| Demo rehearsal                                       | Next    | The five demo steps run end to end, with timings and rough edges written down in `docs/demo-notes.md`                                                                                                                                                                  |

At the time of writing the wallet has over 250 automated tests, the gateway over 440 and the USSD service over 440.

---

## Quick start

### Prerequisites

- **To run the stack:** Docker with the Compose plugin, plus `curl`, `jq`, `bc` and GNU `date` for the scripts (any Linux; on macOS install `coreutils`).
- **To run the services on your machine instead:** PHP 8.3+ with Composer and the `bcmath`, `pdo_pgsql` and `redis` (phpredis) extensions (developed on PHP 8.5), and Node.js 22.12+.

### Run everything in Docker (recommended)

```bash
git clone <this-repo> fintech-demo && cd fintech-demo
cp .env.example .env
sed -i "s|^APP_KEY=.*|APP_KEY=base64:$(openssl rand -base64 32)|" .env   # on macOS: sed -i ''
docker compose up -d --build
docker compose ps                 # after about a minute: postgres, wallet, ussd and gateway show "healthy"
```

That builds three images and starts the wallet, a queue worker, the USSD service, the gateway, a worker that processes webhooks every 15 seconds, Postgres and Redis. The wallet applies its migrations and seeds the system accounts and a demo fund (`DEMO-MMF`, cutoff 14:00) by itself; the gateway applies its own migrations. Host ports 5432, 8000, 3001 and 3002 must be free, so stop anything of your own on them first.

```bash
curl -s localhost:8000/up -o /dev/null -w 'wallet  %{http_code}\n'
curl -s localhost:3001/health            # USSD service
curl -s localhost:3002/health            # gateway
docker compose down                      # stop (add -v to also delete the data)
```

The values in `.env.example` (`SERVICE_TOKEN`, `WEBHOOK_SECRET`) work as they are for a local demo. Replace them with `openssl rand -hex 32` for anything shared. Then run the scripts under [Try it](#try-it).

### Run the services on your machine

Use this to develop or debug a single service. You need Postgres, and a Redis on `localhost:6379` (use your own, or `docker run -d -p 6379:6379 redis:7`). The Compose Redis is private to the containers and is not published on the host.

**1. Infrastructure and environment**

```bash
git clone <this-repo> fintech-demo && cd fintech-demo
cp .env.example .env              # then edit the values, see "Configuration"
docker compose up -d postgres
```

This creates three databases: `wallet`, `wallet_test` and `gateway`.

**2. Wallet (port 8000)**

```bash
cd laravel-wallet
composer install
cp .env.example .env              # use the SAME SERVICE_TOKEN as the root .env
# in laravel-wallet/.env set: DB_CONNECTION=pgsql  DB_HOST=127.0.0.1  DB_DATABASE=wallet
#                             DB_USERNAME=postgres  DB_PASSWORD=postgres
php artisan key:generate
php artisan migrate
php artisan db:seed --class=SystemAccountsSeeder
php artisan db:seed --class=FundSeeder
php artisan serve                 # http://localhost:8000
php artisan queue:work            # optional, in a second terminal: sends the notifications
```

**3. USSD service (port 3001)**

```bash
cd ussd-service
npm install
npm run dev                       # reads ../.env
```

**4. Gateway service (port 3002)**

```bash
cd gateway-service
npm install
npm run migrate                   # applies the numbered SQL files in migrations/
npm run dev
```

### Try it

Run the scripts from the repository root, with the stack running. Each creates its own accounts, so they can be run again and again. Each ends with `PASS` and exit code 0, or says what failed (exit code 1). Exit code 2 means the stack could not be used (not running, missing token, bad setting).

| Script                     | What it proves                                                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/ussd-sim.sh`      | Plays a full USSD transfer, one callback per screen. Run it again with the same `SESSION_ID` to replay the session: still one transfer           |
| `scripts/e2e-funding.sh`   | One payment webhook delivered 4 times credits the wallet once: the balance rises by exactly one credit                                          |
| `scripts/e2e-ussd.sh`      | A USSD transfer, then the whole session replayed: exactly one transfer exists                                                                    |
| `scripts/e2e-fund.sh`      | Subscribe to the fund, publish a NAV, read the holdings: the units equal amount ÷ NAV, computed in the script with `bc`                         |
| `scripts/e2e-lib.sh`       | Shared helpers for the e2e scripts. Sourced by them, not run directly                                                                            |

Settings are environment variables, listed at the top of each script (`--help` prints them): for example `AMOUNT_MINOR`, `NAV` and `FUND_CODE`. The scripts read `SERVICE_TOKEN` from the root `.env`. If you run the gateway by hand instead of in Docker, set `WEBHOOKS_CMD="npm --prefix gateway-service run webhooks:retry"` so the funding script can process the webhooks.

Two things to know about `scripts/e2e-fund.sh`: a fund has one NAV per date, so each run uses the next free date, and publishing a NAV prices every pending order up to that date, not only the script's own.

**A funding by hand, with the same payment webhook delivered four times** (the wallet and the gateway must both be running):

```bash
ACC=$(curl -s -X POST localhost:8000/api/accounts -H 'Content-Type: application/json' \
  -d '{"owner_ref":"08031234567"}' | jq -r .id)
curl -s http://localhost:8000/api/accounts/$ACC          # note balance_minor

# 1. Start a charge: the gateway charges the provider and remembers which account to credit
curl -s -X POST http://localhost:3002/charges -H 'Content-Type: application/json' \
  -d "{\"reference\":\"demo-1\",\"amountMinor\":100000,\"currency\":\"NGN\",\"accountId\":\"$ACC\"}"

# 2. Play the provider: a signed "success" webhook, delivered 4 times
curl -s -X POST http://localhost:3002/mock/mockpaya/fire -H 'Content-Type: application/json' \
  -d '{"reference":"demo-1","status":"success","times":4}'

# 3. Process what arrived: validate it, update the charge, credit the wallet
docker compose exec -T gateway node dist/webhooksRetry.js      # in Docker (it also runs every 15 s by itself)
# cd gateway-service && npm run webhooks:retry                 # when running the gateway by hand

curl -s http://localhost:8000/api/accounts/$ACC          # balance_minor is up by exactly 100000
```

You should see `deliveries: 4`, one event stored, and the balance rise by exactly 100000 kobo, not 400000. If the wallet is not running, the retry reports the event as failed with the reason, and you can run it again once the wallet is back.

### Configuration

| Variable                        | Used by                    | Purpose                                                                                                                              |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_KEY`                       | wallet (Docker)            | Laravel's encryption key. Required by `docker compose`. Generate it as shown in the quick start                                      |
| `DB_*`                          | wallet                     | Wallet database connection. On your machine you set them; in Docker, Compose sets them                                               |
| `DATABASE_URL`                  | gateway                    | Gateway database connection (must point at the `gateway` database). In Docker, Compose sets it                                      |
| `REDIS_URL`                     | ussd                       | USSD sessions and the duplicate guard. The wallet's queue uses the database by default (`QUEUE_CONNECTION=database`)                 |
| `SERVICE_TOKEN`                 | wallet, ussd, gateway, scripts | Shared secret for service-to-service calls. Must be identical everywhere                                                         |
| `WEBHOOK_SECRET`                | gateway                    | HMAC secret for signing and verifying provider webhooks                                                                              |
| `WALLET_URL`                    | ussd, gateway, scripts     | Where the wallet API lives. In Docker, Compose points the containers at `http://wallet:8000`                                         |
| `GATEWAY_URL`                   | scripts                    | Where the gateway lives                                                                                                              |
| `USSD_PORT`, `GATEWAY_PORT`     | ussd, gateway              | Listening ports (3001, 3002)                                                                                                         |
| `PRIMARY_PROVIDER`              | gateway                    | Optional. Which provider takes new charges. Defaults to `mockpaya`                                                                   |
| `NODE_ENV`                      | gateway, ussd              | `production` switches off the dev-only mock control endpoint. Compose defaults to `development` so the demo scripts work             |
| `APP_TIMEZONE`                  | wallet (Docker)            | Optional. Defaults to `Africa/Lagos` in Compose. It decides what the fund's 14:00 cutoff means                                       |
| `WEBHOOK_RETRY_SECONDS`         | Compose                    | Optional. How often the `webhooks` service processes received events. Defaults to 15                                                 |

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
        Job["webhook processor job<br/>npm run webhooks:retry"]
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
    PayA -->|"signed webhooks"| GW
    PayB -->|"signed webhooks"| GW
    Job -->|"funding credit"| Wallet
    USSD -->|"sessions, dedupe"| Redis
    Wallet -->|"job queue"| Redis
    Worker --> Redis
    Wallet --> PGW
    GW --> PGG
    Job --> PGG
```

### How the services talk to each other

| From                  | To                  | How                                                                          | Why                                                                       |
| --------------------- | ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Telco                 | `ussd-service`    | `POST /ussd`, answered with `CON ...` (continue) or `END ...` (finish) | The standard USSD callback shape                                          |
| `ussd-service`      | `laravel-wallet`  | HTTP/JSON, `Idempotency-Key` on every transfer                             | The wallet is the only thing allowed to move money                        |
| `gateway-service`   | Payment providers   | Through an adapter interface (`charge`, `verify`, ...)                   | Each provider speaks a different dialect, the rest of the system sees one |
| Payment providers     | `gateway-service` | Signed webhooks (`X-Signature`, HMAC-SHA256 over the raw body)             | Providers tell us when a payment settles                                  |
| Webhook processor job | `laravel-wallet`  | HTTP/JSON with the service token, one internal endpoint: funding credit      | A confirmed payment becomes a ledger entry, exactly once                  |
| Wallet                | Redis queue         | Notification job, dispatched after commit                                    | A failed notification must never undo a transfer                          |

Three rules keep the design simple:

1. **Only the wallet owns balances.** The Node services never touch the wallet database. They call its API.
2. **Every money-moving call carries a unique reference.** That reference is the idempotency key, so retrying never repeats the effect.
3. **Webhooks and USSD callbacks are untrusted and repeatable.** Both are deduplicated.

### Flow A: a USSD transfer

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

### Flow B: funding through a payment provider

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller
    participant G as gateway-service
    participant P as Mock provider
    participant GD as Postgres (gateway)
    participant J as processor job
    participant W as laravel-wallet
    participant WD as Postgres (wallet)
    C->>G: POST /charges with reference, amount, currency, accountId
    G->>P: charge using the same reference
    G->>GD: insert the charge as pending (unique reference)
    G-->>C: 201 with the reference
    P->>G: POST /webhooks/provider (signed)
    G->>G: verify the HMAC signature over the raw body
    G->>GD: store the raw event (unique provider and event id)
    G-->>P: 200 at once, duplicates also get 200
    J->>GD: claim the event (received to processing, one winner)
    J->>GD: check reference, amount and currency, then move the charge if the step is valid
    J->>W: POST /api/internal/funding/credit with the reference
    W->>WD: insert transfer with unique reference and ledger entries, one transaction
    W-->>J: 201, or 200 on a repeat (no second credit)
    J->>GD: mark the event processed
    Note over J,W: If the wallet fails, the event is marked failed with the error and retried later, up to 5 attempts
```

A duplicate or out-of-order message is stopped in four independent places:

1. a unique index on `(provider, event_id)` stores a repeated webhook once,
2. an atomic claim lets exactly one processor take an event,
3. the status rules, applied in a single `UPDATE ... WHERE status = <what was read>`, refuse to move a settled charge backwards, even if two requests race,
4. the wallet's unique funding reference makes the credit happen once even if everything upstream misbehaves.

### Flow C: fund units

Money is integer kobo everywhere. Fund units are decimal strings with 6 decimals, calculated with `bcmath` and truncated, never with floats.

1. **Buy.** A customer picks "3. Buy units" in USSD, enters an amount and confirms. The USSD service calls `POST /api/funds/{code}/orders` with `type: subscription`, using `ussd-{sessionId}-fund` as the `Idempotency-Key`, which also becomes the order's reference.
2. **Pay into the pool.** In one transaction the wallet locks the accounts (in ascending id order), moves the amount from the customer to the `FUND_POOL` system account (a `fund_subscription` transfer) and creates a **pending** order. The order is dated today, or tomorrow if it arrives at or after the fund's cutoff time.
3. **Publish the NAV.** `POST /api/internal/funds/{code}/nav` (service token) stores the day's price (one per fund per date; a repeat is a 409) and then prices every pending order dated on or before it.
4. **Price a subscription.** Each order is priced in its own transaction behind a row lock: `units = amount_minor / nav`, one unit entry is written, the customer's holding grows in one atomic upsert, and the order becomes settled. Running it again does nothing.
5. **Redeem.** `POST /api/funds/{code}/orders` with `type: redemption` and `units` creates a pending order, but only if the customer's available units (the holding minus their other pending redemptions) cover it. Nothing moves yet.
6. **Price a redemption.** At the next NAV the customer is paid `floor(units × nav)` kobo from `FUND_POOL` (a `fund_redemption` transfer with the reference `redemption-{order id}`), a negative unit entry is written, the holding shrinks and the order is settled, all in one transaction. If the pool cannot pay, the order stays pending and is tried again at the next NAV.
7. **Read.** `GET /api/accounts/{id}/holdings` lists the fund holdings with their units.

### Where state lives

| State                                                                                           | Location                                             | Notes                                                                    |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Balances, ledger, transfers, idempotency records                                                | Postgres `wallet` database                         | Only Laravel reads and writes it. The ledger is append-only              |
| Funds, NAVs, fund orders, unit entries, holdings                                                | Postgres `wallet` database                         | Unit entries are append-only. A holding is the running total of them     |
| Charges (`gateway_transactions`), raw webhook events (`webhook_events`), applied migrations | Postgres `gateway` database                        | Owned by `gateway-service`                                             |
| USSD session and confirm state                                                                  | Redis, `ussd:session:{sessionId}`, TTL about 120 s | Temporary by design                                                      |
| USSD duplicate guard                                                                            | Redis, `ussd:dedupe:{key}`, short TTL              | `SET NX`. The key is `{sessionId}:confirm` for a transfer and `ussd-{sessionId}-fund` for a purchase |
| Notification jobs                                                                               | The `jobs` table by default, Redis optional        | Run by a Laravel queue worker (`QUEUE_CONNECTION=database` in `.env.example`) |

### API surface

**Wallet (`:8000`)**: `POST /api/accounts` · `GET /api/accounts/{id}` · `GET /api/accounts/by-owner/{ownerRef}` · `GET /api/accounts/{id}/entries` · `GET /api/accounts/{id}/holdings` · `POST /api/transfers` (requires `Idempotency-Key`) · `GET /api/transfers/{reference}` · `POST /api/funds/{code}/orders` (requires `Idempotency-Key`) · `POST /api/internal/funding/credit` (service token) · `POST /api/internal/funds/{code}/nav` (service token) · `GET /up`

- `POST /api/funds/{code}/orders` takes `{ type: "subscription", account_id, amount_minor }` or `{ type: "redemption", account_id, units }`, never both. It answers 201 with the order. The `Idempotency-Key` is the order's reference.
- `POST /api/internal/funds/{code}/nav` takes `{ nav_date, nav_per_unit }` and answers 201, or 409 `nav_already_published`.

Errors are always `{ "message": "...", "code": "..." }` with stable codes such as `insufficient_funds`, `insufficient_units`, `fund_not_found`, `fund_inactive`, `nav_already_published`, `idempotency_key_required`, `idempotency_key_mismatch`, `idempotency_key_in_flight` and `reference_conflict`.

**USSD service (`:3001`)**: `POST /ussd` (menu: 1 Balance, 2 Transfer, 3 Buy units) · `GET /health`

**Gateway (`:3002`)**:

| Route                               | Purpose                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                     | Liveness                                                                                                                                          |
| `POST /charges`                   | Start a charge: `{ reference, amountMinor, currency, accountId }`. 201 new, 200 same charge repeated, 409 same reference with different details |
| `GET /charges/{reference}/verify` | Ask the provider that handled the charge and apply the answer only if the status change is valid                                                  |
| `POST /webhooks/{provider}`       | Receive a signed provider webhook. Stores it and answers 200 at once                                                                              |
| `POST /mock/{provider}/fire`      | **Dev only.** Fire a signed webhook `{ reference, status, times }`. Off when `NODE_ENV=production`                                      |

Scripts: `npm run migrate` applies database migrations. `npm run webhooks:retry` processes events that have not been processed yet and retries failed ones that have attempts left (up to 5). In a container, where there is no `../.env` for the npm scripts to read, the image runs `node dist/migrate.js` and `node dist/webhooksRetry.js` instead.

---

## Infrastructure architecture

> **This is the target deployment.** Today the repository ships Docker Compose for Postgres and Redis only, and the services run on the host. Dockerfiles and the full Compose file are the next delivery phase. This section describes how I would run it on a server, and the choices are deliberate: one machine, one network, one public door.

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
            Retry["webhook processor<br/>runs every minute"]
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
    Retry -->|"http://wallet:8000"| Wallet
    GW -->|"outbound HTTPS"| Providers
    Wallet --> PG
    GW --> PG
    Retry --> PG
    Worker --> PG
    USSD --> Redis
    Wallet --> Redis
    Worker --> Redis
    PG --- Vol
    Redis --- Vol
    PG -.->|"nightly dump"| Store
```

### The design in five sentences

1. **One public door.** Only the reverse proxy publishes ports. It terminates TLS and routes just three paths: `/ussd` to the USSD service, and `/webhooks/*` and `/charges` to the gateway. The dev-only `/mock/*` route is never exposed.
2. **The wallet has no public route at all.** It is reachable only from inside the Docker network, and only the USSD service and the webhook processor call it, with the service token. The most sensitive component is the least exposed.
3. **Containers find each other by name.** On a Compose network a service is reachable at its service name, so `WALLET_URL=http://wallet:8000`, `DATABASE_URL=postgres://...@postgres:5432/gateway` and `REDIS_URL=redis://redis:6379`. Nothing is hard-coded to an IP address.
4. **Webhooks are processed by a small job**, not inside the request, so a provider never waits on the wallet. The job runs every minute (a looping container or a cron entry), so a payment shows up in the wallet at most about a minute after the provider confirms it.
5. **State sits on named volumes** and is backed up off the machine, so the containers themselves can be thrown away and rebuilt.

### Setting up the server

Steps for a fresh Ubuntu 24.04 VM (a 2 vCPU, 4 GB instance is plenty for a demo):

```bash
# 1. Harden the machine: key-only SSH, a non-root deploy user, a firewall
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
sudo apt-get install -y unattended-upgrades

# 2. Install Docker Engine with the Compose plugin (from Docker's apt repository)

# 3. Fetch the code and create the production environment
git clone <this-repo> /opt/fintech-demo && cd /opt/fintech-demo
cp .env.example .env
openssl rand -hex 32              # use for SERVICE_TOKEN and WEBHOOK_SECRET
sed -i "s|^APP_KEY=.*|APP_KEY=base64:$(openssl rand -base64 32)|" .env
echo "NODE_ENV=production" >> .env   # switches the dev-only mock control off

# 4. Start everything. The wallet and the gateway apply their own migrations and seeders.
docker compose up -d --build

# 5. Check health
docker compose ps
```

The `docker-compose.yml` in this repository is the **demo stack**. On a real server I would change these things:

| Concern                | In the demo Compose file                                                 | What I would run on a server                                                                                          |
| ---------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Published ports**    | 5432, 8000, 3001 and 3002 are published so the scripts can reach them    | Only the proxy (80 and 443). The services use `expose`, so only other containers see them                              |
| **Database passwords** | Fixed (`postgres`/`postgres`) in the `postgres` service, `DB_PASSWORD` and `DATABASE_URL` | Generated secrets in all three places, and separate database users with only the rights they need         |
| **Wallet web server**  | PHP's built-in server with four workers, enough for a demo                | PHP-FPM or Octane behind the proxy                                                                                     |
| **Redis**              | Private to the containers, no volume                                      | Append-only file on and a volume, so queued jobs and sessions survive a restart                                       |
| **Webhook processing** | A `webhooks` service runs the retry every 15 seconds (`WEBHOOK_RETRY_SECONDS`) | The same, or a scheduler; a minute is plenty                                                                     |
| **`NODE_ENV`**         | Defaults to `development` so `/mock/.../fire` works                      | `production`, which turns the mock control off                                                                        |
| **Timezone**           | `APP_TIMEZONE` defaults to `Africa/Lagos`, so the fund cutoff is 14:00 there | Set it deliberately; a cutoff in the wrong timezone prices orders for the wrong day                                |

And the proxy, which is the whole public surface:

```txt
demo.example.com {
    handle /ussd*      { reverse_proxy ussd:3001 }
    handle /webhooks/* { reverse_proxy gateway:3002 }
    handle /charges*   { reverse_proxy gateway:3002 }   # see the note on authentication below
    handle             { respond 404 }
}
```

### Operational decisions

| Concern                         | Choice                                                                                                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Secrets**               | Environment file on the server, generated with `openssl rand -hex 32`, never committed. Next step up: Docker secrets or a cloud secret manager, with rotation |
| **Webhook trust**         | The provider's request is checked with an HMAC signature over the raw body before anything is stored. The proxy can also allow-list the provider's IP ranges    |
| **Telco trust**           | `/ussd` can be restricted to the telco's IP ranges at the proxy                                                                                               |
| **Gateway `/charges`**  | **Not authenticated yet.** Until service-token checks are added, keep it off the public proxy or restrict it by IP                                        |
| **Dev-only mock control** | Switched off by `NODE_ENV=production`, and not routed by the proxy. It signs webhooks with the real secret, so it must never be reachable                     |
| **Webhook processing**    | A job every 15 seconds in the demo stack (`WEBHOOK_RETRY_SECONDS`). If it stops, events pile up as `received` and nothing is lost: they are processed when it runs again |                                      |
| **Migrations**            | Run once per release, before the new containers take traffic. They must be backward compatible so old and new code can overlap briefly                          |
| **Health checks**         | The wallet answers `/up`, the Node services answer `/health`. Compose waits on database health before starting dependants                                   |
| **Backups**               | Nightly `pg_dump` of both databases to object storage, plus a periodic restore test. A backup you have never restored is a hope, not a backup                 |
| **Redis durability**      | Append-only file on, because the Laravel queue lives there. Sessions are disposable, queued notifications are not                                               |
| **Updates**               | `git pull && docker compose up -d --build`. The Node services are stateless and restart in seconds                                                            |

### How it would grow

The Node services keep no state in memory that matters (apart from the mock providers and the provider-health counters, see [Known limitations](#known-limitations)), so they scale horizontally behind a load balancer. The wallet scales the same way, because correctness is enforced by the database (row locks, unique constraints, atomic claims), not by process memory. The first steps from demo to production are: managed Postgres with a read replica and PgBouncer, a separate Redis for sessions and for the queue, and a second host behind a load balancer. Several processor jobs can run side by side safely, because the atomic claim guarantees each event is handled by exactly one of them.

---

## Technical choices and trade-offs

### Principles

1. **Make the database the referee.** Unique constraints, row locks and conditional updates decide races. Application checks are a convenience, never the only defence.
2. **Retries must be safe by construction.** Every money-moving call has a reference, and every reference is idempotent.
3. **Be explicit about unknowns.** When the system can't tell whether money moved, it says so. It never guesses.
4. **Keep the money path small and boring.** Anything fancy lives at the edges.
5. **Prove it with tests.** A safety property that isn't tested is just a belief, and a test that can't fail proves nothing.

### Decision log

| Decision                                                                                   | Why                                                                                                                                                                                                                                             | Trade-off accepted                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Laravel for the wallet, Node/TypeScript for the edge**                             | The ledger is the part that must be boring and correct. Laravel gives mature transactions, migrations, queues and testing. USSD and gateway code is I/O-heavy and shaped by external payloads, where TypeScript's types and fast test runs help | Two languages and two toolchains to maintain, in exchange for each piece using the right tool                                                                                        |
| **Separate services, not a monolith**                                                | Clear ownership: only the wallet can change a balance. A bug in the USSD menu or the gateway can't corrupt the ledger                                                                                                                           | Network hops, more moving parts, and a retry story is required between services                                                                                                      |
| **Double-entry ledger**                                                              | Every transfer writes a debit and a credit, so the books always balance and any balance can be re-derived from entries                                                                                                                          | More rows and slightly more complex reads than a single `balance` column (which is also kept, for speed)                                                                           |
| **Money as integers in kobo, never floats**                                          | Floats cannot represent most decimal amounts exactly. Integers can                                                                                                                                                                              | Amounts must be converted at the edges. The gateway also converts Postgres `bigint` (returned as a string by the driver) and refuses values a JavaScript number can't hold exactly |
| **Pessimistic locking, always in ascending account-id order**                        | A fixed lock order means two opposite transfers can't deadlock. A database `CHECK` backs it up                                                                                                                                                | Hot accounts serialise their writes. Fine for a wallet, and the safe choice for money                                                                                                |
| **Idempotency middleware that claims the key first**                                 | The key is inserted (unique) before the handler runs, so a duplicate request can't start a second run. Only 2xx responses are stored, failures release the key so the caller can retry. Same key with a different body is a 422                 | A crashed request leaves its key locked (no expiry yet). Documented below                                                                                                            |
| **Reference doubles as the idempotency key**                                         | One concept for callers. `ussd-{sessionId}-transfer` is both the transfer reference and the key                                                                                                                                               | A same-reference race on `POST /api/transfers` is not closed separately. A deliberate decision, since clients send the same value for both                                         |
| **Funding credit keyed by a unique reference**                                       | A duplicate webhook can't credit twice, even if every upstream guard fails. A replay with a different amount or account is a 409, not silently accepted                                                                                         | The caller must always supply a stable reference                                                                                                                                     |
| **Postgres unique indexes as the dedupe authority**                                  | `(provider, event_id)` for webhook events and `reference` for charges survive restarts and work across several instances. Inserts use `ON CONFLICT DO NOTHING`, so a race has exactly one winner                                          | One database round-trip per event instead of an in-memory check                                                                                                                      |
| **Store the webhook raw, acknowledge at once, process afterwards**                   | A provider never waits on the wallet, and the original bytes are kept so the signature can be re-checked and the event replayed                                                                                                                 | Eventual consistency: the wallet is credited when the processor next runs, not in the webhook request                                                                                |
| **Webhook body stored as `text`, signature over the raw bytes**                    | The HMAC covers the exact bytes received. `jsonb` or a re-serialised copy would change whitespace and key order and break verification                                                                                                        | Querying fields inside the payload needs a cast                                                                                                                                      |
| **Two ways of reading a webhook: lenient to store, strict to process**               | Storing must never fail because a field is missing (the provider would just retry). Acting on an event must refuse anything damaged                                                                                                             | Two adapter methods per provider                                                                                                                                                     |
| **Atomic claim before processing**                                                   | `received` to `processing` in one `UPDATE`, so with several processors running exactly one handles an event                                                                                                                               | A crash after the claim strands the event in `processing` (no recovery job yet)                                                                                                    |
| **Conditional status updates**                                                       | `UPDATE ... WHERE status = <what was read>` makes "success never regresses" hold even when two requests race. A late or out-of-order event is acknowledged and ignored, not failed                                                            | A few extra lines per write, and the loser must re-read                                                                                                                              |
| **Credit keyed on the charge being successful, not on this event flipping it**       | The wallet credits a reference once and answers 200 on a repeat, so asking again is always safe. That makes retries after a wallet outage correct: the charge is already successful, the retry still reaches the wallet                         | A repeated success event costs one harmless extra wallet call                                                                                                                        |
| **Wallet failure keeps the event `failed`, with the error stored**                 | Nothing is lost and the reason is visible. A retry job re-runs failed events, up to 5 attempts                                                                                                                                                  | Failed events from permanent problems (a rejected request) are retried a few times for nothing                                                                                       |
| **A charge must name the wallet account it is for**                                  | A confirmed payment must know whom to credit. The same reference with a different account is a 409, so money can never be redirected by a repeat                                                                                                | The column is nullable (old rows have none), so the API is what enforces it                                                                                                          |
| **Redis for USSD state, with TTLs**                                                  | Sessions are short-lived and disposable. `SET NX` gives a cheap, atomic duplicate guard                                                                                                                                                       | Losing Redis loses in-flight sessions. That is safe, because nothing executes before confirm and the wallet's idempotency key is the second guard                                    |
| **Timeout means "status unknown", not "failed"**                                     | A transfer that timed out may have gone through. Telling the customer to check their balance is truthful. "Failed" would invite a duplicate                                                                                                     | Slightly less tidy wording for the user. Honesty beats tidiness when money is involved                                                                                               |
| **Adapter interface plus normalised statuses**                                       | The rest of the gateway sees three statuses (`pending`, `success`, `failed`) whatever the provider calls them. Adding a provider means writing one adapter                                                                                | The mapping is lossy, so the provider's raw status word is kept in its own column                                                                                                    |
| **Provider failover: 3 consecutive failures, cooldown, then one trial**              | A simple circuit breaker keeps charges flowing when one provider is down, and a single failed trial re-trips it so a broken provider isn't hammered                                                                                             | State is in memory and per process. And failover with real providers needs care (see below)                                                                                          |
| **Raw SQL with thin repositories, not an ORM, in the gateway**                       | The SQL is visible and reviewable, and there is very little of it                                                                                                                                                                               | Manual row-to-object mapping                                                                                                                                                         |
| **A small custom migration runner**                                                  | About 40 lines of code, one transaction per file, and a tracking table. No framework to learn                                                                                                                                                   | No rollbacks and no advisory lock. Acceptable for a demo, not for a team                                                                                                             |
| **In-process mock providers, plus a dev-only control that fires duplicate webhooks** | The whole system runs offline, and the nastiest cases (the same payment four times, out of order) can be reproduced on demand                                                                                                                   | Not proof against real provider quirks. The adapter boundary is where real ones would plug in. The control is switched off in production                                             |
| **Tests run against a real Postgres in throwaway schemas**                           | Constraints, locks and `ON CONFLICT` behave exactly as in production, which mocks can't show                                                                                                                                                  | Slower tests and a running database required                                                                                                                                         |
| **Test-first, one small task per commit, and mutation checks on the safety rules**   | Every behaviour has a test that failed first, and the critical ones were shown to fail when the code is deliberately broken                                                                                                                     | Slower to start than writing code freely                                                                                                                                             |
| **Fund units as `bcmath` strings with 6 decimals, truncated**                              | Units are `amount / NAV` and a float cannot hold that exactly. Truncating means the platform never hands out units it was not paid for                                                                                                         | A fraction of a unit is lost on each order. A very small order against a very large NAV can price to zero units |
| **Order date from a per-fund cutoff time**                                                 | An order that arrives at or after the cutoff is priced at the next day's NAV, so nobody buys at a price already known                                                                                                                           | One cutoff per fund, in one timezone. Weekends and holidays are not modelled |
| **Price all due orders when a NAV is published**                                           | Publishing the NAV is the event that makes the price known, so the work happens right then and in order                                                                                                                                          | Publishing prices every pending order up to that date, and a repeat publish (409) does not retry pricing |
| **Each order is priced in its own transaction, behind a row lock**                         | A failure or a repeat touches one order, a stale copy of a settled order is skipped, and re-running pricing is always safe                                                                                                                      | More transactions than pricing everything at once |
| **Holdings change with one atomic `INSERT ... ON CONFLICT DO UPDATE`**                     | Two pricing runs on the same holding add up instead of overwriting each other, and the arithmetic stays in the database                                                                                                                         | Raw SQL in one place instead of an Eloquent call |
| **A redemption reserves its units while it is pending**                                    | Available units are the holding minus pending redemptions, checked under a lock on the account and then the holding, so two redemptions cannot both spend the same units                                                                        | A pending redemption blocks those units until it is priced |
| **The redemption payout has a deterministic reference (`redemption-{order id}`)**          | The order id is unique, so the payout can only ever be created once, and a retry finds it already there                                                                                                                                         | The reference is not human-friendly |
| **`FUND_POOL` cannot go negative**                                                         | The pool is real money held for investors. Letting it go below zero would hide a shortfall                                                                                                                                                      | If the NAV rises between buying and redeeming, a payout the pool cannot cover stays pending until the pool is topped up (a top-up is not built yet) |

### Known limitations

These are real, and I would rather you read them here than discover them:

- **Events are not processed the moment they arrive.** The webhook route stores and acknowledges, and the processor job handles them on its next run (every 15 seconds in the demo stack). Wiring processing straight after the response is a small step I haven't taken.
- **A crash between claiming an event and finishing it strands the event in `processing`.** Nothing recovers it yet.
- **Idempotency keys have no stale-lock expiry.** A request that crashes mid-flight leaves its key locked until cleaned up.
- **A transfer reference containing `/` cannot be fetched** with `GET /api/transfers/{reference}`. The gateway avoids the problem by restricting charge references to URL-safe characters.
- **The gateway's `/charges` has no authentication yet.** The service token exists in the configuration but is not checked there.
- **Provider health and the mock providers' memory live in process memory.** With several gateway instances each one learns separately, and restarting the gateway makes the mock providers forget their charges.
- **Failover across real providers could double-charge** if the first provider took the payment and then timed out. The mocks de-duplicate by reference, real providers may not.
- **An orphaned charge is possible** if the gateway database write fails after the provider accepted the charge. A reconciliation job would catch it (see below).
- **Everything external is simulated.** No real telco or payment provider has been connected.
- **`FUND_POOL` cannot pay out more than it has taken in.** If the NAV rises between a subscription and a redemption, the payout can be larger than the pool's balance. The order then stays `pending` and is retried at each later NAV, but nothing tops the pool up yet.
- **Publishing a NAV prices all pending orders up to its date, and a repeat publish does not price anything.** If pricing fails after the NAV is stored, publishing the same date again answers 409, so there is no way to re-run pricing over HTTP. Orders already priced stay priced and the rest stay pending.
- **Tiny orders round in the customer's disfavour.** A subscription whose units truncate to zero is settled with zero units, and a redemption whose payout is under one kobo is marked `failed` and keeps its units.
- **One fund, one daily cutoff.** The USSD menu buys the single demo fund (`DEMO-MMF`), there is no redemption flow in USSD yet, and weekends and holidays are not modelled.
- **The demo wallet image uses PHP's built-in web server.** That is fine for a demo and not meant for production.

---

## Testing

```bash
# Wallet: unit and feature tests, including the concurrency tests. Uses the wallet_test database.
cd laravel-wallet && php artisan test

# USSD service: needs a Redis on localhost:6379
cd ussd-service && npm test && npx tsc --noEmit

# Gateway: needs Postgres running and DATABASE_URL set (the root .env is read automatically)
cd gateway-service && npm test && npx tsc --noEmit

# The whole stack: with `docker compose up -d --build` running, from the repository root
scripts/e2e-funding.sh && scripts/e2e-ussd.sh && scripts/e2e-fund.sh
```

What the tests prove:

- **Wallet:** a transfer succeeds, insufficient funds is rejected, ledger debits equal credits, the same idempotency key returns the same response, the same key with a different body returns 422, and parallel debits on one account never overdraw it.
- **Fund ledger:**
  - A subscription moves money into the pool and creates a pending order, and every rejection (unknown or inactive fund, a bad amount, insufficient funds) writes nothing.
  - The order date follows the fund's cutoff time, including the exact second.
  - Units equal `amount / NAV` truncated to 6 decimals, pricing twice changes nothing, and a stale copy of a settled order is skipped.
  - A redemption cannot spend units that are already reserved, and its payout is floored, paid from the pool once, and left pending when the pool cannot cover it.
  - The holdings endpoint shows the units after a priced subscription and hides system accounts.
- **USSD:** the menu flows, a duplicate confirm callback executes once (for a transfer and for a fund purchase), an expired session returns a safe message, and the wallet client handles every failure type (timeout, unreachable, 4xx, 5xx, malformed response).
- **Gateway:**
  - Migrations apply once and only once, and upgrade a database that already holds rows.
  - Repositories behave under simultaneous writes: one winner.
  - Status rules cover every pair of statuses, and a settled charge never moves backwards, even when two requests race.
  - Signatures are checked against the exact bytes (a published HMAC test vector, tampered bodies, wrong secrets).
  - The same webhook delivered four times, in sequence or at once, is stored once and credits the wallet once.
  - A wallet outage leaves the event failed with the error recorded, and a later retry finishes the job without crediting twice.
  - Both providers normalise to the same statuses, and failover and recovery are checked with a fake clock.
- **End to end (the scripts):** four deliveries of one webhook credit once, a replayed USSD session moves money once, and a fund purchase becomes exactly `amount / NAV` units.

The gateway tests create a temporary schema for each run and drop it afterwards, so they never touch real data. They run one file at a time, so on a slow disk the suite can take a minute or more.

For the rules that matter most I also **broke the code on purpose** and watched the tests fail: removing the `ON CONFLICT` clause (duplicate events), disabling the status-transition check (late events undoing a payment), crediting on every success event even for a failed charge, letting the wallet client follow redirects, ignoring the cutoff boundary, rounding units instead of truncating them, dropping the idempotency middleware from the fund orders route, ignoring pending redemptions when checking available units, and skipping the duplicate-callback guard for a fund purchase. Each time the right tests failed and the code was restored.

---

## Repository layout

```txt
fintech-demo/
├── docker-compose.yml          the full demo stack: Postgres, Redis, wallet, queue worker, USSD, gateway, webhook worker
├── .env.example
├── db-init/                    creates the wallet, wallet_test and gateway databases
├── laravel-wallet/             the source of truth for money
│   ├── Dockerfile
│   ├── app/Http/Controllers/Api/      accounts, transfers, fund orders, holdings
│   ├── app/Http/Controllers/Internal/ funding credit, NAV publishing (service token)
│   ├── app/Http/Middleware/           EnsureIdempotency, ServiceTokenAuth
│   ├── app/Services/                  LedgerService, TransferService, FundService
│   ├── app/Models/  app/Exceptions/   accounts, transfers, funds, NAVs, orders, unit entries, holdings
│   ├── app/Jobs/                      SendTransactionNotification
│   ├── database/migrations/  database/seeders/   SystemAccountsSeeder, FundSeeder
│   └── tests/Feature/
├── ussd-service/               USSD menus, Redis sessions, wallet client
│   ├── Dockerfile  tsconfig.build.json
│   ├── src/menu/                      main menu, balance, transfer and fund-purchase flows
│   ├── src/session/  src/clients/walletClient.ts
│   └── tests/
├── gateway-service/            payment gateway
│   ├── Dockerfile  tsconfig.build.json
│   ├── src/adapters/                  GatewayAdapter, MockPayA, MockPayB
│   ├── src/core/                      status rules, provider router, signature, webhook processor, retry
│   ├── src/routes/                    charges, webhooks, mock control (dev only)
│   ├── src/clients/walletClient.ts    credits the wallet
│   ├── src/migrate.ts  src/webhooksRetry.ts   `npm run migrate`, `npm run webhooks:retry`
│   ├── migrations/                    numbered SQL files (001 to 005)
│   └── tests/
├── scripts/
│   ├── ussd-sim.sh                    plays a USSD transfer
│   ├── e2e-lib.sh                     helpers shared by the e2e scripts
│   └── e2e-funding.sh  e2e-ussd.sh  e2e-fund.sh   one end-to-end scenario each
└── docs/
    ├── fintech-demo-architecture.md
    └── fintech-demo-build-plan.md
```

---

## What I would add with more time

**Finish the fund story**

- **Top up `FUND_POOL`** (an admin action with its own ledger entry), so redemptions after a rising NAV can always be paid, and a way to re-run pricing for a NAV that is already published.
- **Redeem from USSD**, and let the customer choose between funds instead of the single demo fund.
- **A NAV calendar:** weekends and holidays, and sanity checks on a new NAV against the last one.
- **A rule for orders that price to zero units**, instead of settling them with nothing.

**Money-safety hardening**

- **Process events on arrival** (right after the 200), with the job as the safety net, and **recover events stranded in `processing`** with a reaper that resets them after a timeout.
- **Retry with backoff and a dead-letter queue**, so events that can never succeed (a rejected request) stop being retried and are surfaced for a person to look at.
- **Payouts with timeout handling:** on a timeout, stay `pending`, ask the provider for the status with the same reference, and never send a new payout.
- **Daily reconciliation:** compare wallet funding entries with gateway transactions and report matched, missing in wallet and missing in gateway.
- **Stale-lock expiry** for idempotency keys, and closing the same-reference race on transfers.
- **A transactional outbox** so events and notifications can never be lost between the database commit and the queue.
- **Property-based tests** that throw random sequences of operations at the ledger and assert the books always balance.

**Security**

- **Authentication on every gateway route**, mutual TLS between services, and per-service tokens instead of one shared secret.
- **Per-provider webhook secrets and replay protection** (signed timestamps), plus a check that an event's provider matches the charge's provider.
- **Secrets from a manager** (not an environment file), with rotation, plus an audit log of who did what.

**Operations and scale**

- **Observability:** structured logs with a request id carried across services, metrics (transfer latency, failures, queue depth, events waiting), traces, and alerts.
- **CI pipeline:** run all three test suites on every push, with container image builds and a security scan.
- **Infrastructure as code** (Terraform) and a path to Kubernetes, managed Postgres with a replica and PgBouncer, and separate Redis instances.
- **Shared provider health** (in Redis) so every gateway instance agrees on which provider is down.
- **Load tests** (k6) with numbers published for transfers per second under contention.

**Product**

- **Multi-currency with FX**, a trial-balance report, an admin UI, and real telco and provider sandbox integrations behind the existing adapter boundary.

---
