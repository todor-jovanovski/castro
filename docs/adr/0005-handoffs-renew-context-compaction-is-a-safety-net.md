# Handoffs renew the context; compaction is only a safety net

When a session's context grows past the handoff threshold, Castro hands off at the end of the turn: it updates the task state, writes a handoff, and carries on in a continued session in the same pane, which starts from the handoff and the last exchange.
pi's in-place compaction remains only as a safety net for a single run that overflows before its turn ends, and it builds its summary from the task state rather than writing a generic one.
We chose this because model quality drops well before the context window is full, and because a handoff is a file you can read and correct, whereas compaction summaries pile up inside one session.

## Considered Options

- Compaction only, with Castro supplying the summary: works mid-run, but summaries stack up in one ever-growing session.
- Handoffs only: leaves no fallback for a run that overflows before its turn ends.

## Consequences

- Sessions form chains: each continued session records the session it carries on from.
- The handoff threshold is a setting tuned for quality, not capacity, at 300k tokens by default, since heavy work would hand off every few runs at the 100k first planned.
- `/handoff` triggers a handoff on demand.
