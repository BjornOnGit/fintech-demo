#!/usr/bin/env bash
#
# Proves that one payment webhook, delivered four times, credits the wallet exactly once.
# It creates a wallet account, starts a charge at the gateway, plays the payment provider's
# "success" webhook four times, processes what arrived, and reads the balance.
#
# Usage:   scripts/e2e-funding.sh
#
# Needs the wallet and the gateway running (docker compose up -d). Settings are environment
# variables, see scripts/e2e-lib.sh. This one also reads:
#   AMOUNT_MINOR   the amount of the charge, in kobo     default 100000
#
# Exit code: 0 if the balance rose by exactly one credit, 1 if not, 2 if the stack could not be used.

set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
  exit 0
fi

# shellcheck source=scripts/e2e-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-lib.sh"

AMOUNT_MINOR="${AMOUNT_MINOR:-100000}"

if [[ ! "$AMOUNT_MINOR" =~ ^[1-9][0-9]*$ ]]; then
  echo "AMOUNT_MINOR must be a whole number of kobo greater than zero, for example AMOUNT_MINOR=100000." >&2
  exit 2
fi

need curl jq
wait_for "wallet" "$WALLET_URL/up"
wait_for "gateway" "$GATEWAY_URL/health"

PHONE="$(rand_phone)"
REFERENCE="e2e-funding-$(date +%s)-$RANDOM"

say "1. A new wallet account ($PHONE)"
ACCOUNT="$(new_account "$PHONE")"
check "starting balance" "$(balance_of "$ACCOUNT")" 0

say "2. The gateway starts a charge of $AMOUNT_MINOR kobo ($REFERENCE)"
http POST "$GATEWAY_URL/charges" "$(jq -n --arg r "$REFERENCE" --argjson a "$AMOUNT_MINOR" --arg acc "$ACCOUNT" \
  '{reference: $r, amountMinor: $a, currency: "NGN", accountId: $acc}')"
expect_status "Creating the charge" 201
show

say "3. The provider's success webhook arrives 4 times"
http POST "$GATEWAY_URL/mock/mockpaya/fire" "$(jq -n --arg r "$REFERENCE" '{reference: $r, status: "success", times: 4}')"
expect_2xx "Firing the webhook"
show
DELIVERIES="$(jq -r '.deliveries // empty' <<<"$HTTP_BODY")"
if [[ -n "$DELIVERIES" ]]; then
  check "deliveries" "$DELIVERIES" 4
fi

say "4. The gateway processes what arrived"
run_webhooks

say "5. The balance"
check "balance after 4 deliveries (one credit, not $((AMOUNT_MINOR * 4)))" "$(wait_balance "$ACCOUNT" "$AMOUNT_MINOR" 20)" "$AMOUNT_MINOR"
check_entries "ledger entries on the account" "$ACCOUNT" 1

say "6. Processing again finds nothing left to credit"
sleep 3
run_webhooks
check "balance after processing again" "$(balance_of "$ACCOUNT")" "$AMOUNT_MINOR"

finish "4 deliveries of one webhook credited the account exactly once ($AMOUNT_MINOR kobo)."