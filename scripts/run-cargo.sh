#!/usr/bin/env bash
set -euo pipefail

if command -v cargo >/dev/null 2>&1; then
  exec cargo "$@"
fi

user_cargo="$HOME/.cargo/bin/cargo"
if [[ -x "$user_cargo" ]]; then
  exec "$user_cargo" "$@"
fi

echo "Rust is required. Install it from https://rustup.rs and try again." >&2
exit 1

