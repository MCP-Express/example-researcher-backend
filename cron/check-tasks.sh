#!/usr/bin/env bash
# Pre-run script for a Hermes cron job: asks the blog-tracker MCP server for work for one role,
# and wakes the profile's agent only when a task has just been started.
# Needs bash, curl and jq.
#
# NOTE: get_task is not read-only. If a task is waiting, calling it starts (claims) that task,
# also when you run this script by hand.
#
# Settings come from check-tasks.env next to this script (or the environment):
#   ROLE       required, researcher or writer
#   MCP_TOKEN  required, the bearer token
#   MCP_URL    optional, defaults to the sandbox server
#
# Output, read by Hermes:
#   nothing to do  {"wakeAgent": false}
#   new task       the task as JSON, then {"wakeAgent": true}
# On failure it exits non-zero with the reason. Hermes still wakes the agent in that case.

set -uo pipefail

DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || exit 1

if [[ -f "$DIR/check-tasks.env" ]]; then
  set -a
  # shellcheck source=/dev/null
  source "$DIR/check-tasks.env"
  set +a
fi

MCP_URL=${MCP_URL:-https://sandbox.mcp-express.com/blog-tracker/mcp}

# Written to stdout, which is what Hermes passes on to the agent.
fail() {
  echo "check-tasks: $*"
  return 1
}

# Prints the get_task result for a role as JSON, or the reason it failed.
get_task() {
  local role=$1 request response reply payload
  request=$(jq -cn --arg role "$role" \
    '{jsonrpc: "2.0", id: 1, method: "tools/call", params: {name: "get_task", arguments: {role: $role}}}')

  # The token goes in through --config so it does not show up in the process list.
  response=$(curl --silent --show-error --fail-with-body --max-time 30 \
    --config <(printf 'header = "Authorization: Bearer %s"\n' "$MCP_TOKEN") \
    --header 'Accept: application/json, text/event-stream' \
    --header 'Content-Type: application/json' \
    --header 'mcp-protocol-version: 2025-06-18' \
    --data "$request" \
    "$MCP_URL") || { fail "$role: request failed. ${response:0:300}"; return 1; }

  # The reply is either plain JSON or a server-sent event stream.
  if grep -q '^data:' <<<"$response"; then
    response=$(sed -n 's/^data: \{0,1\}//p' <<<"$response")
  fi
  reply=$(jq -c 'select(.id == 1)' <<<"$response") && [[ -n $reply ]] ||
    { fail "$role: unreadable reply. ${response:0:300}"; return 1; }

  payload=$(jq -ce '
    if .error or .result.isError then empty
    else .result.structuredContent // (.result.content[] | select(.type == "text") | .text | fromjson)
    end
    | select(has("idea") or has("task"))' <<<"$reply") ||
    { fail "$role: get_task failed. ${reply:0:300}"; return 1; }

  printf '%s\n' "$payload"
}

case ${ROLE:-} in
  researcher | writer) ;;
  *) fail "ROLE must be researcher or writer. Set it in $DIR/check-tasks.env"; exit 1 ;;
esac
[[ -n ${MCP_TOKEN:-} ]] || { fail "MCP_TOKEN is not set. Put it in $DIR/check-tasks.env"; exit 1; }
for tool in curl jq; do
  command -v "$tool" >/dev/null || { fail "$tool was not found"; exit 1; }
done

task=$(get_task "$ROLE") || { printf '%s\n' "$task"; exit 1; }

# A task that is not fresh already has an agent on it.
if jq -e '.idea and .fresh == true' >/dev/null <<<"$task"; then
  printf '%s\n' "$task"
  echo '{"wakeAgent": true}'
else
  echo '{"wakeAgent": false}'
fi
