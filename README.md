# Castro

A coding agent for the terminal, built on [pi](https://github.com/earendil-works/pi), with the workflow around it that long work needs: tasks that carry across sessions, handoffs before the context bloats, lessons, history, checkpoints and review, several accounts, and one overview of every open session.

It runs in any terminal, and is at home in [Casterm](https://github.com/todor-jovanovski/casterm), the terminal app made for it, whose editor, language servers and panes it uses.

Castro is in daily use, and until it has a stable version, anything may change between releases.

## Installing

Castro runs on macOS, on Apple silicon and Intel, and needs Xcode's Command Line Tools (`xcode-select --install`).

```sh
curl -fsSL https://github.com/todor-jovanovski/castro/releases/latest/download/install.sh | sh
```

The script downloads the newest release and the Node it runs on, checks both against the SHA-256 hashes written into it when the release was made, and installs Castro into `~/.castro`, with `castro` linked into `~/.local/bin`.
Running it again repairs an install, or updates one that `castro update` cannot, as 0.6.0 and older.
Castro brings its own pi, Node, ripgrep and fd, and never uses the ones on your `PATH`.

`castro update` installs the newest release once its build provenance verifies, and `castro rollback` returns to the version before.
An agent already open says when another version becomes current; `/restart` starts it again on that version, continuing its session, and `/restart-and-clear` in a new session.

## What it does

**Work that carries on**

- The agent keeps a task for each piece of work, with its goal, plan and decisions, across sessions: `castro --task <name>` starts on one, and `/task` shows the project's.
- A session hands off to a continued session in the same pane as a run ends past 300k tokens, and before an idle session's prompt cache expires, carrying over its task, its handoff and your last exchange; `/handoff` hands off at once.
- A new session starts with a briefing: the project's open tasks and its latest sessions that did something.
- `castro idea <text>`, or `/idea <text>` in the agent, notes an idea for later, and `/idea` shows them, to take one up.

**Memory**

- The agent now and then proposes a lesson, a short tip that keeps it from repeating a mistake, or a change to the `CLAUDE.md` or `AGENTS.md` above the repository, without stopping its work; `/lessons` accepts, edits or rejects each.
- It searches what earlier sessions said and ran when something seems known but is not in its context; `/history` searches as you type and resumes a session, and `castro history <words>` prints the matches in any shell.

**Your say over its edits**

- Castro takes a checkpoint of the checkout as each turn starts and ends; `/review` opens the last turn, the session, the task or an earlier turn beside the agent in Casterm, where you revert changes and files, and undoes a whole turn in any terminal.
  Your next message tells the agent what you reverted.
- `/ask`, or Ctrl+Option+Shift+P, turns on ask before editing: each edit waits in a form for you to accept or reject it, and in Casterm to change it in the editor first.
- The agent asks what is yours to decide in a form, with answers to pick from and your own words where none fits.

**Several sessions and accounts**

- `castro sessions`, or `/sessions` in the agent, shows every open session, those waiting for you first, to go to one, stop it or send it a message, and every open task no session works on, to start an agent on it.
- Each folder of projects, such as `~/projects/work`, has a list of the accounts it may use, and the agent offers no other; `/model` lists the models under each and moves the session to another, and opens by itself when an account hits a limit.
- `/usage` shows the limit windows of every subscription you are logged in to.

**At hand**

- Long commands run in the background, which Down in the empty message box shows and Ctrl+Option+B moves a running command to.
- In Casterm, the agent finds definitions, usages and errors with the editor's language servers, your messages say where you are in the editor, which Ctrl+Option+Shift+U turns off for a session, and a click with Cmd on a file it names opens it there.
- Castro draws the whole of the agent's screen in the terminal's own colors; `motion = false` under `[look]` in `~/.castro/config.toml` keeps it still.
- `castro import` brings over what you choose from your pi and Claude Code setups, and `castro doctor` checks, and fixes, what can drift.

pi's own features work as they do in pi: skills, prompt templates, themes, packages, MCP servers, `/tree`, `/fork` and thinking levels, and `~/.castro/agent/keybindings.json` for its keys.

## Where things are

- [CONTEXT.md](CONTEXT.md): the vocabulary; read it first, and use its terms.
- [AGENTS.md](AGENTS.md): the quality bar and constraints for anyone, person or agent, working on Castro.
- [docs/SPEC.md](docs/SPEC.md): what Castro does, how it is built, its risks and what comes next.
- [docs/adr](docs/adr/): the decisions that are hard to reverse, and why they were made.
- [docs/development.md](docs/development.md): what working on Castro teaches that its code does not say.
- [src](src/): the `castro` command and Castro's code inside pi.
- [build](build/): the build, with pi's build script and Castro's patch to it, releases and upgrades.
- [test](test/): the tests that run the built castro; unit tests sit next to their code.
- [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md): how to contribute, and how to report a vulnerability.

## Developing

Castro's scripts need Node 24 or newer on the `PATH`; Castro itself runs on the Node `.node-version` pins, which `package.json` asks for too, so npm warns on an older one, and `npm run check` downloads that Node into `.build` and runs everything on it.

- `npm install` installs the tools and points git at `.githooks`, whose pre-commit hook lints and type-checks.
- `npm run build` builds Castro's package into `dist/castro`.
- `npm run install-build` builds it and installs it as a new version of your `castro`, which `castro rollback` undoes.
- `npm run check` runs everything on Castro's pinned Node: lint, type checks, the build, the tests and the reproduction check.
- `npm test` runs the unit tests; `npm run test:package` and `npm run test:pi` build first and run one level each.
- `npm run look` takes pictures of the terminal UI, as [docs/development.md](docs/development.md) describes.
- `npm run upgrade -- <component>` moves one thing Castro pins to its newest version, as the daily upgrade workflow does; [build/README.md](build/README.md) lists the components.
- `npm run release -- <patch|minor|major|version>` cuts a release, as [build/README.md](build/README.md) describes.
- `npm run audit` checks the packages Castro ships against known vulnerabilities, as the daily audit workflow does.

## License

MIT, in [LICENSE](LICENSE).
