# Castro specification

Status: Phase 0 experiments 1 to 4 and Phase 1 are done, Phase 2's four steps are built, as the [Phase 2 plan](phase-2-plan.md) describes, and so are Phase 3's six, as the [Phase 3 plan](phase-3-plan.md) describes; Phase 4's six steps, runs, the debugger for .NET and Node, commands under the debugger, the browser, phone apps, and the debuggers for Python, Go and Rust, are built, as the [Phase 4 plan](phase-4-plan.md) describes, after experiment 5, run within the phase, and were reviewed as a whole; Phase 5, Castro in any environment, is planned in the [Phase 5 plan](phase-5-plan.md).
Vocabulary is defined in [CONTEXT.md](../CONTEXT.md), and decisions that are hard to reverse have their reasoning in [docs/adr](adr/).

## Goal

One place for all coding work, at home in the terminal, with or without agents: running one or several agents, navigating code (go to definition, find usages), running and debugging, searching, exploring files and reviewing git changes, without leaving the terminal.
The agent keeps short- and long-term memory, renews its context before it bloats, and continues work across sessions without being pointed at them.
Providers and subscriptions are easy to switch, and usage is visible per provider.
Castro runs best in [Casterm](https://github.com/todor-jovanovski/casterm), the terminal app made for it, and also in herdr and any other terminal ([ADR-0027](adr/0027-castro-is-the-workflow-and-casterm-its-terminal.md)).

Castro's value is the harness and its workflow, and how they reach the environment they run in: pi, the editor and the environment's panes working as one, so that everything works without leaving the terminal, with a terminal UI of Castro's own and an orchestrator that oversees and manages every open session.
Nothing of an environment Castro does not run in starts or is written.
It works in whatever terminal you already use: setting up a terminal's own keys is a convenience Castro offers where it can, never something the rest depends on.

All of its user's work goes through Castro, so it aims for a seamless experience and broad support for the languages, project types and tools developers use, and never settles for the quickest solution where a thorough one exists.

## Architecture

- Castro reuses existing tools and builds only what spans them ([ADR-0001](adr/0001-reuse-tools-build-what-spans-them.md)).
- Castro is the agent harness and its workflow, and the environment it runs in plugs in through an environment adapter ([ADR-0027](adr/0027-castro-is-the-workflow-and-casterm-its-terminal.md)): Casterm, its own terminal app in a repository of its own, or herdr.
  In herdr, herdr provides workspaces, tabs, panes, agent state and persistence.
- The editor is Neovim, with one headless editor server per workspace.
  Editors attach to it with `--remote-ui`, and the agent uses the same server over RPC ([ADR-0002](adr/0002-neovim-editor-server-per-workspace.md)).
  In Casterm, its own editor takes that place, with the language servers in its daemon, where the agent asks them too; Neovim runs there only for the debugger, until Phase 5's step 4 moves that as well.
- pi is the only agent harness ([ADR-0003](adr/0003-pi-is-the-only-agent-harness.md)).
- Castro ships as a `castro` command on a pinned pi version, with Castro's extensions built in and its own settings folder ([ADR-0004](adr/0004-own-command-on-pinned-pi.md)).
  An automated flow adopts new pi versions only when Castro's tests pass against them, and the previous version stays installed for a one-command rollback.
- Castro and pi are built into one bundle with pi's own build script, taken from the pinned release and patched for Castro ([ADR-0014](adr/0014-one-bundle-built-with-pis-own-build-script.md)).
- Castro runs on its own Node, at the exact version each release was tested on, which installing Castro downloads and verifies; it is never put on the `PATH` of the commands the agent runs ([ADR-0016](adr/0016-castro-runs-on-its-own-pinned-node.md)).
- Editor servers and editors run Castro's own Neovim, pinned and installed the same way, never the `nvim` on the `PATH` ([ADR-0017](adr/0017-castro-runs-its-own-pinned-neovim.md)).

## Carried over from pi

Castro runs pi's own interactive mode, so these work as they do in pi, inside Castro's settings folder:

- skills, including the shared store in `~/.agents/skills`, prompt templates and themes
- context files (`CLAUDE.md` and `AGENTS.md`)
- pi packages, installed with `castro install`, and MCP servers, added with `castro mcp`
- the project trust prompt, `/tree`, `/fork`, model selection and thinking levels

What pi reads from a project's `.pi` folder, Castro reads from the project's `.castro` folder instead, so a setup made for pi never reaches Castro unless you import it ([ADR-0015](adr/0015-own-project-folder-and-setups-imported-by-choice.md)).

pi packages that find pi's folder themselves, rather than through pi, find Castro's: Castro sets `PI_PACKAGE_DIR` and `PI_CODING_AGENT_DIR` to its own while it runs, as programs built on pi do.
The commands you and the agent run get the values `castro` was started with, so a `pi` started from Castro is your own pi, in its own folder.

pi installs packages into its `npm` and `git` folders, building their compiled parts for the Node that installs them, so each Node major version that installed versions of Castro run on has folders of its own: Node 24's keep pi's names, and another's add its major version, as `npm-node26` does ([ADR-0022](adr/0022-package-folders-per-node-major-version.md)).
`castro update` and `castro rollback` install your packages for the Node of the version that becomes current, saying what they install, and the first agent on a new major version in a project installs the project's, as pi installs any that are missing, and says why.
Offline, where pi leaves out a package it cannot install without a word, both name the packages left out.
The folders of a major version no installed version runs any more are removed: yours by `castro update` and `castro rollback`, and a project's as an agent of an installed version starts in it.

`castro update` keeps the shape of pi's command, with Castro in place of pi:

- `castro update` updates Castro itself to its newest release, which brings its pinned pi, Node and Neovim, as the next section describes, and `--all` also updates your packages.
- `--extensions`, `--extension <source>` and `--models` update packages and refresh model catalogs as pi does.
- `castro update pi` explains that pi comes with Castro's releases.
- `castro update --from <build folder>` installs a local build as a new version beside the others, which is how a build is tried during development; the build installs itself, as a release does.
- `castro rollback` goes back to the version that was current before the last update or rollback.

## Releases and updates

- You cut a release: `npm run release -- <patch|minor|major|version>` checks that `main` is clean, current with GitHub and passed CI, as the pull request it merged with the same files, and that the package installs from scratch and starts on your Mac, sets the version in `package.json`, commits it and tags the commit `v<version>`; pushing the tag is yours ([ADR-0021](adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
- The tag has CI build the package on a clean Mac and test that it installs, updates and starts, and run the end-to-end level on the oldest herdr the plugin supports, since the rest passed on the same files already ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)): CI attests the package's build provenance and publishes a GitHub release with the package, `castro-<version>.tar.gz`, one for both Macs, its provenance as a Sigstore bundle, `castro-<version>.tar.gz.sigstore.json`, and `install.sh`, with notes listing the commits since the previous release and the pi, Node and Neovim it pins.
  The job that signs and publishes runs neither npm nor the repository's code, and the release is a draft until all its files are there.
- A release is identified by its version alone, as `castro 0.2.0`, while a local build adds its commit, as `0.2.0+3c87861`, so a local build of a released commit never passes for the release.
- The license notices of every package a release ships are part of it.
- `castro update` installs the newest release, never a draft or a prerelease, when its version is newer than the current version's.
  A local build counts as its version, so a newer local build is never replaced by an older release, and `--force` installs the newest release anyway.
  It checks the download against its provenance, which must verify against Sigstore's trust root and say that Castro's release workflow built that very file from that tag in Castro's repository, and installs nothing that fails.
  It then has the release install itself: it runs the release's own installer on the release's own Node, which installs the release, Node, Neovim, plugins and keys included, and Castro's log says what each did ([ADR-0026](adr/0026-each-release-installs-itself.md)).
  A release's files are so only ever read by the code that came with them, and what an installed version relies on in a newer release is the short list in that ADR, which CI checks on every build, with 0.6.0 and the newest release updating to the build and the build updating to the newest release.
  Versions up to 0.6.0 install a release with their own installer, so 0.5.0 cannot install 0.6.0 or later; `install.sh` updates them.
  Asking GitHub for the newest release and downloading a release, its Node and Neovim wait up to 30 seconds for a connection to open, and try again on a dropped connection or a server error, four times in all, as `install.sh`'s curl does.
  It reads GitHub's release pages rather than its API, whose hourly limit for requests without a token is shared by everyone behind one address and often used up, so it needs no token.
- An agent starting in your terminal checks for a newer release at most once a day, in the background so the start never waits, and says so: `Castro 0.3.0 is out; castro update installs it.`
  Castro's log says what each check found.
  pi's offline mode and `PI_SKIP_VERSION_CHECK`, pi's own switch for its notice, turn the check off.
- `curl -fsSL https://github.com/todor-jovanovski/castro/releases/latest/download/install.sh | sh` installs Castro on a Mac that has none.
  It downloads the release and Castro's Node, checks both against SHA-256 hashes written into the script when the release was made, and installs the release as `castro update --from` does, which links `castro` into `~/.local/bin`.
  Running it again repairs an install, or updates one that `castro update` cannot.

### Restarting the agent

- An agent runs the version it started on until it quits, so an update or a rollback reaches the agents already open only as they start again.
- `castro update` and `castro rollback` say how many open agents still run another version, from their open sessions' records, and how they move to the new one: with `/restart`, or by quitting and running `castro` where an agent's version has no `/restart`.
- An agent of an installed version says when another version becomes current, as it changes and as each session starts, once for each version: `Castro 0.3.1 is now the current version; /restart starts this agent on it.`
  It watches the install folder for the change, so it says so at once.
- `/restart` starts the agent again on the version current now and continues its session; `/restart-and-clear` does the same in a new session.
  A local build run from its folder starts again from that folder, so a build made since is the one that starts.
- The agent quits as `/quit` has it quit, then replaces its own process with the new one, so it keeps its pid, its terminal and its herdr pane, which keeps its agent and resume command throughout.
  It clears the screen and its scrollback first, as pi does when it shows another session, and the new agent shows the continued session from its start.
- It starts again with the environment and the flags castro was started with, before any restart, less those that pick a session, the messages and files to send, and the session's name.
  `/restart` also leaves out the model, the thinking level and the API key, which the session keeps, as pi's resume command does.
- When a run is under way or commands run in the background, it asks first, since restarting stops them, as quitting does.
  A session kept only in memory, as with `--no-session`, cannot be continued, so only `/restart-and-clear` restarts it.

## Importing a setup

- `castro import` lists what it finds in your pi and Claude Code setups, for yourself and for the current project, and copies only what you tick; `--list` only shows it, and `--yes` imports what is ticked by default.
- Nothing is imported automatically.
  The first interactive `castro` run that finds a pi setup offers an import once, and a project with a `.pi` folder but no `.castro` folder gets a one-line offer at its first session; whatever you answer is remembered.
  Both come before the session starts, so the session loads what you imported.
- Everything starts ticked except what would replace something Castro already has or something from pi, sessions, logins and Claude Code's MCP servers that are private to you; what Castro already has is not listed.
  An instructions file for every project that another would keep from loading starts unticked too, since pi reads only the first of `AGENTS.md` and `CLAUDE.md` in a folder.
- From pi: settings, packages, skills, prompt templates, themes, extensions, instructions for every project (`AGENTS.md`, `CLAUDE.md`), `SYSTEM.md` and `APPEND_SYSTEM.md`, custom models, MCP servers, API keys and sessions, for yourself and from a project's `.pi` folder.
  - Packages are installed again at the version pi has, then recorded in Castro's settings as pi had them, so updates follow the same rules.
    A local package is loaded from where it is, or from Castro's copy when it lives in pi's folder.
  - The files packages keep in pi's folder come along: everything there that is not pi's own.
  - Settings come without pi's own records, and without `npmCommand` (Castro installs packages with its own npm) and `sessionDir` (Castro keeps its sessions apart).
  - Sessions come over with the entries pi has finished writing and pi's modification time, by which pi finds the session to continue in a folder.
    A session Castro does not have is copied, one pi continued after an earlier import is brought up to date, and one continued in Castro stays as Castro has it.
- From Claude Code: skills, MCP servers, slash commands as prompt templates, and your `~/.claude/CLAUDE.md`, for yourself and from a project's `.claude` folder and `.mcp.json`.
  - Skills linked from `~/.agents/skills` are left alone, since Castro loads that store itself, as are the skills Claude Code syncs from your claude.ai account.
  - MCP servers that use SSE are left out, because pi does not support it.
  - A project's servers that are private to you in Claude Code go into `.castro/mcp.json`, which is inside the project, so they start unticked.
- Subscription logins are not copied, because pi saves a new refresh token on every refresh and two copies would log each other out.
  Castro offers to move pi's login instead, which logs pi out, and otherwise says where to sign in; MCP servers' sign-ins are treated the same way.
- Keybindings are never imported, because the keymap writes them, and neither are the projects you trusted in pi, since Castro asks for itself.

## Storage

These are defaults chosen while writing the build plan; they are easy to change before Phase 2.

- Castro's settings folder is `~/.castro`; pi's own files (sessions, logins, packages) live in `~/.castro/agent`.
- Installed versions, their Node and Neovim, and the launcher live in `~/.castro/install`, linked onto the `PATH` from `~/.local/bin/castro`, with what the last check for a newer release found, and when, in `~/.castro/install/release-check.json`, and Sigstore's trust root, which `castro update` checks releases against, in `~/.castro/install/sigstore`.
- pi's bin folder, `~/.castro/agent/bin`, where pi looks for ripgrep and fd before the `PATH`, holds links to the current version's own, which every install, update and rollback writes.
- Castro's Neovim keeps its own data, state and cache, such as undo history, in `~/.castro/nvim`, and never reads or writes your own Neovim's folders; the programs it starts get your environment as `castro` was started with it, but for Castro's own ripgrep and fd first on their `PATH`, which snacks.nvim finds by name for the editor's searches.
- Neovim plugins live in one folder per plugin lockfile under `~/.castro/install/nvim-plugins`, and tools in one folder per tool, version and lock entry under `~/.castro/tools`, shared by the installed versions that use them ([ADR-0018](adr/0018-plugins-per-lockfile-tools-per-version.md)).
- Set-aside changes live in `~/.castro/set-aside`, one folder per workspace named like its editor server's socket, until the next editor server of that workspace restores them.
- The herdr panes `castro editor` runs in are recorded in `~/.castro/herdr/editor-panes`, one file per pane, until its editor quits, herdr no longer has the pane or its herdr session is deleted.
- Each herdr workspace's last agent, the one the switch between the editor and the agent last left or that you last sent a message from, is recorded in `~/.castro/herdr/last-agents`, one file per herdr workspace, until herdr no longer has the workspace or its herdr session is deleted.
- Each open session's record lives in `~/.castro/open-sessions/<pid>.json`, beside the socket its agent takes the orchestrator's commands on, until the agent quits, or a reader finds it gone ([ADR-0023](adr/0023-open-sessions-publish-a-record-and-take-commands-on-a-socket.md)); a long home folder puts the socket under `/tmp/castro-<uid>`, as it does an editor server's.
- The limit windows agents last learned live in `~/.castro/usage/limit-windows`, one file per provider or account, with when the usage endpoint was last asked, so every agent and the orchestrator show the same numbers.
- The accounts Castro manages live in `~/.castro/accounts.json`: each login's id, the provider it is at and its name, and the ids of accounts you logged out of, which are never given again; a login's credential stays in pi's `auth.json` under its id.
- Each run's folder lives in `~/.castro/runs`, under one folder per herdr workspace and checkout: what it runs, the last request made of it, its record, kept current by the run's wrapper in its pane, and its output's logs, the current run's and the one before; a run's folder goes once its wrapper is gone, as after its pane closed.
  It is under the home folder rather than the temporary one, since herdr's plugin actions and the agents in its panes may be given different temporary folders.
- Castro's log, `~/.castro/logs/castro.log`, records what Castro did that you cannot see, such as its reports to herdr and what an update or an import changed, without credentials or file contents.
- A project's `.castro` folder holds its pi resources (settings, skills, prompt templates, extensions and packages) and any Castro files the team commits.
  Running Castro in the home folder reads `~/.castro` as that folder, so Castro's own files there must not use the names pi reads, such as `settings.json`, `skills` or `extensions`.
- Configuration people read and edit is TOML: Castro's settings, the keymap file, the account lists, and run files, which the agent writes and you may edit.
- Castro's settings live in `~/.castro/config.toml`, named like herdr's and unlike pi's `settings.json`, and hold only what you change from Castro's defaults, as the keymap file does: the handoff threshold, whether handoffs are automatic, the idle handoff's size, how many months the history index keeps, how long session files are kept, and the account lists, which `/login` and `/account` also write, changing only those lines.
  Settings per project wait until there is a need for them, when a project's `.castro/config.toml` can add them.
  The handoff's settings are `automatic`, `threshold` and `idle-threshold` in its `[handoff]` table, the history's `index-months` and `delete-sessions-after-months` in its `[history]` table, and the account lists in its `[accounts]` table, `default` and one key per folder, such as `"~/projects/work"`; Castro writes the file with only comments naming each setting and its default when it is missing, each session reads it as it starts, and a key it does not know or a value of the wrong kind shows a warning and keeps that setting's default.
- Your keymap file is `~/.castro/keymap.toml`; the key settings Castro writes from it live in `~/.castro/keys`, with whether you agreed to Castro's place in WezTerm's and herdr's configuration, except pi's `keybindings.json`, which lives in `~/.castro/agent`.
  They are the editor section in Neovim's notation (`editor.json`), Castro's own agent shortcuts in pi's (`agent.json`), the file WezTerm's line loads (`wezterm.lua`), Castro's section of herdr's configuration as Castro last wrote it (`herdr.toml`), and what Castro remembers (`state.json`): your answer, the version that wrote the keys and the backups it kept, each beside the file it backs up, named like it with `.before-castro` added.
- Memory meant for people to read is Markdown: task state, ideas, handoffs and lessons; general ideas, which belong to no project, live in `~/.castro/ideas`, and general lessons, for every project, with the preferences waiting for review, in `~/.castro/lessons`.
- Indexes and history are SQLite, through Node's built-in `node:sqlite`, so they add no dependency: the session index, `~/.castro/session-index.db`, with each session's line for briefings and the history index's words, and usage.
- Each project has its own folder under `~/.castro/projects`, holding its tasks, ideas, handoffs, lessons, private run file, C# solution choice and its browser's profile, created only when there is something to keep in it.
  It is named after the repository with 8 hex digits of the SHA-256 of the project's identity, such as `shop-3f9a1c2e`, and records that identity in a `project.json`, with the main checkout an agent last found it in, from which the orchestrator finds its checkouts.
  A task keeps its state in `tasks/<name>/task.md` there, each idea is a file of its own in `ideas`, and each of the project's own lessons, proposed or accepted, is a file of its own in `lessons`.
  An origin URL is compared without its scheme, user, `.git` suffix or letter case, so `git@github.com:org/repo.git` and `https://github.com/org/repo` are one project.
  A project is identified by its repository's origin URL, or by its main checkout's path when it has no remote, so all of its worktrees share one folder; a folder outside git is a project of its own.
  A project identified by its path that gains an origin carries its folder over to its new identity, so its tasks and ideas stay with it.
- Checkpoints are git objects in the project's own repository, under `refs/castro/`, which no branch or stash uses and `git push` never sends.
  A task's are kept while it is open and for 30 days after it finishes, and those of a session without a task for 30 days after its last turn.

## Memory

| Kind | Where it lives | When it loads |
|---|---|---|
| Preferences | `CLAUDE.md` and `AGENTS.md` files in parent folders | Always |
| Project knowledge | The project's docs (`AGENTS.md`, `CONTEXT.md`, ADRs), committed or untracked per repository | The instructions file always, the rest on demand |
| Lessons | Private, outside the repository: general ones for every project, and a project's own, shared by all its workspaces | A one-line index always, the full text when relevant |
| Task state | With the task | Always, while the task is active |
| Ideas | Private, outside the repository, one set per project shared by all its workspaces | How many are open always, an idea's full text when it is used |
| Session history | pi's session files, inside Castro's folder | Only when searched |

Memory loads once at session start and does not change mid-session, so the provider's prompt cache stays valid.

### Session history

- The agent searches it with its `history` tool, across the project's sessions in all its worktrees, and reads part of one: its handoff, its line, or the messages and tool calls around a match; the session a continued session carries on from comes first, and the tool's instructions point the agent to it when something seems known but is not in its context, such as an earlier error or a dead end.
  A search returns at most about 10 matches with short snippets, some 1,500 tokens, and reading part of a session is capped the same way, with a pointer to read more.
- `/history <words>` lists the matches with when, the task and a snippet, newest first, under their session's line, searching again as you type, with the messages and tool calls around the selected match in a pane below; Enter resumes that session, as `/resume` does, or goes to its pane when another agent has it open, and tab switches to every project's sessions.
  `castro history <words>` prints them in any shell, with the command that resumes each session, and `--all` searches every project's sessions, imported pi sessions included.
- What is searched: your messages, the agent's text, the commands and paths of its tool calls, and the start and end of each tool's output, so an exact error message is found, but not `read`'s output, which is the repository's own content, nor thinking.
  Every word must match, a "quoted phrase" matches its words in a row, and words are stemmed, so restart finds restarted.
- The index is SQLite's full-text index through `node:sqlite`, kept in `~/.castro`, storing only the words, not the text again, since snippets are read from the session file at the matching entry; each search first indexes what the session files gained since the last one, so no background process keeps it ([ADR-0011](adr/0011-no-background-service.md)).
- It keeps the last 12 months, a setting, and drops older sessions, which it can always index again from their files; your sessions took 291 MB in their first two months, and 363 MB a week later index in about 1.5 seconds into about 10 MB.
- Castro never deletes session files unless you set how long to keep them, which deletes older ones with their handoffs and index entries, but never one an agent has open; `castro doctor` reports the space sessions and the index take.

### Who writes memory

- Task state, handoffs and briefing entries are written automatically.
- Ideas are written by you, or by the agent when you ask it to; only you mark one done or delete it.
- The working agent keeps the task state current as it works, and writes the handoff itself as its last step before handing off.
  Castro adds the facts it reads from the session's entries without a model: files changed, commits and pull requests, and commands run with how each ended, test runs among them.
- A lesson is a short tip that keeps agents from repeating a mistake or getting stuck, which no fix or doc removes: its title says the tip in one line, and its text adds a few sentences at most, 600 characters, with why it was proposed in a sentence, so the queue stays quick to go through.
  What the agent learns goes where it belongs first: a bug is fixed rather than learned, or told to you when the fix is large; how a project works goes in its docs; how you like work done is a preference.
- A lesson is general unless it holds only in its project: general ones load in every project, from `~/.castro/lessons`, and a project's own only in that project, for what its docs cannot hold, as in a repository whose docs are not yours to change.
  The index names both alike, so no two lessons share a name.
- Lessons and preferences are only proposed by the agent, since they live outside the repository, where no pull request reviews them.
  A proposal never interrupts the run: it waits for your review, the agent says so in one line, and the foot counts the proposals to review, general and the project's.
- `/lessons` reviews them, each with its title, its text and why it was proposed: Enter accepts, e edits it in the editor, r rejects, without asking again, and s moves a lesson between every project and this one.
  It lists the proposals waiting first, each saying its scope, then the accepted lessons for every project, then this project's, with the selected one's text, why, the lessons a merge replaces and a preference's diff below, and its edge says how much of the index's budget the lessons take.
  A proposal and the lesson it becomes are one file, whose status says which it is, so editing works alike before and after accepting.
  Rejecting deletes a proposal, since a record of it would only help if every session loaded it; retiring a lesson keeps its file, never loaded, and `/lessons` shows the retired ones, from which one is restored.
  What holds in every project is a preference rather than a lesson, proposed as a diff to the `CLAUDE.md` or `AGENTS.md` it belongs in, through the same review.
  The diff is an exact edit of a file the session loaded from outside the repository, the global one in `~/.castro/agent` or one in a folder above the repository, and accepting it writes nothing when the file has changed so that its old text no longer occurs once.
- Project knowledge is edited by the agent in the repository as part of its work, like code, and reviewed in the pull request.
- The agent proposes a lesson rarely: only when you correct it on something it should have known, or it lost real time to something that would catch an agent again; most sessions propose none, nothing at a handoff or a task's finish asks for one, and a session proposes one lesson at most.
  It proposes lessons and preferences through its `lesson` tool, which also reads a lesson's full text and lists the proposals waiting, so two sessions do not propose the same; at most 5 wait at a time, general and the project's together, and a preference waits with the general lessons, since it holds beyond the project.
- Accepted lessons load as one line each in the system prompt as a session starts, and the agent reads a lesson's full text through a tool when it is relevant.
  The index stays under about 1,500 tokens, some 40 lessons; past that, `/lessons` asks you to merge or retire some, and the agent may propose merges.
  Until you do, the newest lessons that fit load, with a line saying how many older ones do not, which the tool lists; in `/lessons`, x retires a lesson, and m merges those marked with space, of one scope, into one new lesson, opened in the editor, retiring them.
  A lesson that replaces others may replace those of either scope, as a general lesson that grew out of a project's.
- Finishing a task offers its pending lesson proposals for review, each to accept, reject or leave for later, which it is until you choose, and asks what becomes of an idea it took up, then archives the task.

## Tasks and sessions

- A continued session keeps the task of the session it carries on from.
- A new session takes the task named on the command line, or the open task for its branch when that is not the default branch, in any of the project's worktrees, and says so in one line.
  Otherwise it starts without a task, and the agent attaches one as soon as your message makes clear which.
- A task records its branches: the one it was created on, unless that is the default branch, and any other that a session on it switches to, such as the one the agent creates for a step.
  Only a switch the session made itself counts, which Castro tells from the branch before and after each command the session runs, its agent's or your own; a switch made elsewhere in the same checkout, as by another agent, is never recorded, and is told to you and the agent, so it does not commit onto another task's branch.
- A session has one current task at a time, and remembers every task it worked on, for its line in later briefings.
  Switching branches never changes the task by itself, since checking out the default branch for a moment or rebasing should not move a session off its task; only `/task`, or the agent attaching one, does.
- Attaching a task mid-session adds its task state as a message, never to the system prompt, so the prompt cache stays valid.
- The task state holds the task's goal, its plan as a checklist, the decisions made and why, open questions and key files, under a header Castro keeps with the task's name and status, its branches, the idea it took up and its sessions.
- The agent writes it through a tool, one whole section at a time, under a lock: as it finishes a step of the plan, makes a decision or meets an open question, and as its last step before a handoff.
  It makes those calls beside its other tool calls rather than as steps of their own, so keeping the task state costs no extra round trip to the model; the facts Castro collects itself, such as files changed, go into handoffs instead.
- The task state stays under about 2,000 tokens, and an update that would pass that asks the agent to condense it first, finished steps first, since it loads into every session of its task.
- It loads into the system prompt as a session starts; what the agent writes during the session is not loaded again, and changes you make to it in the editor reach the running session as a short note with your next message.
- The agent finishes a task when its goal is met, as when its pull request merges or you say it is done, or, for a task with no branch, when it has its answer, and says so; you finish one with `/task finish`, and `/task` reopens one.
- Finishing adds an outcome line to the task state, such as "Merged as #30", then asks in one dialog what becomes of the idea the task took up, offers the lesson proposals of the task still waiting, and whether to delete the task's local branches and its worktree, then archives the task: it leaves the briefings, stays searchable, and its branches no longer bring sessions onto it.
  When the agent finished the task, the dialog opens once its run has ended and never holds a handoff, as "Context renewal" says.
- Deleting is only offered, never done unasked, and ticked only when nothing would be lost: a branch whose work reached the default branch, as git's history or its pull request shows, with no commits since, and a worktree with no uncommitted or untracked changes and no other open session in it; anything else shows unticked, with what it would lose.
  A checkout on the task's branch moves to the default branch first, brought up to date, which Castro does only when it has no uncommitted changes, and a worktree the finishing session runs in is removed once that session quits.
  Only local branches are deleted, and stale remote-tracking ones pruned; a remote branch is left alone, since deleting it means pushing.
- A new session on a finished task's branch says the task is finished and that `/task` reopens it, rather than reopening it, since a follow-up may well be a new task.
- A briefing marks an open task untouched for two weeks as stale, so forgotten tasks are finished or deleted rather than piling up.
- Every new session starts with a briefing, about 20 lines at most: the project's open tasks, the one on the current branch first, each with its goal and progress, at most about 8; the last 5 to 8 sessions of all its worktrees that did something, each with when, its task, its line and its id, by which the agent can look into it; and how many open ideas the project has.
  It stays under about 600 tokens, each session's line cut to one short line.
  It goes into the system prompt as the session starts, and shows folded at the top of the transcript, so you see what the agent was told; a continued session starts from its handoff instead.
- Each session's line, such as "Fixed the flaky restart test and released it as #30", is the agent's, which keeps it current as it works, through the tool it keeps the task state with, beside its other tool calls, so it is there however the session ends; a session that never wrote one gets a line Castro builds from its title and the facts it collected, such as its commits, pull requests and files changed.
- The session index behind briefings is built from pi's session files, scanning what they gained since the last scan as a new session starts, off the agent's main thread, so sessions from before Castro had it are briefed too; it keeps each session's project, tasks, line and capped facts, and no other text, and the history index adds the words to the same scan.
- The agent creates a task on its own as soon as a session's work has a goal and an end, such as a feature, a bugfix or an investigation, and says so in one line, since a question would hold its run while you are in another pane; research stays without a task until it turns into work.
  You create one yourself with `/task new` or `castro --task <name>`.
- Each task has a short name you can type, such as `restart-command`, and a one-line goal.
- Wherever a session's title shows, at the message box's edge, as its herdr pane's title, which herdr's sidebar shows, and in the orchestrator, its task's name and the plan's progress show in its place, such as `restart-command 2/5`; a session without a task keeps its title.
- `/task` lists the project's open tasks, the current one first, then by when they were last worked on, with stale ones marked, each with its goal, progress, branches and the open sessions on it.
  Enter makes one the session's task, n creates one with its name and goal, r renames, f finishes with the finishing dialog, e opens its task state in the editor, d deletes one that should not exist after one confirmation, and a shows the finished ones, from which o reopens one; `/task new <name>` and `/task finish` work directly.

### Ideas

- Ideas are what you might do in a project, written down as they came to you, such as those of a brainstorm; work already shaped, such as a plan's next steps, can be tasks that have not started instead.
- Each idea is one Markdown file in its project's folder: its title and text, when it was added and from which session, whether it is open, taken up or done, and the tasks that took it up.
- You add one with `/idea <text>` in the agent or `castro idea <text>` in any shell, and neither goes through the model; `castro idea` without text opens a new idea in the workspace's editor, for a longer one.
  With `--general`, an idea belongs to no project, for one that does not exist yet, and is kept in `~/.castro/ideas`; taking it up in a session makes it a task of that session's project, as you usually start a new project by opening its folder first.
  In a brainstorming session the agent adds the ones you ask it to, one each, through a tool.
- You edit an idea at any time: e in `/idea` opens it in the workspace's editor.
- Every briefing says how many open ideas the project has, in one line that never grows with them.
  The agent reads an idea through a tool only when it is used: when you name one, when the agent creates a task, which may take one up rather than leave it as a duplicate, and when it plans work that an idea bears on.
- `/idea` lists the project's open ideas, then the general ones, which no briefing counts, and Enter takes one up: its text goes into the message editor as a draft you can reshape for the session before you send it, which changes that message only, never the idea.
- An idea taken up leaves the open count and `/idea`'s list at once, so ideas being worked on never crowd anything.
  Finishing the task that took it up asks what becomes of it: done, deleted, or open again when only part of it is built.
- A done idea is kept as a record but never loaded; search and `/idea`'s done view find it, so the agent can say an idea was done in a task rather than suggest it again.
- You delete an idea at any point, with d in `/idea` and one confirmation, and mark one done with x; n in `/idea` adds one.
- The agent takes an idea up when it creates a task from it, and may suggest marking one done or deleting it, as when it sees one already built or obsolete; only you mark an idea done or delete it.

## Context renewal

- When the context grows past the handoff threshold, Castro hands off as the run ends, never during it, and carries on in a continued session in the same pane ([ADR-0005](adr/0005-handoffs-renew-context-compaction-is-a-safety-net.md)).
- The threshold is tuned for quality rather than capacity: 300k tokens by default, a setting, since 100k would hand heavy work off every few runs, and lowered to three quarters of the window of a model that cannot hold it with room to spare; automatic handoffs can be switched off.
  How full the message box says the context is, is measured against it, so you see a handoff coming.
- Handing off is one turn you see as "Handing off…", in which the agent updates the task state and answers with the handoff: what it was doing, where things stand, what comes next and what to watch out for.
  An answer rather than a tool, since a tool's definition would sit in every session's cached system prompt for a call made once a session, and could not be there for that turn alone without breaking the prompt cache; a turn that ends without an answer, or fails, hands off nothing, and the session goes on.
  That turn reads the context from the prompt cache, so it costs little, and Castro adds what it reads from the session's entries without a model: files changed, commits and pull requests, and commands run with how each ended.
  The handoff is kept as Markdown in the project's folder, as `handoffs/<session id>.md`, named for the session that wrote it.
- The continued session starts in the same process, as a pi session linked to the one it carries on from, so the pane, herdr's resume command, background commands and the editor connection carry on.
  Its context is the system prompt, with the task state, then the handoff and your last exchange, your last message and the agent's last answer, which the transcript shows at its top, the handoff folded; the earlier transcript stays in the session it carries on from.
  It stays lean: the handoff about 1,500 tokens at most, Castro's facts capped, and each message of the exchange word for word up to about 3,000 tokens, past which its middle is cut.
- Esc during the handoff's turn cancels it, and the session goes on until the next run ends past the threshold; a message you send during the handoff's turn waits for the continued session, which answers it, or goes back into the message editor when the handoff is cancelled, as pi puts back a message queued for a run you stop.
  So does a background command's end, which reaches the continued session as it would have the session that started it.
- Compaction is only a safety net for a run that overflows before its turn ends: pi's trigger already sits close to the end of the model's window, 16k tokens short of it by default, where Castro leaves it, and Castro builds compaction's summary from the task state of a session with a task; `/compact`, which you ask for, keeps pi's own summary.
- `/handoff` hands off on demand, and `/handoff <focus>` tells the continued session what to focus on.
- Between runs, pi keeps the provider's prompt cache warm while a refresh costs less than the miss it prevents, for up to 30 minutes.
  When it stops and the context is past a size worth renewing, 100k tokens by default, a setting, Castro hands off just before the cache expires, about 30 to 35 minutes after the last run, so writing the handoff reads the cache cheaply and your next message starts small.
  Below that size the saving is small and the whole context worth more, so the session stays as it is; nor does a frozen session hand off, nor one whose question waits on you, nor one you have typed a message into without sending it, nor one whose cache pi does not keep warm, since it then expires 5 minutes after the last run, too soon to take you for away: Castro takes you for away when the cache expires at least 20 minutes after the last run, as an hour-long cache, which pi does not warm while idle, does too.
  The continued session says on top that it was handed off while you were away, before the prompt cache expired.
- The questions Castro asks once a run has ended, such as the finishing dialog, need no model, so they never hold a handoff, which reads the prompt cache while it is warm, where you may answer them hours later.
  A handoff due as the run ends goes first, and the question opens in the continued session; a handoff that comes while it waits for you, as before an idle session's cache expires, closes it, and the continued session opens it again with what you had chosen.
  A question opens only while the session is idle with nothing waiting to run, so when the continued session starts a run at once, as for a message you sent during the handoff's turn, the question opens as that run ends.
- Moving a session to another account loses its prompt cache as its expiry does, so past the same size Castro hands off instead, writing the handoff on the account whose cache holds the context, and the continued session goes on with the new account.

### Frozen sessions

Frozen sessions come in Phase 6, since handoffs already keep contexts lean and coming back to an idle session cheap.

- `/freeze` freezes the current session, and again unfreezes it; the foot shows a frozen session.
- Everything in it stays as it was, so coming back is as if it never went idle: the agent, its open session and herdr pane, its background commands, its workspace's editor server, and its prompt cache.
- A frozen session never hands off on its own, and compacts only to survive an overflow, so its context stays whole.
- Its workspace's editor server never stops for being idle.
- Castro keeps its prompt cache warm until you unfreeze or quit, moving it to the provider's 1-hour cache, which costs far less to keep: about $0.08 an hour for a 150k-token context on Opus, after one cache write.
  `/freeze` shows the expected cost per hour, and on a subscription the refreshes count against its limit windows.
- On an Anthropic subscription, Castro keeps the cache with Anthropic's keepalive beta, `cache-keepalive-2026-09-03`, as Claude Code 2.1.336 and oh-my-pi do: a request on the 1-hour cache that advertises the beta, and whose response answers `anthropic-cache-keepalive: active`, gets a record that `POST /v1/messages/cache_touch` with its request id renews, with the cache behind it, without sending the conversation again; a record lapses about 5 minutes after its last renewal, so Castro touches every 30 seconds while the session is frozen, and stops pi's own warming meanwhile.
  Castro adds the beta, asks for the 1-hour cache and reads the answer through pi's extension events, and touches with the login pi keeps, as it asks the usage endpoint, so it patches nothing in pi.
  A short experiment first settles whether Anthropic takes the beta and the touch from Castro, how long touching keeps a cache, and whether touches count against the limit windows.
- Elsewhere, pi stops warming after 30 idle minutes whatever an extension decides, so warming beyond that needs a change in pi that lets an extension lift the limit for a session, which Castro proposes upstream rather than patching pi, an issue drafted for you to file then if it is still needed.
  Until then, a frozen session there stays warm for about 90 minutes, 30 of warming, then the 1-hour cache, and the foot shows the warmth left.

## Agent and editor

- Each agent uses the editor server of the workspace its session's folder is in, as `castro editor` run in that folder would, so its tools answer for the checkout it works in ([ADR-0020](adr/0020-agents-keep-a-connection-to-their-editor-server.md)).
  It keeps one connection to it whenever it runs, connecting when one starts and never starting one for that alone.
  Over it the editor server pushes your location as it changes and delivers what you send from the editor, and the agent's editor tools use it, starting the editor server when there is none.
  In Casterm, each agent keeps a connection to its daemon instead, which tells it where you are in the editor of the agent's session and nothing else; what you send from Casterm's editor goes straight into the agent's prompt.
- A message you send carries a location line, on a line of its own at its end, which the transcript shows dimmed: where you are in the file window you were last in, as against the explorer, a picker or a terminal.
  It names the file, line and column, the word under the cursor, the selection, and the file's error count when it has errors, as in `Editor: src/editor/rpc.ts:120:5 on "EditorConnection", lines 118-130 selected, 2 errors`; a selection within one line is quoted, as in `selected "decodeMultiStream(this.#socket)"`.
  Paths are relative to the session's folder, or start with `~` outside it.
  It rides on the new message, so the cached prompt is unaffected, and it is only added when your location changed since your last message; the system prompt says once, in its cached part, that a location line holds until the next one.
  What has no lines, such as a picture in Casterm's editor, is named by its path alone.
  So the model never takes an old location for yours, the next message after the editor closes says `Editor: closed` once, and `Editor: no file open` when no file window is left open.
  Steering and queued messages carry it too, and messages an extension sends never do.
- One key in the agent toggles unfocused, which leaves the location line out for prompts unrelated to the editor; the next message after you turn unfocused says `Editor: not shared` once.
  Each session is unfocused or not on its own, and keeps it in the session, so it survives a herdr restart and `/reload`, and a continued session keeps it too.
  The foot shows the location the next message would carry, or that you are unfocused, and nothing while no editor is attached.
- The agent fetches code through tools when the location line makes it relevant.
- Through the editor server, the agent has language-server tools, definitions, usages, implementations, symbols, rename and diagnostics, and its `debug` tool, which "Running and debugging" describes.
  - `definition` and `usages` take a file, a line and the symbol's name as written there, with which occurrence when the name appears more than once on the line, since models know the line and the name but miscount columns; a name that is not on the line gets an answer saying so.
  - They answer grouped by file, each location as `path:line:column` with its trimmed source line, so the agent rarely reads afterwards, cut to pi's output limits with the total stated; a definition outside the source files, such as in a .NET assembly's metadata, is named as such rather than left out.
  - `diagnostics` takes files and answers their errors and warnings as of their content on disk; checking a whole project stays the build's job, since a language server knows only the files it has loaded.
  - The editor server answers them by notification, so they never block it.
    While a tool is installed or a language server loads they report progress, such as "Roslyn is loading the solution, 35 s", with no time limit, and Esc abandons the request and cancels it in the language server; an editor server that does not answer at all fails the call after 30 s, saying it may be busy.
  - A file type without a language server gets an answer saying so, and C# follows the "C# solutions" section below.
  - The system prompt has the agent prefer them over text search for symbols in languages with a language server.
- From the editor, one key sends the selection, the errors under the cursor, or with neither the cursor's line, and the current debugger frame once there is one, into your next message.
  A selection arrives as a reference, such as `src/editor/rpc.ts:118-130`, followed by the selected lines in a fenced code block, an error as `src/foo.ts:12:5: error TS2322 (typescript): Type 'string' is not assignable to type 'number'.` followed by its line of code, and a line as its reference alone.
  It goes in at the cursor of pi's editor, whose paste handling folds a long block into a marker it expands as you send, so several sends build one message; the editor goes back to Normal mode.
  The model sees what you saw, unsaved changes included, without reading the file.
- What the editor sends goes to the agent the switch between the editor and the agent would go to, and focuses its pane, so you type your question at once.
  Sending a message from an agent makes it its herdr workspace's last agent, as leaving it by the switch does, so both keys go to the agent you work with.
  With no agent in the herdr workspace, it opens one as the switch does, with what you sent waiting in its first message.
  Outside herdr it goes to the agent you last sent a message from, among those connected to the editor server, and the editor says where it went, or that no agent runs.
- File references are links: Ctrl+click opens the file at that line in your editor.
  It is the editor of the workspace you clicked in, whichever checkout holds the file, so a click never starts a second editor server and each herdr workspace keeps one editor; a file from another checkout gets only what this workspace's language servers make of it.
  A link to a folder shows it in the editor's file explorer, and one to a file the editor cannot show, such as an image or a PDF, opens it in its default app.
  The same `file://` links other programs print, such as `ls --hyperlink`'s, open the same way when they name this Mac.
  Castro makes every file link itself and gives it a `castro:` address that no app claims, so a plain click on one does nothing, rather than opening the file in another app, and pi stays in its fullscreen mode.
  - In the agent's text, its thinking and your messages, references in prose and in inline code become links: `path`, `path:line`, `path:line:column`, `path:line-line`, `path#L12` and the compiler style `path(12,5)`, relative to the session's folder, absolute or under `~`.
    Only paths that exist do, so a file the agent is about to create, or a word that merely looks like a path, is never a dead link; fenced code blocks stay plain, since Markdown holds no links there, and `file://` links become `castro:` ones.
  - The paths a step names, with the line a read starts at, or the first line an edit changed once that is known: `read`, `edit`, `write`, `ls`, `grep` and `find`.
  - References in tool output: the results of Castro's own tools, `grep`'s lines and `bash`'s output, such as compiler errors and stack traces, so a click on a build error opens it at its line, as Rider's console does.
  The links only change what is displayed: the session and the model's context keep the plain text.
- When you ask the agent to show you something, it can open a file or highlight lines in your editor.
  While it works on its own, it never moves your cursor or changes what you are looking at.

### C# solutions

- An editor server loads one solution at a time for C#, as a Rider window opens one solution.
- The choice is remembered per project, as a path within the checkout, so its worktrees and a restarted editor server reuse it without asking.
- Castro asks only when C# is first needed and the project has no remembered solution, or the remembered one is missing from this checkout, wherever you are: in the editor, or in the agent's pane when the agent needed it first.
  The list shows every `.sln`, `.slnx` and `.slnf` file with its project count, found among the files git does not ignore, or outside git by a walk that skips `bin`, `obj`, `node_modules` and the like.
  A workspace with exactly one solution uses it without asking, and one with none uses Roslyn's project mode.
- A command and a key switch solutions at any time, listing the current one first, which reloads Roslyn, and the status line shows the current solution.
- Nothing is written into the project's checkout; finding solutions runs only when Castro asks or you switch, so starting an editor server with a remembered solution costs one small file read.
  Finding them and reloading Roslyn happen in the background, so the editor server goes on answering its editors and agents meanwhile, however large the workspace.
- For a file outside the loaded solution, the editor says so and offers to switch to a solution that contains it, and the agent's tools say the same instead of returning empty results.
  The agent may suggest switching but never switches on its own, since reloading disrupts your editor.

## Edits and review

- When a file is open in the editor server, loaded there whether or not a window shows it, agent edits change the open copy and save it ([ADR-0006](adr/0006-edits-through-editor-server-and-turn-checkpoints.md)).
  Your unsaved changes are kept, `u` undoes an agent edit like one of your own, and your cursor and view never move.
  The agent reads the open copy while it holds unsaved changes, and never edits one whose file changed on disk while it held them, which `:w!` or `:e!` settles.
- Files that are not open are written straight to disk, so the agent is never limited to, or slowed by, what you have open.
- At the start and end of every turn, Castro takes a checkpoint of the workspace's checkout, which also covers changes made by commands such as formatters and code generators; a folder outside git has none.
- A checkpoint leaves out untracked files over 10 MB, which review names, and repositories of their own inside the checkout, which have their own history.
- Review shows what a turn, a session or the whole task changed, in diffview, and any hunk, file or whole turn can be reverted to its checkpoint; your next message tells the agent what you reverted.
  In Casterm it is a pane beside the agent with every file in one scroll, where you revert a change, the lines you selected or a file, and can put back what you reverted.
- "Ask before editing" is a per-session switch that turns every edit into a proposed edit you accept, adjust in the editor or reject.
  A form in the agent shows its diff and asks whether you take it; one of its answers opens it in the editor's diffview beside your file, where what you leave is what you accept, and the agent is told how you changed it, or what you said when you rejected it.
  In Casterm it opens beside the agent as one text, where the lines the edit takes away stand between the others, and closing it there without an answer leaves the form asking.
  You answer it in the form or in the editor, in Casterm with its buttons and keys, and in Neovim with the editor actions to accept and reject it, Ctrl+Option+Y and Ctrl+Option+Shift+Y, or `:CastroAccept` and `:CastroReject`; saving it there only keeps your change, since you may save out of habit before you are done.
  The foot shows the switch, the session keeps it, as does its continued session, and while it is on the agent changes files only with its edit and write tools.

## Running and debugging

- Running and debugging are built for the agent first ([ADR-0025](adr/0025-running-and-debugging-built-for-the-agent.md)): it runs, drives and debugs the project's apps when you ask, or on its own when it needs to check a change, and the editor shows what it does rather than offering a debugger of its own made for you.
  - Nothing needs setting up before the agent can act: it can start, debug and drive any app Castro finds.
  - The agent has three tools for it, `runs`, `debug` and `ui`, each taking actions as `background` does, with compact answers, so they cost little of its context; the phone part of `ui` is offered only in projects that have a phone app.
  - The agent chooses how to find a problem, whether by logs, a probe, a pause, a test or a print statement; Castro gives it the means and a short guide to when each pays off, never a procedure to follow.

### Run configurations and the run file

- Castro discovers run configurations live from `launchSettings.json`, npm scripts, Makefile and just targets, `.vscode/launch.json` and `tasks.json`, and docker compose services, and never copies them ([ADR-0007](adr/0007-discover-run-configurations-plus-a-run-file.md)).
  A run configuration's name says where it comes from, as `dotnet:Api/https` for the `https` profile in the Api project's `launchSettings.json`, `npm:web/dev` for the `dev` script of `web/package.json`, `make:test`, `just:build`, `task:Build`, `launch:Debug API` and `compose:db`, so it is the same in every worktree; the run file's own have bare names.
- The run file is the agent's notes on how to run the project's apps, for what those formats cannot express: run groups, readiness signals (a log line, an open port or an address that answers), dependencies and MAUI device targets.
  The agent writes down what it works out, such as that the API starts before the front end, or the deep link that opens a screen, so later sessions need not work it out again; you may edit it, and never have to.
  Its entries refer to discovered run configurations by name.
- New run configurations go where the project already keeps them; in a project that has none, they go in the run file.
- The run file is private per project by default, in the project's Castro folder, and can be committed as `.castro/runs.toml` where the team agrees; where both exist, the private file's entries win.
- Rider's private run configurations are not imported: the agent reads them, as any other source, when it works out how to run a project, and writes what it needs into the run file.

### Runs

- Each run gets its own named pane in its herdr workspace's runs tab, opened without moving you from where you are, and keeps running when the agent quits or you detach; any agent in that herdr workspace sees, starts and stops it.
  Its output is also kept in a log, so the agent reads all of it, whatever the pane's scrollback holds.
- Once a run ends, its pane says how and stays until you close it, which forgets the run: r there runs it again, and q closes it.
- One global shortcut restarts the run in the focused pane, or the workspace's last started run elsewhere, and another goes to the runs tab.
- Stopping a run sends its process group SIGTERM, and SIGKILL 10 seconds later to what is left, since docker compose takes up to that long to stop its containers.
- A run is ready when its readiness signal says so: the run file's, a task's own end pattern, or what Castro knows of common servers, such as ASP.NET's "Now listening on" or a `launchSettings.json` profile's address answering.
  A run group starts its runs in order, each once those it depends on are ready.
- The agent's `runs` tool lists run configurations and runs, and starts, restarts, stops, reads and waits on runs: until one is ready, writes a pattern or ends.
- A run the agent started that ends on its own reaches that agent as a message, with how it ended and its last lines, as a background command's end does; once someone restarts it, its end is theirs to hear of.
- Runs need Casterm or herdr; outside both, the `runs` tool says so.

### Debugging

- Debug sessions live in the editor server, through nvim-dap, where they outlive the agent's restarts and the editor shows them, so breakpoints, probes, stepping and variables are shared between you and the agent.
- The agent attaches the debugger to a run when it needs one, without restarting it, or to any process by its id, and detaches afterwards; an attached run stays attached across its restarts.
  .NET apps use netcoredbg, Node apps js-debug, Python apps debugpy, Go apps Delve, and Rust, C and C++ apps CodeLLDB, and in the editor `launch.json` entries start under the debugger where Castro ships their debug adapter.
  A Python process takes the debugger in a run, through Castro's hook in it, which starts debugpy as the debugger attaches.
  Delve and CodeLLDB attach through macOS's debugserver, which asks for your password the first time in a while unless developer tools access is on, and Castro says so when an attach fails for it.
- Debug adapters never outlive the editor server: it ends its debug sessions as it exits, and a debug adapter's server that would otherwise run on ends itself once the editor server is gone.
- Detaching answers once each debugger has let go of its app, so a detached app is running free when the agent hears it is.
- nvim-dap's log, which `:DapShowLog` opens, has every message Castro and the debug adapters exchange when the editor server starts from a `castro` run with `CASTRO_DAP_LOG_LEVEL=DEBUG`, for a debugger that misbehaves.
- A probe records chosen values, or the locals where it is, and the top of the stack, each time it is hit, then lets the app go on at once, so a hit costs the app milliseconds; it is removed after its last hit, five by default.
  It is set on the line holding the text the agent gives, stays on its line as files change, and says so when its line is gone rather than moving to another.
- Exceptions can be recorded the same way, thrown or only unhandled, with their type, message, frames and locals.
- A pause is a breakpoint that stops: the agent gets the place, the top frames and the locals, and can evaluate expressions, step and continue.
- Probe hits and exceptions come back in the `debug` tool's answers, and those the agent is not waiting for reach it as a message once they stop coming, so you can reproduce a problem yourself while it waits; each agent gets the hits of its own probes.
- The agent runs a command under the debugger, with its probes set first, above all a test, as bash runs it, in the foreground until moved to the background: .NET test hosts, VSTest's and Microsoft.Testing.Platform's, and the command's Python processes wait for the debugger, which attaches to them as they start, the programs `go test`, `go run` and `cargo` build start stopped until it attaches, and js-debug follows every Node process the command starts.
  The answer has the command's output, the processes the debugger followed and what its probes recorded; a command the debugger cannot follow is stopped, since its test hosts would wait for it forever.
- The editor shows the agent's probes and pauses beside your breakpoints, each with its own sign, and the line a paused app stopped at, without moving your cursor; your breakpoints are listed to the agent, and from the editor, keys toggle breakpoints, continue, step, stop and open the debug view, stopping detaching from attached apps, which run on, and stopping the agent's commands under the debugger.

### Driving apps

- The agent's `ui` tool opens and drives an app's interface and reads what it shows: the screen as a list of elements with references, acting on an element by its reference, screenshots for when the look matters, and the app's logs.
- Web front ends run in a browser of the project's own: Chrome with a profile in the project's Castro folder, so logins stay, unseen unless the agent or you show it, and driven through Playwright's core library.
  Showing it, with `ui show` or `/browser`, starts it again as a window with its tabs and cookies, as to log in, and hiding it makes it unseen the same way.
  Every agent of the project shares it, each in a tab of its own, and the last agent that used it stops it as it quits.
- An action on the page answers with what it changed, and with how many console errors and failed requests came meanwhile, which `ui logs` gives in full, a line that repeats once with how often it came.
  The front end's code takes probes like any other, through js-debug attached to the same browser and its source maps, mapped to the folder of the front end's dev server.
- Phone apps run on Android emulators and phones through adb, and on iOS simulators and iPhones through Xcode's `simctl` and `devicectl` with AXe for the screen; with a device named, the `ui` tool lists and starts devices, starts the app and opens its deep links, reads the screen as elements with references and acts on them, takes screenshots and reads the app's log, and a phone reaches the project's runs on the Mac through `adb reverse`.
  The phone part of `ui` is offered only in projects that have a phone app.
- MAUI projects have a run configuration per phone platform, such as `dotnet:App/android`, which builds, installs, starts and follows the app on the device the run file's `device` names or the one running, its log in the run's pane; the debugger attaches to it as to any run, on Android while the app runs, and on an iOS simulator by starting it again for the debugger.

## Background commands

- The agent runs a command that takes long, such as the full test suite, a build, a dev server or a wait on CI's checks, as a background command, and goes on with its work or ends its turn meanwhile: bash's `run_in_background` starts one and answers at once with its id, `bg1` and on, and bash's timeout, if it gives one, stops it once it passes.
  Where the agent's process ends with its prompt, as in pi's print mode, bash runs it in the foreground instead.
  The agent's key in the keymap's agent section, Ctrl+Option+B, moves the command the agent waits on in the foreground to the background, where it runs on, and the agent's call answers with what it wrote so far; the working indicator names the key once a command has run for 2 seconds.
- A background command is a child of the agent, in a process group of its own, so it never outlives the agent ([ADR-0011](adr/0011-no-background-service.md)): it runs in pi's shell, with the environment and settings bash's commands get, and quitting the agent stops its background commands, as it does commands it waits on.
  Its output goes to a log file in a folder of the agent's own under the temporary folder, removed as the agent exits, and those of agents gone are removed by the next; the agent keeps the latest 50 commands that ended, with their logs.
  Runs, from Phase 4, are another thing: a started run configuration, in a herdr pane of its own you can see, which outlives the agent.
- Its end reaches the session that started it as a message, with how it ended, its last 20 lines and its log, which starts a turn when the agent is idle and steers the run it works on otherwise; one you stopped is told without starting a turn, one its timeout stopped as one that ended, one the agent stopped or waits on is not told again, and another session the agent replaced it with only gets a notification.
- The background tool lists the agent's background commands, with the process of each that runs, gives what one wrote since the agent last read it, at most pi's 50 KB of its end with the log for the rest, waits until one ends, 10 minutes at most by default and as long as the agent's call is not stopped, and stops one.
- Stopping a background command sends its process group SIGTERM, and SIGKILL 3 seconds later to what is left, stopping the group first so a shell's next command cannot start meanwhile.
- The foot counts the background commands that run, and Down in the empty message editor, or `/background`, shows them over the transcript: each with how it stands and for how long, and the end of the selected one's output as plain text as it writes it, where s stops it.
- The open session stays in its state while only background commands run, idle as a rule, and its record counts them, which the orchestrator shows on its row and `castro sessions --list` on its line.

## Several agents

- Agents you start yourself run side by side in herdr, each with its own session and, optionally, its own task.
- Scouts are hidden, read-only and short-lived, and run on a cheaper model ([ADR-0008](adr/0008-scouts-helpers-and-one-writer-per-workspace.md)).
  They return a short answer, so their searching stays out of the asking agent's context.
- Helpers are full Castro agents in their own herdr panes, for anything that writes code or runs long, and each can use a different model.
  They start in the background, herdr notifies you when they finish or need you, and their result note reaches the agent that started them as a message.
- Only one agent writes in a workspace at a time.
  A helper that writes while the agent that started it keeps working gets its own worktree and editor server, and its branch is merged back when you accept its work.
  When a second agent starts changing files in a workspace where another open session is changing them, Castro tells you and both agents, and offers the second a worktree.

## Open sessions and the orchestrator

- Every agent in pi's interactive mode, in herdr or any terminal, publishes its open session: its state, one line of detail, its workspace and project, herdr pane, title and task, model and context use, how many background commands it runs, and when it last changed a file, and takes the orchestrator's commands on a socket of its own ([ADR-0023](adr/0023-open-sessions-publish-a-record-and-take-commands-on-a-socket.md)).
  - Working: a run is under way, with the tool it runs, such as `$ npm test`, or the start of what the model just said.
  - Waiting for you: a question or a confirmation waits on you, with its title.
  - Idle: no run, with the start of the last answer, or "stopped" after a stopped run.
  - Failed: the last run ended in an error, with the error.
  A session's title is the name you gave it, or else its first prompt, without its location line; in herdr the agent also reports it as the pane's title, display only, so herdr's sidebar shows it.
  Castro's own sheets, such as `/sessions`, ask nothing of you, so they leave the state and herdr's alone.
- The orchestrator lists every open session by workspace, the workspaces in the order of their most pressing session, and in each, those waiting for you first: questions, the longest waiting first, then failed and idle sessions, the latest first, then those working.
  Each row shows the state, the title, the detail, the model and context use, and how long it has been in its state; the limit windows of every provider sit at the top.
  - Enter goes to the session: in herdr it focuses the session's pane in every client of its herdr session, which moves to its workspace and tab, wherever the pane moved, and closes the orchestrator.
    Outside herdr there is no pane to go to, so `castro sessions` prints how to resume the session once its agent quits, and `/sessions` says so.
  - s stops the session's run, as Esc in its pane does, and m sends it a message, as typing it there does: started at once when it is idle, or steering the run it works on; a session waiting for an answer takes no message, and says so.
    A question the run asked is dismissed with it, as Esc in its dialog would, since one a tool asked without the run's signal would hold the stopped run open; a question asked outside a run is yours to answer, and s says so.
  - The orchestrator answers within a few seconds what happened, or that the session is not answering or no longer open.
- Below each project's sessions, the orchestrator lists its open tasks that no open session works on, dimmed, so it shows everything in flight and not only what runs; a project with open tasks and no open session follows those with sessions.
  - Enter on such a task starts an agent on it, and n creates a task, with its name and goal; both ask for the path the agent starts in, filled in with the task's place: the checkout with its branch checked out, or else its project's main checkout, or for n the selected row's project.
  - An existing checkout of the task's project starts the agent in a new pane of its herdr workspace, opening one where herdr has none.
  - A path that does not exist becomes, for a task of a git project, a worktree there on the task's branch, or on a new branch named after the task, made by herdr's `worktree create`, which opens it as a workspace of its own, and the agent is told it is new, so it installs what the project needs; for any other new task, Castro creates the folder with its parents, as a new project whose first task this is, without `git init`.
  - An existing folder that is not a checkout of the task's project is refused, saying which project the task belongs to, while a new task joins the project of any existing folder.
  - Outside herdr, Castro still creates the folder or worktree, then prints the command that starts the agent there.
- `castro sessions` shows it full screen in any terminal, and `--list` prints one line per session; its global shortcut opens it in a herdr popup over the pane you are in, at 80% of the width and 70% of the height; `/sessions` shows it over the agent's transcript.

## Terminal UI

Castro draws the whole of the agent's screen itself, over an unforked pi ([ADR-0028](adr/0028-castro-draws-the-agents-screen-over-an-unforked-pi.md)), in one look, Lamplight: there is one light, and it is where you should look.

- The colors are the terminal's own, which it reports: its text and background with three inks between them, and its blue for what works, yellow for what asks, green for what is done, red for what failed and magenta for what is yours.
  A color that would be hard to read on the background moves away from it until it is not, and a theme you chose in pi by name is used instead of the terminal's.
- The landing is a session's first page, until something is said in it: the word Castro in the dark, lit by one lamp that comes out of the message box and is at home in the O; a greeting; the project's open tasks with their plans and goals; and its latest sessions.
  The lamp goes to the pointer, to the task you go to with ↑ and ↓, which Enter carries on with, and into the message box as you write.
  pi's expand key shows Castro's keys there, its version and pi's, and what was loaded; pi's `quietStartup` leaves the landing out.
- The page is the conversation, where each kind of thing looks like nothing else on it, so you see at a glance who speaks and what the agent does.
  What you say lies in a light of its own behind a bar, and so do your answers to the agent's questions and the commands you run.
  - What the agent says is the brightest, with the lamp beside it and air around it.
  - A thought leans, and hangs on a thread: its last three lines while it is thought, then the sentence it began with or the title the model gave it, and how long it took; opened, it is whole, with how long each of its notes took.
    It is the headline of the steps it led to, which stand right under it.
  - A step says what the agent did, to what, and what came of it, darker than what it says: the verb, or the programs a command runs, in blue, and the rest in gray.
    The one that goes on is lit, and goes dark once it is over; its mark breathes meanwhile and flashes as it ends, and stays only if the step failed, in red, or changed something, in green.
    It shows its last lines while it runs, and why it failed when it does, and the rest once you open it.
  - Neither is cut at the edge of the page.
    A thought goes on below as prose does, and a step goes on for a second line, broken between two commands where there are several; what is longer still ends in how many lines are left, before what came of it.
  - A picture the agent reads or takes stands under its step, up to 60 columns wide and at most twice its own size, where the terminal draws pictures; elsewhere the step only says it was one.
    Castro asks Casterm whether it draws them, as its builds from before the end of December 2026 do not, and asks the terminal for the size of its letters again whenever it changes, since a picture is so many of them high.
  - A change shows its lines under the step, beside what was there before where both fit whole, and always from 160 columns; lines stand beside the ones they became, the words that changed in them are lit, and a line that changed is never cut.
  - A turn ends in a thin rule that says how long it worked, without the time it waited for you, and how many steps, files and lines it came to.
  - A click opens or closes a thought or a step, as do pi's keys for all of them, and a selection takes the words alone, without the marks and line numbers beside them, on the side of a change it began on.
- The message box has what goes on at its edges: what the agent does in a word or a few, as "Thinking" or "Running a command", and for how long it has worked, with a light that goes around the box meanwhile; the session's task with its plan, or its title; the keys that matter now; and the model, its account, the model a virtual model routed the last request to, the thinking level, pi's xp flag, and how full the context is.
  Messages that wait their turn stand above it, and so does another session that starts waiting for you, for a few seconds, where a click goes to it.
- The foot below it says where you are, the project, its branch, that the session asks before editing and your place in the editor, and what needs you elsewhere: the sessions waiting for you, the commands in the background, the lessons to review, the limit windows the spec's "Usage" section describes, or what the session cost, and with room for it, how many tokens the context holds and the session took, in pi's signs.
  It drops parts as the terminal narrows, what matters least first, and what extensions say of themselves has a line of its own.
- Whatever takes your keys takes the message box's place, in the same frame: the form of the agent's questions, a proposed edit, pi's dialogs and extensions', and the model picker; what asks you something has a yellow edge.
  Castro's lists, such as `/task`, open as a sheet over the message box, which nothing on the page moves for.
  Answers are numbered with a mark before the one you are on, and a digit picks one, which is also how Casterm reads them to have you answer from elsewhere.
- What changes moves rather than jumps, and nothing moves without a reason: frames are drawn only while something moves, at about 30 a second, 20 for what goes on as long as the agent works, and 9 in a pane that does not have the keyboard; the lamp, and a question that waits for you, breathe for half a minute after the last thing you did, and then a still screen costs nothing.
  Keys never wait for a motion, `motion = false` under `[look]` in `~/.castro/config.toml` turns it off, and pi's regular mode, whose page is the terminal's scrollback, moves only what is below the page.

### Questions

- The agent asks what is yours to decide with its `ask` tool, up to four questions at once, each with two to eight answers that say what they mean or cost, the one it would take marked, and a sample of what an answer would look like where that helps.
- The form shows in the message box's place: ↑ and ↓ or a digit choose, Enter picks, Tab adds a note to an answer, and any letter starts an answer in your own words, which the form always takes.
  Where several answers may be picked, space or their digits tick them; several questions end in a page with your answers before they are sent, and Esc goes back a question, or from the first stops the turn.
- The session waits on you meanwhile, for the orchestrator and the environment, with the questions as what it asks.
- Outside Castro's own terminal UI, each question is a dialog of the client's, and where nobody can answer, the agent is told to take what it would recommend and say so.

## Providers and accounts

- Each project, or a folder of projects such as `~/projects/work`, has an account list: the accounts it may use, in order of preference ([ADR-0009](adr/0009-accounts-allowed-per-project-and-switched-by-choice.md)).
  The lists live in `~/.castro/config.toml`, the nearest folder with a list wins, matching the project's main checkout rather than a worktree's path, and a folder without one uses the default account list.
  A process makes only its folder's listed accounts usable, so the models of any other are offered nowhere; while `config.toml` cannot be read, no account is usable, since which are listed is unknown.
- Castro manages several accounts at the same provider, each a provider of its own in pi, since pi keeps one login per provider name ([ADR-0024](adr/0024-each-account-is-a-provider-of-its-own.md)).
  Each has a name you choose at `/login`, which also asks which list it goes in, and `/account` renames accounts, logs them out and edits the current folder's list; `/logout` logs one out.
  Which account a login is comes from what its provider says of it, or from the key itself, so a login to an account you have, as when the browser is still signed in to it, renews that account rather than adding it again.
  A provider's first login keeps pi's id of the provider, such as `anthropic`, and the others are numbered, such as `anthropic-2`, never reusing an id an account had.
  A login Castro did not make, as one `castro import` brings, joins the default list as you had it before lists existed.
- A key from an environment variable or `models.json` is an account too, named after where it comes from, such as `ANTHROPIC_API_KEY` or `models.json: openrouter`, usable only where a list names it and never through pi's own provider for the service; a key no list names is told once as an agent starts.
- A new session takes the first account in its list at its model's provider, the default model's unless castro was started with `--model`, and keeps its account until you choose another.
  A resumed session keeps its account if the list still names it, and otherwise takes the first listed account at its provider, or asks when there is none.
- `/model`, pi's model key, Ctrl+L, and the global shortcut to switch account open Castro's picker in place of pi's: a row for each model under each listed account, with the account's provider and kind, a subscription or an API key, and a subscription's limit window closest to running out.
  The session's model comes first, on its account and then on the others, so the same model on another account is one key down, then the default model, then the rest by provider; it searches by model, provider and account, Tab shows the session's scoped models, which pi's settings name by provider, as `anthropic/claude-opus-4-5`, and which count under every account at that provider, and pi's save key, Ctrl+S, makes the model the default for new sessions, by its provider rather than its account.
  Ctrl+P and Shift+Ctrl+P cycle the scoped models, or every model when none are scoped, in the picker's order, each on the session's account where it offers the model, or else on the first listed account at its provider, which moves the session as picking it would.
  `/model` followed by a model's id, or its id after its account's name or its provider's id, takes it without the picker.
- Picking a model under the session's own account changes only the model; one under another account moves the session to that account.
  The switch takes effect at once while the agent is idle and at the end of the turn while it runs, and when the context is past the size worth renewing that an idle session hands off at, Castro hands off to a continued session on the new account instead; a switch whose handoff does not happen, as when Esc cancels it, moves the session itself.
- When the session's account hits a limit, Castro opens the same picker as the run settles, headed by what ran out and when it resets, with the spent account marked and the session's model on the next account selected.
  A model you pick carries the work on: the session moves to it and a message saying so starts its next run, or, when the context is past the size a switch hands off at, a continued session on the new account carries it on, its handoff written by that account, since the spent one cannot answer.
  Esc leaves the session stopped, and a model you chose while the run worked answers the limit without the picker.
  It never switches on its own; waiting for the reset and resuming then comes with the rest of usage in Phase 6.
- Castro supports the logins pi supports, API keys and subscription logins, but does not ship anything that disguises requests as another product's.

## Usage

- Castro tracks two kinds of numbers: limit windows for subscription accounts, and tokens and cost for API-key accounts.
  Limit windows come from the limit information providers return with each response, and from their usage endpoints where they exist; spend is recorded from every request.
- The message box shows the current account and how full the context is against the handoff threshold, and the foot its limit windows, with when the next one begins anew.
  Until the rest of usage comes in Phase 6, those are the 5-hour and weekly windows, or else the monthly ones, of the session's account, or under a virtual model the account of the model that answered last, when it is a subscription login: each a bar with the share used, and the time already gone in the window drawn lighter behind it, so a bar past it says you use the window faster than it lasts.
  A session on an API key has what it cost there instead, and with room for it, both say how many tokens the context holds and the session took, with its cache reads and writes and the latest prompt's cache hit rate.
  The message box adds pi's (auto) to how full the context is while its auto-compaction is what would renew it.
- Agents read the limit windows from the headers of every response: Anthropic's `anthropic-ratelimit-unified-5h-*` and `-7d-*` on a subscription login, and Codex's `x-codex-primary-*` and `x-codex-secondary-*` where its responses still carry them.
  They also ask the usage endpoint of the provider the session's model is on, when what all agents learned is more than 5 minutes old: as an agent starts, after each run and every 5 minutes, so the numbers are there before the first message and follow what you use elsewhere.
  The usage endpoints are those the providers' own tools read without spending any of the subscription, each asked with the login pi keeps and a user agent that names Castro:
  - Anthropic's, `GET https://api.anthropic.com/api/oauth/usage`, as Claude Code's `/usage` does, with the 5-hour, weekly and per-model weekly windows.
  - ChatGPT's for a Codex login, `GET https://chatgpt.com/backend-api/wham/usage` for the account its token was issued for, as the Codex CLI does, with the plan, its windows told apart by their length, and single models' limits.
  - GitHub's for a Copilot login, `GET https://api.github.com/copilot_internal/user`, or a GitHub Enterprise host's, with the GitHub token the login keeps, as VS Code's Copilot Chat does, with the plan and each monthly quota that has a limit, premium requests first.
  - Kimi Coding's, `GET https://api.kimi.com/coding/v1/usages`, with its API key, sent only when its models are served from Kimi's own service, with the weekly quota and the 5-hour one.
  One agent asks a provider at a time, by recording that it asked, an answer refused leaves the endpoint alone for 30 minutes and a failure for 10, redirects are refused, and an offline agent never asks.
  A window whose reset has passed shows empty until the provider says otherwise.
- A failed request hit an account's limit when its response says so in its headers, as Anthropic's `anthropic-ratelimit-unified-status: rejected` with the window that ran out, or Codex's windows at 100%, or else in its error's words, as ChatGPT's usage limit, a spent quota or credit, or a wait the provider asks for past the minute pi waits; a limit of one family of models, as Anthropic's weekly Opus limit, binds only that model.
  The failed answer then says what ran out and when it resets, as "work-claude hit its 5-hour limit, which resets at 15:00, in 2h 13m", in words pi does not take for a request it may retry, so pi does not ask a spent account again and again; the provider's own words go to Castro's log.
  The account shows as having reached its limit, in the picker and `/usage`, until its reset or until a response says otherwise.
- `/usage` shows the limit windows of every subscription account you are logged in to, whatever the provider, by the account's name beside its provider, over the agent's transcript: each with its plan where the provider tells it, a meter per window, the time already gone in it behind the bar and when it resets, how old the numbers are, and why a subscription has none, as for a provider without a usage endpoint.
  It asks each provider whose numbers are more than a minute old as it opens, `r` asks all of them again, and outside the interactive mode it prints them as text.
- The `/model` picker shows every listed account with what is left and when it resets.
- herdr's sidebar shows each agent's account and usage on its row.
- `castro usage` is a dashboard with history by provider, account, project and task, by day and week, with limit windows and API spend side by side, grown from `/usage`.
- Warnings are configurable, for example when an account passes 80% of a limit window or a task's API spend passes an amount you set.

## Keybindings

- The keymap has three sections ([ADR-0010](adr/0010-one-keymap-written-into-every-tool.md)):
  - global shortcuts work in any pane: jump to this workspace's editor, agent or runs, restart a run, bring the editor beside the pane you are in and send it back, open a file by name, search everywhere, open the orchestrator, switch account and open review.
    They become herdr bindings that call Castro.
    Those that search, such as opening a file by name, focus the workspace's editor, opening it as its action does, and open their picker there, from any pane, the editor's own included.
  - editor shortcuts are IDE actions in Neovim.
  - agent shortcuts belong to the Castro agent: Castro's own, such as toggling unfocused, toggling ask before editing and moving a command to the background, and pi's, which keep pi's keys unless your keymap file changes them.
- Each version of Castro ships its starter keymap, and your keymap file, `~/.castro/keymap.toml`, holds only your changes to it: other keys for an action, or none, which unbinds it.
  Updates bring keys for new actions without touching your file, and `castro keys --list` shows the whole keymap by section, each action with its keys, marking those that are yours and the starter keys left out, with what took them.
  When the file is missing, `castro keys` creates it with only comments: how keys are written, an example for each section and where to find the actions' names; Castro never changes it after that.
- Keys are written one way for every tool, such as `ctrl+alt+shift+o`, with the modifiers `cmd`, `ctrl`, `alt` (or `option`) and `shift`, and `castro keys` writes each in the tool's own notation, so Ctrl+Option+Shift+F becomes Neovim's `<M-C-S-F>` without you knowing it.
  A key names the key pressed as it is without shift, so Ctrl+Option+? is `ctrl+alt+shift+/`, and has `cmd`, `ctrl` or `alt`, or is a function key up to `f12`, since every other key types text; a global shortcut takes only the keys herdr can bind, which leaves out Home, End and the page keys.
  Castro's actions have stable names in each section, the agent section also takes pi's own action ids, and an unknown action or key makes `castro keys` refuse, naming the closest one.
- An entry gives an action one key, a list of them, or `[]` for none, or a table of `keys` and `over-vim`: `go-to-line = { keys = "ctrl+g", over-vim = true }`.
  pi's action ids hold dots, which TOML reads as tables within tables, so `app.model.select = "alt+m"` under `[agent]` works quoted or not.
- Editor shortcuts work in every Neovim mode, so a key that Neovim or one of Castro's plugins uses in any mode is taken, unless its entry takes it from Vim on purpose with `over-vim = true`; a global shortcut, which takes its key from every pane, is checked the same way and takes `over-vim` too.
  Castro's own Neovim lists those keys for `castro keys`: Vim's own, from the indexes of Neovim's documentation, Neovim's default mappings, and the keys Castro's plugins map where they apply, as snacks.nvim does in its picker and blink.cmp while completing.
  The starter keymap's Ctrl+Tab takes Vim's `g<Tab>` so, since Castro's editor shows no tab pages.
  Each key is mapped as itself only: Neovim would map Ctrl+Option+I also as Option+Tab, the control character a terminal without the Kitty keyboard protocol sends for it, so Castro's Neovim takes such a second mapping back where it is a key of its own, Esc, Tab or Enter with modifiers, keeping whatever else maps that key.
  Vim-style key sequences, such as `<space>ff`, are not part of the keymap.
- An editor shortcut leaves the mode it is pressed in as its action needs: one that works where you type, such as parameter info or comment, stays in insert mode, one that works on a selection, such as reformat, takes it, and the rest go to Normal mode first.
  A picker you are in closes first, as Rider's next search replaces the last; one you are not in, such as the file explorer, stays.
- `castro keys` writes the WezTerm, herdr, Neovim and pi configurations from the keymap, and refuses a key that is already taken in another layer.
  It says what it wrote, the starter keys it left out and the keys your terminal will not pass on; without a terminal to ask in, it writes only Castro's own files until you agree, which `--yes` does without asking.
  - Neovim's keys, pi's keybindings, Castro's agent shortcuts and the file the WezTerm line loads are Castro's own, so it writes them whole, and so does every install, `castro update` and `castro rollback`, since the starter keymap changes with the version.
    Editing them by hand is lost, since your changes belong in your keymap file; a pi `keybindings.json` that Castro did not write is kept as a backup the first time.
  - WezTerm and herdr configuration is yours, so Castro touches it in one marked place each: one line in WezTerm's config file that loads a file Castro generates, and a marked section at the end of herdr's `config.toml`, which herdr cannot include from elsewhere.
    Both are added only once you agree, which the first interactive agent start asks once, before its session, as the import offer does, and `castro keys` asks too; from then on updates, rollbacks and `castro keys` keep the herdr section current without asking.
    The rest of both files is never changed, a backup is kept before Castro's first change to each, and `castro keys --remove` takes both out again and remembers that you said no, so only running `castro keys` asks again.
    Castro's own Neovim and pi keys stay, since unbinding a key is your keymap file's job.
  - WezTerm's config file is the one WezTerm names in `WEZTERM_CONFIG_FILE` to the programs in its panes, or else the first its own search finds, `~/.config/wezterm/wezterm.lua` before `~/.wezterm.lua`; with none, Castro creates `~/.wezterm.lua` with its line in a minimal configuration.
    The line goes just before the file's last top-level `return` of the configuration's variable, after all your settings, and does nothing if Castro's file is missing; a file shaped otherwise, such as one returning a table it builds in place, gets no guess: Castro shows the line and where it goes, and finds it once you add it.
    Castro's file turns on the Kitty keyboard protocol, adds to your `config.keys` the removal of WezTerm's own key for each key the keymap uses, pi's own keys included, such as Ctrl+Shift+F, which WezTerm keeps for its search, and has WezTerm watch it, since WezTerm watches only its config file and the files it loads with `require`.
    A key your WezTerm configuration binds itself keeps your binding, even one of pi's own keys, since a removal added after it would replace it.
    WezTerm shows no leader key among its keys, so Castro reads your configuration's leader through its own file, once the line is there.
  - After writing, Castro reloads the configuration of every running herdr server and the keys of every running editor server; WezTerm reloads the file it loads on its own, and agents take new keys on `/reload` or their next start.
  - A key passes through macOS, then WezTerm, then herdr, then the program in the pane, and one that a layer uses never reaches the layers after it, so editor and agent shortcuts clash with global ones but never with each other.
    Clashes are checked against the keys your WezTerm configuration adds (`wezterm show-keys`), herdr's direct keys, its own and those your herdr configuration adds, the keys macOS takes before any app, and the other layers.
    macOS's own are its app switcher and the like, and the keyboard shortcuts in System Settings that are on, from macOS's defaults with your changes over them.
    Global shortcuts, and Castro's own agent shortcuts, are checked against pi's own keys too, for the actions your keymap file leaves to pi; giving pi's action other keys, or none, under `[agent]` frees its key.
    WezTerm's own key for a key the keymap uses is removed, except those that follow the Mac's conventions (Cmd+C, Cmd+V, Cmd+Q, Cmd+H, Cmd+M), which count as taken, as do the Esc chords WezTerm loses on macOS: Esc with Cmd or Ctrl, but for Ctrl+Esc alone.
  - A key from your keymap file that is taken makes `castro keys` refuse: it writes nothing and says what took each key and how to free it, where it can be freed.
    A starter key that anything else takes, above all a key of yours in your keymap file or your WezTerm or herdr configuration, is left out and named by `castro keys` and `castro doctor`, so your keys always win, also over a key a later version adds.
    Writes that do not ask, on install, `castro update`, `castro rollback` and the checks below, leave a taken key of yours out too, and name it, since a version's keys must be written whatever your keymap file says.
  - When herdr starts, after an agent starts and in `castro doctor`, Castro checks that its herdr section is there and current, since `herdr config reset-keys` removes it and a rollback can leave it out of date.
    Since you agreed to it, and only `castro keys --remove` takes that back, a missing or stale section is written again and herdr's configuration reloaded, which the agent's notice and Castro's log say, naming `castro keys --remove` as the way to drop it for good.
    Key files another version wrote, or ones that are missing, are written again whole; a version that is not current, as an agent that outlived an update, leaves the keys to the current one.
    Each marker of Castro's section sits inside one of its tables, so `herdr config reset-keys`, which drops every keys table up to the next table header, leaves nothing of it behind.
  - `castro doctor` also checks Castro's own key files against the keymap as your keymap file and the tools' own keys are now, writes them again where they differ, and names the keys left out.
  - The question at the first interactive agent start is asked only where WezTerm or herdr is installed, and names the files it would change.
- The starter keymap's shortcuts are Ctrl+Option chords ([ADR-0019](adr/0019-ctrl-option-chords-rather-than-cmd.md)), with the letters of Rider's macOS shortcuts for IDE actions (Ctrl+Option+B declaration), working in every Neovim mode.
  Where those letters would make two of Rider's shortcuts one chord, or give a chord a terminal sends as another key, it takes Rider's Windows and Linux key (Ctrl+Option+L reformat beside Ctrl+Option+G go to line, Ctrl+Option+Left back).
  It uses no function keys, so the actions Rider puts on them (usages, stepping and breakpoints) get one chord each: stepping is pressed over and over, and every IDE action must work in every Neovim mode.
  Text editing stays Vim, and where a Rider shortcut clashes with Vim, such as Ctrl+R for run against Vim's redo, the keymap makes the choice explicit.
- Ctrl+Option with a letter reaches a pane from any terminal that passes Option on as Alt, but with a digit, a symbol, Shift, Esc, or I or M, as Ctrl+Tab does, it needs the Kitty keyboard protocol turned on in the terminal, which `castro keys` does.
- Castro works in whatever terminal you use, so a terminal's configuration is a convenience and one writer among several: WezTerm's exists, and another terminal gets one only once its Ctrl+Option chords are proven to reach herdr, Neovim and pi, with no priority over the rest of Castro.
  In a terminal Castro cannot configure yet, `castro keys` and `castro doctor` say so, and what the terminal needs to pass the keys on: Option acting as Alt for the keys with Option, and the Kitty keyboard protocol for those that need it; the rest of the keymap is written as usual.
- Cmd+click becomes Ctrl+click, and Rider's Shift Shift becomes a regular shortcut, because terminals cannot pass either on.

## Neovim configuration

- Castro owns a small configuration of about 20 plugins, pinned in a lockfile, modelled on LazyVim without depending on it ([ADR-0012](adr/0012-own-neovim-configuration-modelled-on-lazyvim.md)).
- Starting plugin set, each added in the phase that first uses it:
  - language servers through Neovim's built-in client and nvim-lspconfig's configurations, with roslyn.nvim for C# and easy-dotnet.nvim for .NET project tasks
  - mason.nvim for the language servers you add beyond those Castro configures
  - completion and syntax: blink.cmp and Tree-sitter
  - files and search: snacks.nvim's picker and explorer
  - git and review: gitsigns and diffview, as its maintained fork diffview-plus.nvim
  - debugging: nvim-dap with nvim-dap-view
  - formatting: conform.nvim
  - key hints: which-key
  - theme: rose-pine, matching WezTerm
  - castro.nvim: Castro's own plugin, holding the agent's editor tools, the location line, sending to the agent, applying agent edits and checkpoint review
- Every shortcut comes from the keymap; plugins are managed by `vim.pack` and its lockfile.
- `castro update` installs a version's plugins before making it current, so a rollback needs no download.
  An editor server only loads them: its `vim.pack` keeps a lockfile of its own, so `:packupdate` and `:checkhealth` there never touch or judge the configuration's.
- The tools Castro configures (language servers, debug adapters, formatters, linters, and ripgrep and fd for the editor's searches and the agent's `grep` and `find`, which pi would otherwise download unchecked) are pinned in Castro's tool lockfile with a hash for every file they download, and Castro installs them itself, each into its own folder, so versions of Castro running side by side never disturb each other's tools ([ADR-0018](adr/0018-plugins-per-lockfile-tools-per-version.md)).
  Tools that run on Node run on Castro's own.
- Tree-sitter parsers are compiled on your Mac by nvim-treesitter, with the tree-sitter CLI from Castro's tool lockfile and the C compiler of Xcode's Command Line Tools, which Castro checks for and asks you to install when missing.
  Each parser's source is pinned to the commit nvim-treesitter names, and Castro checks the downloaded source against a SHA-256 in its tool lockfile before nvim-treesitter builds from it; `npm run lock-tools` downloads only parsers whose commit changed.
  Parsers live with the plugins they belong to: `castro update` compiles those of the configured languages, and the first file of another type has its parser compiled in the background, under a lock so two editor servers never build the same one.
  An editor server installs what its workspace needs in the background, such as Roslyn for a solution, and the agent's editor tools wait for the install rather than fail.
- Opening a file type Castro has not configured offers to install a matching language server from mason's registry, configured by nvim-lspconfig, so any language mason knows is supported.
  mason installs it at the version named by the registry that Castro pins, so the language servers you add update with Castro and go back with a rollback.
  Only someone looking at the file in the editor is asked, never for files the agent opens, and "Never" for a file type is remembered, with the servers you added, in `~/.castro/language-servers.json`.
- The languages configured first follow LazyVim: Roslyn for C#, vtsls for TypeScript, and basedpyright with ruff for Python.
  Each language server is installed the first time a file of its type opens in a workspace, and starts once it is in place.
  One that quits without being asked to, as a language server that crashes does, starts again in the files it had, as `:lsp restart` starts it, up to 3 times in 3 minutes; after that Castro says so and leaves it stopped, and `:edit` starts it in a file.
- Roslyn runs on the .NET of the `dotnet` on the `PATH`, unless `DOTNET_ROOT` names one, and Castro says when that .NET is too old for Roslyn, or is a .NET 10 older than 10.0.10, whose bug in listing disks crashes Roslyn's daemon now and then, and with it the C# of every editor server ([dotnet/runtime#122637](https://github.com/dotnet/runtime/pull/122637)).
- Every change to a file is saved on its own, as Rider saves: about a second after your last change to it, in any mode, and at once when you leave its buffer, the editor loses focus or it detaches, so a closed editor, a crash or a restart of the Mac loses at most that second.
  Changes made in a buffer you are not looking at, as by a rename across files, are saved the same way, and what one insert typed is still undone with one `u`.
  A file that changed on disk since its buffer last read or wrote it, one that cannot be written and a buffer with no file are not saved on their own: the editor says so once, `:w!` or `:e!` settles a changed file, and an editor server that stops sets them aside.
  Castro watches the files of open buffers, so a file that changes on disk, as by a git checkout or a command the agent runs, is noticed at once: a buffer without changes is read again, with every cursor and view kept on their text, and one with changes keeps them and says so.
  Neovim's own questions about such a file would hold every request to the editor server until someone answered, so Castro answers them.
  A save overwrites the file in place, so programs watching it, such as a dev server, never lose it.
- Formatting runs when asked for, never on save, so lines you did not touch never change on their own.

## Processes

- Castro has no background service ([ADR-0011](adr/0011-no-background-service.md)).
- The first Castro command that needs a workspace's editor server starts it, detached from any pane, and records where to reach it.
  A command that finds it dead starts a new one.
- A command's workspace is the git worktree holding the folder it runs in, or the superproject's when that is a submodule, and outside git the folder itself.
  Its path is resolved to the one macOS keeps on disk, so links and differences in case lead to the same workspace and never start a second editor server.
- A workspace's editor server listens at `~/.castro/editor-servers/<hash>.sock`, where the hash is the first 16 hex digits of the SHA-256 of the workspace's path, beside a record of the workspace's path, the server's process and its Castro and Neovim versions.
  A command trusts a socket only when its record names the same workspace, and claims the editor server before using it, so it never stops itself under a command that just found it.
  What an editor server prints, such as an error in its configuration, goes to a log beside its socket.
- An editor server runs the version of Castro that started it until it stops, and updates keep that version, with its Neovim, plugins and tools, while it runs.
  Where a long home folder would take the socket past macOS's 104-byte limit, the sockets go in `/tmp/castro-<uid>` instead, a folder only you can open.
- `castro editor` attaches an editor to the editor server of the workspace it runs in, starting it if needed.
  `castro editor <file>[:line[:column]]` first opens the file there, as a link click does: it leaves insert, visual or command-line mode, goes to a window of the current tab that shows the file or opens it in the current window, as `:drop` does, and puts the cursor on the line, centred, with the jump on the jumplist.
  In the editor, quitting the last window detaches the editor and leaves the editor server running, and `:CastroStop` stops the editor server on purpose.
  `:CastroStop` saves what autosave can, sets the unsaved changes left aside and says what of yours keeps it running, if anything (a running terminal job or a debug session), and `:CastroStop!` stops it anyway, discarding them and the unsaved changes left as `:qall!` does; both wait for a tool Castro is installing.
- An editor server's current folder is its workspace's root, whichever folder `castro editor` ran in, so a relative path means the same file in every editor attached to it and to every agent.
- Each editor server remembers the herdr workspaces that use it: a Castro command run in a herdr pane, such as `castro editor`, the editor pane, a link click or an agent's request, names its herdr session and workspace when it claims the editor server, and an open workspace with a pane that shows an editor of it, as one you moved an editor pane to, uses it too.
- The herdr plugin stops an editor server once no herdr workspace that used it is open and no editor is attached; one whose stop a debug session, a running terminal job or a tool being installed holds off keeps running, and its idle stop handles it later.
  herdr names only the id of a workspace that closed, and closes one whose last pane's program exited without saying so, so the plugin compares what editor servers remember with the herdr session's open workspaces whenever a workspace closes, a pane's program exits and herdr starts.
  It makes one comparison at a time in each herdr session, and a hook that finds one running has it compare again and ends at once, so hooks never pile up behind a busy editor server in the plugin commands herdr runs at once.
  Each herdr session forgets only its own workspaces, a herdr session that was deleted uses none, and an editor server never used from herdr is never stopped by it.
- An editor server that stops, on its own, through the herdr plugin or with `:CastroStop`, first saves what autosave can, then sets the unsaved changes left aside, those in buffers with no file included, so it holds no memory and no Castro version for them, and they survive a restart of the Mac.
  One whose changes cannot be set aside, as on a full disk, keeps running and says why.
  The next editor server of that workspace restores them as unsaved changes, with their undo history, and says so in the first editor that attaches.
  When a file changed on disk since its changes were set aside, as after a `git pull`, or while they were unsaved, Castro never puts them over it silently: it says so and shows the file on disk beside them, in a tab of their own, until you save them.
- An editor server stops itself after 3 hours with no editor attached and no request from an agent, counting only time the Mac is awake.
  An agent that only stays connected does not count, so forgotten agent panes never hold a language server's memory; the agent connects to the next editor server once one starts, and its next tool request starts one.
  It never stops while it holds a debug session, a running terminal job or a tool being installed, or while a session in its workspace is frozen, and checks again later; unsaved changes do not keep it running, since it saves what autosave can and sets the rest aside.
  It stops its language servers before exiting, and answers a request that arrives meanwhile with "stopping", which the caller retries on a new editor server.
- Shared state (tasks, lessons, run files, account lists, usage history) lives in files and an SQLite database that every Castro process reads and writes directly, safely alongside the others.
- The herdr plugin provides:
  - actions that open the editor, in its tab or beside the pane you are in, switch between the editor and the agent, open the editor's searches, open the orchestrator in a popup, and open the runs tab, the usage dashboard and the agent's `/model` picker, which the global shortcuts call
  - the editor pane, the agent pane the switch opens where a workspace has no agent, and the agent pane the orchestrator opens on a task
  - the link handler that opens a Ctrl+clicked file reference in the editor
  - hooks that stop editor servers when workspaces close and tidy up after herdr restarts
- A herdr workspace shows its editor in one editor pane, which runs `castro editor` and so closes when you quit the editor.
  Castro finds it by what it runs, a Neovim attached to the workspace's editor server, wherever you moved it, so a `castro editor` you typed yourself counts too.
- Opening the editor, from its action, its shortcut or a link click, focuses the editor pane where it is, so it never breaks up a split, or opens one in a tab of its own named "editor" when there is none.
  A pane the plugin opens is focused in every herdr client, as a pane it focuses is.
  Opening it beside, from its own action and shortcut, moves the editor pane into a split beside the pane you are in, or opens one there; one already beside you goes back to a tab of its own named "editor", taking you with it only if you were in it, and one alone in the tab you are in stays there.
  When a herdr workspace has no editor pane, the editor opens on the workspace of the folder the pane you are in runs in.
- Switching between the editor and the agent, from its action and shortcut, goes from an agent's pane to the editor, as opening it does, and from any other pane to the herdr workspace's agent: the one the switch last left there, if it is still open, or else the first herdr lists, Castro's agents before other agents herdr knows.
  With no agent in the herdr workspace, it opens one in a tab of its own named "agent", running `castro` as the pane's own program at the root of the workspace of the pane you are in, so quitting the agent closes the pane.
- herdr keeps a copy of a linked plugin's manifest, at the path it had when it was linked, so `castro update`, `castro update --from` and `castro rollback` link the plugin again from the version that becomes current, keeping it enabled or disabled as you left it, and unlink it on a rollback to a version without one.
  herdr links plugins whether or not it runs, but unlinks them only while it runs, so an unlink herdr refused is left to the plugin's startup hook, which makes the same check when herdr next starts, and that version is kept meanwhile; the version rolled back to may have neither `castro doctor` nor the check after an agent starts.
  Its scripts run their own version's `castro`, the version whose plugin is registered is never pruned, and without herdr nothing is registered.
  After an agent session starts, and when herdr starts, Castro checks in the background that the plugin is registered from the current version, and links it again if not, as after herdr is installed after Castro.
  The check holds the install lock for a moment, which `castro update` and `castro rollback` wait for.
- `castro doctor` checks every place Castro reaches into another tool or keeps state that can drift, says what it found, and fixes it: the herdr plugin's registration, Castro's section in herdr's configuration, Castro's key files against the keymap, and the links that give pi Castro's own ripgrep and fd, which an agent's start also makes before pi looks for them.
  Every check Castro makes on its own, such as the plugin check after an agent or herdr starts, is one of `castro doctor`'s, so the two never disagree.
- When herdr's server restarts, its panes come back as shells in their folders, and editor servers, being detached, keep running.
  Castro records each herdr pane `castro editor` runs in, and the plugin's startup hook runs `castro editor` again in each such pane that came back, once its shell has started, so the editor returns where you left it, showing what you left.
  An editor you quit, which ends its Neovim cleanly, does not come back.
  Where `castro editor` was the pane's own program, as in the plugin's editor pane, it runs as the shell's own program again, so that pane still closes when you quit the editor, however often herdr restarts; where it ran as a command in a shell, it runs as a command, and quitting leaves the shell.
  After herdr's live handoff, which keeps the panes' programs running and runs the startup hook too, a pane whose `castro editor` still runs is left alone.

## Repository and tooling

- TypeScript on Node, the version in `.node-version`, for everything outside Neovim, and Lua for the Neovim configuration and castro.nvim ([ADR-0013](adr/0013-typescript-on-node-outside-neovim.md)).
- One repository:
  - `src/`: the `castro` command and its pi extensions, as one TypeScript package, split only when something needs to stand alone
  - `nvim/`: the Neovim configuration and castro.nvim
  - `herdr-plugin/`: the manifest and the thin scripts that call `castro`
  - `docs/`: vocabulary, decisions and this specification
- Frequently used commands start from a small entry point that loads only what they need, never pi unless they start an agent, and use Node's compile cache.
- Tests at five levels:
  - unit tests with vitest
  - package tests: the built package, that it holds all it loads, installs from scratch, updates from and to other versions and starts, each under a throwaway home; these are what a release runs again
  - pi integration tests: real pi sessions with Castro's extensions, driven by pi's scripted test model (`fauxProvider`), so they spend no tokens; these gate pi upgrades
  - Neovim tests: a real headless Neovim driven over RPC, covering castro.nvim, edits through the editor server and checkpoints
  - end-to-end tests in a throwaway named herdr session, covering the plugin, runs and helpers
- macOS only, until there is a reason for Linux.
- A public GitHub repository, opened before Castro's first release, so releases and CI need no credentials, the upgrade job only its own GitHub App's, and all have what GitHub gives public repositories: free hosted runners, macOS included, rulesets with required checks, auto-merge and artifact attestations.
- Castro is MIT-licensed, as pi is, and each release carries the license notices of the packages it ships.
- CI runs the tests on GitHub's hosted macOS runners, so every run starts from a clean Mac, which is the only real test of installing and setting up Castro from scratch; each run also installs Castro with `install.sh` under a throwaway home, and updates between the build and Castro's real releases ([ADR-0026](adr/0026-each-release-installs-itself.md)).
  It tests each change once, on its pull request, a job for each level that runs castro, on Intel Macs, since GitHub is short of Apple silicon ones ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)); a release adds the end-to-end level on the oldest herdr the plugin supports, its `min_herdr_version`, which is raised by hand only when Castro starts relying on something newer.
  Its workflows pin every action by commit, give each job only the permissions it needs, and are linted by actionlint and zizmor, and a daily audit checks the packages Castro ships against known vulnerabilities, failing on any advisory that is not reviewed, with the reason it does not reach Castro, in `build/audit-exceptions.json`.
