# Working on Castro

Read [CONTEXT.md](CONTEXT.md) first and use its terms, then [docs/SPEC.md](docs/SPEC.md), whose build plan says what comes next, and the decisions in [docs/adr](docs/adr/).
[docs/development.md](docs/development.md) has what building, testing and CI teach that the code does not say.

## How we work

Shipping comes first: a whole feature, working end to end and in use, before any part of it is refined.

- No grilling. Take the idea, research what is consequential in the source and with measurements, choose, say what was chosen and why, and build it whole.
- Ask only about what is the user's to decide: money, licenses, publishing, and deleting or migrating what they rely on.
- Test what is easy to get wrong and hard to see, such as parsing, protocols, merging and state machines; do not test what trying it shows, and do not add tests to have them.
- Run the tests of what changed. The pre-commit hook lints and type-checks, and the full suite is CI's to run.
- Do not wait for CI: open the pull request, let it merge itself, and go on. Look at a failure when it comes.
- Keep CI short. A slow or flaky test is a defect; fix it, make it faster, or drop it when what it proves is not worth its time.

## Quality bar

- All of its user's work goes through Castro, so a seamless experience and broad support come first.
- Never leave a known bug or a broken path behind, and never cut a corner that has to be undone later.
  When a shortcut and a thorough solution both work, build the thorough one; thorough means correct and robust, not perfected in every detail.
- Prefer supporting more of what developers use (providers, project types, terminals, existing setups) over supporting a narrow case well enough.

## Constraints

- Each step goes to GitHub on a branch of its own, with a pull request that merges itself once CI passes, so `main` only holds what passed CI; never push to `main` itself.
  Pull requests merge with a merge commit, which keeps the branch's commits (`gh pr merge --auto --merge`); the repository allows no squash or rebase merges.
- Never release, merge by hand or change the GitHub repository's settings; those are the user's calls.
- Castro is the harness and its workflow alone ([ADR-0030](docs/adr/0030-castro-is-the-harness-alone.md)): what shows or edits code, or runs and debugs apps, is Casterm's, in [its own repository](https://github.com/todor-jovanovski/casterm).
- Tests and experiments never touch the user's `~/.castro` or their open Casterm: they run under a throwaway home, against a stand-in for Casterm's socket.
