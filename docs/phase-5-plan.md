# Phase 5 plan

Status: planned; no step is built yet.

Phase 5 is "Castro in any environment" in [SPEC.md](SPEC.md#phase-5-castro-in-any-environment), as [ADR-0027](adr/0027-castro-is-the-harness-and-environments-plug-in.md) decides.
Castro becomes the harness and its workflow, and the environment it runs in plugs in: Tern, herdr, any other terminal, or an ACP client such as Zed or Tern's chat.
Your editor is Neovim or, in Tern, Tern's own.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## What the phase holds to

- Castro is one product wherever it runs: the same harness, memory, tasks and tools in every environment.
  An environment changes where things show, never what the agent can do.
- Nothing of an environment Castro does not run in starts, is checked or is written.
  What Castro needs starts only once it is used: language servers, debug adapters and the workspace server once the agent asks for them, the browser once the agent drives it, and Neovim only as your editor.
- Castro says what it can through protocols other tools already speak, OSC 7501, OSC 7577, OSC 8, LSP, DAP and ACP, before it builds an adapter of its own, so an environment Castro has no adapter for still gets as much as it understands.
- herdr and Neovim keep working as they do now after every step, so the setup you use every day never breaks.
- Each step changes the spec's sections, the README and the terms it touches, as it lands.

## Steps

Each step is implemented whole and merged before the next, as [AGENTS.md](../AGENTS.md) describes.
The boundary comes first, since every adapter is built on it; Tern comes next, since it answers the navigation between many open sessions that herdr's sidebar leaves hard.
The editor choice follows, then ACP mode; the engines move last, since they are the largest change, and only then is Neovim truly optional.

1. The environment boundary: the environment adapter, herdr's and any terminal's adapters, OSC 7501 and OSC 7577, and nothing of another environment touched.
2. Tern: Tern's adapter, Castro's Tern plugin, and Castro in Tern's agent blocks.
3. The editor choice: Neovim or Tern's editor, or none, with the location line, opening files, edits and review for each.
4. ACP mode: `castro acp` for Tern's chat, Zed, JetBrains IDEs and any other ACP client.
5. The language engine: the workspace server, its language servers, the agent's editor tools on it, and its LSP endpoint, which Neovim and Tern's editor join.
6. The debug engine, and Neovim by choice: the debugger in the workspace server, its DAP endpoint, which nvim-dap joins, and Neovim installed only once you choose it.

Done when you work a full day in Tern, with Tern's editor, on a work C# solution and a web project:

- the agent's definition, usages, diagnostics and debugger work, and Tern's editor shares the agent's language servers for the languages it knows;
- runs show in Tern's runs tab, and five or more open sessions are found and answered through Tern's waiting cards;
- no herdr, WezTerm or Neovim process runs, and none of their files changes.

The same work still runs in herdr with Neovim, and `castro acp` holds a session in Tern's chat and in Zed, with edits, a task's plan and Castro's commands.

## 1. The environment boundary

- The agent knows its environment once, as it starts, from what each puts in its panes' environment: herdr's pane and socket variables, and Tern's `TERM_PROGRAM=tern` with `TERN_PANE`.
  Anything else is a terminal, and `castro acp` is ACP mode.
- The environment adapter is an interface taken from what `src/herdr` does today and from what Castro does outside herdr:
  - where this process runs;
  - reporting the agent's state, its title and how to resume it, and releasing its pane as it quits for good;
  - opening a pane for a command in a named tab, such as the runs tab, or beside a pane;
  - finding, focusing and closing panes;
  - a popup over the current pane;
  - opening a folder or a new worktree as a workspace;
  - the hooks an environment calls, as herdr's when a workspace closes;
  - keys.
- herdr's adapter is today's code behind the interface.
  The terminal adapter does what Castro does outside herdr today, and runs, which need a pane today, run detached there with their logs, as background commands do, so the `runs` tool works in any terminal.
- Every agent reports its state with OSC 7501, revision 0.4 of the Program Status Protocol, in every terminal:
  - `working`, with what it runs;
  - `blocked`, with the question's title and its kind, `question` or `permission`;
  - `done` as a run ends, and `error` as one fails;
  - `idle` otherwise.
  herdr keeps getting its reports through its API, as now, since herdr's terminal app does not read OSC 7501.
- Every agent tells the terminal how to resume it with OSC 7577, the Program Resume Protocol, signed with the `OSC7577_TOKEN` the terminal gives, where it gives one.
  A terminal that restarts then brings the session back, as herdr does now.
- The checks of herdr's plugin and configuration, herdr's reports, the herdr plugin's links and the keys question about WezTerm and herdr run only in herdr.
- Tests start agents in a terminal and in Tern's environment, with fakes of each, and check that no herdr, WezTerm or Neovim program runs and that none of their files is read or written.

## 2. Tern

- Tern's adapter drives Tern's command line from the agent's block, which `TERN_PANE` names.
  A Tern session plays the part of a herdr workspace: a window holds Tern sessions, a Tern session holds tabs, and a tab holds blocks.
  - runs open in a tab named "runs" in the agent's Tern session, made with the first run, as in herdr;
  - helpers and editors open beside the agent with `tern split`;
  - the orchestrator goes to a session's block with `tern focus`;
  - a task started at a new path opens its worktree as a Tern session of its own, as herdr opens it as a herdr workspace;
  - a block's output is read with `tern capture` where herdr's is read now.
- Castro's Tern plugin, in Luau, is linked from the installed version with `tern plugin link`, as herdr's plugin is registered from it, and moves with `castro update` and `castro rollback`.
  It holds:
  - commands and key binds for Castro's global shortcuts: the orchestrator, in a floating block running `castro sessions`, restarting a run, the runs tab, and switching between the editor and the agent;
  - routing for `castro:` links to the editor;
  - from step 3, the location line.
- Castro asks before setting itself as the command Tern's agent blocks run (Settings › Agents › Default), as it asks before writing WezTerm's and herdr's configuration.
  New agent block then starts Castro, and Send selection to agent reaches it.
  Tern's waiting cards, Peek next waiting and Bring to the middle work from OSC 7501 alone, in any block.
- `castro keys` in Tern checks Castro's agent shortcuts against Tern's keys and binds Castro's global shortcuts through the plugin; Tern's own configuration is never edited.
- Proven at the step's start: that a headless Tern, `tern serve`, runs blocks for the command line, so the adapter's end-to-end tests run in CI with a throwaway configuration folder, as herdr's tests use throwaway sessions.

## 3. The editor choice

- `editor` in `~/.castro/config.toml` chooses your editor: `neovim`, `tern`, which only Tern offers, or `none`.
  It is Tern's editor in Tern and Neovim elsewhere until you choose.
  Neovim in a Tern block stays a choice in Tern, as for C#, which Tern's editor has no language server for yet.
- With Neovim, nothing changes.
- With Tern's editor:
  - the location line comes from the focused file block: Castro's Tern plugin reads its path, caret, selection and whether it holds unsaved text, and hands them to the agents in that Tern session through a file they watch;
  - file links and the agent's links to code open in Tern's file blocks, with `tern open`, beside the agent;
  - Send selection to agent puts the selection in Castro's prompt, with its path and lines, as it does omp's;
  - the agent's edits go to disk, and a file block holding unsaved text shows Tern's conflict bar rather than losing either, since Tern never saves over a change on disk;
  - review opens in a view of Castro's own, in the agent, with the last turn, the session, the task and earlier turns, a diff per file, and reverting a hunk, a file or a whole turn to its checkpoint;
  - proposed edits are answered in the agent's dialog.
- With none, there is no location line, links open as the terminal opens them, and review uses Castro's own view.
- Proven at the step's start: that the plugin's window half hears the focused file block's caret and selection change without polling.

## 4. ACP mode

- `castro acp` runs the harness, with Castro's extension, for an ACP client over stdio: pi's SDK runs the session, as it does for pi's RPC mode, and the ACP SDK speaks the protocol.
- What Castro maps onto ACP:
  - the conversation: the model's text and thinking, and tool calls with their diffs and locations;
  - ask before editing, as the client's permission requests, and Castro's questions, as its forms (`elicitation/create`) where the client offers them;
  - the session's task, as its plan, and its title with the plan's progress, as the session's title;
  - Castro's commands, as the session's commands, answered with a form or a message where a command has a view of its own;
  - the model, the thinking level and the account, as the session's options;
  - usage, as the session's usage updates, with the limit windows of the account;
  - sessions, through `session/list`, `session/load` and `session/resume`, a handoff carrying on in the same ACP session as a continued session;
  - files, through the client's `fs/read_text_file` and `fs/write_text_file` where it offers them, so an editor's unsaved changes are read and edits land in its open files, and otherwise on disk;
  - the MCP servers the client passes, added to the session's.
- Runs and helpers open in the environment the client runs in: in Tern's chat, Tern's; elsewhere, the terminal adapter's.
- Castro asks before adding itself to Tern's custom agents (Settings › Agents › Custom agents), and the README says how to add it to Zed's `agent_servers` and to JetBrains IDEs.
- Castro's views that ACP cannot carry stay in its terminal interface, and their commands say so in ACP mode; which of them get a form in ACP mode is settled at the step's start.

## 5. The language engine

- The workspace server, `castro __workspace-server`, runs one per workspace.
  It is started under a lock by the first thing that needs it, stops after three hours unused, and keeps a record beside its socket, as editor servers do.
  Agents connect to it as they connect to their editor server now ([ADR-0020](adr/0020-agents-keep-a-connection-to-their-editor-server.md)).
- It starts the workspace's language servers as Castro's Neovim configuration does now, from the tools Castro installs, with their settings and Roslyn's solution and its notifications, one per language for the workspace.
- The agent's definition, usages and diagnostics tools ask it and answer as they do now; asking which C# solution to open moves with them.
- `castro lsp <language>` is the LSP endpoint: a language server for editors, which relays to the workspace server and shares its language server with them.
  - Neovim's configuration starts its LSP clients with it.
  - Castro offers it to Tern's editor as each language's server command (Settings › Files & Editor › Language Servers), for the languages Tern's editor knows.
    Tern's editor knows no C# yet, so C# files there have no language server of their own, while the agent's tools still work on them; an issue asking Tern for C# is drafted for you to file.
- The workspace server is its language servers' only client:
  - one copy of each open document, with every client's changes applied in order and versions of its own;
  - answers to the client that asked, and notifications such as diagnostics to every client;
  - the language server's requests to clients, such as configuration, progress, registrations and edits to apply, answered by the workspace server or passed to the client they concern.
- Proven at the step's start: Roslyn shared by the agent and two editors on a work C# solution, then rust-analyzer and the TypeScript server, editing the same files at once.
- `nvim/lua/castro/request.lua`, `csharp.lua`, `added_servers.lua` and the language servers' parts of `languages.lua` go, with mason in Neovim's configuration.

## 6. The debug engine, and Neovim by choice

- Castro's layer between nvim-dap and the debug adapters, `nvim/lua/castro/debug.lua` with `debug_targets.lua`, `debug_marks.lua` and `debug_values.lua`, moves into the workspace server.
  That covers probes, pauses, exceptions, attaching to runs and processes, commands under the debugger, phone apps, and each adapter's setup.
- The agent's `debug` tool asks the workspace server, and what the debugger records for the agent reaches it over its connection, as now.
- The workspace server's DAP endpoint is a debug adapter for editors.
  nvim-dap joins a debug session through it as a server adapter.
  The workspace server merges your breakpoints and the agent's probes per source, as `debug.lua` merges them now, and Neovim shows the agent's probes and pauses from its events, as now.
- Neovim is installed only once you choose it: an installed version installs its Neovim and plugins when `editor` is `neovim`, or when `castro editor` first runs.
  `castro update`, `castro rollback` and pruning install and keep them only for the versions that need them, and CI keeps testing Castro with and without Neovim.
- The editor server keeps only what Neovim itself holds: your open files, their unsaved changes, set-aside changes and the editors attached to it.

## Not in this phase

- Drawing Castro's interface natively in Tern through the Tern Surface Protocol, as omp's is; the terminal interface and ACP mode come first.
- Adapters for Herdr App and herdr-core, and for tmux; each is an adapter on the boundary of step 1 when it is wanted.
- Editors other than Neovim and Tern's; any editor that takes a language server command can already join `castro lsp` from step 5.