- An automated job, run daily, moves Castro to each new pi version, after checking that Castro's patched copy of pi's build script still reproduces pi's own bundle ([ADR-0014](adr/0014-one-bundle-built-with-pis-own-build-script.md)), and moves Node, Neovim, Neovim plugins, Castro's tools and mason's registry, and the herdr and .NET SDK that CI tests with, to their newest versions ([ADR-0021](adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
  Each upgrade is a pull request of its own, opened by Castro's GitHub App so CI runs on it as on anyone's, that merges itself once CI passes, behind a rule on `main` that requires CI and branches up to date with it, so upgrades merge one at a time, each tested on top of the last, as a merge queue brings the next one up to date after each merge; a new major version of Node or .NET, or a new minor version of Neovim, waits for you instead.
  One that fails stays open with what broke, as a pi build script that Castro's patch no longer applies to, and the job never changes a branch that someone else pushed to.
  Preparing an upgrade runs code it brings, such as the plugins' updates, so the job that prepares it can only read, and the job that proposes it runs no package's code and refuses a change beyond what the upgrade moves: a file outside its component's or made anything but a plain file, `package.json` beyond the versions it moves or with versions other than pi's own, the tool lockfile's other part, or pi's files other than those at pi's tag, and it writes pi's `package-lock.json` again itself; it takes only what its own component's job prepared, and whether an upgrade waits for you is its component's to say, not that job's.
  Dependabot moves Castro's own npm packages, but for pi's, which move with pi's build script, and the GitHub Actions its workflows use, under the same rules, with a major version waiting for you and a week's wait before it proposes a new version.
