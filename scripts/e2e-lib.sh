#!/usr/bin/env bash
#
# Shared helpers for the scripts/e2e-*.sh scripts. Source it from a script, do not run it.
#
# Settings are environment variables. All are optional:
#   WALLET_URL     where the wallet listens           default http://localhost:8000
#   GATEWAY_URL    where the gateway listens          default http://localhost:3002
#   USSD_URL       the USSD callback URL              default http://localhost:3001/ussd
#   SERVICE_TOKEN  the shared service token           default: read from the .env at the repository root
#   WEBHOOKS_CMD   how to process received webhooks   default: docker compose exec -T gateway node dist/webhooksRetry.js
#                  (for services started by hand:     npm --prefix gateway-service run webhooks:retry)
#   WAIT_SECONDS   how long to wait for a service     default 30
#
# Exit codes of the e2e scripts: 0 every check passed, 1 a check failed,
# 2 the stack could not be reached or used.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

WALLET_URL="${WALLET_URL:-http://localhost:8000}"
GATEWAY_URL="${GATEWAY_URL:-http://localhost:3002}"
USSD_URL="${USSD_URL:-http://localhost:3001/ussd}"
WEBHOOKS_CMD="${WEBHOOKS_CMD:-docker compose exec -T gateway node dist/webhooksRetry.js}"
WAIT_SECONDS="${WAIT_SECONDS:-30}"

FAILURES=0
HTTP_STATUS=""
HTTP_BODY=""

# A value from the .env at the repository root, or nothing.
dotenv() {
  [[ -f "$ROOT/.env" ]] || return 0
  { grep -E "^$1=" "$ROOT/.env" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; } || true
}

SERVICE_TOKEN="${SERVICE_TOKEN:-$(dotenv SERVICE_TOKEN)}"

need() {
  local command_name
  for command_name in "$@"; do
    if ! command -v "$command_name" >/dev/null 2>&1; then
      echo "$command_name is required." >&2
      exit 2
    fi
  done
}

require_token() {
  if [[ -z "$SERVICE_TOKEN" ]]; then
    echo "SERVICE_TOKEN is needed: export it, or put it in the .env at the repository root." >&2
    exit 2
  fi
}

say() {
  printf '\n== %s\n' "$*"
}

# Wait until a service answers with a success status, or give up (exit 2).
wait_for() {
  local name="$1" url="$2" i
  for ((i = 0; i < WAIT_SECONDS; i++)); do
    if curl -fsS --max-time 3 -o /dev/null "$url" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  echo "The $name did not answer at $url within $WAIT_SECONDS s. Is the stack running? (docker compose up -d)" >&2
  exit 2
}

