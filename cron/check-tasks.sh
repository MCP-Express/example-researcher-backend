#!/usr/bin/env bash
# Pre-run script for a Hermes cron job: asks the MCP server for ideas marked needs_research,
# and wakes the agent only when there is at least one. Hands over one idea per run, the oldest.
# What to do with it is written in the Hermes job's prompt. Read-only. Needs bash, curl and jq.
#
# Settings come from check-tasks.env next to this script (or the environment):
#   MCP_URL    required, the server's MCP endpoint
#   MCP_TOKEN  required, the bearer token
#
# Output, read by Hermes:
#   nothing to do  {"wakeAgent": false}
#   work waiting   one idea as {"id", "title"}, then {"wakeAgent": true}
# On failure it exits non-zero with the reason.

set -uo pipefail

DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || exit 1

if [[ -f "$DIR/check-tasks.env" ]]; then
  set -a
  # shellcheck source=/dev/null
  source "$DIR/check-tasks.env"
  set +a
fi

# Written to stdout, which is what Hermes passes on to the agent.
fail() {
  echo "check-tasks: $*"
  exit 1
}

[[ -n ${MCP_URL:-} ]] || fail "MCP_URL is not set. Put it in $DIR/check-tasks.env"
[[ -n ${MCP_TOKEN:-} ]] || fail "MCP_TOKEN is not set. Put it in $DIR/check-tasks.env"
for tool in curl jq; do
  command -v "$tool" >/dev/null || fail "$tool was not found"
done

# Sets `result` to one page of the ideas waiting for research (newest first): {total, results}.
search() { # <offset>
  local request response reply
  request=$(jq -cn --argjson offset "$1" '{jsonrpc: "2.0", id: 1, method: "tools/call", params: {name: "search_entries",
    arguments: {types: ["idea"], status: "needs_research", limit: 1, offset: $offset}}}')

  # The token goes in through --config so it does not show up in the process list.
  response=$(curl --silent --show-error --fail-with-body --max-time 30 \
    --config <(printf 'header = "Authorization: Bearer %s"\n' "$MCP_TOKEN") \
    --header 'Accept: application/json, text/event-stream' \
    --header 'Content-Type: application/json' \
    --header 'mcp-protocol-version: 2025-06-18' \
    --data "$request" \
    "$MCP_URL") || fail "request failed. ${response:0:300}"

  # The reply is either plain JSON or a server-sent event stream.
  if grep -q '^data:' <<<"$response"; then
    response=$(sed -n 's/^data: \{0,1\}//p' <<<"$response")
  fi
  reply=$(jq -c 'select(.id == 1)' <<<"$response") && [[ -n $reply ]] ||
    fail "unreadable reply. ${response:0:300}"

  result=$(jq -ce '
    if .error or .result.isError then empty
    else .result.structuredContent // (.result.content[] | select(.type == "text") | .text | fromjson)
    end
    | select(.total | type == "number")' <<<"$reply") ||
    fail "search_entries failed. ${reply:0:300}"
}

search 0
total=$(jq -r '.total' <<<"$result")
if ((total == 0)); then
  echo '{"wakeAgent": false}'
  exit 0
fi

# Results are newest first, so the last one is the oldest.
if ((total > 1)); then
  search $((total - 1))
fi
idea=$(jq -ce '.results[0] | {id, title}' <<<"$result") || fail "no idea in the reply. ${result:0:300}"
printf '%s\n' "$idea"
echo '{"wakeAgent": true}'
