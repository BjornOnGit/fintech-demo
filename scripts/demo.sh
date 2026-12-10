#!/usr/bin/env bash
#
# Runs the five-step demo from docs/fintech-demo-architecture.md (section 10) end to end,
# checks each result, and times each step:
#   1. Create two accounts and fund one through a mock webhook.
#   2. Fire the same webhook three more times: the balance is credited once.
#   3. Run a USSD transfer and replay the confirm callback: one transfer.
#   4. Subscribe to a fund, publish a NAV, and show the units.
#   5. Show the ledger entries and the concurrency test passing.
#
# Usage:   scripts/demo.sh
#
# Needs the whole stack running (docker compose up -d). Settings are environment variables, see
# scripts/e2e-lib.sh. This one also reads:
#   CHARGE_MINOR    the payment that funds the customer, in kobo      default 100000
#   TRANSFER_NAIRA  whole naira the customer sends their friend       default 200
#   INVEST_MINOR    kobo the customer invests in the fund             default 50000
#   NAV             the NAV per unit to publish                       default 12.5 (up to 6 decimals)
#   FUND_CODE       the fund to buy                                   default DEMO-MMF
#   DEMO_PAUSE      set to anything to wait for Enter between steps (a live demo)
#   DEMO_SKIP_TESTS set to anything to skip the concurrency test in step 5
#
# Step 5 runs the wallet's concurrency tests, so it needs PHP and "composer install" in
# laravel-wallet on this machine; without them it says so and skips that part.
# A fund has one NAV per date: each run uses the next free date, and publishing a NAV prices every
# pending order up to that date. Needs GNU date (Linux).
#
# Exit code: 0 if every step passed, 1 if a check failed, 2 if the stack could not be used.

set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
  exit 0
fi

# shellcheck source=scripts/e2e-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-lib.sh"

CHARGE_MINOR="${CHARGE_MINOR:-100000}"
TRANSFER_NAIRA="${TRANSFER_NAIRA:-200}"
INVEST_MINOR="${INVEST_MINOR:-50000}"
NAV="${NAV:-12.5}"
FUND_CODE="${FUND_CODE:-DEMO-MMF}"

if [[ ! "$CHARGE_MINOR" =~ ^[1-9][0-9]*$ || ! "$TRANSFER_NAIRA" =~ ^[1-9][0-9]*$ || ! "$INVEST_MINOR" =~ ^[1-9][0-9]*$ ]]; then
  echo "CHARGE_MINOR, TRANSFER_NAIRA and INVEST_MINOR must be whole numbers greater than zero." >&2
  exit 2
fi

if ((TRANSFER_NAIRA * 100 + INVEST_MINOR > CHARGE_MINOR)); then
  echo "The transfer ($((TRANSFER_NAIRA * 100)) kobo) plus the investment ($INVEST_MINOR kobo) must not exceed CHARGE_MINOR ($CHARGE_MINOR kobo)." >&2
  exit 2
fi

if [[ ! "$NAV" =~ ^[0-9]{1,12}(\.[0-9]{1,6})?$ ]] || [[ ! "$NAV" =~ [1-9] ]]; then
  echo "NAV must be a positive number with at most 6 decimals, for example NAV=12.5." >&2
  exit 2
fi

if [[ ! "$FUND_CODE" =~ ^[A-Za-z0-9_-]+$ ]]; then
  echo "FUND_CODE may only contain letters, digits, - and _, for example FUND_CODE=DEMO-MMF." >&2
  exit 2
fi

need curl jq bc date
require_token
wait_for "wallet" "$WALLET_URL/up"
wait_for "gateway" "$GATEWAY_URL/health"
wait_for "ussd-service" "${USSD_URL%/ussd}/health"

STEP_TITLES=()
STEP_MILLIS=()
STEP_TITLE=""
STEP_STARTED=0

now_ms() {
  date +%s%3N
}

# Seconds with one decimal, from milliseconds.
seconds() {
  printf '%d.%d s' $(($1 / 1000)) $(($1 % 1000 / 100))
}

