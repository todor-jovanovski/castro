# Experiments 1 and 2: Cmd shortcuts and Ctrl+click

Throwaway code for Phase 0, experiments 1 and 2, reused for Phase 1's first milestone (`castro:` links); the findings are in [docs/SPEC.md](../../docs/SPEC.md#findings).

- `start-session.sh`: starts the throwaway `castro-test` herdr session with its own config, and `layout.mjs` lays out its panes.
- `keylog.mjs`: prints every key a pane receives, after asking for the Kitty keyboard protocol as Neovim and pi do.
- `editor/init.lua`: the editor server's configuration, which records Cmd chords and opens files for the link handler.
- `pi-aids.ts`: loaded with `castro -e`; records Cmd shortcuts in pi, and `/links` makes the faux model reply with file references as `castro:` links, one of them to a path that needs percent-encoding.
- `herdr-plugin/`: herdr link handlers that open Ctrl+clicked `file://` and `castro:` links in the editor server.
- `herdr-config.toml`: the test session's herdr config, with a Cmd+E binding standing in for a global shortcut.

## Run it

It needs [experiment 4](../04-castro-entry/) installed, and `config.enable_kitty_keyboard = true` in WezTerm.

```sh
mkdir -p /tmp/castro-exp01
CASTRO_EXP_LOG=/tmp/castro-exp01/events.log nohup nvim --headless --listen /tmp/castro-exp01/editor.sock -u editor/init.lua -i NONE &
herdr plugin link "$PWD/herdr-plugin"
```

Then run `./start-session.sh` in a new WezTerm window, press the shortcuts and Ctrl+click the links from `/links`.
Every result goes to `/tmp/castro-exp01/events.log`.

Afterwards, stop and delete the `castro-test` session, run `herdr plugin unlink castro.experiment-links`, remove the empty folders it leaves under `~/.config/herdr/plugins`, and stop the editor server.
