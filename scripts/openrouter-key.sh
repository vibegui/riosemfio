#!/usr/bin/env bash
# Create a project-specific OpenRouter key with a USD limit and store it in the Worker
# secret OPENROUTER_API_KEY and in .dev.vars. The key itself is never printed.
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

key="$(jq -r '.key' <<<"$res")"
printf '%s' "$key" | bunx wrangler secret put OPENROUTER_API_KEY
# Same key in .dev.vars (gitignored, 0600) so local dev and scripts use the project key too.
touch .dev.vars && chmod 600 .dev.vars
{ grep -v '^OPENROUTER_API_KEY=' .dev.vars || true; printf 'OPENROUTER_API_KEY=%s\n' "$key"; } > .dev.vars.tmp
mv .dev.vars.tmp .dev.vars && chmod 600 .dev.vars
unset key
jq -r '.data | "created OpenRouter key hash=\(.hash) name=\(.name) limit=\(.limit)"' <<<"$res"
