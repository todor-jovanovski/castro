# Castro is the workflow, and Casterm is its terminal

Castro was built as herdr, Neovim and WezTerm bound together ([ADR-0001](0001-reuse-tools-build-what-spans-them.md)), so it can do only what those three let it, and it needs all three.
Nothing it shows can be more than a grid of characters, an agent outside herdr has no runs and no panes, and every feature that spans the three is glue that each of their upgrades can break.

The work is now split over two repositories.

- **Castro** is the agent workflow: pi with Castro's extensions, its memory, tasks, handoffs, lessons, history, accounts and usage, the orchestrator, checkpoints and review.
- **[Casterm](https://github.com/todor-jovanovski/casterm)** is a native terminal app: sessions, tabs and panes that outlive the window, an editor with language servers, git, a browser, a board, notes, a canvas, running and debugging, and remote control.
  It runs any agent's command line, and is made to work best with Castro.

Castro reaches Casterm through its socket, whose requests are also Casterm's command line and MCP tools, so what Castro uses is what every other agent can use.
What Castro does only there is in `src/casterm`, and none of it starts elsewhere.

## Considered Options

- Tern as the environment, with an adapter and a plugin, as this decision first said: it has most of what is wanted, but it is another team's product, made for another harness, and what Castro needs of it would wait on them.
- Building Casterm on Tern's libraries, or on a web view: see [Casterm's architecture](https://github.com/todor-jovanovski/casterm/blob/main/docs/architecture.md), which chose GPUI and Ghostty's engine.
- One repository for both: the terminal is written in Rust and useful without Castro, and each would run the other's checks and wait for the other's releases.

## Consequences

- [ADR-0001](0001-reuse-tools-build-what-spans-them.md) holds for Castro, which still reuses tools; Casterm is the place where building replaced reusing.
- In Casterm, its daemon holds the language servers and the editor's unsaved text, so the agent's language tools, the location line, reviews and proposed edits are there.
- Casterm's keys are its own, and Castro writes none.
- herdr, Neovim and WezTerm stayed beside Casterm until it was where the work was done every day; [ADR-0030](0030-castro-is-the-harness-alone.md) then left them behind.
