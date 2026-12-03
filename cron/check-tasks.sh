#!/usr/bin/env bash
# Asks the blog-tracker MCP server for work and opens a Hermes kanban ticket for it.
# Needs bash, curl and jq.
#
# NOTE: get_task is not read-only. If a task is waiting, calling it starts (claims) that task.
#
# Settings come from check-tasks.env next to this script (or the environment):
#   MCP_TOKEN   required, the bearer token
#   MCP_URL     optional, defaults to the sandbox server
#   HERMES_BIN  optional, full path to hermes
#   HERMES_BOARD  optional, kanban board for the tickets, defaults to mcp-marketing
#
# Made for a Hermes script-only cron job: it prints nothing unless a ticket was created,
# and exits non-zero when something failed.

set -uo pipefail

DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || exit 1

if [[ -f "$DIR/check-tasks.env" ]]; then
  set -a
  # shellcheck source=/dev/null
  source "$DIR/check-tasks.env"
  set +a
fi

MCP_URL=${MCP_URL:-https://sandbox.mcp-express.com/blog-tracker/mcp}
HERMES_BIN=${HERMES_BIN:-hermes}
HERMES_BOARD=${HERMES_BOARD:-mcp-marketing}

fail() {
  echo "check-tasks: $*" >&2
  return 1
}

# Prints the get_task result for a role as JSON.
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

check() {
  local role=$1 agent=$2
  local state="$DIR/.check-tasks-$role.state"
  local task current title body output
  local saved_task="" key="" created=""

  task=$(get_task "$role") || return 1

  if ! jq -e '.idea' >/dev/null <<<"$task"; then
    rm -f "$state"
    return 0
  fi

  current=$(jq -r '"\(.idea.id):\(.phase)"' <<<"$task")
  [[ -f $state ]] && read -r saved_task key created <"$state"

  # A fresh claim, or a task we have not seen (e.g. someone else claimed it), needs a new ticket.
  if [[ $(jq -r '.fresh' <<<"$task") == true || $saved_task != "$current" ]]; then
    key="blog-tracker-$current-$(date +%s)"
    created=no
    # Saved before creating, so a failed attempt is retried next run with the same key.
    echo "$current $key $created" >"$state" || { fail "$role: cannot write $state"; return 1; }
  fi

  [[ $created == yes ]] && return 0

  title=$(jq -r '"\(if .phase == "research" then "Research" else "Write" end): \(.idea.title) (idea #\(.idea.id))"' <<<"$task")
  body=$(jq -r --arg role "$role" '
    [ "Idea #\(.idea.id): \(.idea.title)",
      "Direction: \(.idea.direction)",
      (.idea.angle // empty | "Angle: \(.)"),
      (.idea.slug // empty | "Slug: \(.)"),
      (.idea.pr_url // empty | "Pull request: \(.)"),
      "Open feedback comments: \(.open_feedback | length)",
      "",
      "Start by calling the blog-tracker get_task tool with role \"\($role)\" to load the full task.",
      .next
    ] | join("\n")' <<<"$task")

  output=$("$HERMES_BIN" kanban --board "$HERMES_BOARD" create "$title" \
    --assignee "$agent" \
    --body "$body" \
    --idempotency-key "$key" \
    --json) || { fail "$role: hermes kanban create failed. $output"; return 1; }

  echo "$current $key yes" >"$state" || { fail "$role: cannot write $state"; return 1; }
  echo "Created a ticket for $agent: $title"
}

[[ -n ${MCP_TOKEN:-} ]] || { fail "MCP_TOKEN is not set. Put it in $DIR/check-tasks.env"; exit 1; }
for tool in curl jq "$HERMES_BIN"; do
  # Checked before get_task, so a task is never claimed when no ticket can be made.
  command -v "$tool" >/dev/null || { fail "$tool was not found"; exit 1; }
done

status=0
check researcher einstein || status=1
check writer bhanubhakta || status=1
exit "$status"
