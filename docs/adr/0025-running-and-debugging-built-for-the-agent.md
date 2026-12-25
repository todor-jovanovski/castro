# Running and debugging are built for the agent, and the editor shows its work

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Castro's user does nearly all development through the agent, so running and debugging are built for the agent first: it runs, drives and debugs the project's apps when asked, or on its own to check a change, with tools shaped for a model's turns rather than a person's clicks.
Pausing an app at every step costs a model turn per step while the app stands still and its requests time out, so the agent's main means is the probe, which records values where it is hit and lets the app go on, alongside logs, tests and a pause where one is needed.
Debug sessions still live in the editor server, where they outlive the agent's restarts and you see what the agent set and where it stopped.

## Considered Options

- A debugger made for you in the editor, as Rider's, with agent tools mirroring it: the agent would inherit a person's way of pausing and stepping, each step a turn.
- An agent-only debugger from an existing MCP server, such as mcp-debugger or aspnetcore-debugger-mcp: each keeps its sessions in the agent's process, so they end with the agent and you cannot see them; Castro borrows their tool designs instead.

## Consequences

- Nothing needs setting up before the agent acts, and the run file has no list of what the agent may do with each run, since its shell could do it anyway.
- The run file becomes the agent's notes on how to run the project's apps, which it writes and you may edit.
- The agent's tools are three, `runs`, `debug` and `ui`, each taking actions, with compact answers, and the phone part of `ui` is offered only in projects that have a phone app.