- Releases are tagged, as the "Releases and updates" section describes; `castro update` and `castro rollback` keep installed versions side by side, each with its own Node and Neovim, as pi's own installer does for Node.

## Risks

- Debugging MAUI apps on Android and iOS relies on community debuggers that are much rougher than Rider's.
  Experiment 5 proved .NET Meteor 6.2.8's on a work app on Android, and Castro's build of it debugs MAUI apps on Android and iOS simulators; an iPhone's is not built yet, and an app that moves to CoreCLR, the runtime from .NET 11 on, needs Meteor's later debugger.
- Using Claude subscription logins outside Claude Code, and switching between several subscriptions at the same provider, may breach the providers' terms.
  Castro only switches when you ask.

## Build plan

Continuity comes right after the skeleton: it is what was missing, it depends on nothing risky, and every later phase is then built with tasks and handoffs working.
Each phase ends with its tests passing at every level it touches.

### Phase 0: prove the risky assumptions

Short, throwaway experiments; each records its finding in this specification or an ADR.
Their code lived in `experiments/` until Phase 1 replaced it, and stays in the repository's history up to commit `82591eb`; experiment 5's, until Phase 4's step 5 replaced it, from commit `0709e91`.

1. Cmd shortcuts reach Neovim (attached with `--remote-ui`) and pi through WezTerm, with the Kitty keyboard protocol on, and herdr.
   If they do not, the starter keymap moves to Ctrl+Alt shortcuts.
