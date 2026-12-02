# Working on Castro

Read [CONTEXT.md](CONTEXT.md) first and use its terms, then [docs/SPEC.md](docs/SPEC.md), the decisions in [docs/adr](docs/adr/) and the current phase's plan.

## Quality bar

- Castro is the environment for all of its user's work, so a seamless experience and broad support come first.
- Never cut a corner to reach the fastest or easiest solution.
  When a shortcut and a thorough solution both work, build the thorough one, and say what the shortcut would have cost.
- Prefer supporting more of what developers use (languages, project types, tools, existing setups) over supporting a narrow case well enough.

## Constraints

- Never push, merge, release or change the GitHub repository's settings; those are the user's calls.
- Tests and experiments with herdr use throwaway named sessions, never the user's main session, and undo any plugin they register, since registration reaches every session.
