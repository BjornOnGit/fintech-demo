#!/usr/bin/env bash
#
# Proves the fund flow end to end: subscribe to a fund, publish its NAV, read the holdings.
# It creates a wallet account, funds it, subscribes, publishes a NAV for the order's date (the
# wallet then prices the order), and checks that the units equal amount / NAV, computed here with bc.
#
# Usage:   scripts/e2e-fund.sh
#
# Needs the wallet running (docker compose up -d). Settings are environment variables, see
# scripts/e2e-lib.sh. This one also reads:
#   AMOUNT_MINOR   the amount to invest, in kobo         default 100000
#   NAV            the NAV per unit to publish           default 12.5 (up to 6 decimals)
#   FUND_CODE      the fund to buy                       default DEMO-MMF
#
# A fund has one NAV per date. If that date already has one (an earlier run), the script uses the
# next free date. Publishing a NAV prices EVERY pending order up to its date, not only this one's.
# Needs GNU date (Linux).
#
# Exit code: 0 if the units are right, 1 if not, 2 if the stack could not be used.

set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
  exit 0
fi

# shellcheck source=scripts/e2e-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-lib.sh"

AMOUNT_MINOR="${AMOUNT_MINOR:-100000}"
NAV="${NAV:-12.5}"
FUND_CODE="${FUND_CODE:-DEMO-MMF}"

if [[ ! "$AMOUNT_MINOR" =~ ^[1-9][0-9]*$ ]]; then
  echo "AMOUNT_MINOR must be a whole number of kobo greater than zero, for example AMOUNT_MINOR=100000." >&2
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

# What the wallet should compute: amount / NAV with 6 decimals, truncated (bc truncates, like the wallet).
EXPECTED_UNITS="$(BC_LINE_LENGTH=0 bc <<<"scale=6; $AMOUNT_MINOR / $NAV")"
EXPECTED_UNITS="${EXPECTED_UNITS/#./0.}"

FUND_KOBO=$((AMOUNT_MINOR * 5))
PHONE="$(rand_phone)"
REFERENCE="e2e-fund-order-$(date +%s)-$RANDOM"

say "1. A new wallet account ($PHONE) with $FUND_KOBO kobo"
ACCOUNT="$(new_account "$PHONE")"
fund_account "$ACCOUNT" "$FUND_KOBO"
check "balance after funding" "$(balance_of "$ACCOUNT")" "$FUND_KOBO"

say "2. Subscribe to $FUND_CODE with $AMOUNT_MINOR kobo ($REFERENCE)"
http POST "$WALLET_URL/api/funds/$FUND_CODE/orders" \
  "$(jq -n --arg a "$ACCOUNT" --argjson k "$AMOUNT_MINOR" '{type: "subscription", account_id: $a, amount_minor: $k}')" \
  "Idempotency-Key: $REFERENCE"
expect_status "Placing the order" 201
show
ORDER_DATE="$(jq -r '.order_date' <<<"$HTTP_BODY")"
check "order status" "$(jq -r '.status' <<<"$HTTP_BODY")" "pending"
check "balance after subscribing (the money left the account)" "$(balance_of "$ACCOUNT")" "$((FUND_KOBO - AMOUNT_MINOR))"
check "holdings before the NAV" "$(http GET "$WALLET_URL/api/accounts/$ACCOUNT/holdings"; jq -r '.holdings | length' <<<"$HTTP_BODY")" 0

say "3. Publish a NAV of $NAV, from the order's date ($ORDER_DATE) on"
NAV_DATE=""
for ((day = 0; day < 60; day++)); do
  candidate="$(date -d "$ORDER_DATE + $day day" +%F)"
  http POST "$WALLET_URL/api/internal/funds/$FUND_CODE/nav" \
    "$(jq -n --arg d "$candidate" --arg n "$NAV" '{nav_date: $d, nav_per_unit: $n}')" \
    "Authorization: Bearer $SERVICE_TOKEN"

  if [[ "$HTTP_STATUS" == "201" ]]; then
    NAV_DATE="$candidate"
    show
    break
  fi

  if [[ "$HTTP_STATUS" != "409" ]]; then
    echo "Publishing the NAV for $candidate: expected HTTP 201 or 409 but got $HTTP_STATUS:" >&2
    echo "$HTTP_BODY" >&2
    exit 1
  fi

  echo "    $candidate already has a NAV, trying the next day"
done

if [[ -z "$NAV_DATE" ]]; then
  echo "No free NAV date found in the 60 days from $ORDER_DATE." >&2
  exit 1
fi

say "4. The holdings"
http GET "$WALLET_URL/api/accounts/$ACCOUNT/holdings"
expect_status "Reading the holdings" 200
show
check "number of holdings" "$(jq -r '.holdings | length' <<<"$HTTP_BODY")" 1
check "fund" "$(jq -r '.holdings[0].fund_code // "none"' <<<"$HTTP_BODY")" "$FUND_CODE"
check "units (amount / NAV = $AMOUNT_MINOR / $NAV)" "$(jq -r '.holdings[0].units // "none"' <<<"$HTTP_BODY")" "$EXPECTED_UNITS"

finish "$AMOUNT_MINOR kobo at a NAV of $NAV became $EXPECTED_UNITS units."