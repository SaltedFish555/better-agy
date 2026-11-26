#!/bin/bash
export PATH="/opt/homebrew/bin:/usr/local/bin:${HOME}/.nvm/versions/node/$(ls "${HOME}/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:${PATH}"
DIR="$(cd "$(dirname "$0")" && pwd)"
exec node "${DIR}/server.mjs" "$@"
