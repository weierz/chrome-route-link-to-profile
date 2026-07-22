#!/usr/bin/env bash
set -euo pipefail

project_root=$(cd "$(dirname "$0")/.." && pwd)
build_cache="$project_root/.build/module-cache"
mkdir -p "$build_cache"

env \
  SWIFTPM_MODULECACHE_OVERRIDE="$build_cache" \
  CLANG_MODULE_CACHE_PATH="$build_cache" \
  XDG_CACHE_HOME="$project_root/.build/cache" \
  swift run --disable-sandbox RouterCoreTestHarness
