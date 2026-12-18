# Working on Castro

Read [CONTEXT.md](CONTEXT.md) first and use its terms, then [docs/SPEC.md](docs/SPEC.md), the decisions in [docs/adr](docs/adr/) and the current phase's plan.
[docs/development.md](docs/development.md) has what building, testing and CI teach that the code does not say.

## How we work

Shipping the whole idea fast comes first, so that Castro is used for real work as early as possible.

- A new idea gets one grilling session at its start, which settles its rough shape and its steps; from then on the agent implements.
- Each step is planned together, then implemented whole, in one go, without stopping for small decisions: pick a sensible default and name it when the step is done.
- The full suite (`npm run check`) and the other checks run at the end of each step, or when the user asks; suggesting a run earlier is fine.
  The pre-commit hook only lints and type-checks.
- Ask only about what is big: architecture, scope, public interfaces, new dependencies, deletions and data migrations.
- Breadth before polish: the whole idea working end to end before any part of it is refined.

## Quality bar

- Castro is the environment for all of its user's work, so a seamless experience and broad support come first.
- Never leave a known bug or a broken path behind, and never cut a corner that has to be undone later.
  When a shortcut and a thorough solution both work, build the thorough one; thorough means correct and robust, not perfected in every detail.
- Prefer supporting more of what developers use (languages, project types, tools, existing setups) over supporting a narrow case well enough.

## Constraints

- Each step goes to GitHub on a branch of its own, pushed once the full suite passes locally, with a pull request that merges itself once CI passes, so `main` only holds what passed CI; never push to `main` itself.
  Pull requests merge with a merge commit, which keeps the branch's commits (`gh pr merge --auto --merge`); the repository allows no squash or rebase merges.
- Never release, merge by hand or change the GitHub repository's settings; those are the user's calls.
- Tests and experiments with herdr use throwaway named sessions, never the user's main session, and undo any plugin they register, since registration reaches every session.
- Android tests and experiments use a throwaway emulator, made and deleted for them, never the user's own.
