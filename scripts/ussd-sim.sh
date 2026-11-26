#!/usr/bin/env bash
#
# Plays a full USSD money transfer against a running ussd-service, the way a telco would:
# one callback per screen, each carrying everything the customer has typed so far.
#
# Usage:   scripts/ussd-sim.sh
#
# Settings are environment variables. All are optional:
#   USSD_URL      where the service listens          default http://localhost:3001/ussd
#   PHONE         the sender's number                default +2348031234567
#   RECIPIENT     the number that receives the money default 08099999999
#   AMOUNT        whole naira to send                default 1000
#   SERVICE_CODE  the code that was dialled          default *384*123#
#   SESSION_ID    one id for the whole run           default sim-<time>-<random>
#
# Exit code: 0 if the transfer went through, 1 if it did not, 2 if the service could not be reached.

set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  # Print the comment block at the top of this file.
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
  exit 0
fi

USSD_URL="${USSD_URL:-http://localhost:3001/ussd}"
PHONE="${PHONE:-+2348031234567}"
RECIPIENT="${RECIPIENT:-08099999999}"
AMOUNT="${AMOUNT:-1000}"
SERVICE_CODE="${SERVICE_CODE:-*384*123#}"
SESSION_ID="${SESSION_ID:-sim-$(date +%s)-$RANDOM}"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required." >&2
  exit 2
fi

if [[ ! "$AMOUNT" =~ ^[1-9][0-9]*$ ]]; then
  echo "AMOUNT must be a whole number of naira greater than zero, for example AMOUNT=1000." >&2
  exit 2
fi

if [[ ! "$RECIPIENT" =~ ^0[0-9]{10}$ ]]; then
  echo "RECIPIENT must be an 11-digit number starting with 0, for example RECIPIENT=08099999999." >&2
  exit 2
fi

LAST_RESPONSE=""

# Send one callback. Every field is URL-encoded, so the + * and # survive, as they do from a telco.
send() {
  local text="$1" reply status body

  echo "text='$text'"

  if ! reply=$(curl -sS --max-time 15 -w $'\n%{http_code}' -X POST "$USSD_URL" \
    --data-urlencode "sessionId=$SESSION_ID" \
    --data-urlencode "serviceCode=$SERVICE_CODE" \
    --data-urlencode "phoneNumber=$PHONE" \
    --data-urlencode "text=$text"); then
    echo >&2
    echo "Could not reach $USSD_URL. Is the ussd-service running? (npm run dev, inside ussd-service/)" >&2
    exit 2
  fi

  status="${reply##*$'\n'}"
  body="${reply%$'\n'*}"

  if [[ "$status" != "200" ]]; then
    echo >&2
    echo "The service answered HTTP $status instead of 200:" >&2
    echo "$body" >&2
    exit 2
  fi

  printf '    %s\n\n' "${body//$'\n'/$'\n'    }"

  LAST_RESPONSE="$body"
}

echo "Session $SESSION_ID: $PHONE sends N$AMOUNT to $RECIPIENT"
echo

# What the telco sends: the text grows by one entry per screen.
steps=(
  ""
  "2"
  "2*$RECIPIENT"
  "2*$RECIPIENT*$AMOUNT"
  "2*$RECIPIENT*$AMOUNT*1"
)

for text in "${steps[@]}"; do
  send "$text"

  # END closes the session, so a real telco would send nothing more.
  if [[ "$LAST_RESPONSE" == END* ]]; then
    break
  fi
done

if [[ "$LAST_RESPONSE" == "END Transfer successful" ]]; then
  echo "Done: the transfer went through."
else
  echo "The transfer did not go through." >&2
  exit 1
fi