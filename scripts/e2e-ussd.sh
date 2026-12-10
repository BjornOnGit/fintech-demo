#!/usr/bin/env bash
#
# Proves that a USSD transfer happens exactly once, even when the confirm callback is replayed.
# It creates two wallet accounts, funds the sender, plays a full USSD transfer with
# scripts/ussd-sim.sh, replays the same session, and then checks the accounts and the transfer.
#
# Usage:   scripts/e2e-ussd.sh
#
# Needs the wallet and the ussd-service running (docker compose up -d). Settings are environment
# variables, see scripts/e2e-lib.sh. This one also reads:
#   AMOUNT        whole naira to send                    default 1000
#   FUND_NAIRA    whole naira to give the sender first   default 5000 (must cover AMOUNT)
#
# Exit code: 0 if exactly one transfer happened, 1 if not, 2 if the stack could not be used.

set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
  exit 0
fi

# shellcheck source=scripts/e2e-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-lib.sh"

AMOUNT="${AMOUNT:-1000}"
FUND_NAIRA="${FUND_NAIRA:-5000}"

if [[ ! "$AMOUNT" =~ ^[1-9][0-9]*$ || ! "$FUND_NAIRA" =~ ^[1-9][0-9]*$ ]]; then
  echo "AMOUNT and FUND_NAIRA must be whole naira greater than zero, for example AMOUNT=1000." >&2
  exit 2
fi

if ((FUND_NAIRA < AMOUNT)); then
  echo "FUND_NAIRA ($FUND_NAIRA) must cover AMOUNT ($AMOUNT)." >&2
  exit 2
fi

need curl jq
require_token
wait_for "wallet" "$WALLET_URL/up"
wait_for "ussd-service" "${USSD_URL%/ussd}/health"

AMOUNT_KOBO=$((AMOUNT * 100))
FUND_KOBO=$((FUND_NAIRA * 100))
SENDER_PHONE="$(rand_phone)"
RECIPIENT_PHONE="$(rand_phone)"
SESSION_ID="e2e-ussd-$(date +%s)-$RANDOM"
TRANSFER_REFERENCE="ussd-$SESSION_ID-transfer"

say "1. Two new wallet accounts: sender $SENDER_PHONE, recipient $RECIPIENT_PHONE"
SENDER="$(new_account "$SENDER_PHONE")"
RECIPIENT="$(new_account "$RECIPIENT_PHONE")"
fund_account "$SENDER" "$FUND_KOBO"
check "sender balance after funding" "$(balance_of "$SENDER")" "$FUND_KOBO"

run_session() {
  # ussd-sim.sh takes the number the way a telco sends it: +234 and no leading 0.
  if ! (USSD_URL="$USSD_URL" PHONE="+234${SENDER_PHONE#0}" RECIPIENT="$RECIPIENT_PHONE" AMOUNT="$AMOUNT" \
    SESSION_ID="$SESSION_ID" "$ROOT/scripts/ussd-sim.sh" 2>&1 | sed 's/^/    /'); then
    echo "The USSD session did not end with a successful transfer." >&2
    exit 1
  fi
}

say "2. A full USSD transfer of N$AMOUNT (session $SESSION_ID)"
run_session

say "3. The same session again: the telco repeats every callback, including the confirmation"
run_session

say "4. What exists now"
check "sender balance (funded minus one transfer)" "$(balance_of "$SENDER")" "$((FUND_KOBO - AMOUNT_KOBO))"
check "recipient balance (one transfer)" "$(balance_of "$RECIPIENT")" "$AMOUNT_KOBO"

http GET "$WALLET_URL/api/transfers/$TRANSFER_REFERENCE"
expect_status "Reading the transfer $TRANSFER_REFERENCE" 200
show
check "transfer amount" "$(jq -r '.amount_minor' <<<"$HTTP_BODY")" "$AMOUNT_KOBO"
check "transfer type" "$(jq -r '.type' <<<"$HTTP_BODY")" "internal"

check_entries "ledger entries on the sender (funding credit + one transfer debit)" "$SENDER" 2
check_entries "ledger entries on the recipient (one transfer credit)" "$RECIPIENT" 1

finish "exactly one transfer of N$AMOUNT happened, although the session ran twice."