2. Ctrl+click on a file reference in the agent pane opens it in the editor through herdr's link handler.
   If pi's mouse handling prevents it, find the alternative before Phase 1.
3. A headless editor server with an editor attached, and a pi extension asking Roslyn for definitions and usages through it, on a large work solution.
   Record response times and memory use.
4. pi started from a `castro` entry point through `main()` with an inline extension and its own settings folder, reporting state and its resume command to herdr.
   Done when herdr shows the agent's state and restores it after a server restart.
5. Debugging a MAUI app on Android with a community debugger, on a work app.
   Done when a breakpoint is hit and variables can be read; otherwise MAUI debugging is recorded as unsupported for now.

#### Findings

Experiment 3 is done, on a work solution of 115 projects and 2,420 C# files, with Roslyn's language server 5.15 through roslyn.nvim.
One private package could not be restored, so a quarter of the projects had an unresolved reference.

- Roslyn attaches about 2 s after the first C# file loads, and the solution finishes loading 35 to 55 s after that.
- Usages take about 0.5 s the first time a symbol is asked about (2.5 to 4 s for the very first), and 35 to 130 ms typically on repeats, 0.65 s at the 90th percentile.
- Definitions take about 10 ms, 0.3 s at worst.
- The agent's requests run in the editor server and answer with a notification, so they never block it: while they ran, it answered RPC in 0 ms typically and 133 ms at worst.
- Through `castro`, an agent tool found 55 usages in 0.6 s and the definition at one of them in 12 ms.
- roslyn.nvim runs Roslyn as one daemon per machine, shared by every editor server through a 26 MB relay each; by default it stays up 15 minutes after the last one stops.
  With one solution open it holds 250 to 450 MB, peaking around 1.1 GB with its build hosts while loading; each further workspace of the same solution adds about 400 MB and loads in 21 s.
  An editor server itself uses 20 to 45 MB.