begin_step() {
  STEP_TITLE="$1"
  # The pause comes before the clock starts, so waiting for the presenter is not counted.
  if [[ -n "${DEMO_PAUSE:-}" && -t 0 ]]; then
    read -r -p $'\nPress Enter to run the next step... ' _
  fi
  say "$STEP_TITLE"
  STEP_STARTED="$(now_ms)"
}

end_step() {
  local elapsed=$(($(now_ms) - STEP_STARTED))
  STEP_TITLES+=("$STEP_TITLE")
  STEP_MILLIS+=("$elapsed")
  printf '  took %s\n' "$(seconds "$elapsed")"
}

TOTAL_STARTED="$(now_ms)"
CHARGE_REFERENCE="demo-charge-$(date +%s)-$RANDOM"
EVENT_ID="demo-event-$(date +%s)-$RANDOM"
TRANSFER_KOBO=$((TRANSFER_NAIRA * 100))
SESSION_ID="demo-ussd-$(date +%s)-$RANDOM"

fire_webhook() {
  http POST "$GATEWAY_URL/mock/mockpaya/fire" \
    "$(jq -n --arg r "$CHARGE_REFERENCE" --arg e "$EVENT_ID" --argjson t "$1" '{reference: $r, status: "success", times: $t, eventId: $e}')"
  expect_2xx "Firing the webhook"
  show
}

# ---------------------------------------------------------------------------------------------
begin_step "1. Create two accounts and fund one through a mock webhook"
CUSTOMER_PHONE="$(rand_phone)"
FRIEND_PHONE="$(rand_phone)"
CUSTOMER="$(new_account "$CUSTOMER_PHONE")"
FRIEND="$(new_account "$FRIEND_PHONE")"
echo "  customer $CUSTOMER_PHONE ($CUSTOMER)"
echo "  friend   $FRIEND_PHONE ($FRIEND)"

http POST "$GATEWAY_URL/charges" "$(jq -n --arg r "$CHARGE_REFERENCE" --argjson a "$CHARGE_MINOR" --arg acc "$CUSTOMER" \
  '{reference: $r, amountMinor: $a, currency: "NGN", accountId: $acc}')"
expect_status "Creating the charge" 201
show
fire_webhook 1
run_webhooks
check "customer balance after the webhook" "$(wait_balance "$CUSTOMER" "$CHARGE_MINOR" 20)" "$CHARGE_MINOR"
end_step

# ---------------------------------------------------------------------------------------------
begin_step "2. Fire the same webhook three more times: the balance is credited once"
fire_webhook 3
run_webhooks
sleep 2
check "customer balance after 4 deliveries (one credit, not $((CHARGE_MINOR * 4)))" "$(balance_of "$CUSTOMER")" "$CHARGE_MINOR"
end_step

# ---------------------------------------------------------------------------------------------
run_session() {
  # ussd-sim.sh takes the number the way a telco sends it: +234 and no leading 0.
  if ! (USSD_URL="$USSD_URL" PHONE="+234${CUSTOMER_PHONE#0}" RECIPIENT="$FRIEND_PHONE" AMOUNT="$TRANSFER_NAIRA" \
    SESSION_ID="$SESSION_ID" "$ROOT/scripts/ussd-sim.sh" 2>&1 | sed 's/^/    /'); then
    echo "The USSD session did not end with a successful transfer." >&2
    exit 1
  fi
}

begin_step "3. Run a USSD transfer, then replay the confirm callback: one transfer"
run_session
echo "  -- the telco repeats every callback, including the confirmation --"
run_session
check "customer balance (credit minus one transfer)" "$(balance_of "$CUSTOMER")" "$((CHARGE_MINOR - TRANSFER_KOBO))"
check "friend balance (one transfer)" "$(balance_of "$FRIEND")" "$TRANSFER_KOBO"
http GET "$WALLET_URL/api/transfers/ussd-$SESSION_ID-transfer"
expect_status "Reading the transfer" 200
show
end_step

# ---------------------------------------------------------------------------------------------
begin_step "4. Subscribe to $FUND_CODE, publish a NAV, and show the units"
EXPECTED_UNITS="$(BC_LINE_LENGTH=0 bc <<<"scale=6; $INVEST_MINOR / $NAV")"
EXPECTED_UNITS="${EXPECTED_UNITS/#./0.}"

