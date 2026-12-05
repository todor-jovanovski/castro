# Phase 2 plan

Status: being planned; the steps are settled, and their decisions are being settled one by one.

Phase 2 is "continuity" in [SPEC.md](SPEC.md#phase-2-continuity), done when a full day of work runs through automatic handoffs without pointing an agent at anything.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Steps

Each step is implemented whole, released, and used daily before the next, as [AGENTS.md](../AGENTS.md) describes.
Tasks come first, since handoffs and compaction are written from the task state, and a session started on a task's branch already starts where its work stands.

1. Tasks: each project's folder, tasks and the rules that bind a session to one, the task state the agent keeps current, `/task`, and the current task in the footer, on the agent's row in herdr and in the orchestrator.
2. Starting and continuing sessions: handoffs at the threshold and on `/handoff`, continued sessions, compaction built from the task state as the safety net, and briefings for new sessions, from the session index.
3. Idle sessions: the handoff just before an idle session's prompt cache expires, and frozen sessions with `/freeze`.
4. Lessons: the agent's proposals, your approval, the index loaded with every session, and each project's private store.
5. Searching session history.
