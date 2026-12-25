# Castro specification

What Castro does, how it is built and what comes next.
Vocabulary is defined in [CONTEXT.md](../CONTEXT.md), and decisions that are hard to reverse have their reasoning in [docs/adr](adr/).

## Goal

One agent harness for all coding work, with the workflow around it that long work needs, at home in the terminal.
The agent keeps short- and long-term memory, renews its context before it bloats, and continues work across sessions without being pointed at them.
Its work is easy to review and to undo, providers and subscriptions are easy to switch, and usage is visible per provider.
An orchestrator oversees and manages every open session, in a terminal UI of Castro's own.

Castro runs in any terminal, and best in [Casterm](https://github.com/todor-jovanovski/casterm), the terminal app made for it ([ADR-0027](adr/0027-castro-is-the-workflow-and-casterm-its-terminal.md)): there the agent asks the editor's language servers, your messages say where you are in the editor, reviews and proposed edits open beside the agent, and the orchestrator goes to any session.
What shows or edits code, or runs and debugs apps, is Casterm's, for every agent in it, and never Castro's ([ADR-0030](adr/0030-castro-is-the-harness-alone.md)).

All of its user's work goes through Castro, so it aims for a seamless experience and broad support for the providers, project types and setups developers use, and never settles for the quickest solution where a thorough one exists.

## Architecture

- Castro reuses what exists and builds only what is missing ([ADR-0001](adr/0001-reuse-tools-build-what-spans-them.md)).
- pi is the only agent harness ([ADR-0003](adr/0003-pi-is-the-only-agent-harness.md)).
- Castro ships as a `castro` command on a pinned pi version, with Castro's extensions built in and its own settings folder ([ADR-0004](adr/0004-own-command-on-pinned-pi.md)).
  An automated flow adopts new pi versions only when Castro's tests pass against them, and the previous version stays installed for a one-command rollback.
- Castro reaches Casterm through its socket, whose requests any agent can make, and everything it does only there is in `src/casterm`; none of it starts in another terminal.
- Castro and pi are built into one bundle with pi's own build script, taken from the pinned release and patched for Castro ([ADR-0014](adr/0014-one-bundle-built-with-pis-own-build-script.md)).
- Castro runs on its own Node, at the exact version each release was tested on, which installing Castro downloads and verifies; it is never put on the `PATH` of the commands the agent runs ([ADR-0016](adr/0016-castro-runs-on-its-own-pinned-node.md)).
  The ripgrep and fd that pi searches with are pinned and installed the same way.

## Carried over from pi

Castro runs pi's own interactive mode, so these work as they do in pi, inside Castro's settings folder:

- skills, including the shared store in `~/.agents/skills`, prompt templates and themes
- context files (`CLAUDE.md` and `AGENTS.md`)
- pi packages, installed with `castro install`, and MCP servers, added with `castro mcp`
- the project trust prompt, `/tree`, `/fork`, model selection and thinking levels
- pi's keys, which `~/.castro/agent/keybindings.json` changes

What pi reads from a project's `.pi` folder, Castro reads from the project's `.castro` folder instead, so a setup made for pi never reaches Castro unless you import it ([ADR-0015](adr/0015-own-project-folder-and-setups-imported-by-choice.md)).

pi packages that find pi's folder themselves, rather than through pi, find Castro's: Castro sets `PI_PACKAGE_DIR` and `PI_CODING_AGENT_DIR` to its own while it runs, as programs built on pi do.
The commands you and the agent run get the values `castro` was started with, so a `pi` started from Castro is your own pi, in its own folder.

pi installs packages into its `npm` and `git` folders, building their compiled parts for the Node that installs them, so each Node major version that installed versions of Castro run on has folders of its own: Node 24's keep pi's names, and another's add its major version, as `npm-node26` does ([ADR-0022](adr/0022-package-folders-per-node-major-version.md)).
`castro update` and `castro rollback` install your packages for the Node of the version that becomes current, saying what they install, and the first agent on a new major version in a project installs the project's, as pi installs any that are missing, and says why.
Offline, where pi leaves out a package it cannot install without a word, both name the packages left out.
The folders of a major version no installed version runs any more are removed: yours by `castro update` and `castro rollback`, and a project's as an agent of an installed version starts in it.

`castro update` keeps the shape of pi's command, with Castro in place of pi:

- `castro update` updates Castro itself to its newest release, which brings its pinned pi and Node, as the next section describes, and `--all` also updates your packages.
- `--extensions`, `--extension <source>` and `--models` update packages and refresh model catalogs as pi does.
- `castro update pi` explains that pi comes with Castro's releases.
- `castro update --from <build folder>` installs a local build as a new version beside the others, which is how a build is tried during development; the build installs itself, as a release does.
- `castro rollback` goes back to the version that was current before the last update or rollback.

## Releases and updates

- You cut a release: `npm run release -- <patch|minor|major|version>` checks that `main` is clean, current with GitHub and passed CI, as the pull request it merged with the same files, and that the package installs from scratch and starts on your Mac, sets the version in `package.json`, commits it and tags the commit `v<version>`; pushing the tag is yours ([ADR-0021](adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
- The tag has CI build the package on a clean Mac and test that it installs, updates and starts, since the rest passed on the same files already ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)): CI attests the package's build provenance and publishes a GitHub release with the package, `castro-<version>.tar.gz`, one for both Macs, its provenance as a Sigstore bundle, `castro-<version>.tar.gz.sigstore.json`, and `install.sh`, with notes listing the commits since the previous release and the pi and Node it pins.
  The job that signs and publishes runs neither npm nor the repository's code, and the release is a draft until all its files are there.
- A release is identified by its version alone, as `castro 0.2.0`, while a local build adds its commit, as `0.2.0+3c87861`, so a local build of a released commit never passes for the release.
- The license notices of every package a release ships are part of it.
- `castro update` installs the newest release, never a draft or a prerelease, when its version is newer than the current version's.
  A local build counts as its version, so a newer local build is never replaced by an older release, and `--force` installs the newest release anyway.
  It checks the download against its provenance, which must verify against Sigstore's trust root and say that Castro's release workflow built that very file from that tag in Castro's repository, and installs nothing that fails.
  It then has the release install itself: it runs the release's own installer on the release's own Node, which installs the release and what it runs, and Castro's log says what each did ([ADR-0026](adr/0026-each-release-installs-itself.md)).
  A release's files are so only ever read by the code that came with them, and what an installed version relies on in a newer release is the short list in that ADR, which CI checks on every build, by updating the build to the newest release and back.
  Versions up to 0.6.0 install a release with their own installer, which finds no Neovim in one from after 0.9.1 and refuses it; `install.sh` updates them.
  Asking GitHub for the newest release and downloading a release and what it runs wait up to 30 seconds for a connection to open, and try again on a dropped connection or a server error, four times in all, as `install.sh`'s curl does.
  It reads GitHub's release pages rather than its API, whose hourly limit for requests without a token is shared by everyone behind one address and often used up, so it needs no token.
- An agent starting in your terminal checks for a newer release at most once a day, in the background so the start never waits, and says so: `Castro 0.3.0 is out; castro update installs it.`
  Castro's log says what each check found.
  pi's offline mode and `PI_SKIP_VERSION_CHECK`, pi's own switch for its notice, turn the check off.
- `curl -fsSL https://github.com/todor-jovanovski/castro/releases/latest/download/install.sh | sh` installs Castro on a Mac that has none.
  It downloads the release and Castro's Node, checks both against SHA-256 hashes written into the script when the release was made, and installs the release as `castro update --from` does, which links `castro` into `~/.local/bin`.
  Running it again repairs an install, or updates one that `castro update` cannot.
- Versions up to 0.9 brought an editor, keys and a herdr plugin of Castro's ([ADR-0030](adr/0030-castro-is-the-harness-alone.md)).
  A later version takes Castro's line out of WezTerm's configuration and its section out of herdr's as it becomes current, and unlinks the plugin from a herdr that runs, saying each.
  What only those versions kept in `~/.castro` it removes once none of them is installed and nothing runs from it, as Casterm may run a language server from there, so `castro rollback` to one works until then; the unsaved changes their editor had set aside stay in `~/.castro/set-aside`.

### Restarting the agent

- An agent runs the version it started on until it quits, so an update or a rollback reaches the agents already open only as they start again.
- `castro update` and `castro rollback` say how many open agents still run another version, from their open sessions' records, and how they move to the new one: with `/restart`, or by quitting and running `castro` where an agent's version has no `/restart`.
- An agent of an installed version says when another version becomes current, as it changes and as each session starts, once for each version: `Castro 0.3.1 is now the current version; /restart starts this agent on it.`
  It watches the install folder for the change, so it says so at once.
- `/restart` starts the agent again on the version current now and continues its session; `/restart-and-clear` does the same in a new session.
  A local build run from its folder starts again from that folder, so a build made since is the one that starts.
- The agent quits as `/quit` has it quit, then replaces its own process with the new one, so it keeps its pid, its terminal and its pane, whose resume command Casterm keeps throughout.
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
- From pi: settings, packages, skills, prompt templates, themes, extensions, instructions for every project (`AGENTS.md`, `CLAUDE.md`), `SYSTEM.md` and `APPEND_SYSTEM.md`, custom models, keybindings, MCP servers, API keys and sessions, for yourself and from a project's `.pi` folder.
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
- The projects you trusted in pi are never imported, since Castro asks for itself.

## Storage

- Castro's settings folder is `~/.castro`; pi's own files (sessions, logins, packages) live in `~/.castro/agent`.
- Installed versions, the Node, ripgrep and fd they run, and the launcher live in `~/.castro/install`, linked onto the `PATH` from `~/.local/bin/castro`, with what the last check for a newer release found, and when, in `~/.castro/install/release-check.json`, and Sigstore's trust root, which `castro update` checks releases against, in `~/.castro/install/sigstore`.
- pi's bin folder, `~/.castro/agent/bin`, where pi looks for ripgrep and fd before the `PATH`, holds links to the current version's own, which every install, update and rollback writes, and each start of an agent checks.
- Each open session's record lives in `~/.castro/open-sessions/<pid>.json`, beside the socket its agent takes the orchestrator's commands on, until the agent quits, or a reader finds it gone ([ADR-0023](adr/0023-open-sessions-publish-a-record-and-take-commands-on-a-socket.md)); a home folder too long for macOS's 104-byte limit on a socket's path puts the socket under `/tmp/castro-<uid>`, a folder only you can open.
- The limit windows agents last learned live in `~/.castro/usage/limit-windows`, one file per provider or account, with when the usage endpoint was last asked, so every agent and the orchestrator show the same numbers.
- The accounts Castro manages live in `~/.castro/accounts.json`: each login's id, the provider it is at and its name, and the ids of accounts you logged out of, which are never given again; a login's credential stays in pi's `auth.json` under its id.
- Castro's log, `~/.castro/logs/castro.log`, records what Castro did that you cannot see, such as its reports to Casterm and what an update or an import changed, without credentials or file contents.
- A project's `.castro` folder holds its pi resources (settings, skills, prompt templates, extensions and packages) and any Castro files the team commits.
  Running Castro in the home folder reads `~/.castro` as that folder, so Castro's own files there must not use the names pi reads, such as `settings.json`, `skills` or `extensions`.
- Castro's settings live in `~/.castro/config.toml`, TOML since you read and edit it, and unlike pi's `settings.json` in name, and hold only what you change from Castro's defaults: the handoff threshold, whether handoffs are automatic, the idle handoff's size, how many months the history index keeps, how long session files are kept, and the account lists, which `/login` and `/account` also write, changing only those lines.
  Settings per project wait until there is a need for them, when a project's `.castro/config.toml` can add them.
  The handoff's settings are `automatic`, `threshold` and `idle-threshold` in its `[handoff]` table, the history's `index-months` and `delete-sessions-after-months` in its `[history]` table, and the account lists in its `[accounts]` table, `default` and one key per folder, such as `"~/projects/work"`; Castro writes the file with only comments naming each setting and its default when it is missing, each session reads it as it starts, and a key it does not know or a value of the wrong kind shows a warning and keeps that setting's default.
- Memory meant for people to read is Markdown: task state, ideas, handoffs and lessons; general ideas, which belong to no project, live in `~/.castro/ideas`, and general lessons, for every project, with the preferences waiting for review, in `~/.castro/lessons`.
- Indexes and history are SQLite, through Node's built-in `node:sqlite`, so they add no dependency: the session index, `~/.castro/session-index.db`, with each session's line for briefings and the history index's words, and usage.
- Each project has its own folder under `~/.castro/projects`, holding its tasks, ideas, handoffs and lessons, created only when there is something to keep in it.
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
- Wherever a session's title shows, at the message box's edge, in Casterm's sidebar and in the orchestrator, its task's name and the plan's progress show in its place, such as `restart-command 2/5`; a session without a task keeps its title.
- `/task` lists the project's open tasks, the current one first, then by when they were last worked on, with stale ones marked, each with its goal, progress, branches and the open sessions on it.
  Enter makes one the session's task, n creates one with its name and goal, r renames, f finishes with the finishing dialog, e opens its task state in the editor, d deletes one that should not exist after one confirmation, and a shows the finished ones, from which o reopens one; `/task new <name>` and `/task finish` work directly.

### Ideas

- Ideas are what you might do in a project, written down as they came to you, such as those of a brainstorm; work already shaped, such as a plan's next steps, can be tasks that have not started instead.
- Each idea is one Markdown file in its project's folder: its title and text, when it was added and from which session, whether it is open, taken up or done, and the tasks that took it up.
- You add one with `/idea <text>` in the agent or `castro idea <text>` in any shell, and neither goes through the model; `castro idea` without text opens a new idea in Casterm's editor, or in any other terminal in your `$EDITOR`, for a longer one.
  With `--general`, an idea belongs to no project, for one that does not exist yet, and is kept in `~/.castro/ideas`; taking it up in a session makes it a task of that session's project, as you usually start a new project by opening its folder first.
  In a brainstorming session the agent adds the ones you ask it to, one each, through a tool.
- You edit an idea at any time: e in `/idea` opens it in the editor.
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
- The continued session starts in the same process, as a pi session linked to the one it carries on from, so the pane, its resume command, background commands and the connection to Casterm carry on.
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
- Everything in it stays as it was, so coming back is as if it never went idle: the agent, its open session and pane, its background commands, and its prompt cache.
- A frozen session never hands off on its own, and compacts only to survive an overflow, so its context stays whole.
- Castro keeps its prompt cache warm until you unfreeze or quit, moving it to the provider's 1-hour cache, which costs far less to keep: about $0.08 an hour for a 150k-token context on Opus, after one cache write.
  `/freeze` shows the expected cost per hour, and on a subscription the refreshes count against its limit windows.
- On an Anthropic subscription, Castro keeps the cache with Anthropic's keepalive beta, `cache-keepalive-2026-09-03`, as Claude Code 2.1.336 and oh-my-pi do: a request on the 1-hour cache that advertises the beta, and whose response answers `anthropic-cache-keepalive: active`, gets a record that `POST /v1/messages/cache_touch` with its request id renews, with the cache behind it, without sending the conversation again; a record lapses about 5 minutes after its last renewal, so Castro touches every 30 seconds while the session is frozen, and stops pi's own warming meanwhile.
  Castro adds the beta, asks for the 1-hour cache and reads the answer through pi's extension events, and touches with the login pi keeps, as it asks the usage endpoint, so it patches nothing in pi.
  A short experiment first settles whether Anthropic takes the beta and the touch from Castro, how long touching keeps a cache, and whether touches count against the limit windows.
- Elsewhere, pi stops warming after 30 idle minutes whatever an extension decides, so warming beyond that needs a change in pi that lets an extension lift the limit for a session, which Castro proposes upstream rather than patching pi, an issue drafted for you to file then if it is still needed.
  Until then, a frozen session there stays warm for about 90 minutes, 30 of warming, then the 1-hour cache, and the foot shows the warmth left.

## Agent and editor

The editor is Casterm's, and so are its language servers; in any other terminal, only the links of this section and Castro's own files hold.

- Each agent keeps a connection to Casterm, over which Casterm says where you are in the editor of the agent's session, and nothing else.
  It finds a Casterm that is upgraded again by itself, and what you send from Casterm's editor goes straight into the agent's prompt.
- A message you send carries a location line, on a line of its own at its end, which the page shows dimmed: the file, line and column you are at, the word under the cursor, the selection, and the file's error count when it has errors, as in `Editor: src/sessions/actions.ts:52:5 on "sessionActions", lines 48-60 selected, 2 errors`; a selection within one line is quoted, as in `selected "goToSession(record)"`.
  Paths are relative to the session's folder, or start with `~` outside it, and what has no lines, such as a picture, is named by its path alone.
  It rides on the new message, so the cached prompt is unaffected, and it is only added when your location changed since your last message; the system prompt says once, in its cached part, that a location line holds until the next one.
  So the model never takes an old location for yours, the next message after the editor closes says `Editor: closed` once.
  Steering and queued messages carry it too, and messages an extension sends never do; a prompt template's rides on a message of Castro's after it, since its arguments run to its end.
- Ctrl+Option+Shift+U toggles unfocused, which leaves the location line out for prompts unrelated to the editor; the next message after you turn unfocused says `Editor: not shared` once.
  Each session is unfocused or not on its own, and keeps it, as does its continued session.
  The foot shows the location the next message would carry, or that you are unfocused.
- The agent has three language tools, `definition`, `usages` and `diagnostics`, which ask the servers your editor uses, and the system prompt has it prefer them over text search for symbols.
  - `definition` and `usages` take a file, a line and the symbol's name as written there, with which occurrence when the name appears more than once on the line, since models know the line and the name but miscount columns; a name that is not on the line gets an answer saying so.
  - They answer grouped by file, each location as `path:line:column` with its trimmed source line, so the agent rarely reads afterwards, cut to pi's output limits with the total stated; a definition outside the source files, such as in a .NET assembly's metadata, is named as such rather than left out.
  - `diagnostics` takes files and answers their errors and warnings as of their content on disk; checking a whole project stays the build's job, since a language server knows only the files it has loaded.
  - While a language server loads they report what it does, with no time limit, and Esc abandons the request.
- File references are links, to an address of Castro's own, `castro:`, that no app claims, so a plain click on one does nothing, rather than opening the file in another app; a click with Cmd in Casterm opens the file at its line beside the agent.
  - In the agent's text, its thinking and your messages, references in prose and in inline code become links: `path`, `path:line`, `path:line:column`, `path:line-line`, `path#L12` and the compiler style `path(12,5)`, relative to the session's folder, absolute or under `~`.
    Only paths that exist do, so a file the agent is about to create, or a word that merely looks like a path, is never a dead link; fenced code blocks stay plain, since Markdown holds no links there, and `file://` links become `castro:` ones.
  - The paths a step names, with the line a read starts at, or the first line an edit changed once that is known: `read`, `edit`, `write`, `ls`, `grep` and `find`.
  - References in tool output: the results of Castro's own tools, `grep`'s lines and `bash`'s output, such as compiler errors and stack traces, so a click on a build error opens it at its line.
  The links only change what is displayed: the session and the model's context keep the plain text.
- Castro's own files that you edit, such as a task's state, an idea or a lesson, open beside the agent in Casterm's editor, and in any other terminal in pi's editor dialog, whose Ctrl+G opens them in your `$EDITOR`; what the agent changed in one meanwhile is merged with your changes.

## Edits and review

- The agent's edits and writes go to disk, with pi's own tools, so models keep the tools they know, and an edit keeps the bytes of the lines it leaves as they were, whatever their encoding.
  Casterm's editor follows a file that changed on disk, and where it holds unsaved text of yours for it, keeps that and says so.
- At the start and end of every turn, Castro takes a checkpoint of the workspace's checkout ([ADR-0006](adr/0006-edits-through-editor-server-and-turn-checkpoints.md)), which also covers changes made by commands such as formatters and code generators; a folder outside git has none.
- A checkpoint leaves out untracked files over 10 MB, which review names, and repositories of their own inside the checkout, which have their own history.
- `/review` lists the last turn, the session, the task and the earlier turns.
  Enter opens what one changed in Casterm, a pane beside the agent with every file in one scroll, where you revert a change, the lines you selected or a file, and can put back what you reverted; in any other terminal it names the `git diff` that shows the same.
  u undoes a whole turn, in any terminal, once you confirm: a file changed since goes back only where the turn's change still fits, and Castro names those it left.
  Your next message tells the agent what you reverted.
- "Ask before editing" is a per-session switch, `/ask` or Ctrl+Option+Shift+P, that turns every edit into a proposed edit you accept, adjust or reject.
  A form in the agent shows its diff and asks whether you take it, one edit at a time in the order the agent made them; the agent is told how you changed an edit, or what you said when you rejected it, and one you accept is merged into a file that changed while you looked.
  In Casterm, e opens it beside the agent as one text, where the lines the edit takes away stand between the others and what you leave is what you accept, there or in the form; closing it there without an answer leaves the form asking.
  The foot shows the switch, the session keeps it, as does its continued session, and while it is on the agent changes files only with its edit and write tools.

## Background commands

- The agent runs a command that takes long, such as the full test suite, a build, a dev server or a wait on CI's checks, as a background command, and goes on with its work or ends its turn meanwhile: bash's `run_in_background` starts one and answers at once with its id, `bg1` and on, and bash's timeout, if it gives one, stops it once it passes.
  Where the agent's process ends with its prompt, as in pi's print mode, bash runs it in the foreground instead.
  Ctrl+Option+B moves the command the agent waits on in the foreground to the background, where it runs on, and the agent's call answers with what it wrote so far; the working indicator names the key once a command has run for 2 seconds.
- A background command is a child of the agent, in a process group of its own, so it never outlives the agent ([ADR-0011](adr/0011-no-background-service.md)): it runs in pi's shell, with the environment and settings bash's commands get, and quitting the agent stops its background commands, as it does commands it waits on.
  Its output goes to a log file in a folder of the agent's own under the temporary folder, removed as the agent exits, and those of agents gone are removed by the next; the agent keeps the latest 50 commands that ended, with their logs.
  What should outlive the agent, such as an app's servers, runs in Casterm instead, whose commands any agent can use.
- Its end reaches the session that started it as a message, with how it ended, its last 20 lines and its log, which starts a turn when the agent is idle and steers the run it works on otherwise; one you stopped is told without starting a turn, one its timeout stopped as one that ended, one the agent stopped or waits on is not told again, and another session the agent replaced it with only gets a notification.
- The background tool lists the agent's background commands, with the process of each that runs, gives what one wrote since the agent last read it, at most pi's 50 KB of its end with the log for the rest, waits until one ends, 10 minutes at most by default and as long as the agent's call is not stopped, and stops one.
- Stopping a background command sends its process group SIGTERM, and SIGKILL 3 seconds later to what is left, stopping the group first so a shell's next command cannot start meanwhile.
- The foot counts the background commands that run, and Down in the empty message editor, or `/background`, shows them over the transcript: each with how it stands and for how long, and the end of the selected one's output as plain text as it writes it, where s stops it.
- The open session stays in its state while only background commands run, idle as a rule, and its record counts them, which the orchestrator shows on its row and `castro sessions --list` on its line.

## Several agents

- Agents you start yourself run side by side, each with its own session and, optionally, its own task.
- Scouts are hidden, read-only and short-lived, and run on a cheaper model ([ADR-0008](adr/0008-scouts-helpers-and-one-writer-per-workspace.md)).
  They return a short answer, so their searching stays out of the asking agent's context.
- Helpers are full Castro agents in panes of their own in Casterm, for anything that writes code or runs long, and each can use a different model.
  They start in the background, Casterm notifies you when they finish or need you, and their result note reaches the agent that started them as a message.
- Only one agent writes in a workspace at a time.
  A helper that writes while the agent that started it keeps working gets its own worktree, and its branch is merged back when you accept its work.
  When a second agent starts changing files in a workspace where another open session is changing them, Castro tells you and both agents, and offers the second a worktree.

## Open sessions and the orchestrator

- Every agent in pi's interactive mode, in any terminal, publishes its open session: its state, one line of detail, its workspace and project, its pane in Casterm, title and task, model and context use, how many background commands it runs, and when it last changed a file, and takes the orchestrator's commands on a socket of its own ([ADR-0023](adr/0023-open-sessions-publish-a-record-and-take-commands-on-a-socket.md)).
  - Working: a run is under way, with the tool it runs, such as `$ npm test`, or the start of what the model just said.
  - Waiting for you: a question or a confirmation waits on you, with its title.
  - Idle: no run, with the start of the last answer, or "stopped" after a stopped run.
  - Failed: the last run ended in an error, with the error.
  A session's title is the name you gave it, or else its first prompt, without its location line.
  Castro's own sheets, such as `/sessions`, ask nothing of you, so they leave the state alone.
- In Casterm the agent also reports its state, its title or what it asks, which its sidebar and tabs show, and the command that resumes its session, which Casterm runs after a restart.
- The orchestrator lists every open session by workspace, the workspaces in the order of their most pressing session, and in each, those waiting for you first: questions, the longest waiting first, then failed and idle sessions, the latest first, then those working.
  Each row shows the state, the title, the detail, the model and context use, and how long it has been in its state; the limit windows of every provider sit at the top.
  - Enter goes to the session: Casterm shows its pane, wherever it was moved, and the orchestrator closes.
    A session in any other terminal has no pane to go to, so `castro sessions` prints how to resume the session once its agent quits, and `/sessions` says so.
  - s stops the session's run, as Esc in its pane does, and m sends it a message, as typing it there does: started at once when it is idle, or steering the run it works on; a session waiting for an answer takes no message, and says so.
    A question the run asked is dismissed with it, as Esc in its dialog would, since one a tool asked without the run's signal would hold the stopped run open; a question asked outside a run is yours to answer, and s says so.
  - The orchestrator answers within a few seconds what happened, or that the session is not answering or no longer open.
- Below each project's sessions, the orchestrator lists its open tasks that no open session works on, dimmed, so it shows everything in flight and not only what runs; a project with open tasks and no open session follows those with sessions.
  - Enter on such a task starts an agent on it, and n creates a task, with its name and goal; both ask for the path the agent starts in, filled in with the task's place: the checkout with its branch checked out, or else its project's main checkout, or for n the selected row's project.
  - An existing checkout of the task's project starts the agent in a tab of that checkout's session in Casterm, opening one where there is none.
  - A path that does not exist becomes, for a task of a git project, a worktree there on the task's branch, or on a new branch named after the task, and the agent is told it is new, so it installs what the project needs; for any other new task, Castro creates the folder with its parents, as a new project whose first task this is, without `git init`.
  - An existing folder that is not a checkout of the task's project is refused, saying which project the task belongs to, while a new task joins the project of any existing folder.
  - Outside Casterm, Castro still creates the folder or worktree, then prints the command that starts the agent there.
- `castro sessions` shows it full screen in any terminal, and `--list` prints one line per session; `/sessions` shows it over the agent's page.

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
- The session waits on you meanwhile, for the orchestrator and Casterm, with the questions as what it asks.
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
- `/model`, and pi's model key, Ctrl+L, open Castro's picker in place of pi's: a row for each model under each listed account, with the account's provider and kind, a subscription or an API key, and a subscription's limit window closest to running out.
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
- Phase 6 adds `castro usage`, a dashboard with history by provider, account, project and task, by day and week, with limit windows and API spend side by side, grown from `/usage`, and warnings, for example when an account passes 80% of a limit window or a task's API spend passes an amount you set.

## Keys

- pi's keys are pi's own, and `~/.castro/agent/keybindings.json` changes them as pi's file does; `castro import` brings yours over.
- Castro adds three in the agent, on Ctrl+Option chords, which no key of pi's takes: Ctrl+Option+B moves the command the agent waits on to the background, Ctrl+Option+Shift+P toggles ask before editing, and in Casterm Ctrl+Option+Shift+U toggles unfocused.
  They need Option passed on as Alt, and the two with Shift the Kitty keyboard protocol, as in Casterm; `/ask` works everywhere.
- What works in any pane, such as going to another session, is Casterm's to bind.

## Processes

- Castro has no background service ([ADR-0011](adr/0011-no-background-service.md)), and nothing it starts outlives the command that started it.
- A command's workspace is the git worktree holding the folder it runs in, or the superproject's when that is a submodule, and outside git the folder itself.
  Its path is resolved to the one macOS keeps on disk, so links and differences in case lead to the same workspace.
- Shared state (tasks, lessons, account lists, usage history) lives in files and an SQLite database that every Castro process reads and writes directly, safely alongside the others.
- `castro doctor` checks where Castro keeps state that can drift, says what it found, and fixes it: the links that give pi Castro's own ripgrep and fd, and the space the session files and the history index take.

## Repository and tooling

- TypeScript on Node, the version in `.node-version`, for everything ([ADR-0013](adr/0013-typescript-on-node-outside-neovim.md)), as one package, split only when something needs to stand alone.
- Frequently used commands start from a small entry point that loads only what they need, never pi unless they start an agent, and use Node's compile cache.
- Tests at three levels:
  - unit tests with vitest
  - package tests: the built package, that it holds all it loads, installs from scratch, updates from and to other versions and starts, each under a throwaway home; these are what a release runs again
  - pi integration tests: real pi sessions with Castro's extensions, driven by pi's scripted test model (`fauxProvider`), so they spend no tokens; these gate pi upgrades
- macOS only, until there is a reason for Linux.
- A public GitHub repository, opened before Castro's first release, so releases and CI need no credentials, the upgrade job only its own GitHub App's, and all have what GitHub gives public repositories: free hosted runners, macOS included, rulesets with required checks, auto-merge and artifact attestations.
- Castro is MIT-licensed, as pi is, and each release carries the license notices of the packages it ships.
- CI runs the tests on GitHub's hosted macOS runners, so every run starts from a clean Mac, which is the only real test of installing and setting up Castro from scratch; each run also installs Castro with `install.sh` under a throwaway home, and updates between the build and Castro's newest release ([ADR-0026](adr/0026-each-release-installs-itself.md)).
  It tests each change once, on its pull request, a job for each level that runs castro, on Intel Macs, since GitHub is short of Apple silicon ones ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)).
  Its workflows pin every action by commit, give each job only the permissions it needs, and are linted by actionlint and zizmor, and a daily audit checks the packages Castro ships against known vulnerabilities, failing on any advisory that is not reviewed, with the reason it does not reach Castro, in `build/audit-exceptions.json`.
