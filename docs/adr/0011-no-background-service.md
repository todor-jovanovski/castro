# Castro has no background service; everything starts when needed

Partly superseded by [ADR-0030](0030-castro-is-the-harness-alone.md): there are no editor servers any more, and nothing of Castro's outlives its commands.

The first Castro command that needs a workspace's editor server starts it, detached from any pane, and records where to reach it; later commands find it there, and a command that finds it dead starts a new one.
The herdr plugin stops an editor server once no open herdr workspace uses it and no editor is attached, and an editor server with no editor attached and no agent activity for a few hours stops itself.
Shared state lives in files and an SQLite database that every Castro process reads and writes directly.

## Considered Options

- A per-machine Castro service started at login, supervising editor servers and owning all writes: strong supervision, but one more process to install, upgrade and keep alive, and everything degrades while it is down.
- herdr supervising editor servers in hidden panes: a headless Neovim in a pane shows nothing, and herdr does not restart pane processes after its own restart, so Castro would need the on-demand logic anyway.

## Consequences

- Every Castro process must handle a missing or dead editor server by starting one.
- Writes to shared state must be safe with several Castro processes running at once.
