# Castro reuses existing tools and builds only what spans them

Partly superseded by [ADR-0027](0027-castro-is-the-workflow-and-casterm-its-terminal.md) and [ADR-0030](0030-castro-is-the-harness-alone.md): Castro still reuses what it can, pi above all, but the editor, the panes and the keys are Casterm's.

Castro is not its own IDE.
herdr manages workspaces and panes, an existing editor edits text, an existing agent harness runs the agent loop, and standard language servers and debug adapters do the language work.
Castro builds what spans those tools: the bridge between the agent and the editor, memory and handoffs, context management, providers and usage, run and debug setup, and one keymap across everything.

## Considered Options

- A single-process IDE with its own editor, panels, debugger UI and agent chat.
  Rejected because it rebuilds mature parts as worse copies that Castro would maintain forever, and it replaces herdr instead of building on it.
- Extending an existing terminal IDE (Fresh, termesh) as the main surface.
  Rejected because it puts the core experience on another project's roadmap, and Fresh's own workspace and agent orchestration duplicates herdr.

## Consequences

- The reused tools don't fit together on their own: separate keymaps, focus moving between panes, mismatched themes, and duplicate language servers.
  Closing those gaps is Castro's main job, not an afterthought.
- A crash in one tool leaves the others running, and herdr restores agents after a restart.
