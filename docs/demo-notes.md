# Demo notes

How to run the five-step demo from [`fintech-demo-architecture.md`](fintech-demo-architecture.md) (section 10), what to say at each step, how long it takes, and what to watch out for.

## Before the demo

- [ ] `docker compose up -d --build` has been run and `docker compose ps` shows `healthy` for `postgres`, `wallet`, `ussd` and `gateway`. The first build takes a few minutes and the wallet needs about a minute to turn healthy, so do this beforehand.
- [ ] Nothing of your own is listening on ports 5432, 8000, 3001 or 3002.
- [ ] `.env` has `APP_KEY`, `SERVICE_TOKEN` and `WEBHOOK_SECRET` set.
- [ ] For step 5's test: PHP and `composer install` in `laravel-wallet`, and Postgres reachable on `localhost:5432` for the `wallet_test` database.
- [ ] `curl`, `jq`, `bc` and GNU `date` are installed.
- [ ] A dry run: `scripts/demo.sh` ends with `PASS`.
- [ ] Time: the full run takes about 3.5 minutes, almost all of it the concurrency test. Plan to run that test beforehand, or skip it live (see below).

## Running it

```bash
scripts/demo.sh                     # all five steps, checked and timed (about 3.5 minutes)
DEMO_PAUSE=1 scripts/demo.sh        # waits for Enter before each step, for a live demo
DEMO_SKIP_TESTS=1 scripts/demo.sh   # skips the concurrency test in step 5: the whole run takes about 30 seconds
```

## The five steps

| # | Step | What happens | What to say | Expected result |
| - | ---- | ------------ | ----------- | --------------- |
| 1 | Create two accounts and fund one through a mock webhook | The customer and a friend get wallet accounts. The gateway starts a charge, the mock provider sends a signed "success" webhook, the gateway processes it and credits the wallet | Only the wallet can change a balance. The gateway asks it to credit, using the charge reference | The customer's balance is exactly the charge (100000 kobo) |
| 2 | Fire the same webhook three more times | The same event arrives again, three times, and each delivery is answered with HTTP 200 | Providers do send duplicates. The unique index on the event drops them when they are stored (the processing pass then reports `0 processed`), and the wallet's unique funding reference is a second line of defence | The balance is still 100000, not 400000 |
| 3 | A USSD transfer, then a replay of the confirm callback | The simulator plays one callback per screen, then the whole session again | A telco repeats callbacks. The first confirm claims a key before doing anything, and the repeat gets the stored answer | One transfer: the customer is down 20000, the friend is up 20000 |
| 4 | Subscribe to a fund, publish a NAV, show the units | The customer buys N500 of the fund, the NAV of 12.5 is published, and the order is priced | Money is integer kobo and units are exact decimal strings. 50000 / 12.5 = 4000.000000 | The holdings show 4000.000000 units and the balance dropped by 50000 |
| 5 | Show the ledger entries and the concurrency test | The customer's ledger shows the credit and the two debits. The wallet's concurrency test runs: twenty parallel debits on one account | Double entry: every movement has a debit and a credit, and parallel debits can never overdraw an account | Three ledger entries, and the concurrency test passes |

## Timings

Measured on: Fedora (btrfs, a slow disk), Docker 29.10.1, PHP 8.5, Node 26 on the host, 2026-12-10. One run, everything passed, no manual fixes.

| Step | Time |
| ---- | ---- |
| 1. Create two accounts and fund one through a mock webhook | 15.5 s |
| 2. Fire the same webhook three more times | 5.4 s (includes a deliberate 2 s wait) |
| 3. USSD transfer and replay | 2.5 s |
| 4. Subscribe, publish a NAV, show the units | 1.7 s |
| 5. Ledger entries and the concurrency test | 184.1 s (PHPUnit reports 130.6 s of that) |
| **Total** | **209.3 s** |

Steps 1 to 4 together take 25.1 s, so with `DEMO_SKIP_TESTS=1` the demo runs in well under a minute.

Cold start (`docker compose up -d --build` from a fresh clone to all healthy): not measured in this run.

## Rough edges

Found during the rehearsal (2026-12-10):

- **Step 5 is slow because of the concurrency test.** PHPUnit reports 130.6 s (the test itself 114.8 s: twenty parallel PHP processes on a slow disk), and the step takes 184.1 s, so about 53 s is spent outside what PHPUnit reports. I have not measured where that goes. Run the test before the demo and show its output, or skip it with `DEMO_SKIP_TESTS=1`.
- **Step 1 is the slowest live step (15.5 s)** and I have not found out why. Warm-up of the wallet and the gateway after sitting idle, and starting `docker compose exec`, are the likely candidates. Running the script once before the demo ("warm-up") is the practical fix.
- **The ledger entries in step 5 print as one very long JSON line.** It is hard to read on screen. A table with one row per entry (direction, amount, balance after) would read better.
- **Nothing needed a manual fix.** All five steps passed in one run.

Known before the rehearsal:

- **One NAV per fund per date.** Each run of `scripts/demo.sh` uses up a date (the next free one; this run used 2026-12-10, today), so after many rehearsals the NAV dates run into the future. `docker compose down -v` resets everything.
- **Publishing a NAV prices every pending order up to its date**, not only the demo's. Leftover pending orders from earlier experiments are priced too.
- **Orders are dated by the fund's cutoff (14:00, Africa/Lagos in this Compose file).** The same demo run on either side of 14:00 gives an order dated today or tomorrow, so the NAV date differs. The script reads the date from the order, so it works either way, but say so if someone asks.
- **Webhooks are processed by a worker every 15 seconds.** The script triggers a pass itself so you never wait, but a hand-made webhook can take up to 15 seconds to show up in the balance.
- **The mock providers forget everything when the gateway restarts**, so restarting the gateway mid-demo loses the pending charge.
- **The demo Redis is private to the containers.** To look inside it: `docker compose exec redis redis-cli`.
- **The USSD "Buy units" flow is not part of the five steps.** Step 4 uses the wallet API directly. To show the menu, play `3`, an amount and `1` against `POST /ussd` by hand.

## If something goes wrong

| Symptom | Likely cause | What to do |
| ------- | ------------ | ---------- |
| The script says a service did not answer | The stack is not up or not healthy yet | `docker compose ps`, then `docker compose logs <service>` |
| Exit code 2 about `SERVICE_TOKEN` | `.env` is missing or has no token | Fix `.env`, or export `SERVICE_TOKEN` |
| Step 1 or 2 shows a balance of 0 | The webhook was not processed | `docker compose logs webhooks gateway`. The script's own processing pass failing is reported with its output |
| Step 4 fails to find a free NAV date | 60 dates in a row are taken | `docker compose down -v` and start again |
| Step 5's test fails or is skipped | No PHP, no `vendor/`, or the `wallet_test` database is unreachable | `DEMO_SKIP_TESTS=1`, and run `php artisan test --filter=ConcurrencyTest` on its own |