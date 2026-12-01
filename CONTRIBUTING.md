# Contributing to Castro

Castro is a one-person project that is built in the open, so this guide is short and saves both sides time.

## Issues

- Use one of the issue templates, keep it to one screen and write it in your own words.
- Say what happened, what you expected and how to reproduce it, with `castro --version`.
- Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## Pull requests

- Open an issue first for anything beyond a small fix, so we agree on the change before you build it.
- Read [AGENTS.md](AGENTS.md), [CONTEXT.md](CONTEXT.md) and the parts of [docs/SPEC.md](docs/SPEC.md) your change touches, and use their terms; an agent working on Castro should read them too.
- You must understand your change and be able to explain it; using an agent to write it is fine.
- `npm run check` must pass; the pre-commit hook runs it, and the [README](README.md#developing) lists what the tests need.
- Keep commit messages brief, and the docs true: a change that makes the spec, an ADR or a comment wrong changes them too.
- Contributions are under the [MIT license](LICENSE), as Castro is.