- Of 26 definitions asked for at a usage, 16 led back to the symbol and 10 elsewhere, which fits Roslyn's usages including those of the interface and base members a symbol implements or overrides (inferred, not checked).
- roslyn.nvim chooses the solution when a buffer enters a window, which files the agent loads in the background never do: each picked its own nearest solution and started another Roslyn, so an editor server must pin its solution.
- Roslyn's background builds run the projects' own code generators, which rewrote three tracked files, so a turn's checkpoint diff can include changes that neither you nor the agent made.
- Loading a file that another Neovim has open stops at the swap-file warning (E325), so the editor server must load files for the agent without swap files.
- The `neovim` npm client replaces the global `console` when it connects, so Castro cannot use it inside pi's process; a small msgpack-RPC client over the socket is enough.

Experiments 1 and 2 are done, on WezTerm 20240203, herdr 0.9.4, Neovim 0.12.4 and pi 1.6.1.

- With `enable_kitty_keyboard` on in WezTerm, Cmd chords reach pi in both of its TUI modes, and Neovim attached with `--remote-ui` in normal, insert and visual mode, so the Ctrl+Alt fallback was not needed for them to arrive; milestone 6 moved to it for other reasons ([ADR-0019](adr/0019-ctrl-option-chords-rather-than-cmd.md)).
- herdr bindings on Cmd chords work and keep the key from the app, so global shortcuts can be Cmd chords too.
- Removing WezTerm's own binding for a Cmd key with `DisableDefaultAssignment` passes the key through.
- Neovim names some chords differently from how they are pressed: Cmd+Shift+F is `<D-F>`, and Cmd+Option+B is `<M-D-b>`.
- Ctrl+click on a `file://` link in pi's output reaches herdr's link handler in both TUI modes, with a `#L<line>` fragment intact, and pi never sees the click.
  The handler's action also learns which pane was focused.
