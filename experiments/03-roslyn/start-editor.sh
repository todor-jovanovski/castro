#!/bin/sh
# Starts the experiment's editor server for one solution, detached, and prints its process id.
# Neovim's and Roslyn's own files go under /tmp/castro-exp03, not into your home folder.
#   ./start-editor.sh /absolute/path/to/Solution.sln [socket]
here="$(cd "$(dirname "$0")" && pwd)"
exp=/tmp/castro-exp03
socket="${2:-$exp/editor.sock}"
mkdir -p "$exp/xdg"
cd "$(dirname "$1")" || exit 1
env XDG_STATE_HOME="$exp/xdg/state" XDG_DATA_HOME="$exp/xdg/data" XDG_CACHE_HOME="$exp/xdg/cache" XDG_CONFIG_HOME="$exp/xdg/config" \
  PATH="$exp/tools:$PATH" ROSLYN_LANGUAGE_SERVER_DAEMON_KEEPALIVE=0 \
  CASTRO_EXP3_ROSLYN_NVIM="$exp/roslyn.nvim" CASTRO_EXP3_SOLUTION="$1" \
  nohup nvim --headless --listen "$socket" -u "$here/editor/init.lua" -i NONE >"$socket.out" 2>&1 </dev/null &
echo $!
