#!/usr/bin/env bash
# Create an OpenShell provider holding a Parallel API key, for agent groups on
# OpenShell credentials (NANOCLAW_OPENSHELL_CREDENTIALS) that use the Parallel
# search MCP. Run it yourself in a terminal: the key is read hidden from the
# keyboard and goes straight to OpenShell, never onto a command line, into
# shell history, or to a coding agent.
#
#   bash scripts/openshell-parallel-provider.sh [provider-name]   # default: parallel
#
# The group's MCP config must then send the key's placeholder itself:
#   "headers": { "Authorization": "Bearer ${PARALLEL_API_KEY}" }
set -euo pipefail

name="${1:-parallel}"
root="$(cd "$(dirname "$0")/.." && pwd)"
profile="$root/docs/openshell/nanoclaw-parallel.yaml"

[ -t 0 ] || { echo "Run this in an interactive terminal (it reads the key from the keyboard)." >&2; exit 1; }
# Lint rejects a profile id that is already registered, so only lint and import when missing.
if ! openshell profile describe nanoclaw-parallel >/dev/null 2>&1; then
  openshell profile lint -f "$profile" >/dev/null
  openshell profile import -f "$profile"
fi
if openshell provider get "$name" >/dev/null 2>&1; then
  echo "A provider named $name already exists. Delete it first: openshell provider delete $name" >&2
  exit 1
fi

printf 'Paste the Parallel API key (input hidden), then press Enter: '
IFS= read -rs PARALLEL_API_KEY
echo
if [ "${#PARALLEL_API_KEY}" -lt 16 ] || [[ "$PARALLEL_API_KEY" =~ [[:space:]] ]]; then
  unset PARALLEL_API_KEY
  echo "That doesn't look like an API key. Nothing created." >&2
  exit 1
fi
export PARALLEL_API_KEY
openshell provider create --name "$name" --type nanoclaw-parallel --credential PARALLEL_API_KEY
unset PARALLEL_API_KEY
echo "Provider $name created. Next: add +$name to the group's entry in NANOCLAW_OPENSHELL_CREDENTIALS, then restart."
