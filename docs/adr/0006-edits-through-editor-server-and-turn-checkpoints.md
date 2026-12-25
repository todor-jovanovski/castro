# Agent edits to open files go through the editor server, and every turn is checkpointed

Partly superseded by [ADR-0030](0030-castro-is-the-harness-alone.md): the agent's edits go to disk, where Casterm's editor follows them or keeps your unsaved text and says so; the checkpoints hold.

When a file is open in the editor server, Castro's edit tools change the open copy and save it, so the user's unsaved changes are never overwritten and an agent edit can be undone in the editor like any other.
Files that are not open are written straight to disk, so the agent is never limited to, or slowed by, what the user has open.
At the start and end of every turn, Castro snapshots the workspace into git objects kept apart from the user's branches and stash, so any turn, session or task can be reviewed and reverted.

## Considered Options

- pi's own edit tools writing straight to disk, reviewed later with git: an edit can overwrite unsaved changes in the editor, and later review mixes many turns with the user's own edits.
- Every edit as a proposal waiting for approval: it blocks long autonomous runs, so it is only an opt-in "ask before editing" mode.

## Consequences

- Castro replaces pi's built-in edit, write and read tools with pi's own, the file operations they use replaced, so models keep the tools they know, and read sees the editor's unsaved changes an edit is matched against.
- Changes made by commands, such as formatters and code generators, are covered by the same checkpoints.
