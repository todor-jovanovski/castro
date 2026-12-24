# Phase 1 plan

Status: every decision below is made, and every milestone is done, which ends Phase 1.

Phase 1 is "a skeleton for daily use" in [SPEC.md](SPEC.md#phase-1-a-skeleton-for-daily-use), done when Castro replaces plain pi for daily work.
This plan orders the work, lays out the repository, sets up the four test levels and CI, and says where each Phase 0 finding lands.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Principles

- No corner is cut for the fastest or easiest solution: Castro is the environment for all of your work, so each part is built for a seamless experience and the broadest support it can reasonably have ([AGENTS.md](../AGENTS.md)).
- Use Castro daily as early as possible: from milestone 3 on, every agent runs through `castro`, so problems show up in real work.
- Each milestone ends with its tests passing at every level it touches, and with a short manual checklist whose results Castro writes to a log, not ones you report.
- Code from `experiments/` is a starting point only; it is rewritten to the repository's standards.
  Experiments 1 to 4 went in milestone 9, once Phase 1 had replaced them and their packages drew security alerts, and stay in the repository's history up to commit `82591eb`; experiment 5's stays in it from commit `0709e91` until Phase 4's step 5 replaced it.

## Milestones

### 1. Confirm the link handler takes `castro:` links

A throwaway herdr plugin with a `^castro:` pattern, and one Ctrl+click from you on a `castro:` link in pi's fullscreen mode.
If herdr does not pass it on, file links fall back to `file://` and the plain-click question reopens.

Done: herdr passes it on, and a plain click opens nothing ([findings](SPEC.md#findings)).

### 2. Repository, build and test harnesses

- The repository layout below, with npm, TypeScript, Biome for linting and formatting, and vitest.
- The build from ADR-0014: pi's build script and installer lockfile for the pinned version kept in `build/pi/<version>/`, Castro's patch applied to it, the bundle laid out with pi's assets, and the three upgrade checks (patch applies, reproduction against pi's npm bundle, smoke tests).
- The `castro` entry point, which routes commands and imports pi only for commands that start an agent.
- One passing test at each of the four levels, so every later milestone adds tests to a working harness.
- The CI workflow on macOS runners, ready for when the repository is on GitHub.

Done: `npm run build` lays out the package and `npm run check` runs everything, as [build/README.md](../build/README.md) and the [findings](SPEC.md#findings) describe.
The Neovim level needed Castro's msgpack-RPC client, so it was written here rather than in milestone 7.

### 3. Castro as your daily agent

- The installed layout of ADR-0004: versions side by side under `~/.castro/install`, a `castro` launcher on the `PATH`, `castro update --from <build folder>`, which installs a local build and stays the way to try a build during development, and `castro rollback`, since local builds become your daily agent from here on.
- `castro update` as the spec's [Carried over from pi](SPEC.md#carried-over-from-pi) section describes: Castro in place of pi, with pi's package and model catalog updates kept; until milestone 8 it has no releases to update from and says so.
- Castro's own Node ([ADR-0016](adr/0016-castro-runs-on-its-own-pinned-node.md)): the version in `.node-version` and the SHA-256 of its macOS downloads recorded in the package, downloaded and verified when installing, run by the launcher by its full path, and kept out of the `PATH` of the agent's commands, with pi's package installs on Castro's own npm.
- pi's settings folder at `~/.castro/agent`, `piConfig` naming Castro, and projects' `.castro` folders.
- herdr reporting, rewritten from experiment 4: state from pi's events, the resume command as `castro --session <session file path>`, and releasing the pane only on a real quit.
- `castro install`, and `castro import` with its offers ([ADR-0015](adr/0015-own-project-folder-and-setups-imported-by-choice.md)).
- Outside herdr, `castro` works as a plain agent and skips reporting.

At the end of this milestone you import your pi setup and switch to `castro`.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
You installed your own `castro`, imported your pi setup with a login of its own, and used it in herdr, where it came back in its session after herdr's server restarted.

### 4. Editor servers and the Neovim configuration

- Castro's own Neovim ([ADR-0017](adr/0017-castro-runs-its-own-pinned-neovim.md)): its version and the SHA-256 of its macOS downloads recorded in the package, downloaded and verified when installing as Castro's Node is, and run by its full path.
- Castro's Neovim configuration in `nvim/`, pinned with `vim.pack`'s lockfile and installed by `castro update` into a folder per lockfile, with the Tree-sitter parsers of the configured languages ([ADR-0018](adr/0018-plugins-per-lockfile-tools-per-version.md)).
  It holds the plugins Phase 1 uses: nvim-lspconfig, roslyn.nvim, mason.nvim, blink.cmp, nvim-treesitter, snacks.nvim, gitsigns, conform.nvim, which-key, rose-pine and a first castro.nvim; the rest of the starting set comes with the phase that uses it, diffview with review and nvim-dap, nvim-dap-view and easy-dotnet with running and debugging.
- No shortcuts of Castro's own yet: Vim's keys work and plugins are reached by their commands, since every shortcut comes from the keymap in milestone 6.
- Castro's tool lockfile and `npm run lock-tools`, with Castro's own installer for the tools it configures (GitHub assets, NuGet and npm, every file checked against its hash), each in its own folder, installed in the background by the editor server for what its workspace needs ([ADR-0018](adr/0018-plugins-per-lockfile-tools-per-version.md)).
- The offer to install a language server through mason for a file type Castro has not configured, from the registry Castro pins.
- The C#, TypeScript and Python language servers configured as LazyVim does: Roslyn, vtsls, and basedpyright with ruff.
- One C# solution per editor server, chosen and switched as the spec's "C# solutions" section describes.
- Editor server lifecycle ([ADR-0011](adr/0011-no-background-service.md)): the first command that needs one starts it detached, at a socket path derived from the workspace, under a lock so two commands never start two; a dead one is replaced; one with no editor attached and no agent request for 3 hours stops itself, as the spec's "Processes" section describes.
- `castro editor`, which attaches an editor to the workspace's editor server with `--remote-ui`, starting the server if needed.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
You ran `castro editor` on your installed Castro, went to TypeScript and C# definitions across projects after choosing a solution, quit and came back to the same editor server, and stopped it with `:CastroStop` and `:CastroStop!`.
The check added `:CastroStop!`, and fixed an emptied buffer with no file holding off the stop and notifications cut off at 40% of the screen.

### 5. The herdr plugin

- The editor pane, found by what it runs, and the actions that open the editor in its own tab, and bring it beside the pane you are in or send it back to its tab.
- `castro editor <file>[:line[:column]]`, and the link handler for `castro:` and `file://` links, which opens the file in the editor of the workspace you clicked in.
- Editor servers remembering the herdr workspaces that use them, and the plugin stopping those no open herdr workspace uses, checked when a workspace closes, a pane's program exits and herdr starts.
- Set-aside changes: an editor server that stops keeps its unsaved changes, which the next one restores, and the idle stop and `:CastroStop` no longer wait on them.
- Autosave, added at the milestone's review: every change to a file saved about a second after the last one, and at once when you leave its buffer, the editor loses focus or detaches, leaving set-aside changes only what it cannot save.
- The startup tidy-up, which runs `castro editor` again in the panes that held an editor before herdr restarted.
- Registering the plugin from the version that becomes current on every update and rollback, its background check after an agent starts, and `castro doctor`.
- The decisions are in the spec's "Processes" and "Agent and editor" sections; what herdr 0.9.4 does was read from its documentation and source, and the tests confirm it in a throwaway herdr session.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
You installed the plugin into your herdr, and in a throwaway herdr session opened the editor in its tab and beside a pane, opened Ctrl+clicked `castro:` and `file://` links, saw autosave save, undo and refuse to overwrite a file changed on disk, had unsaved changes set aside by `:CastroStop` and restored, and saw the editor server stop when its workspace closed.
The editor coming back after herdr restarts and live handoff, and the beside action sending the editor back, were left to their end-to-end tests.
The review added autosave, and the check added sending the editor back to its tab from the beside action.

### 6. The keymap

- The starter keymap below, your keymap file of changes over it, and `castro keys`, which writes WezTerm's, herdr's, Neovim's and pi's keybindings, refuses a key of yours taken in another layer and leaves out a starter key one of yours takes.
- Castro's own key settings written by every install, update and rollback too, and reloaded in running herdr servers and editor servers.
- WezTerm and herdr configuration touched in one marked place each once you agree, asked once at the first interactive agent start, with a backup, `castro keys --remove`, and the check of herdr's section when herdr or an agent starts and in `castro doctor`, which writes it again.
- The terminal as one writer among several, with WezTerm's first, and a plain message in a terminal Castro cannot configure yet.
- The plugin actions the global shortcuts call: switching between the editor and the agent, and the searches, which open their picker in the workspace's editor.
- ripgrep and fd in Castro's tool lockfile, since the editor's file and text searches need them.
- It comes before the agent's editor features, so they get their keys from the keymap rather than from bindings written for the moment.
- The decisions are in the spec's "Keybindings" and "Processes" sections.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
You installed it, let `castro keys` add Castro's line to your WezTerm configuration and its section to herdr's, and in herdr switched between the editor and the agent and brought the editor beside you and back by their shortcuts, as Castro's log shows; a probe of what WezTerm sends showed Ctrl+Option chords with a letter, and with Shift, arriving as the Kitty keyboard protocol reports them.
The build added the details the spec now has: global shortcuts checked against Neovim's and pi's own keys, a starter key that anything takes left out, writes that do not ask leaving a taken key of yours out, macOS's shortcuts read from your settings, pi's own keys among those WezTerm gives up, Castro's ripgrep and fd first on the editor server's `PATH`, and panes the plugin opens focused in every herdr client, which fixed opening the editor in a tab of its own from milestone 5.
The review before the check kept your own WezTerm bindings of pi's keys, which Castro's file had replaced, made comment and reformat work on a selection in Select and blockwise Visual mode, added the agent's notice when its check writes herdr's section again, and had `castro doctor` notice a changed pi `keybindings.json`.
The check found Cmd+W lost outside the editor, since WezTerm gives it up in every pane, herdr's included, which with Cmd's other clashes at the edges of macOS and WezTerm moved the keymap to Ctrl+Option chords ([ADR-0019](adr/0019-ctrl-option-chords-rather-than-cmd.md)), so WezTerm keeps its Cmd keys, Cmd+W included.
The move took back and forward to Ctrl+Option+Left and Right, since a terminal without the Kitty keyboard protocol sends Ctrl+Option+[ as two Escs, had Castro's Neovim map each key as itself only, and, once the check found that WezTerm on macOS loses Esc with Cmd or Ctrl, took the switch between the editor and the agent and the beside action off Esc, to Ctrl+Option+A and Ctrl+Option+Shift+E, with those Esc chords counted as taken.
The check also had the beside action's log line say what it did.

### 7. The agent and the editor

- Each agent's one connection to its workspace's editor server ([ADR-0020](adr/0020-agents-keep-a-connection-to-their-editor-server.md)): made whenever one runs and made again when one starts, registered with the agent's herdr pane, and carrying the location, what the editor sends and the tools.
- `castro.request`, rewritten from experiment 3, on the msgpack-RPC client from milestone 2, with requests a tool can abandon when its call is cancelled, since a busy editor server answers late or never.
- The first editor tools: `definition`, `usages` and `diagnostics`, a symbol found by its name on a line, with progress rather than a time limit while a language server loads, and asking for the C# solution in the agent's pane when the agent needs it first.
- Clickable file references: references in the agent's text, its thinking and your messages through pi's Markdown transformer, the paths in tool headers through renderers that replace only the headers, and references in tool output added to the lines pi's renderers draw.
- The location line, pushed by the editor server as it changes and shown in the status line, and unfocused, toggled by a key of the keymap's agent section and kept in the session.
- Sending the selection, the errors under the cursor or the cursor's line from the editor into the next message of the agent the switch would go to, which sending a message from an agent now makes its herdr workspace's last agent.
- The decisions are in the spec's "Agent and editor" and "Keybindings" sections.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
The check ran your steps against the installed build in a throwaway herdr session, through a herdr client in a pseudo-terminal that sent the keys as WezTerm sends them and Ctrl+clicked as a terminal reports it, with pi's scripted test model in place of yours; milestone 6's probe had shown WezTerm sending Ctrl+Option chords with a letter, and with Shift, that way.
It saw the location line added, left out when nothing moved and said once when unfocused, the usages and diagnostics tools answer, Ctrl+clicks on a usage, on a reference in the agent's text and on a read header open the editor at their line while a plain click opens nothing, and the selection, an error and, with no agent, a new agent take what the editor sent, as Castro's log shows.
The review had the agent connect again to an editor server too busy to take it, the send step give up on one that does not answer, and the tools say when a file does not exist; the build found that editors did not always come back after herdr restarted on a busy Mac, and, once a cleaner had emptied the build caches, that a vtsls just started answers from the file alone, so the tools wait for its first diagnostics of the file.

### 8. Releases and upgrades

- The repository public before the first release, MIT-licensed, with CI on every push to `main` and every pull request on both Macs, the end-to-end level again on the oldest herdr the plugin supports, and `install.sh` run from scratch under a throwaway home.
  CI's first run since milestone 4 failed where a clean Mac differs from yours, and the milestone fixes it: pi's `grep` found no ripgrep, and Roslyn did not load the C# fixture's solutions.
- Releases as the spec's "Releases and updates" section describes ([ADR-0021](adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)): `npm run release`, and the release workflow publishing the package CI tested, with its attestation, notes, license notices and `install.sh`.
- `castro update` from the newest release, read from GitHub's release pages and checked against the build provenance published beside it, and the notice of a newer release when an agent starts.
- The agent's `grep` and `find` on Castro's own ripgrep and fd, linked into pi's bin folder by every install, update and rollback.
- The upgrade job, daily: one pull request per upgrade, for pi, Node, Neovim, Neovim plugins, Castro's tools and mason's registry, herdr and the .NET SDK, merging itself once CI passes, but for a new major version of Node or .NET or a new minor version of Neovim; Dependabot for Castro's own npm packages and the workflows' Actions; a daily audit of the packages Castro ships; and the workflows linted by actionlint and zizmor.
- What an open-source repository needs: a security policy, contribution guidelines, issue and pull request templates, and the README's install instructions.
- Before it goes public, at the end of the milestone: a review of all the code for vulnerabilities and unwanted mentions, and your employer's names taken out of the files and out of history with `git filter-repo`, its constraint in `AGENTS.md` moving to your own instructions outside the repository; the rewritten history goes to a new public repository under the same name, with the private one, whose history still names them, renamed and kept private.
- Once it is public: the GitHub settings the flow needs, applied once you agree (the rule on `main`, auto-merge, merged branches deleted, and, once the check found a workflow's own pull requests run no CI that counts, the `upgrade` environment for Castro's GitHub App), then your first release, v0.1.0.
  The check installs it with `castro update --force` over your local build of 0.1.0, runs `install.sh` under a throwaway home and runs the upgrade job, verified from Castro's log and GitHub.
  Attestations and auto-merge work only on a public repository, so until then the tests cover them with a recorded attestation and a local stand-in for GitHub's release pages.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
The repository is public, with its rewritten history, the private one is archived, and v0.1.0 and v0.1.1 are published with their attestations.
The check had `castro update` keep a local build of 0.1.0 as new as the release, then `castro update --force` install the release over it once its provenance verified, in about 6 s, and `castro rollback` go back and forth between them, as Castro's log shows.
It ran the release's `install.sh`, as `curl ... | sh` runs it, under a throwaway home with a fresh Mac's `PATH`, which installed Castro, its Node, Neovim, plugins, parsers, ripgrep and fd in 72 s, and started an agent in a terminal, which checked GitHub and said nothing of a release, while one with a newer release recorded said it was out.
The upgrade job's run as Castro's GitHub App opened nine pull requests, whose CI ran without anyone's approval; the plugins' merged itself, and its merge started CI and the merge queue on `main`, while the rest, pi 1.8.0's with its two new keys for deleting a character, were squashed onto `main` together, since GitHub ran no scheduled workflow to move the queue on.
The check had an agent's release check logged, and the advice to add `~/.local/bin` to your `PATH`, which `install.sh` buried in the middle of what the installer says, said last; CI's runs found a test reading Castro's log before the agent had written to it, and a Python test that said nothing of why basedpyright did not attach, which the language server tests now say.
The milestone also moved Castro to Node 26, with pi package folders per Node major version ([ADR-0022](adr/0022-package-folders-per-node-major-version.md)): `castro update` from 0.1.0 to a build on Node 26 installed your packages for it, an agent ran with them, and `castro rollback` returned to Node 24, which found that 0.1.0's installer hung on a newer version's Neovim step, fixed before 0.1.1.

### 9. A complete TUI revamp

Castro's terminal UI, revamped as a whole, as Phase 1's last milestone, and built around the first version of the orchestrator the spec's Goal names, which you want as early as it can come.
That first version is an overview of every open session, with its state and workspace, from which you go to a session, stop it or send it a message; Phase 2 adds each session's task to it, and Phase 7 the helpers each agent started.
Extended choices when setting up the keys, once held here, moved to Phase 8 with the other conveniences for terminals, since Castro works in whatever terminal you use and its keys are not this milestone's focus.
It is built in three steps, each implemented whole, and the spec's "Open sessions and the orchestrator", "Terminal UI" and "Usage" sections hold the decisions:

1. Open sessions ([ADR-0023](adr/0023-open-sessions-publish-a-record-and-take-commands-on-a-socket.md)): every agent in pi's interactive mode, in herdr or any terminal, publishes a record of its session in `~/.castro/open-sessions`, with its state (working, waiting for you, idle, failed), one line of what it does, its workspace, herdr pane, title, model and context use, and takes commands on a socket of its own: stop its run, or send it a message; in herdr it also reports the session's title as the pane's.
2. The orchestrator: `castro sessions`, opened by the global shortcut Ctrl+Option+S in a herdr popup over the pane you are in, and `/sessions` over the agent's transcript, listing every open session by workspace with those waiting for you first, under the limit windows; Enter goes to a session, s stops it, m sends it a message, and outside herdr going to a session says how to resume it.
3. Castro's own look in the agent, in Rosé Pine as the editor: a header with Castro's wordmark and keys, a footer with the session's place and model and meters for the 5-hour and weekly limit windows and the context, read from every response's headers and from Anthropic's usage endpoint and shared by every agent, and a working indicator in Castro's colors; changes move rather than jump, with frames only while something moves.

The three steps were built first; their check, in your herdr with your own subscription's limit windows, and daily use decided what the milestone took next.

What daily use asked for:

- Ctrl+V pasting nothing, as the bundle left out pi-tui's native helper, which reads the clipboard: the package ships it beside the bundle, and a smoke test loads it.
- The footer's lost marks: pi's (auto), xp, cache writes and hit rate, the provider and a virtual model's routed model are back, and the orchestrator's stop dismisses the question a stopped run asked.
- Every subscription's usage, whatever the provider: `/usage` shows the limit windows of every subscription you are logged in to, asking Anthropic's, ChatGPT's, GitHub's and Kimi's usage endpoints, the spec's "Usage" section says how.

- Commands in the background: the agent starts a long command, such as the full suite or a wait on CI's checks, in the background and goes on with its work or ends its turn, and the command's end reaches it as a message, which starts a turn if it is idle.
  pi's `bash` tool runs only in the foreground, so waiting on a pull request's CI held the session, and you with it, for up to 20 minutes.
  Built as the spec's "Background commands" section describes: bash's `run_in_background`, Ctrl+Option+B to move a command to the background, the background tool, the footer's count, and Down in the empty message editor or `/background` to see them and stop them.

- Restarting the agent: after `castro update`, an agent ran its old version until you quit it and ran `castro` again.
  `/restart` starts it again in place on the version now current, continuing its session, and `/restart-and-clear` in a new session, as the spec's "Restarting the agent" section describes.
  `castro update` and `castro rollback` say how many open agents still run another version, and each such agent says so itself as the version changes.

Done: everything above, with its tests at every level and the [findings](SPEC.md#findings).
You checked it in your herdr on 0.1.2 and 0.1.3 with your own subscription: the 5-hour and weekly bars, Ctrl+Option+S and `/sessions` with their keys, the meters' glide and the wordmark's band of light, Ctrl+V with an image, `/usage`, a command in the background and Ctrl+Option+B, and `/restart`.
Castro's log shows `castro update` installing 0.1.3, the orchestrator going to sessions in other herdr workspaces, and `/restart` continuing a session in place in its pane.
Castro replaced plain pi for all your agent work, which ends Phase 1.

## Repository layout

```
package.json         Castro's package; its version is Castro's
src/
  cli/               the entry point and commands that do not start an agent
  agent/             Castro's code inside pi, written as an ordinary pi extension
  editor/            the RPC client and editor server lifecycle
  herdr/             calls to herdr
  keymap/            the keymap and the writers for each tool
  sessions/          open sessions' records and commands, and the orchestrator
  usage/             limit windows, from responses and the providers' usage endpoints, and /usage's screen
  background/        background commands, their processes and output, and their screen
  tui/               Castro's colors, meters, wordmark and transitions
  setup/             import sources and the installed layout
nvim/                the Neovim configuration and castro.nvim
herdr-plugin/        the manifest and the thin scripts that call castro
build/               the bundle build, pi's script per version and Castro's patch
test/                pi integration, Neovim and end-to-end tests; unit tests sit next to their code
docs/
```

## Tests and CI

- Unit tests: vitest, next to the code.
- Package tests: the built package, that it holds all it loads, installs from scratch, updates and starts, each under a throwaway home folder.
- pi integration tests: the built `castro`, driven by pi's scripted test model through a test-only extension, so they test what ships.
- Neovim tests: Castro's own pinned Neovim, headless, with Castro's configuration, plugins and tools installed from its lockfiles by Castro's own code, driven over RPC with Castro's own client.
  C# runs against a real Roslyn and a fixture in `test/fixtures/csharp`: three projects without package references, so they restore offline, one solution in each of the three formats, a file in none, and a `global.json` pinning the SDK.
- End-to-end tests: a throwaway herdr server and session under a throwaway home folder, so the plugin they register never reaches your sessions; herdr's CLI drives panes, and mouse clicks are sent to a nested client as terminal mouse reports.
- Each step of the work runs the tests of what it changed, the pre-commit hook lints and type-checks, and the full suite is CI's to run ([AGENTS.md](../AGENTS.md)).
- CI runs every level on GitHub's hosted macOS runners for every pull request, the upgrade job's included, installing pinned versions of Node, herdr and .NET on a clean Mac each time, and the end-to-end level on the oldest herdr the plugin supports for each release ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)).
  The tests themselves download Castro's Neovim, plugins and tools and check them against their pins, as installing Castro does, with nothing cached in CI so a broken install cannot hide; locally they are kept in `.build`, keyed by their pins.

## Where the Phase 0 findings land

- Kitty keyboard protocol, `DisableDefaultAssignment` and Neovim's chord names: `castro keys` (milestone 6).
- herdr bindings keep their key from the app, as Cmd chords showed: global shortcuts are herdr bindings (milestone 6).
- No hit-enter prompts in any attached editor, and files loaded for the agent without swap files: the Neovim configuration (milestone 4).
- Roslyn picks a solution per buffer: each editor server pins the solution you chose (milestone 4).
- Roslyn's daemon is shared per machine and its first usages are slow: editor tools report progress rather than time out (milestone 7).
- Agent requests answered by notification, and no `neovim` npm client inside pi: milestone 7.
- herdr states, the resume command and releasing on a real quit: milestone 3.
- Registering a herdr plugin reaches every session of the user: end-to-end tests run herdr under a throwaway home folder, which milestone 2 proved keeps the plugin from your sessions.
- Roslyn's background builds rewrite generated files: recorded for checkpoints in Phase 3, not Phase 1.

## Starter keymap

The starter keymap covers what exists by the end of Phase 1, on Ctrl+Option chords ([ADR-0019](adr/0019-ctrl-option-chords-rather-than-cmd.md)): the letters of Rider's macOS shortcuts where Rider has one without a function key, and Rider's Windows and Linux keys where those letters would make two shortcuts one chord, or a chord a terminal sends as another key.
Ctrl+Option is nearly free in every layer: macOS takes only Ctrl+Option+Space, WezTerm's defaults use it only with Shift (' and 5 split panes, the arrows resize them), pi only for Ctrl+Option+], and Vim, Castro's Neovim plugins and herdr not at all.

Global shortcuts, as herdr bindings, work in every pane:

| Action | Key | Rider on macOS |
|---|---|---|
| Switch between this workspace's editor and agent, opening either if it is missing | Ctrl+Option+A, A for agent | none; Claude Code's IDE plugins use Cmd+Esc, which WezTerm on macOS loses, as it does Esc with Ctrl and Option |
| Bring the editor beside the pane you are in, or send it back to its tab | Ctrl+Option+Shift+E, E for editor | none |
| Go to file | Ctrl+Option+Shift+O | Cmd+Shift+O |
| Search everywhere: files, symbols and actions | Ctrl+Option+T | Shift Shift; ReSharper's Go to Everything is Ctrl+T |
| Find in files | Ctrl+Option+Shift+F | Cmd+Shift+F |
| Every open session: go to one, stop it or send it a message, in a popup | Ctrl+Option+S, S for sessions | none |

Editor shortcuts work in every Neovim mode:

| Action | Key | Rider on macOS |
|---|---|---|
| Go to declaration | Ctrl+Option+B | Cmd+B |
| Find usages | Ctrl+Option+U | Option+F7; Rider's Cmd+U, go to super method, gets another key when Phase 8 adds it |
| Go to symbol | Ctrl+Option+Shift+N | Cmd+Option+O, which would be go to type's chord; Rider's Ctrl+Alt+Shift+N on Windows and Linux |
| Go to type | Ctrl+Option+O | Cmd+O |
| Recent files | Ctrl+Option+E | Cmd+E |
| File structure | Ctrl+Option+7 | Cmd+F12; Cmd+7 is Rider's Structure window |
| Back, forward | Ctrl+Option+Left, Ctrl+Option+Right | Cmd+[ and Cmd+], whose Ctrl+Option+[ a terminal without the Kitty keyboard protocol sends as two Escs; Rider's Ctrl+Alt+Left and Right on Windows and Linux |
| Next, previous error | Ctrl+Option+J, Ctrl+Option+Shift+J | F2, Shift+F2 |
| Error description | Ctrl+Option+I | Cmd+F1 |
| Quick documentation | Ctrl+Option+D | F1; Rider's Cmd+D duplicates a line, which stays Vim's |
| Parameter info | Ctrl+Option+P | Cmd+P |
| Context actions and quick fixes | Option+Enter | same |
| Reformat | Ctrl+Option+L | Cmd+Option+L; Rider's Ctrl+Alt+L on Windows and Linux |
| Comment | Ctrl+Option+/ | Cmd+/ |
| Go to line | Ctrl+Option+G | Cmd+L, which would be reformat's chord; Rider's Ctrl+G on Windows and Linux |
| Find action | Ctrl+Option+Shift+A | Cmd+Shift+A |
| Close tab | Ctrl+Option+W | Cmd+W |
| Switcher | Ctrl+Tab, over Vim's `g<Tab>` | same |
| File explorer | Ctrl+Option+1 | Cmd+1 |
| Problems | Ctrl+Option+6 | Cmd+6 |
| Git | Ctrl+Option+9 | Cmd+9 |
| Send the selection, or the error under the cursor, to the agent | Ctrl+Option+K | none; Claude Code's IDE plugins use Cmd+Option+K, and Ctrl+Alt+K on Windows and Linux, to share a selection |
| Switch C# solution | Ctrl+Option+Shift+S | none |

In Phase 1 these use the plugins Castro has:

- Go to type is workspace symbols that are types, as Rider's Go to class, and Recent files lists only this workspace's.
- File structure shows the file's language server symbols as a tree, or Tree-sitter's without one.
- Next error goes to errors first, then warnings when the file has none, as Rider's F2 does.
- Find action lists Castro's actions with their keys, then Neovim's commands.
- Close tab closes the current buffer and keeps its window, since Castro's Neovim has no tab bar.
- Git is snacks' git status picker until diffview comes with review in Phase 3.
- Sending to the agent sends the selection, or the errors under the cursor, or with neither the cursor's line, into the next message of the agent the switch would go to, and goes there.

The agent keeps pi's own shortcuts, beside Castro's own:

| Action | Key | Rider on macOS |
|---|---|---|
| Toggle unfocused, which leaves the location line out of your messages | Ctrl+Option+Shift+U | none |
| Move the command the agent runs to the background, where it runs on | Ctrl+Option+B, B for background | none; Claude Code uses Ctrl+B, herdr's prefix |

Taking these keys removes WezTerm's defaults for Ctrl+Tab (next tab) and Option+Enter (full screen); WezTerm keeps its Cmd keys, so its tabs keep Cmd+T, Cmd+W, Cmd+Shift+[ and ] and Cmd+1 to 9, and herdr's tabs keep their own keys.
pi's own keys take WezTerm's Ctrl+Shift+P (command palette), Ctrl+Shift+F (search), Ctrl+- (smaller font), Ctrl+Page Up and Down (tabs) and Ctrl+Shift+Up and Down (panes) the same way.
Phase 8 makes which of WezTerm's keys the keymap takes a choice when setting up the keys.
The keymap is easy to change later, so this set is a starting point to adjust with use.
