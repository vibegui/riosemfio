#!/usr/bin/env bash
# Create a project-specific OpenRouter key with a USD limit and store it straight into the
# Worker secret OPENROUTER_API_KEY. The key itself is never printed.
# Usage: scripts/openrouter-key.sh <name> <limit_usd>
set -euo pipefail

name="${1:?usage: $0 <name> <limit_usd>}"
limit="${2:?usage: $0 <name> <limit_usd>}"

prov="$(security find-generic-password -s openrouter-provisioning -w 2>/dev/null || true)"
if [[ -z "$prov" && -r "$HOME/.config/openrouter/provisioning" ]]; then
  prov="$(tr -d '[:space:]' < "$HOME/.config/openrouter/provisioning")"
fi
[[ -n "$prov" ]] || { echo "no provisioning key (Keychain openrouter-provisioning or ~/.config/openrouter/provisioning)" >&2; exit 1; }

body="$(jq -n --arg name "$name" --argjson limit "$limit" '{name: $name, limit: $limit}')"
res="$(curl -fsS https://openrouter.ai/api/v1/keys \
  -H @<(printf "Authorization: Bearer %s\n" "$prov") \
  -H "Content-Type: application/json" \
  -d "$body")"
unset prov

jq -r '.key' <<<"$res" | bunx wrangler secret put OPENROUTER_API_KEY
jq -r '.data | "created OpenRouter key hash=\(.hash) name=\(.name) limit=\(.limit)"' <<<"$res"
