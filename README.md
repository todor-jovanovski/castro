# Castro

An agent-native development environment that lives entirely in the terminal.
Castro joins herdr, Neovim and the pi agent harness into one environment for coding with agents: navigating code, running and debugging, reviewing changes, and an agent with memory that continues work across sessions.

Status: Phase 0 experiments 1 to 4 and Phase 1 are done, and Phase 2's four steps, tasks, starting and continuing sessions, lessons and searching session history, are built, as the [Phase 2 plan](docs/phase-2-plan.md) describes; it is done once a full day of work runs through automatic handoffs.
Phase 3 starts with per-project accounts, as the [Phase 3 plan](docs/phase-3-plan.md) describes; its six steps, accounts and account lists, switching, the limit prompt, edits through the editor, checkpoints and review, and ask before editing, are built and were reviewed as a whole, and are released together.
Phase 4, running and debugging, is built for the agent first, as the [Phase 4 plan](docs/phase-4-plan.md) describes; its six steps, runs, the debugger for .NET and Node, commands under the debugger, the browser, phone apps, and the debuggers for Python, Go and Rust, are built, after experiment 5, run within the phase, and were reviewed as a whole.
Until Castro has a stable version, anything may change between releases.

## Installing

Castro runs on macOS, on Apple silicon and Intel, and needs Xcode's Command Line Tools (`xcode-select --install`).
It is made to run inside [herdr](https://herdr.dev), in whatever terminal you use; in [WezTerm](https://wezterm.org), Castro also offers to set up the terminal's keys.

```sh
curl -fsSL https://github.com/todor-jovanovski/castro/releases/latest/download/install.sh | sh
```

The script downloads the newest release and the Node it runs on, checks both against the SHA-256 hashes written into it when the release was made, and installs Castro into `~/.castro`, with `castro` linked into `~/.local/bin`.
Running it again repairs an install, or updates one that `castro update` cannot, as 0.5.0, which cannot read 0.6.0's files.
Castro brings its own pi, Node and Neovim, and never uses the ones on your `PATH`.

- `castro` starts the agent; `castro editor` attaches an editor to the workspace's editor server.
- `castro sessions` shows every open session, those waiting for you first, to go to one, stop it or send it a message, and every open task no session works on, to start an agent on it; in herdr, Ctrl+Option+S opens it in a popup.
- The agent keeps a task for each piece of work, with its goal, plan and decisions, across sessions: `castro --task <name>` starts on one, `/task` shows the project's tasks, and a session's task shows in place of its title.
- `castro idea <text>`, or `/idea <text>` in the agent, notes an idea for later, and `/idea` shows them, to take one up.
- A session hands off to a continued session in the same pane as a run ends past 300k tokens, and before an idle session's prompt cache expires, carrying its task, its handoff and your last exchange over; `/handoff` hands off at once, and `~/.castro/config.toml` changes when.
- A new session starts with a briefing: the project's open tasks, its latest sessions that did something, and how many ideas wait.
- The agent now and then proposes a lesson, a short tip that keeps it from repeating a mistake, for every project or one, and preferences, changes to the `CLAUDE.md` or `AGENTS.md` above the repository, without stopping its work; the foot counts them, `/lessons` accepts, edits, moves or rejects each, and every session loads the accepted lessons one line each.
- The agent searches what earlier sessions said and ran when something seems known but is not in its context; `/history` searches the project's sessions as you type and resumes one, and `castro history <words>` prints the matches in any shell, with `--all` for every project's.
- Each folder of projects, such as `~/projects/work`, has a list of the accounts it may use in `~/.castro/config.toml`, and the agent offers no other: `/login` names an account and chooses its list, `/account` renames accounts, logs them out and edits the list, and `/model`, Ctrl+L, or Ctrl+Option+Shift+M in herdr, lists the models under each listed account and moves the session to another, handing off when its context is large; when the session's account hits a limit, the same picker opens, and the model you pick carries the work on.
- The agent's edits to a file the editor has open go through the editor, which keeps your unsaved changes and your cursor, and `u` there undoes one.
- Castro takes a checkpoint of the checkout as each turn starts and ends; `/review`, or Ctrl+Option+0 in herdr, opens the last turn, the session, the task or an earlier turn in the editor's diffview, where you revert changes and files, or undoes a whole turn, and your next message tells the agent what you reverted.
- `/ask`, or Ctrl+Option+Shift+P, turns on ask before editing for the session: each edit of the agent's waits in a form with what it changes, where you accept it, reject it with what you tell the agent, or open it in the editor's diffview beside your file, to change it there, where Ctrl+Option+Y or `:CastroAccept` accepts it and Ctrl+Option+Shift+Y or `:CastroReject` rejects it, as the form does.
- The agent asks what is yours to decide in a form, with answers to pick from, your own words where none fits, and what each would look like.
- Castro draws the agent's whole screen in the terminal's own colors: thoughts fold to a line with how long they took, changes stand beside what was there before, and a click opens any of them; `motion = false` under `[look]` in `~/.castro/config.toml` keeps it still.
- In the agent, `/usage` shows the limit windows of every subscription account you are logged in to, and the agent runs long commands in the background, which Down in the empty message editor shows and Ctrl+Option+B moves a running command to.
- In herdr, the agent runs the project's apps, from its `launchSettings.json`, npm scripts, Makefile and just targets, VS Code's tasks and launch configurations, docker compose services and the run file it keeps its notes in, each in a pane of the workspace's runs tab that runs on after the agent quits; Ctrl+Option+4 goes to the runs tab, and Ctrl+Option+R restarts the run you are in, or the last one started.
- `castro import` brings over what you choose from your pi and Claude Code setups.
- `castro update` installs the newest release once its build provenance verifies, with the release's own installer, and `castro rollback` returns to the version before.
  An agent already open says when another version becomes current; `/restart` starts it again on that version, continuing its session, and `/restart-and-clear` in a new session.
- `castro doctor` checks, and fixes, every place Castro reaches into another tool.

## Where things are

- [CONTEXT.md](CONTEXT.md): the vocabulary; read it first, and use its terms.
- [AGENTS.md](AGENTS.md): the quality bar and constraints for anyone, person or agent, working on Castro.
- [docs/SPEC.md](docs/SPEC.md): what Castro does, how it is built, its risks and the build plan by phase.
- [docs/adr](docs/adr/): the decisions that are hard to reverse, and why they were made.
- [docs/phase-1-plan.md](docs/phase-1-plan.md): how Phase 1 was built, in order.
- [docs/phase-2-plan.md](docs/phase-2-plan.md): how Phase 2 is built, in order.
- [docs/phase-3-plan.md](docs/phase-3-plan.md): how Phase 3 is built, in order, starting with per-project accounts.
- [src](src/): the `castro` command and Castro's code inside pi.
- [nvim](nvim/): Castro's Neovim configuration.
- [herdr-plugin](herdr-plugin/): Castro's herdr plugin, whose commands call `castro`.
- [build](build/): the build, with pi's build script and Castro's patch to it.
- [test](test/): the pi integration, Neovim and end-to-end tests, and their harnesses; unit tests sit next to their code.
- [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md): how to contribute, and how to report a vulnerability.

## Developing

Castro's scripts need Node 24 or newer on the `PATH`; Castro itself runs on the Node `.node-version` pins, which `package.json` asks for too, so npm warns on an older one, and `npm run check` downloads that Node into `.build` and runs everything on it.
Its tests need herdr on the `PATH`, at a version from the oldest to the newest that `build/ci-tools.json` pins for CI, a .NET SDK of the major version `test/fixtures/csharp/global.json` names, at least that one, and Xcode's Command Line Tools, which compile Tree-sitter parsers.
The first test run downloads the macOS builds of Castro's pinned Node and Neovim into `.build`, where the tests find them, so the tests never run the `nvim` on your `PATH`.

- `npm install` installs the tools and points git at `.githooks`, whose pre-commit hook lints and type-checks.
- `npm run build` builds Castro's package into `dist/castro`.
- `npm run install-build` builds it and installs it as a new version of your `castro`, which `castro rollback` undoes; the first time, it also downloads Castro's Node and links `castro` into `~/.local/bin`.
- `npm run check` runs everything on Castro's pinned Node: lint, type checks, the build, the five test levels and the reproduction check.
- `npm run lock-plugins` brings `nvim/nvim-pack-lock.json` in line with the plugins `nvim/lua/castro/plugins.lua` lists, and `npm run lock-plugins -- --update` also moves every plugin to its newest allowed version.
- `npm run lock-tools` pins the newest release of every tool Castro configures, every Tree-sitter parser's source and the files plugins would download, with their hashes, in `nvim/castro-tools-lock.json`; run it after `lock-plugins`, since parsers follow the plugin lockfile.
  `npm run lock-tools -- <tool>...` pins only the tools named and keeps the rest of the lockfile as it is, as when a tool is added to `build/tool-sources.ts`; `-- --tools` pins the tools and mason's registry alone, and `-- --plugins` the parsers and plugin files alone.
- `npm run upgrade -- <component>` moves one thing Castro pins, or CI tests with, to its newest version, as the daily upgrade workflow does; [build/README.md](build/README.md) lists the components.
- `npm run release -- <patch|minor|major|version>` cuts a release, as [build/README.md](build/README.md) describes.
- `npm run audit` checks the packages Castro ships against known vulnerabilities, as the daily audit workflow does.
- `npm test` runs the unit tests; `npm run test:package`, `npm run test:pi`, `npm run test:nvim` and `npm run test:e2e` build first and run one level each.

## License

MIT, in [LICENSE](LICENSE).
