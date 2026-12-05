# Phase 2 plan

Status: being planned; the steps are settled, and their decisions are being settled one by one.

Phase 2 is "continuity" in [SPEC.md](SPEC.md#phase-2-continuity), done when a full day of work runs through automatic handoffs without pointing an agent at anything.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Steps

Each step is implemented whole, released, and used daily before the next, as [AGENTS.md](../AGENTS.md) describes.
Tasks come first, since handoffs and compaction are written from the task state, and a session started on a task's branch already starts where its work stands.

1. Tasks: each project's folder, tasks and the rules that bind a session to one, the task state the agent keeps current, `/task`, the current task in the footer, on the agent's row in herdr and in the orchestrator, and ideas, which a task can take up.
2. Starting and continuing sessions: handoffs at the threshold and on `/handoff`, continued sessions, compaction built from the task state as the safety net, and briefings for new sessions, from the session index.
3. Idle sessions: the handoff just before an idle session's prompt cache expires, and frozen sessions with `/freeze`.
4. Lessons: the agent's proposals, your approval, the index loaded with every session, and each project's private store.
5. Searching session history.

## 1. Tasks

- The agent creates a task on its own as soon as a session's work has a goal and an end, and says so in one line; you rename, finish or delete it with `/task`, and create one yourself with `/task new` or `castro --task <name>`.
  Asking first was the alternative, but a question holds the agent's run until you answer, and with several agents in herdr you are often in another pane by then.
- Each task has a short name you can type, used by `castro --task` and its folder, and a one-line goal.
- Ideas, added at your request: what you might do in a project, such as a brainstorm's, written down as it came to you, kept apart from tasks, and taken up by one, as the spec's "Ideas" section describes.
  Making them tasks that have not started was the alternative, but an idea may become one task, several or none, and as tasks they would crowd every briefing and draw sessions to them by mistake.
  Sessions see only how many are open, which keeps the context small and the prompt cache valid, and the full text of one when it is used.
- An idea is editable at any time, and taking one up drafts its text into the message editor rather than sending it.
  It is open, taken up, then done, kept as a record that is never loaded, and only you mark one done or delete it; the agent may suggest either.
  Exporting ideas, and importing notes kept elsewhere, are left out until there is a need for them.