- An automated job, run daily, moves Castro to each new pi version, after checking that Castro's patched copy of pi's build script still reproduces pi's own bundle ([ADR-0014](adr/0014-one-bundle-built-with-pis-own-build-script.md)), and moves Node, ripgrep and fd to their newest versions ([ADR-0021](adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
  Each upgrade is a pull request of its own, opened by Castro's GitHub App so CI runs on it as on anyone's, that merges itself once CI passes, behind a rule on `main` that requires CI and branches up to date with it, so upgrades merge one at a time, each tested on top of the last, as a merge queue brings the next one up to date after each merge; a new major version of Node waits for you instead.
  One that fails stays open with what broke, as a pi build script that Castro's patch no longer applies to, and the job never changes a branch that someone else pushed to.
  Preparing an upgrade runs code it brings, such as pi's packages, so the job that prepares it can only read, and the job that proposes it runs no package's code and refuses a change beyond what the upgrade moves: a file outside its component's or made anything but a plain file, `package.json` beyond the versions it moves or with versions other than pi's own, or pi's files other than those at pi's tag, and it writes pi's `package-lock.json` again itself; it takes only what its own component's job prepared, and whether an upgrade waits for you is its component's to say, not that job's.
  Dependabot moves Castro's own npm packages, but for pi's, which move with pi's build script, and the GitHub Actions its workflows use, under the same rules, with a major version waiting for you and a week's wait before it proposes a new version.