http POST "$WALLET_URL/api/funds/$FUND_CODE/orders" \
  "$(jq -n --arg a "$CUSTOMER" --argjson k "$INVEST_MINOR" '{type: "subscription", account_id: $a, amount_minor: $k}')" \
  "Idempotency-Key: demo-order-$(date +%s)-$RANDOM"
expect_status "Placing the order" 201
show
ORDER_DATE="$(jq -r '.order_date' <<<"$HTTP_BODY")"

NAV_DATE=""
for ((day = 0; day < 60; day++)); do
  candidate="$(date -d "$ORDER_DATE + $day day" +%F)"
  http POST "$WALLET_URL/api/internal/funds/$FUND_CODE/nav" \
    "$(jq -n --arg d "$candidate" --arg n "$NAV" '{nav_date: $d, nav_per_unit: $n}')" \
    "Authorization: Bearer $SERVICE_TOKEN"

  if [[ "$HTTP_STATUS" == "201" ]]; then
    NAV_DATE="$candidate"
    echo "  NAV of $NAV published for $NAV_DATE"
    break
  fi

  if [[ "$HTTP_STATUS" != "409" ]]; then
    echo "Publishing the NAV for $candidate: expected HTTP 201 or 409 but got $HTTP_STATUS:" >&2
    echo "$HTTP_BODY" >&2
    exit 1
  fi

  echo "  $candidate already has a NAV, trying the next day"
done

if [[ -z "$NAV_DATE" ]]; then
  echo "No free NAV date found in the 60 days from $ORDER_DATE." >&2
  exit 1
fi

http GET "$WALLET_URL/api/accounts/$CUSTOMER/holdings"
expect_status "Reading the holdings" 200
show
check "units (amount / NAV = $INVEST_MINOR / $NAV)" "$(jq -r '.holdings[0].units // "none"' <<<"$HTTP_BODY")" "$EXPECTED_UNITS"
check "customer balance (credit minus transfer minus investment)" "$(balance_of "$CUSTOMER")" "$((CHARGE_MINOR - TRANSFER_KOBO - INVEST_MINOR))"
end_step

# ---------------------------------------------------------------------------------------------
begin_step "5. Show the ledger entries and the concurrency test passing"
http GET "$WALLET_URL/api/accounts/$CUSTOMER/entries"
expect_status "Reading the ledger entries" 200
echo "  the customer's ledger entries (newest first):"
printf '    %s\n' "$(jq -c 'if type == "array" then . else (.data // .) end' <<<"$HTTP_BODY" 2>/dev/null || printf '%s' "$HTTP_BODY")"
check_entries "ledger entries (webhook credit, transfer debit, fund subscription debit)" "$CUSTOMER" 3

CONCURRENCY_RESULT="passed"
if [[ -n "${DEMO_SKIP_TESTS:-}" ]]; then
  CONCURRENCY_RESULT="skipped (DEMO_SKIP_TESTS is set)"
elif ! command -v php >/dev/null 2>&1 || [[ ! -d "$ROOT/laravel-wallet/vendor" ]]; then
  CONCURRENCY_RESULT="skipped (needs PHP and composer install in laravel-wallet)"
else
  echo "  running: php artisan test --filter=ConcurrencyTest"
  if TEST_OUTPUT="$(cd "$ROOT/laravel-wallet" && php artisan test --filter=ConcurrencyTest 2>&1)"; then
    printf '%s\n' "$TEST_OUTPUT" | tail -n 6 | sed 's/^/    /'
  else
    printf '%s\n' "$TEST_OUTPUT" | tail -n 25 | sed 's/^/    /' >&2
    CONCURRENCY_RESULT="FAILED"
    FAILURES=$((FAILURES + 1))
  fi
fi
echo "  concurrency tests: $CONCURRENCY_RESULT"
end_step

# ---------------------------------------------------------------------------------------------
say "Timings"
for i in "${!STEP_TITLES[@]}"; do
  printf '  %-78s %s\n' "${STEP_TITLES[$i]}" "$(seconds "${STEP_MILLIS[$i]}")"
done
printf '  %-78s %s\n' "Total" "$(seconds $(($(now_ms) - TOTAL_STARTED)))"

finish "all five demo steps ran and every check passed."