- A plain click on a link in fullscreen pi runs macOS `open` on it, so a file reference opens in the file's default app; pi has no setting or extension hook to change that.
- pi links only the paths in its tool headers, without a line, and Markdown links, so Castro has to turn `path:line` references in the agent's text into links itself.
- Registering a herdr plugin applies to every herdr session of the user, whatever its config file, so a test session's plugin is active in the main session too.
- A hit-enter prompt in any editor attached to the editor server holds every RPC request until someone dismisses it, so Castro's Neovim configuration must never show one (`messagesopt` without `hit-enter`, or ui2).

Experiment 4 is done, on pi 1.6.1 and herdr 0.9.4; milestone 3 rewrote it as Castro's entry point and herdr reporting.

- `main(args, { extensionFactories })` runs pi's own interactive mode with inline extensions.
  Castro sets `PI_CODING_AGENT_DIR` itself, whatever the caller's environment says, and skills from `~/.agents/skills` and `CLAUDE.md` files load as they do in pi.
  Commands the agent runs inherit that variable, so a `pi` started from inside Castro uses Castro's folder.
- Projects' `.pi` folders are shared with pi, because pi takes that name from its own `package.json`.
- herdr shows the agent's state from pi's events: `agent_start` is working, `agent_settled` is idle, and `ui_prompt_start` and `ui_prompt_end` bracket blocked.
- After a server restart, herdr reruns the resume command in the same pane and the session continues.
- The resume command is `castro --session <session file path>`, not the session id.
  pi writes the session file only after the first message, and `--session <id>` fails for a session that has none yet, while a path opens or starts the session there.
  A path also opens a session from another directory without pi's fork prompt.
- herdr keeps the last resume command it received until a newer one replaces it or the pane is released, so every report carries it.
- pi ends a session with reason `quit` both when you quit and on SIGHUP or SIGTERM, which is what a herdr server restart sends.
  Castro releases the pane only when you quit, by watching those signals itself; releasing on a restart would make herdr forget the resume command.
  An agent that quits to restart itself, with `/restart` or `/restart-and-clear`, keeps the pane too, and reports its session again once it starts.
- Starting the agent is slower than plain pi: `castro --version` takes about 300 ms against 130 to 170 ms for `pi --version`.
  pi's public `main` export loads its unbundled modules, while the `pi` command runs a prebuilt bundle.
  A naive single-file bundle of Castro reaches about 230 ms, but breaks pi's lookups relative to its package (it reports version 0.0.0).
  Only commands that start an agent pay this, since the others never load pi.
- pi's own messages still name the `pi` command, such as the exit hint `pi --session <id>`.
  The name comes from pi's `package.json`, which is meant to be changed only by source forks.

Planning Phase 1 settled the questions left open by these experiments, with further findings on pi 1.6.1 and herdr 0.9.4.

- Measured as the time until Castro's code is loaded, with one pi package installed, starting takes about 315 ms through pi's public export, 145 ms through pi's prebuilt bundle with Castro's code loaded by pi's extension loader, and 125 ms with Castro and pi built into one bundle.
- pi's build script, taken from its release tag and patched in 8 lines for the installed package layout, reproduces the bundle in pi's npm package from the package and pi's installer lockfile: the same 86 files and names, identical self-contained workers, and sizes within 0.1%.
- Given its own `package.json` with `piConfig.name` set to `castro`, that bundle names itself `castro` in its help and reads `CASTRO_CODING_AGENT_DIR`, so a `pi` started from inside Castro keeps its own folder, and it ran a session with the scripted test model.
- pi's build script changed 17 times between August 22 and October 12, 2026, and not at all in the five releases since.
- macOS `open` on an address whose scheme no app claims, such as `castro:`, exits with an error and opens nothing, and pi discards that error.
- herdr's documentation says a link handler's pattern is matched against any clicked link, whatever its scheme, but only `file://` has been tried.
- pi lets an extension replace a built-in tool's rendering while keeping its execution, and transform Markdown for display only, so Castro can make every file link itself.

What follows from them:

- Castro and pi are built into one bundle with pi's own build script ([ADR-0014](adr/0014-one-bundle-built-with-pis-own-build-script.md)).
- Its `piConfig` names it `castro` in all but about eight of pi's messages, which hardcode `pi` and stay as they are, and makes it read projects' `.castro` folders instead of `.pi`; setups from pi and Claude Code come over only by import ([ADR-0015](adr/0015-own-project-folder-and-setups-imported-by-choice.md)).
- Castro's file links use a `castro:` address, so a plain click does nothing and Ctrl+click opens the editor.
  Phase 1 starts by confirming that herdr passes such a link to Castro's plugin.

Phase 1's first milestone confirmed it, on herdr 0.9.4 and pi 1.6.1.

- Ctrl+click on a `castro:` link in fullscreen pi reaches a plugin's link handler whose pattern is `^castro:`, with the address unchanged, percent-encoding included.
- A plain click on it opens nothing and never reaches the handler.
- The address used is a `file:` URL under Castro's scheme, such as `castro:///abs/path#L12`, so Node's own URL functions encode and decode the path, spaces and non-ASCII characters included.

The second milestone, the build and the test harnesses, found more ([build](../build/), [test](../test/)).

- Built without Castro, pi's patched build script reproduces pi's npm bundle with the same 86 files and names, apart from esbuild's content hashes, byte-identical workers, and a total size 0.06% smaller.
  The differences come from the dependency tree: pi builds its npm bundle in its monorepo, where `supports-color` is installed and `debug` bundles it, while its installer lockfile leaves it out.
- Besides `@silvia-odwyer/photon-node` and `jiti`, which pi's build script leaves external, the bundle resolves `quickjs-wasi` by path at runtime for codemode, so Castro's package ships it too.
- `ctx.ui.getAllThemes()` and `ctx.ui.getTheme()` return nothing outside pi's interactive mode, so tests of themes drive Castro in a pseudo-terminal.
- pi's HTML export fills its template with `String.replace`, which reads the `$&` in highlight.js as the match, so `{{HIGHLIGHT_JS}}` ends up inside one of highlight.js's regular expressions; it is pi's bug, not Castro's.
- herdr run with a throwaway `HOME` and none of the caller's `HERDR_` variables keeps its sessions and its plugin registry in that home: a plugin it registers never reaches your herdr.
- A Ctrl+click sent as an SGR mouse report to a herdr client running in a pseudo-terminal reaches a plugin's link handler with the `castro:` address intact, and a plain click does not, so end-to-end tests click without a person.
- herdr keeps its sockets in the session's folder, and macOS limits socket paths to 104 bytes, so a throwaway home must sit at a short path such as one under `/tmp`.
- `castro --version` answers in about 40 ms without loading pi, and `castro --help`, which loads pi, in about 330 ms.
- Castro's RPC client decodes Neovim's strings as UTF-8. Neovim converts what it reads to UTF-8, but a line it could not convert, as in a binary file, loses its other bytes on the way, so edits through the editor server carry files' text in base64.
  pi's edit tool reads a file as UTF-8 too, so Castro's puts back the bytes of each line that reading changed and the edit left as it was, on disk as through the editor server.

