# Castro is the harness and its workflow, and the environment it runs in plugs in

Castro was built as herdr, Neovim and WezTerm bound together ([ADR-0001](0001-reuse-tools-build-what-spans-them.md)), so it can do only what those three let it, and it needs all three.
An agent outside herdr has no runs, no editor pane and no pane for the orchestrator to go to, and nothing Castro shows can be more than a grid of characters.
Workspace apps made for agents now exist, among them [Tern](https://github.com/stencil-hq/tern), which routes your attention to the agents that wait for you, and editors and chat panes speak the Agent Client Protocol (ACP), so where Castro runs should be your choice.

Castro is now the agent harness and its workflow: pi with Castro's extensions, its memory, tasks, handoffs, lessons, history, accounts and usage, runs, debugger, browser and checkpoints.
It also includes the workspace server, which holds each workspace's language servers and debug sessions.
Where Castro runs is its environment: a terminal, a multiplexer such as herdr, a workspace app such as Tern, or an ACP client such as Zed.
An environment plugs in four ways:

- Through the terminal's own output, which any environment may understand and none needs to: the agent's state with OSC 7501, the Program Status Protocol, how to resume it with OSC 7577, the Program Resume Protocol, links with OSC 8, and notifications with OSC 9 and 777.
- Through an environment adapter, for what an environment does on request: placing runs, helpers and editors in panes and tabs, going to a session's pane, popups, keys and worktrees.
  herdr, Tern and any other terminal each have one.
- Through an editor adapter, for what Castro shares with your editor: the location line, opening files, edits to files you have open, review and the debugger's marks.
  Neovim and Tern's editor each have one, and so does having no editor.
- Through ACP: `castro acp` runs the same harness for an ACP client, which draws the conversation itself.

Nothing of an environment Castro does not run in starts, is checked or is written.
In Tern, no herdr, WezTerm or Neovim process runs, nothing of theirs is configured, and Neovim is not installed unless you choose it as your editor.

The language and debug engines move out of the Neovim editor server into the workspace server.
The workspace server is a Castro process for one workspace, which the first thing that needs it starts and which stops once unused, as editor servers do ([ADR-0002](0002-neovim-editor-server-per-workspace.md), [ADR-0011](0011-no-background-service.md)).
It is the only client of the workspace's language servers and debug adapters, and editors join it through an LSP endpoint and a DAP endpoint.
So the agent and your editor share one language server per language and one debug session: Neovim through its LSP client and nvim-dap, and Tern's editor, for the languages it knows, through the language server command its settings take.
The editor server keeps only what Neovim itself holds: your open files, their unsaved changes and the editors attached to it.

## Considered Options

- Keeping herdr, Neovim and WezTerm as Castro's one environment: every gap above stays, and Castro can reach only as far as they do.
- Castro's own terminal: workspace apps such as Tern and Herdr App already do what it would, so Castro would maintain a whole terminal and window to gain what an adapter gives.
- Herdr App as the one environment: its panels are programmable, but it has no web view and is at version 0.1, and Castro would again depend on one environment.
- The engines staying in a headless Neovim, started only once the agent asks for a definition or the debugger: the least to change, but Neovim would run hidden wherever Castro does, in Tern and ACP clients too, and an editor other than Neovim would still start language servers of its own.
- ACP as Castro's only interface: ACP clients draw conversations well, but Castro's own views, such as the orchestrator, review and lessons, have no place in them, so the terminal interface stays and ACP mode offers what ACP can carry.

## Consequences

- [ADR-0001](0001-reuse-tools-build-what-spans-them.md) holds for what Castro reuses, but herdr no longer provides Castro's workspaces, tabs and panes: it is one environment of several.
- [ADR-0002](0002-neovim-editor-server-per-workspace.md)'s editor server no longer holds language servers and debug sessions; the workspace server does, and Neovim is one editor of several, installed only once you choose it.
- [ADR-0006](0006-edits-through-editor-server-and-turn-checkpoints.md)'s edits through the editor server hold while Neovim is your editor.
  An ACP client that reads and writes files for its agent takes the agent's edits, as Zed does into its open files, and with Tern's editor they go to disk, where Tern never saves over a change it did not see.
- [ADR-0020](0020-agents-keep-a-connection-to-their-editor-server.md)'s connection goes to the workspace server for the language and debug tools, and to the editor server, while Neovim is your editor, for edits and the location line.
- Keys are written for the environment Castro runs in: WezTerm's and herdr's in herdr, and in Tern through Castro's Tern plugin, never Tern's own configuration.
- The engines written in Lua in Castro's Neovim configuration (`nvim/lua/castro/debug*.lua`, `request.lua`, `csharp.lua` and the language servers' setup) become TypeScript in the workspace server, and the Neovim configuration keeps what belongs to an editor.
- An LSP endpoint that several clients share has to keep one view of each open document and answer the language server's requests to clients itself; this is the hardest part of the change, and it is proven on Roslyn with a work C# solution before anything is built on it.
- New dependencies:
  - the ACP SDK, `@agentclientprotocol/sdk` (Apache-2.0);
  - the LSP and DAP protocol packages, `vscode-jsonrpc`, `vscode-languageserver-protocol` and `@vscode/debugprotocol` (MIT);
  - Tern, in CI, for the Tern adapter's tests.
- Castro's Tern plugin is written in Luau, Tern's plugin language, beside the TypeScript and the Neovim configuration's Lua.
