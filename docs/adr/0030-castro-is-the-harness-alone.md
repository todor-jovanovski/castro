# Castro is the harness and its workflow alone

Castro brought a Neovim of its own, with its plugins, language servers and debug adapters, wrote the keys of WezTerm, herdr, Neovim and pi from one keymap, came with a herdr plugin, and gave the agent tools to run, drive and debug apps.
[ADR-0027](0027-castro-is-the-workflow-and-casterm-its-terminal.md) made Casterm its terminal and left open when those go: once Casterm is where the work is done every day.
It is now, and it has an editor with language servers, runs, a browser and a debugger, which every agent in it can use.

So Castro keeps what is its own: pi with Castro's extensions, tasks, handoffs, lessons, history, accounts and usage, the orchestrator, checkpoints and review, and its look.
Everything else is gone, rather than kept beside Casterm's:

- Neovim, its configuration, plugins, language servers and debug adapters, and `castro editor`.
- The keymap and `castro keys`; Castro's three shortcuts in the agent are fixed, and pi's `keybindings.json` changes pi's.
- The herdr plugin, and herdr as an environment.
- The agent's `runs`, `ui` and `debug` tools, with run files, the project's browser, phones and MAUI's debugger.

Castro runs in any terminal.
What takes an editor or panes, which are the agent's language tools, the location line, reviews and proposed edits beside the agent, and going to another session, it has in Casterm.

We chose this because two of everything had to be kept working for what was hardly used: in 315 sessions agents never called `debug`, and `ui` never on a phone.
It took 43,000 of Castro's 96,000 lines, and two of CI's four test jobs.

## Considered Options

- herdr with Neovim kept as a second environment, as ADR-0027 had it: each feature that shows something would go on being built, tested and upgraded twice.
- The `runs`, `ui` and `debug` tools kept, on Casterm's runs, browser and debugger: every session would carry the definitions of tools that Casterm gives any agent already.
- Neovim kept for other terminals, installed only when asked for: the same code and the same upgrades, for nobody.

## Consequences

- In a terminal other than Casterm, the agent finds code with `grep` and `find`, as pi does, Castro's own files open in pi's editor dialog, `/review` undoes whole turns and names the `git diff` that shows the rest, and `castro sessions` prints how to resume a session rather than going to it.
- ripgrep and fd, which pi searches with, are pinned and installed as Castro's Node is ([ADR-0016](0016-castro-runs-on-its-own-pinned-node.md)), rather than with an editor's tools.
- As this version becomes current, it takes Castro's line out of WezTerm's configuration and its section out of herdr's, and unlinks the herdr plugin.
  What versions up to 0.9 kept in `~/.castro` goes once none of them is installed and nothing runs from it, so `castro rollback` works until then; unsaved changes their editor had set aside stay.
- Versions up to 0.6.0, which install a release with their own installer, find no Neovim in it and refuse, so they need `install.sh` ([ADR-0026](0026-each-release-installs-itself.md)).
- It supersedes [ADR-0002](0002-neovim-editor-server-per-workspace.md), [0007](0007-discover-run-configurations-plus-a-run-file.md), [0010](0010-one-keymap-written-into-every-tool.md), [0012](0012-own-neovim-configuration-modelled-on-lazyvim.md), [0017](0017-castro-runs-its-own-pinned-neovim.md), [0018](0018-plugins-per-lockfile-tools-per-version.md), [0019](0019-ctrl-option-chords-rather-than-cmd.md), [0020](0020-agents-keep-a-connection-to-their-editor-server.md) and [0025](0025-running-and-debugging-built-for-the-agent.md), and parts of [0001](0001-reuse-tools-build-what-spans-them.md), [0006](0006-edits-through-editor-server-and-turn-checkpoints.md), [0011](0011-no-background-service.md), [0013](0013-typescript-on-node-outside-neovim.md) and 0027.