# http METHOD URL [BODY [HEADER...]]
# Sets HTTP_STATUS and HTTP_BODY. A service that cannot be reached ends the script with exit 2.
http() {
  local method="$1" url="$2" body="${3-}"
  shift $(($# < 3 ? $# : 3))

  local args=(-sS --max-time 20 -X "$method" -H 'Accept: application/json' -w $'\n%{http_code}')
  local header
  for header in "$@"; do
    args+=(-H "$header")
  done

  if [[ -n "$body" ]]; then
    args+=(-H 'Content-Type: application/json' --data "$body")
  fi

  local reply
  if ! reply="$(curl "${args[@]}" "$url")"; then
    echo "Could not reach $url. Is the stack running? (docker compose up -d)" >&2
    exit 2
  fi

  HTTP_STATUS="${reply##*$'\n'}"
  HTTP_BODY="${reply%$'\n'*}"
}

# expect_status WHAT EXPECTED_STATUS: a different status is a failed check (exit 1).
expect_status() {
  if [[ "$HTTP_STATUS" != "$2" ]]; then
    echo "$1: expected HTTP $2 but got $HTTP_STATUS:" >&2
    echo "$HTTP_BODY" >&2
    exit 1
  fi
}

# expect_2xx WHAT
expect_2xx() {
  if [[ "$HTTP_STATUS" != 2* ]]; then
    echo "$1: expected a 2xx status but got $HTTP_STATUS:" >&2
    echo "$HTTP_BODY" >&2
    exit 1
  fi
}

# Print the last response as one indented line.
show() {
  printf '    %s\n' "$(jq -c . <<<"$HTTP_BODY" 2>/dev/null || printf '%s' "$HTTP_BODY")"
}

# check LABEL ACTUAL EXPECTED
check() {
  if [[ "$2" == "$3" ]]; then
    printf '  ok    %s: %s\n' "$1" "$2"
  else
    printf '  FAIL  %s: got %s, expected %s\n' "$1" "$2" "$3" >&2
    FAILURES=$((FAILURES + 1))
  fi
}

# finish SUCCESS_MESSAGE: ends the script with 0 if every check passed, otherwise 1.
finish() {
  echo
  if ((FAILURES == 0)); then
    echo "PASS: $1"
    exit 0
  fi

  echo "FAIL: $FAILURES check(s) failed." >&2
  exit 1
}

# A phone number in the local format that no earlier run has used (a run needs its own account,
# because the wallet finds an account by phone and takes the oldest one).
rand_phone() {
  printf '080%08d' $((((RANDOM << 15) | RANDOM) % 100000000))
}

# new_account PHONE: prints the id of a new wallet account.
new_account() {
  http POST "$WALLET_URL/api/accounts" "$(jq -n --arg owner "$1" '{owner_ref: $owner}')"
  expect_status "Creating the account" 201
  jq -r '.id' <<<"$HTTP_BODY"
}

# balance_of ACCOUNT_ID: prints the balance in kobo.
balance_of() {
  http GET "$WALLET_URL/api/accounts/$1"
  expect_status "Reading the account" 200
  jq -r '.balance_minor' <<<"$HTTP_BODY"
}

# wait_balance ACCOUNT_ID EXPECTED SECONDS: prints the last balance read, after waiting up to
# SECONDS for it to reach EXPECTED (the webhook worker may be finishing the job).
wait_balance() {
  local account="$1" expected="$2" tries="$3" got="" i
  for ((i = 0; i < tries; i++)); do
    got="$(balance_of "$account")"
    if [[ "$got" == "$expected" ]]; then
      break
    fi
    sleep 1
  done
  printf '%s' "$got"
}

# fund_account ACCOUNT_ID KOBO: gives the account money through the wallet's funding endpoint.
fund_account() {
  require_token
  local reference
  reference="e2e-fund-$(date +%s)-$RANDOM"
  http POST "$WALLET_URL/api/internal/funding/credit" \
    "$(jq -n --arg r "$reference" --arg a "$1" --argjson k "$2" '{reference: $r, account_id: $a, amount_minor: $k}')" \
    "Authorization: Bearer $SERVICE_TOKEN"
  expect_status "Funding the account" 201
}

# entries_count ACCOUNT_ID: the number of ledger entries, or "unknown" if the list has a format
# this script does not recognise (a plain array, or an object with a "data" array).
entries_count() {
  http GET "$WALLET_URL/api/accounts/$1/entries"
  expect_status "Reading the ledger entries" 200
  jq -r 'if type == "array" then length elif (type == "object" and (.data | type) == "array") then (.data | length) else "unknown" end' <<<"$HTTP_BODY"
}

# check_entries LABEL ACCOUNT_ID EXPECTED: a check on the ledger entry count, skipped with a note
# when the list format is not recognised.
check_entries() {
  local count
  count="$(entries_count "$2")"
  if [[ "$count" == "unknown" ]]; then
    printf '  skip  %s: the entries list has a format this script does not read\n' "$1"
  else
    check "$1" "$count" "$3"
  fi
}

# Run the command that processes the webhooks the gateway has received.
run_webhooks() {
  local output
  if ! output="$(cd "$ROOT" && bash -c "$WEBHOOKS_CMD" 2>&1)"; then
    echo "Could not process the webhooks with: $WEBHOOKS_CMD" >&2
    echo "$output" >&2
    exit 2
  fi

  printf '%s\n' "$output" | sed 's/^/    /'
}