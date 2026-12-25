# Scouts are hidden and read-only, helpers are visible agents, and one agent writes per workspace

Subagents come in two kinds.
Scouts are hidden, read-only and short-lived: each answers one question with a short answer, so its searching never enters the asking agent's context.
Helpers are full Castro agents in panes of their own in Casterm, for anything that writes code or runs long, and they report back with a result note.
Only one agent writes in a workspace at a time: a helper that writes while the agent that started it keeps working gets its own worktree, and Castro offers one when a second writing agent starts in a workspace.

## Considered Options

- No subagents: research would flood the main agent's context.
- Hidden subagents only: their work is invisible and cannot be steered, and changes made by hidden agents are hard to review.

## Consequences

- Checkpoints stay meaningful, because each workspace has one writing agent.
- A helper's worktree branch is merged back once its work is accepted.
- Helpers start in the background, and Casterm notifies you when they finish or need attention, so nobody has to watch them.
