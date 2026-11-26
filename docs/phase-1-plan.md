# Phase 1 plan

Status: draft, under review; nothing here is built yet.

Phase 1 is "a skeleton for daily use" in [SPEC.md](SPEC.md#phase-1-a-skeleton-for-daily-use), done when Castro replaces plain pi for daily work.
This plan orders the work, lays out the repository, sets up the four test levels and CI, and says where each Phase 0 finding lands.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Principles

- No corner is cut for the fastest or easiest solution: Castro is the environment for all of your work, so each part is built for a seamless experience and the broadest support it can reasonably have ([AGENTS.md](../AGENTS.md)).
- Use Castro daily as early as possible: from milestone 3 on, every agent runs through `castro`, so problems show up in real work.
- Each milestone ends with its tests passing at every level it touches, and with a short manual checklist whose results Castro writes to a log, not ones you report.
- Code from `experiments/` is a starting point only; it is rewritten to the repository's standards, and `experiments/` is deleted at the end of Phase 1, except experiment 5's folder if it exists by then.

## Milestones

### 1. Confirm the link handler takes `castro:` links

A throwaway herdr plugin with a `^castro:` pattern, and one Ctrl+click from you on a `castro:` link in pi's fullscreen mode.
If herdr does not pass it on, file links fall back to `file://` and the plain-click question reopens.

### 2. Repository, build and test harnesses

- The repository layout below, with npm, TypeScript, Biome for linting and formatting, and vitest.
- The build from ADR-0014: pi's build script and installer lockfile for the pinned version kept in `build/pi/<version>/`, Castro's patch applied to it, the bundle laid out with pi's assets, and the three upgrade checks (patch applies, reproduction against pi's npm bundle, smoke tests).
- The `castro` entry point, which routes commands and imports pi only for commands that start an agent.
- One passing test at each of the four levels, so every later milestone adds tests to a working harness.
- The CI workflow on macOS runners, ready for when the repository is on GitHub.

### 3. Castro as your daily agent

- The installed layout of ADR-0004: versions side by side under `~/.castro/install`, a `castro` launcher on the `PATH`, and installing from a local build, which stays the way to try a build during development.
- pi's settings folder at `~/.castro/agent`, `piConfig` naming Castro, and projects' `.castro` folders.
- herdr reporting, rewritten from experiment 4: state from pi's events, the resume command as `castro --session <session file path>`, and releasing the pane only on a real quit.
- `castro install`, and `castro import` with its offers ([ADR-0015](adr/0015-own-project-folder-and-setups-imported-by-choice.md)).

At the end of this milestone you import your pi setup and switch to `castro`.

### 4. Editor servers and the Neovim configuration

- Castro's Neovim configuration in `nvim/`: the starting plugin set, pinned with `vim.pack`'s lockfile.
- Tools through mason.nvim at the versions in Castro's tool lockfile, installed in the background by the editor server for what its workspace needs, and the offer to install a language server for a file type Castro has not configured.
- The C#, TypeScript and Python language servers configured as LazyVim does: Roslyn, vtsls, and basedpyright with ruff.
- One C# solution per editor server, chosen and switched as the spec's "C# solutions" section describes.
- Editor server lifecycle ([ADR-0011](adr/0011-no-background-service.md)): the first command that needs one starts it detached, at a socket path derived from the workspace, under a lock so two commands never start two; a dead one is replaced; one with no editor attached and no agent activity for a few hours stops itself.
- `castro editor`, which attaches an editor to the workspace's editor server with `--remote-ui`, starting the server if needed.

### 5. The herdr plugin

- The editor pane action, the link handler for `castro:` and `file://` links, the workspace-close hook that stops the editor server, and the startup tidy-up.
- Registering the plugin from the installed version, so updating Castro updates the plugin.

### 6. The keymap

- The keymap file and its starter set, and `castro keys`, which writes WezTerm's, herdr's, Neovim's and pi's keybindings and refuses a key taken in another layer.
- WezTerm and herdr configuration is touched in one marked place each, as the spec's Keybindings section describes, with a backup, removal, and the startup check for herdr's section.
- It comes before the agent's editor features, so they get their keys from the keymap rather than from bindings written for the moment.

### 7. The agent and the editor

- The msgpack-RPC client and `castro.request`, rewritten from experiment 3.
- The first editor tools: definitions, usages and diagnostics.
- Clickable file references: `path:line` in the agent's text through pi's Markdown transformer, and the paths in tool headers through renderers that replace only the headers.
- The location line and unfocused, and sending the selection and errors from the editor to the agent.

### 8. Releases and upgrades

- `castro update` and `castro rollback` from tagged GitHub releases, once you have put the repository on GitHub.
- The automated upgrade job for pi, Neovim plugins and mason tools.

## Repository layout

```
package.json         Castro's package; its version is Castro's
src/
  cli/               the entry point and commands that do not start an agent
  agent/             Castro's code inside pi, written as an ordinary pi extension
  editor/            the RPC client and editor server lifecycle
  herdr/             calls to herdr
  keymap/            the keymap and the writers for each tool
  setup/             import sources and the installed layout
nvim/                the Neovim configuration and castro.nvim
herdr-plugin/        the manifest and the thin scripts that call castro
build/               the bundle build, pi's script per version and Castro's patch
test/                pi integration, Neovim and end-to-end tests; unit tests sit next to their code
docs/
```

## Tests and CI

- Unit tests: vitest, next to the code.
- pi integration tests: the built `castro`, driven by pi's scripted test model through a test-only extension, so they test what ships.
- Neovim tests: a real headless Neovim with Castro's configuration, driven over RPC with Castro's own client; C# against a small fixture solution with Roslyn.
- End-to-end tests: a throwaway herdr server and session under a throwaway home folder, so the plugin they register never reaches your sessions; herdr's CLI drives panes, and mouse clicks are sent to a nested client as terminal mouse reports.
- The full suite runs locally before every commit.
- CI runs all four levels on GitHub's hosted macOS runners, on merges to `main`, release tags and pi upgrades, installing pinned versions of Node, Neovim, herdr, .NET and Roslyn's language server on a clean Mac each time.

## Where the Phase 0 findings land

- Kitty keyboard protocol, `DisableDefaultAssignment` and Neovim's chord names: `castro keys` (milestone 6).
- Cmd chords in herdr bindings keep the key from the app: global shortcuts are herdr bindings (milestone 6).
- No hit-enter prompts in any attached editor, and files loaded for the agent without swap files: the Neovim configuration (milestone 4).
- Roslyn picks a solution per buffer: each editor server pins the solution you chose (milestone 4).
- Roslyn's daemon is shared per machine and its first usages are slow: editor tools report progress rather than time out (milestone 7).
- Agent requests answered by notification, and no `neovim` npm client inside pi: milestone 7.
- herdr states, the resume command and releasing on a real quit: milestone 3.
- Registering a herdr plugin reaches every session of the user: end-to-end tests run under a throwaway home folder (milestone 2), which is still to be verified.
- Roslyn's background builds rewrite generated files: recorded for checkpoints in Phase 3, not Phase 1.

## Decisions still open

These are decided one at a time before building, and this section shrinks as they are.

- The starter keymap.
