# Phase 5 plan

Status: steps 1 to 3 are built.

Phase 5 is "Castro in Casterm" in [SPEC.md](SPEC.md#phase-5-castro-in-casterm), as [ADR-0027](adr/0027-castro-is-the-workflow-and-casterm-its-terminal.md) decides.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## What the phase holds to

- Castro is one product wherever it runs: an environment changes where things show, never what the agent can do.
- Nothing of an environment Castro does not run in starts, is checked or is written.
- What Castro needs of Casterm is a request of Casterm's, which any agent can make, before it is anything special.
- herdr and Neovim keep working as they do now after every step.

## Steps

1. **Casterm's adapter** (`src/casterm`): the agent's state, what it asks and how to resume it in Casterm's sidebar; runs in the session's Runs tab; going to a session from the orchestrator; starting an agent on a task in a session of its checkout; files, reviews and proposed edits opened beside the agent.
2. **Language tools in Casterm** (`src/casterm/languages.ts`): the agent's definition, usages and diagnostics ask Casterm's daemon, whose language servers its editor shares, and say what a server does while it loads.
   Casterm loads the C# solution that holds the file asked about, so nobody is asked which.
   Edits go to disk, where Casterm's editor follows them or keeps unsaved text and says so, and no editor server starts for any of this.
3. **The editor in Casterm** (`src/casterm/editor.ts`): the location line from the editor of the agent's session, over a connection that carries nothing else; reviews and proposed edits in panes of Casterm's beside the agent.
   Casterm keeps what you revert until your next message takes it, and a proposed edit is one request that lasts until you answer it, so the pane and the dialog end together.
4. **The debugger in Casterm**: probes, exceptions and attaching on the debug session that Casterm's editor shows.
   Nothing in Casterm needs Neovim then, so Castro installs it only once something outside Casterm does.
5. **ACP mode**, `castro acp`: the same harness for Zed, JetBrains IDEs and other ACP clients, with tasks as the client's plan, commands as its commands, questions as its forms, and sessions it can list and resume.

Done when you work a full day in Casterm on a work C# solution and a web project, with five or more open sessions, and no herdr, WezTerm or Neovim process runs.

## Open

- Whether the agent's `ui` tool drives Casterm's browser pane, which the user sees but which speaks no DevTools protocol, or keeps a Chrome of its own, which probes in front-end code need. Settled at step 4.
- When herdr, Neovim and WezTerm go. Yours to decide, once Casterm is where you work.
