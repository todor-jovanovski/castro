#!/bin/sh
# Run in a new WezTerm window (Cmd+N): starts the throwaway castro-test herdr session for experiments 1 and 2.
here="$(cd "$(dirname "$0")" && pwd)"
# herdr writes its own files next to its config, so it gets a copy outside the repository.
mkdir -p /tmp/castro-exp01/herdr
cp "$here/herdr-config.toml" /tmp/castro-exp01/herdr/config.toml
# A path that needs percent-encoding in a link, for /links.
mkdir -p "/tmp/castro-exp01/with space"
printf 'Fixture for /links\nThe link points at this line.\n' >"/tmp/castro-exp01/with space/naïve file.md"
exec env -u HERDR_ENV -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_SOCKET_PATH -u HERDR_BIN_PATH \
  HERDR_CONFIG_PATH=/tmp/castro-exp01/herdr/config.toml \
  PATH="$here/../04-castro-entry/bin:$PATH" \
  CASTRO_HOME=/tmp/castro-exp01/home \
  CASTRO_EXP_LOG=/tmp/castro-exp01/events.log \
  sh -c 'node "$0/layout.mjs" >/tmp/castro-exp01/layout.log 2>&1 & exec herdr --session castro-test' "$here"