The third milestone, Castro as the daily agent, found more, on pi 1.6.1, herdr 0.9.4 and Node 24.16.0.

- pi's installer installs a Node of its own only when it finds none new enough, so pi otherwise runs on whatever `env node` finds.
  On a Mac with several Nodes, that can be nvm's in interactive shells only, Homebrew's elsewhere, or an old installer's that is too old for pi; hence Castro's own Node ([ADR-0016](adr/0016-castro-runs-on-its-own-pinned-node.md)).
- Node's macOS download is about 25 MB; downloading, checking and extracting it takes seconds once, and installing a build after that takes under half a second.
- npm 11 does not put its own Node on the `PATH` of lifecycle scripts, so their `node`, and node-gyp started from them, is the `PATH`'s.
  Castro's `bin/npm` puts Castro's Node first for npm alone, and a package's postinstall script then reports Castro's Node while the `PATH` holds another.
- pi installs packages with `npm` from the `PATH` unless its `npmCommand` setting names another, and has no environment variable for it, so Castro wraps `SettingsManager.getNpmCommand`, a public method, when the user has set none.
- Setting `process.title`, as pi and Castro do, replaces the command line that `ps` shows, so Castro tells which installed versions are running from records each agent keeps under `~/.castro/install/running`.
- proper-lockfile keeps a lock fresh from the event loop, so a step that blocks it longer than the lock's stale time lets another process take the lock as abandoned; the build blocked it for the length of npm and pi's build script, so the build lock and the install lock now allow for their longest steps.
- herdr runs a resume command by a plain command name, so `castro` must be on the `PATH` herdr's server has, which `~/.local/bin` is when herdr starts from your shell.
- herdr keeps a pane's resume command in its session's `session.json`, restores panes under the same ids, and answers `herdr agent wait` with `agent_not_found` until the pane's program has reported.
- pi skips its first-time setup for a distribution not named pi, so Castro never shows it.
- In pi 1.6.1, a default model whose provider an extension registers is sometimes unavailable at startup: about 2 starts in 16 run at once showed "No models available", in plain pi as in Castro.
  Models named with `--model` were never affected, so the tests name theirs; reporting it is the user's call.
- Claude Code keeps skills in `~/.claude/skills`, where they may be links into `~/.agents/skills`, skills synced from claude.ai under `skills/synced`, your MCP servers in `~/.claude.json`, and the servers private to you in one project under that file's `projects`.
- pi's prompt templates read Claude Code's `$ARGUMENTS`, `$1` and `argument-hint`, so a slash command becomes a prompt template by dropping the frontmatter pi has no use for.
- Some pi packages find pi's folder themselves rather than through pi: pi-mcp-adapter from the `piConfig` in the `package.json` that `PI_PACKAGE_DIR` points at, which programs built on pi set, and pi-web-access from `PI_CODING_AGENT_DIR`.
  With neither set, both use `~/.pi/agent`, so inside Castro they used pi's folder until Castro set both for itself.
- pi has what keeps those two variables from the commands you and the agent run: a spawn hook for its bash tool, the `user_bash` event for `!` commands, and replaceable built-in extensions.
  pi leaves a replaceable extension out when another registers the same tool, so a package of yours that replaces the bash tool keeps it, without a conflict.
- macOS ignores case in file names by default, so asking for `AGENTS.MD` finds `AGENTS.md`; the import lists pi's folder rather than asking for each instructions file by name.

The fourth milestone, editor servers and the Neovim configuration, found more, on Neovim 0.12.4, Roslyn's language server 5.13 and .NET SDK 10.0.100 ([nvim](../nvim/), [src/editor](../src/editor/)).

- vim.pack keeps its lockfile in Neovim's config folder and its plugins in its data folder, and Neovim reads those folders from the environment each time `stdpath()` is called.
  Castro starts Neovim with XDG folders of its own, fixes them in Lua, then gives the programs Neovim starts the caller's environment back.
- vim.pack rewrites its lockfile in its own format, so the repository's formatter must leave it alone, or an install sees its lockfile change.
- mason checks no hash on what it downloads, and downloads its registry's `checksums.txt` without comparing anything against it.
  Its registry gained Roslyn's language server in May 2026, at a version older than roslyn.nvim's minimum.
- nvim-treesitter's `main` branch, the only one for Neovim 0.12, compiles every parser with the tree-sitter CLI and a C compiler, downloads parser sources without checking them, and links each parser's queries by absolute path, which breaks when a staged folder is moved into place.
- blink.cmp uses a fuzzy-matching library placed where it looks, without its version file, and then never downloads one.
- NuGet packages keep no Unix permissions, and Roslyn's language server starts a second program of its own for its daemon, which must be made executable too.
- Roslyn's daemon is found through a socket in `/tmp`, whatever `TMPDIR` says, named from the server's install path, so each installed Roslyn version has a daemon of its own; `ROSLYN_LANGUAGE_SERVER_DAEMON_PIPE_NAME` names it instead, but not with a `/`, since it names a mutex too.
  Tests give each editor server its own daemon, which exits with it, and wait for it to exit, since it writes into the temporary folder it started with as it ends (checked in milestone 5).
- vtsls answers a definition request with the import that brings the name in until it has loaded the project, so the agent's editor tools (milestone 7) can get a partial answer early.
- 24 of nvim-lspconfig's configurations start their server from a function rather than a command, so Castro runs the servers you add from their mason root by redirecting `vim.lsp.rpc.start` while that function runs.
- snacks.nvim makes its picker the one `vim.ui.select` shows only when the first editor attaches.
- roslyn.nvim forgets the selected solution whenever a Roslyn exits, as one does on switching, so Castro's choice overrides it.
- `:q` in the last window of an editor attached with `--remote-ui` stops the editor server, so Castro's quit commands detach the editor instead.
- Loading a file with `bufload`, as the agent will, while another Neovim has it open fails with the swap file's E325 unless 'shortmess' holds A; Castro's configuration sets it, and then the file loads beside the other's swap file, not read-only, even with an editor attached (checked in milestone 5); `:edit` opens such a file read-only through Neovim's own handler.
- A git hook's `GIT_INDEX_FILE` and `GIT_DIR` reach every git command started under it, so Castro's workspace detection and the tests that commit drop the variables that point git at a repository.
- Installing the plugins and compiling the 28 parsers of the configured languages takes about a minute and a half the first time; the Neovim tests take about 20 s once the tools are in `.build`.

The fifth milestone, the herdr plugin, confirmed what herdr 0.9.4's documentation and source said, in throwaway herdr sessions, and found more ([herdr-plugin](../herdr-plugin/), [src/herdr](../src/herdr/), [test/e2e](../test/e2e/)).

- A linked plugin's manifest is copied into herdr's registry, `plugins.json`, with its path resolved; linking the same id again replaces it, taking its enabled state from the link.
  `herdr plugin link` and `plugin list` work while no herdr server runs, reading and writing the registry, but `plugin unlink`, `enable` and `disable` need a running server.
- herdr's CLI fails outright, rather than working without a server, when the socket in a home folder would pass macOS's 104-byte limit, so tests that run it keep their home folders under `/tmp`.
- A plugin's commands run in the plugin's folder, where a relative program with a slash is found; a plugin pane's command runs in the folder the pane opens in, so Castro's editor pane finds the plugin's folder through `HERDR_PLUGIN_ROOT`.
- Every pane and plugin command gets the herdr server's socket in `HERDR_SOCKET_PATH`, which names its session and is the same after herdr restarts, so Castro names a herdr session by it; a plugin pane also gets `HERDR_PLUGIN_ID` and `HERDR_PLUGIN_ENTRYPOINT_ID`.
- A tab a plugin pane opens is numbered, not named, so the plugin names it; `pane move` into the tab the pane is already in changes nothing, and moving a tab's only pane away closes the tab.
- Focusing a pane by its id is in the socket API (`pane.focus`), not the CLI, which only focuses by direction, so the plugin's commands use the socket API: one JSON request per connection, answered with one line.
- `workspace.closed` comes once the workspace is gone, with its id and label and no folder; closing a workspace emits no `pane.closed` for its panes, and a workspace whose last pane's program exits goes with only `pane.exited`.
  No hook runs while the server stops.
- herdr reuses the id of a workspace that is gone for the next one created, so an editor server can take a closed workspace for open when a new one gets its id before the plugin's hook lists them; that keeps it running only until its idle stop.
- After a restart, panes come back as shells in their folders under the same ids and titles, the plugin's own panes included, and the startup hook runs once the session is restored, before any client attaches; a command sent to a restored shell then runs.
- `pane process-info` gives each foreground process's arguments, except those of one that changed its title, such as castro's own Node, so the editor pane is found by its Neovim.
- Ctrl+click on a `castro:` link in a pane opens the file in that workspace's editor from end to end, with the address intact.
- herdr does not keep a plugin's pane as one across a restart: it comes back as a plain shell, without the plugin's environment, so Castro asks herdr whether `castro editor` is the pane's own program (`shell_pid` in `pane process-info`) rather than read it from that environment.
- A program a pane runs as its own, as `castro editor` in the editor pane, leads the pane's foreground process group, so `pane process-info` shows it as the pane's shell with nothing in it.
  `herdr server live-handoff` keeps the panes' programs running and runs the startup hook again, so only castro's record of its own process tells an editor still running from a shell herdr restored.
- herdr runs at most 32 plugin commands at once and fails the rest, its hooks included, so the plugin's hooks make one pass at a time in each herdr session.
- proper-lockfile keeps the locks a process holds by what they lock, not by their lock file, so two locks on one folder with lock files of their own overwrite each other in one process; each workspace's editor server lock locks its socket's path instead of their shared folder.

On Neovim 0.12.4, it found:

- `:checktime` run from Lua or over RPC waits until Neovim next waits for a key, so Castro keeps for itself the time and size each buffer's file had when the buffer last read or wrote it, to tell a file that changed while its changes were unsaved.
- `:wundo` and `:rundo` carry a buffer's undo history across editor servers, since `:rundo` takes it onto the very text it was written for.
- `:drop +{line}` puts the jump on the jumplist from wherever it came; moving the cursor after `:drop` instead, with 'jumpoptions' holding view, also leaves the line the file opened at.
- Keys sent with `nvim_input` are taken between requests, never within one, so leaving insert, visual or command-line mode takes a request of its own before the file opens.
- A nil sent over RPC arrives in Lua as `vim.NIL`, which is truthy, so Castro's Lua takes it for nil wherever castro may send one.
- On SIGTERM or SIGHUP, as when the Mac shuts down, Neovim preserves its swap files and closes every buffer's memfile before `VimLeavePre`, so an editor server ended by a signal cannot set its unsaved changes aside then; only its swap files hold them, which Castro's 'shortmess' (A) keeps the next editor server from mentioning.
  Hence autosave, decided at the milestone's review, which leaves to that only the last second of changes, buffers with no file and files it could not save.
- `BufModifiedSet` fires only for the current buffer, and `TextChanged` only for changes made there, so autosave watches every file buffer with `nvim_buf_attach`, which sees every change, whatever makes it.
- With 'undofile' on, writing a buffer writes its undo file, which ends the undo step, so a save in the middle of an insert would take two `u` to undo it; `:undojoin` right after the save keeps one, and the undo file stays current.
- Entering a buffer whose file changed on disk while it holds changes, or `:checktime` then, asks Neovim's W12 question, which holds every request to the editor server like a hit-enter prompt; a `FileChangedShell` autocommand answers it instead.
- 'confirm' turns a write Neovim refuses, as of a file you may not write, into a question too, so autosave writes with it off.
- With 'backupcopy' at its default, Neovim saves some files by renaming them to their backup and writing new ones, which takes the file from a program watching the file itself, as some dev servers do, and leaves it missing for a moment, so Castro's Neovim overwrites files in place.

The sixth milestone, the keymap, found more, on WezTerm 20240203, herdr 0.9.4, Neovim 0.12.4 and pi 1.6.1 ([src/keymap](../src/keymap/), [nvim/lua/castro/keymap.lua](../nvim/lua/castro/keymap.lua)).