- Releases are tagged, as the "Releases and updates" section describes; `castro update` and `castro rollback` keep installed versions side by side, each with its own Node, as pi's own installer does.

## Risks

- Using Claude subscription logins outside Claude Code, and switching between several subscriptions at the same provider, may breach the providers' terms.
  Castro only switches when you ask.
- Castro's look relies on parts of pi that its types keep to themselves ([ADR-0028](adr/0028-castro-draws-the-agents-screen-over-an-unforked-pi.md)); a test names each, so a pi that changes one fails its upgrade rather than your screen.

## Build plan

Each phase is built whole and ends with its tests passing.
Built are the `castro` command on a pinned pi with import, releases and the look; continuity, which is tasks, briefings, handoffs, lessons and history; accounts per project, checkpoints, review and ask before editing; and Castro in Casterm but for ACP mode.
The editor, the keymap, running and debugging were built too, and went to Casterm ([ADR-0030](adr/0030-castro-is-the-harness-alone.md)).

### Phase 5: Castro in Casterm

What is left is ACP mode, `castro acp`: the same harness for Zed, JetBrains IDEs and other ACP clients, with tasks as the client's plan, commands as its commands, questions as its forms, and sessions it can list and resume.

### Phase 6: accounts and usage

- Waiting for a limit's reset and resuming then, from the limit prompt.
- Recording usage, the window closest to running out in the foot and Casterm's sidebar, the `castro usage` dashboard and warnings.
- Frozen sessions with `/freeze`, and what keeping them warm costs, in `/freeze`, the foot and the dashboard.

### Phase 7: several agents

- Scouts, helpers in Casterm's panes with result notes, worktrees for helpers that write, and the offer of a worktree when a second writing agent starts.
- Helpers in the orchestrator, each under the agent that started it.
- A worktree for every task, as a choice per project, which keeps the main checkout on the default branch, at the cost of an install per worktree; Castro already makes one when you start a task at a path that does not exist.