- `wezterm show-keys --lua` evaluates your configuration with the caller's environment, and lists neither the leader key nor an assignment removed with `DisableDefaultAssignment`; `wezterm -n show-keys --lua` lists WezTerm's own.
- WezTerm keeps a letter with shift and its uppercase as one key, so removing either removes both, but keeps a symbol with shift, its shifted character, and that character with shift apart: its defaults hold Cmd+Shift+[ all three ways.
- Some of pi's own keys are WezTerm defaults: Ctrl+Shift+P is WezTerm's command palette, Ctrl+Shift+F its search, Ctrl+- its smaller font, and Ctrl+Page Up and Down and Ctrl+Shift+Up and Down move between its tabs and panes.
- macOS keeps the shortcuts of System Settings in `com.apple.symbolichotkeys` only once you change one; the rest are at macOS's defaults, which no file lists.
- pi does not export its keybindings' definitions, so Castro keeps a copy that a test compares with pi's own module.
- Vim uses Ctrl+Tab in Normal mode (`g<Tab>`), which Neovim's `index.txt` lists among its commands; `keytrans()` names Ctrl+I `<Tab>`, as a terminal without the Kitty keyboard protocol sends it, so the listing names such keys itself.
- Through herdr, Neovim receives Cmd+Shift with a digit or symbol as the key without shift, with `S-`, such as `<S-D-7>`, and Cmd+Option+Shift+/ as `<M-S-D-/>`.
- herdr's client reads Kitty keyboard reports into its bindings also from a terminal that never answered its request for the protocol, so the end-to-end tests send keys as WezTerm does.
- herdr moves its clients' views only for a request that focuses a pane, a tab or a workspace: a pane a plugin opens with focus takes the server's focus while every client goes on showing the tab it was on, so the plugin focuses the panes it opens.
- `herdr config reset-keys` drops every `[keys]` and `[keys.*]` table and `[[keys.command]]` line by line up to the next table header, and herdr appends a section its own settings lack at the end of `config.toml`, after Castro's.
- snacks.nvim finds fd and ripgrep by name on Neovim's `PATH`, and compares the names to choose their arguments, so a full path does not do.
- Opening a picker while another is open stacks them, and `vim.diagnostic.open_float()` focuses a float of the same kind that is still open rather than opening one, as the float of the problem a jump left is.
- A Vim function called inside `vim.on_key` fails, and the message's prompt holds every request to the editor server.
- WezTerm keeps the last of several assignments of one key in `config.keys`, so a removal added after your own binding of a key takes yours too.
- In Select mode, which a snippet's placeholder is in, keys type over the selection, so `:normal` there types its keys as text; `<C-g>` turns it into Visual mode first.
- conform.nvim takes the selection as its range only in charwise and linewise Visual mode, and formats the whole file from blockwise Visual or Select mode.
- WezTerm's `SendKey` writes keys through termwiz's encoding, which has neither the Kitty keyboard protocol nor Cmd, and a key table swallows the keys it lists, so a WezTerm binding cannot hand a Cmd key on to the pane; only `window:set_config_overrides`, which evaluates the configuration again for that window, changes which keys WezTerm keeps, window by window.
- herdr's socket API has no way to detach a client, so a plugin action cannot close the WezTerm window herdr runs in.

The check of the Cmd keymap found Cmd+W lost outside the editor, and a keymap on Cmd chords clashing with macOS and WezTerm at every edge, so the keymap moved to Ctrl+Option chords ([ADR-0019](adr/0019-ctrl-option-chords-rather-than-cmd.md)); the move found more, on the same versions.

- Through herdr, Neovim receives Ctrl+Option chords from Kitty keyboard reports as `<M-C-…>`: a letter as `<M-C-B>`, a digit as `<M-C-7>`, a symbol as `<M-C-/>`, an arrow as `<M-C-Left>`, and with Shift the key without shift with `S-`, as `<M-C-S-O>` and `<M-C-S-7>`.
  From a terminal without the protocol, Esc and the control character, as `\x1b\x19` for Ctrl+Option+Y, arrive as `<M-C-Y>` too.
- Neovim maps a Ctrl chord also by the control character it makes, so mapping `<M-C-[>` takes `<M-Esc>` and `<M-C-I>` takes `<M-Tab>`, replacing another mapping of that key, while a terminal without the Kitty keyboard protocol sends two quick Escs as `<M-Esc>`.
  Unmapping that second key removes the other mapping with it and leaves the chord's own, and unmapping the chord leaves another mapping of the second key alone.
- Neovim also reads a chord in its typeahead by the control character, when the chord arrives in one input with a key before it that one of its mappings starts with, as `v` or `i`, so `<M-C-[>` right after `v` reaches the mappings as `<M-Esc>`; an arrow is never read so.
- An Option chord that nothing maps reaches Neovim as Esc and the key, so a test of which name Neovim gets for a key maps the key first.
- WezTerm on macOS loses Esc with Cmd or Ctrl, but for Ctrl+Esc alone, so Ctrl+Option+Esc and Cmd+Esc never reach a pane, as the check found: macOS offers such a key to the window as a key equivalent rather than a key press, and WezTerm, in 20240203 and on its main branch, passes on only Ctrl+Esc from there, so no WezTerm key assignment reaches them either.
  Ctrl+Option with a letter, and with Shift and a letter, arrive from it as the Kitty keyboard protocol reports them.

The seventh milestone, the agent and the editor, found more, on pi 1.6.1, herdr 0.9.4, Neovim 0.12.4, vtsls and Roslyn's language server 5.13 ([src/agent](../src/agent/), [nvim/lua/castro](../nvim/lua/castro/)).

- pi runs its `input` handlers before it expands a prompt template, whose arguments run to the end of the message, so nothing can follow them there: a prompt template's location line rides on a custom message of Castro's after it, and one queued while the agent works waits for your next message.
- pi's TUI draws a user message from `message_start`, so a message `message_end` replaces keeps showing as it was; Castro adds the location line as your input arrives instead, and learns which line a message carried from `message_start`.
- pi links the paths in the headers of read, edit, write and ls as `file://`, without a line, but not the folder grep and find search, and its default tool set leaves grep, find and ls out unless `--tools` names them.
- pi's Markdown renderer passes escape sequences in a transformer's Markdown through, with their widths right, so a dimmed location line and the links in it render as one.
- pi's edit result names the first line it changed (`firstChangedLine`), which reaches the header only through the state its renderers share, since a header is drawn from the call's arguments.
- Neovim opens a split showing the window's buffer for a moment before a new one replaces it, so "the file window you were last in" is the last of the windows you were in that still shows a file.
- Roslyn answers from the projects it has loaded until it sends `workspace/projectInitializationComplete`, which Castro's editor tools wait for; other language servers report their loading as LSP work-done progress, but not at once: a vtsls that has just started answers from the file alone, as with the import that brings a name in for its definition, so the tools also wait for a language server's first diagnostics of the file, for up to 15 s, as the sign it has loaded what the file needs.
- A request over msgpack-RPC cannot be taken back, so an abandoned editor tool's request is dropped on Castro's side and cancelled in the language server by a notification of its own.
- After herdr restarts, what a restored shell's startup files run, such as macOS's `path_helper`, can hold the pane's foreground for a moment, and a `castro editor` the restart ended can still be exiting when the startup hook runs, as on a busy Mac; the hook waits for the shell, and takes an editor for still running only when its process is in the pane.

The eighth milestone, releases and upgrades, found more, on GitHub's macOS 15 runners, Apple silicon and Intel, with herdr 0.9.4, Neovim 0.12.4 and .NET SDK 10 ([build](../build/), [.github/workflows](../.github/workflows/)).

- Roslyn's language server is an apphost, which finds .NET only through `DOTNET_ROOT_<ARCH>` or `DOTNET_ROOT`, or where Microsoft's installer puts it, `/usr/local/share/dotnet`, never through the `PATH`.
  GitHub's macOS runners keep .NET in `~/.dotnet`, with `/usr/local/bin/dotnet` linking to it, so Castro gives Roslyn the .NET of the `dotnet` on the `PATH` unless `DOTNET_ROOT` names one, and says when it is too old.
- Neovim 0.12 fires no UIEnter or UILeave for an editor that attaches or detaches while another autocommand runs and waits, as a busy Mac showed, so Castro also counts the attached editors four times a second.
- `actions/download-artifact` extracts a single artifact without its folder, even when `pattern` finds it, and one it downloads by `artifact-ids` lands directly in `path`.
- Dependabot's security updates read every manifest in the repository, pi's installer lockfile included, whatever its `directory` entries say; an entry for that folder that ignores every dependency stops their pull requests, and zizmor's `dependabot-cooldown` audit asks for a cooldown on that entry too.
  Each alert's update job still runs about once a day and fails, there with `all_versions_ignored`, and where pi's packages pin the vulnerable version, as in Castro's own lockfile, because the only update it finds would downgrade pi.
- A release's build is its version alone, so a test that expects a local build's id, `<version>+<commit>`, fails only on a tag's run; the tests that read the build id accept both.
- Pushing a tag past the ruleset that keeps release tags to the repository's admin prints "Cannot create ref due to creations being restricted" and creates the tag anyway, since the admin bypasses the rule.
- GitHub's `$/` syntax for a workflow of the same repository works with `sha_pinning_required` on and only selected actions allowed.
- A reusable workflow's job that names an environment reads that environment's secrets as empty unless its caller passes `secrets: inherit` ([actions/runner#4453](https://github.com/actions/runner/issues/4453)), as the upgrade job's first run as Castro's GitHub App found, while the merge queue, a workflow of its own, read the same key.
- GitHub keeps a record of a repository's activity, force-pushes included, so the rewritten history went to a new repository rather than over the old one.
- Neovim 0.12 exits with status 1, printing nothing, after a clean `:qall!` when libuv work a plugin started, as blink.cmp reads files as it is set up, is still pending two seconds into its teardown, which a full test run on a busy Mac met about once in five while listing the keys Neovim uses; Castro's Neovim steps are judged by the result they write once finished, not by Neovim's exit status.
- Neovim's remote UI, as `castro editor` runs it, catches SIGHUP and SIGTERM and exits with status 1, so `castro editor`, which herdr's stop ends with the same hangup, could see its Neovim end first and take it for an editor you quit, which a full test run on a busy Mac met once; only an editor that ends cleanly counts as quit.
- vim.pack gives all of an install's downloads two minutes together, whatever the network, and its first `vim.pack.add` installs every plugin its lockfile lists at once, so `castro update` failed on a slow network; Castro clones the plugins itself, each given up only when its download stalls and tried once more, and vim.pack only registers them.
- `castro update` runs the installer of the version you have, which installs the new version's plugins with the new version's Neovim configuration, so a configuration's steps must work for the installers of older versions: 0.1.0's asks for no result of installing plugins, and a configuration that always wrote one stopped at an error, which a headless Neovim does not quit on, until the installer gave up 30 minutes later.
- herdr's registry lists a plugin as linked before `herdr plugin link` returns to its caller, which on CI's Intel Mac a test saw before the agent that linked it had logged it, so the test waits for the log.
- On CI's Intel Mac, `castro doctor` and `castro rollback`, in tests that run concurrently in one worker, seemed to hang for 30 s at the same moment, though Castro's log showed both done within two seconds and the test had read only part of what one printed.
  The worker's event loop was blocked for longer than the commands' timeouts, which then fired before the commands' output and exit were read, most likely by concurrent tests copying and removing their sandboxes, thousands of files each, with Node's synchronous calls; the tests now make those copies and removals asynchronously.
- Neovim 0.13's 'autoread' watches the files of open buffers and reads a changed one without changes again itself, keeping each cursor on its line number rather than its text, and without asking `FileChangedShell`, as a test on CI's Intel Mac met when Neovim read a file again before the agent's edit did.
  Castro turns 'autoread' off and watches each file's folder itself, which also sees a file replaced by a rename or deleted and written again, so a change still shows at once and every cursor stays on its text.
  A file whose time alone changed is read again all the same, or Neovim's next save asks whether to write over a file that changed since it was read, a question that holds every request to the editor server.
- herdr refuses a Ctrl+click on a link in a pane whose content changed since the client last drew it, and passes it on as a plain click, so a click made as soon as a link shows can miss when a shell's prompt follows it, as a busy Mac met about once in 20 full runs; the tests click a link only once its pane shows nothing more.
- The check's first run of the upgrade job opened its pull requests, but none can merge itself.
  A workflow run that `workflow_dispatch` started reports checks that a pull request never counts, even passing ones on its head commit, since GitHub counts the checks of runs started by `push`, `pull_request`, `pull_request_review`, `pull_request_target`, `deployment` and `deployment_status` alone, so the CI the job starts on its branches leaves the pull request blocked.
  Since June 2026, a pull request that `github-actions[bot]` opens has its `pull_request` runs created, but waiting for the approval of someone with write access to the repository, with no jobs until then.
  A merge that auto-merge makes, once a workflow's token turned it on, is a push by that token, which starts no workflow on `main`, as GitHub documents and others found, though the check saw no merge to confirm it; CI would then never run on such a commit, which `npm run release` asks for.
- The upgrade job's first run as Castro's GitHub App opened its pull requests as the App, whose CI ran from `pull_request` without anyone's approval and counted, and the jobs that read the App's key recorded no deployment.
  The plugins' pull request merged itself once CI passed, merged by the App, and the merge started CI and the merge queue on `main`, which brought the next pull request up to date.
  GitHub ran none of the repository's scheduled workflows in the 42 hours after the repository was created, neither the daily audit nor the merge queue's hourly run, though pushes to `main`, which GitHub says resync schedules, came in between, so once that pull request failed, nothing brought the others up to date until the next push to `main`; the daily audit was the first to run, while the upgrade job and the merge queue's hourly run still had not.
- While GitHub's macOS runners for Apple silicon were short of capacity, jobs waited for one for 20 minutes and more, and those that found none in 40 cancelled themselves; `npm ci` there also failed once on the npm registry's idle timeout, since npm retries a request only until its response begins, so CI's jobs run it again after a network error.
  The registry also answered requests for a package's signature attestations with `OK` rather than JSON, failing `npm audit signatures`, which the audit runs again the same way; that answer comes from the cache of the registry's CDN at the runner's edge, which answered the same URL with the attestations elsewhere, so running it again at once failed the same way, and it now waits 15 seconds and then a minute, while a cache entry that outlasts that still fails the audit.
- GitHub ran the merge queue's hourly schedule 13 times in the four and a half days from December 4, 2026, 5 to 13 hours apart and up to half an hour late, so a pull request whose job GitHub cancelled after 15 minutes without a runner held the queue for hours, until a run of the queue started by hand ran the job again.
  The queue now also runs after each CI run on the repository's own branches, and waits for a pull request that passed to merge itself, so it moves on without the schedule.
- The release of 0.4.0 took four attempts of its run, since GitHub cancelled its end-to-end job three times because no Apple silicon runner took it ([actions/runner-images#15291](https://github.com/actions/runner-images/issues/15291)), and nothing ran a release's jobs again, so it waited unpublished until someone did; the same left `main`'s CI failed the next day, which `npm run release` refuses.
  GitHub says so only in the job's annotation, "The job was not acquired by Runner of type hosted even after multiple attempts", on a job with no runner and no step, which tells it from a job that timed out or that someone cancelled; the merge queue now runs such jobs again after each release and CI run, for the last release as for pull requests, whose cancelled jobs it ran again before whatever had cancelled them.

Experiment 5 is done, run within Phase 4, on .NET Meteor 6.2.8, the .NET 10 SDK with .NET for Android 36.1.2 and its Mono 10.0.1, and an Android 15 emulator on Apple silicon, with a work MAUI app on .NET 10 and a new MAUI app; its code is in the repository's history from commit `0709e91` until Phase 4's step 5 replaced it.
Meteor 10 and later debug CoreCLR alone, and MAUI apps on Android and iOS run on Mono until .NET 11, so the debugger is 6.2.8, the last release with Mono; its debug adapter runs on any .NET from 6 on.

- Meteor's debug adapter debugs the work app as it starts it: it installed and started the 24 MB app in 6.3 s and was connected 2.5 s later, and a breakpoint in `MauiProgram`, the app's first code, was hit 1.1 s after the breakpoints were sent, with its locals and their members read.
  On the new app, expressions evaluate too, and a probe's cycle, reading the stack, the locals, an object's members and an expression, then continuing, takes 10 to 40 ms; a timer's next hit came 9 ms later than its 200 ms.
  The first hit's reading takes 350 to 450 ms, as Mono loads what the values need.
- Meteor only launches: it installs the app, sets the system property `debug.mono.connect`, forwards the port with adb and starts the app, whose Mono listens for a debugger for 2 s as it starts and runs without one after; it has no attach request.
- Meteor does not claim `configurationDone`, and a client that sends it anyway ends the adapter with a fatal error; nvim-dap sends it only when claimed.
- Meteor's disconnect ends the app whatever the client asks, since it disposes Mono.Debugging's session, which sends `VM.Exit`.
- Meteor leaves `debug.mono.connect` set, so every later start of a Debug app on that device waits 2 s for a debugger, 3.4 s rather than 1.5 s for the new app, until the property is cleared.
- Meteor sends the whole device's logcat as its output, thousands of lines from every app.
- Mono's debugger agent also has a deferred mode, `server=y,suspend=n`, in which it listens for a debugger all along, takes one at any time, and takes one again after a detach.
  .NET for Android starts a Debug app's agent so when, as the app starts, the system property `debug.mono.extra` asks for an agent that listens, as `debug=127.0.0.1:<port>,server=y,timeout=<time>`, and `debug.mono.env` adds `MONO_SDB_ENV_OPTIONS=suspend=n` to the app's environment.
  The work app, started so, took a debugger 20 s later: a breakpoint on its activity's `OnResume` was bound at once and hit as the app came back from the background, with its locals read, and after the detach the app ran on and took a debugger again.
  A breakpoint in a type not yet loaded bound as it loaded.
  Starting with the agent costs the new app about 170 ms, 1.64 s rather than 1.47 s.
- Attaching so needs a client that connects to the agent plainly, as Mono.Debugging.Soft's `SoftDebuggerConnectArgs` does, rather than as Meteor does, sending first the `start debugger: sdb` that `debug.mono.connect` expects.
  The fork of Mono.Debugging.Soft that Meteor 6.2.8 builds on fails on the start event of an agent attached to later, which names the main thread, one .NET for Android never sets; a five-line patch skips that thread, and the thread start events the agent replays on attach fail the same way, without harm.
- `dotnet build -t:Run` clears `debug.mono.extra` before it starts the app.
  With `-p:AndroidAttachDebugger=true` it sets it for an agent that listens, but starts the app with `am start -D`, which makes Android hold the app for a Java debugger; that state outlived the run and held the work app's later starts until `am clear-debug-app`.
  An app to attach to later is installed with `dotnet build -t:Install` and started with `am start` once the properties are set.
- The agent's port is the device's, shared by every app: a second app given the same port runs without a debugger, its agent logging "Invalid listening socket", and a client on that port reaches the first app instead.
  Each app needs a port of its own, and a listener is the app's when `/proc/net/tcp` gives it the app's user id.

What follows from them:

- MAUI apps on Android take probes through the `debug` tool, with Meteor 6.2.8's debugger, rather than MAUI debugging being recorded as unsupported.
- A phone run takes the debugger as every other run does, as step 5 settled: the app starts with the deferred agent, and Castro's build of Meteor's debugger, which is MIT-licensed, attaches with an attach request that connects plainly, the start event's patch, and a detach that leaves the app running; Meteor as it is starts the app under the debugger and ends it on detach.
- Castro clears what a debug session leaves on a device, such as `debug.mono.connect`, and gives each app's agent a port of its own.

### Phase 1: a skeleton for daily use

The order of work, repository layout and test setup are in the [Phase 1 plan](phase-1-plan.md).

- The `castro` command on a pinned pi with its own settings folder, and `castro install` for pi packages.
- `castro import` for pi and Claude Code setups, and the offers to import.
- The repository with all four test levels, CI on macOS, the automated pi upgrade job, and `castro update` and `castro rollback`.
- Editor servers started when needed and stopped when idle; the herdr plugin with the editor pane, the link handler, the workspace-close hook and the startup tidy-up.
- The Neovim configuration with the C#, TypeScript and Python language servers, and a first castro.nvim.
- The location line, unfocused, sending the selection and errors to the agent, and clickable file references.
- The first editor tools for the agent: definitions, usages and diagnostics.
- The keymap file and `castro keys`, with a starter set.
- A complete revamp of Castro's terminal UI, built around the orchestrator's first version: an overview of every open session, with its state and workspace, from which you go to a session, stop it or send it a message; with Castro's own header and footer in the agent, whose status line shows the subscription's 5-hour and weekly limit windows.
- herdr reporting: the agent's state and its resume command.

Done when Castro replaces plain pi for daily work.

### Phase 2: continuity

The order of work is in the [Phase 2 plan](phase-2-plan.md).

- Tasks with their binding rules, task state kept current by the agent, `/task`, and the current task on the agent's row in herdr and in the orchestrator.
- Briefings for new sessions.
- Handoffs at the threshold and on `/handoff`, continued sessions, and compaction built from the task state as the safety net.
- The handoff before an idle session's prompt cache expires.
- Lessons: proposals, approval, the index and the private per-project store.
- Searching session history.
- The warning when a second agent starts changing files in a workspace where another is, which tasks make more likely.

Done when a full day of work runs through automatic handoffs without pointing an agent at anything.

### Phase 3: edits and review

The order of work is in the [Phase 3 plan](phase-3-plan.md).

- Per-project accounts, brought forward from Phase 6: account lists, several accounts per provider, `/login` naming an account and choosing its list, `/account`, `/model` listing the models under each listed account, the handoff rule on switching, the account and its limit windows in the status line, and the limit prompt without wait-and-resume.
- Edit and write tools that go through the editor server for open files and straight to disk otherwise.
- A checkpoint at the start and end of every turn, review by turn, session or task in diffview, and reverting hunks, files and whole turns to a checkpoint.
- The "ask before editing" switch.

Done when an agent's edits never fight your editor, and you review and undo its work in Castro rather than with git.

### Phase 4: running and debugging

The order of work is in the [Phase 4 plan](phase-4-plan.md); running and debugging are built for the agent first ([ADR-0025](adr/0025-running-and-debugging-built-for-the-agent.md)).

- Runs: discovering run configurations, the run file as the agent's notes, runs in the runs tab, and the agent's `runs` tool.
- Debugging through the editor server for .NET and Node: probes, exceptions and pauses with the agent's `debug` tool, what the editor shows, and sending the current debugger frame to the agent; then tests and other commands under the debugger.
- Driving apps with the agent's `ui` tool: the project's browser, with probes in front-end code, and phone apps on Android and iOS, after experiment 5.
- Debuggers for Python, Go and Rust.

Done when, on a work web project with nothing set up beforehand, the agent starts the API and the front end, reproduces a bug through the API or the browser, finds its cause from probe hits without adding logging to the code, and checks its fix the same way; and when it installs, opens and navigates the work MAUI app on an Android emulator and an iOS simulator, reading the app's logs.

### Phase 5: Castro in Casterm

The order of work is in the [Phase 5 plan](phase-5-plan.md), as [ADR-0027](adr/0027-castro-is-the-workflow-and-casterm-its-terminal.md) decides; it comes before accounts and usage and several agents, since their status lines, sidebars and helpers' panes are the environment's.

- Casterm's adapter: the agent's state, runs, sessions, tasks and files in Casterm's panes.
- The agent's language tools, the location line, review and the debugger on Casterm's daemon and editor, with no Neovim running.
- ACP mode, `castro acp`.

Done when you work a full day in Casterm on a work C# solution and a web project, with five or more open sessions, and no herdr, WezTerm or Neovim process runs; the same work still runs in herdr with Neovim.

### Phase 6: accounts and usage

- Waiting for a limit's reset and resuming then, from the limit prompt; the rest of accounts came in Phase 3.
- Recording usage, the window closest to running out in the status line, herdr's sidebar, the `castro usage` dashboard and warnings; the limit windows of the current login are in the status line, and every subscription's in `/usage`, since Phase 1.
- Frozen sessions with `/freeze`, and what keeping them warm costs, in `/freeze`, the status line and the dashboard.

### Phase 7: several agents

- Scouts, helpers in herdr panes with result notes, worktrees for helpers that write, and the offer of a worktree when a second writing agent starts.
- Helpers in the orchestrator, each under the agent that started it.
- A worktree for every task, as a choice per project, which keeps the main checkout on the default branch, at the cost of an install and an editor server per worktree; Phase 2 already makes one when you start a task at a path that does not exist.

### Phase 8: the full keymap and remaining editor tools

- The full Rider-style keymap, and the remaining editor tools: implementations, symbols and rename.
- As conveniences, never requirements: writers for the terminals besides WezTerm that can pass Castro's keys on, such as Ghostty, kitty and Alacritty, each after its own proof, where Ghostty needs a choice about its Option key, which types special characters unless it acts as Alt; and extended choices when setting up the keys, first among them which of WezTerm's own keys the keymap takes, each with what it costs, since WezTerm sees a key before herdr and cannot hand most of the keymap's keys on to a pane, so a key taken from WezTerm is lost in every pane but the one that uses it.
