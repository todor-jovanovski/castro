# Castro runs its own pinned Neovim

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Each Castro release names the exact Neovim version it was tested on, with the SHA-256 of Neovim's official macOS downloads, and installing Castro downloads that Neovim, checks it against those hashes and keeps it beside the installed versions.
Editor servers and attached editors run that Neovim by its full path, never the `nvim` on the `PATH`.
We chose this for the reasons of [ADR-0016](0016-castro-runs-on-its-own-pinned-node.md): Castro's configuration depends on the exact Neovim through `vim.pack`, which Neovim still calls experimental, and through compiled Tree-sitter parsers, while Homebrew upgrades its `nvim` whenever it likes and a command started by herdr can find a different one than your shell does.

## Considered Options

- Whatever `nvim` comes first on the `PATH`, checked against a minimum version: no download, but Castro's configuration would run on Neovim versions it was never tested on, and an upgrade elsewhere could break plugins or parsers without warning.
- Castro's own Neovim with a setting to use another: an untested path nobody needs yet, easy to add later.

## Consequences

- Castro's Neovim is never put on the `PATH` of the commands the agent runs, so a `nvim` you run yourself stays your own.
- Every installed version keeps the Neovim it was released with, so a rollback runs on its own Neovim, and versions that share a Neovim share its install.
- Neovim's releases reach Castro only through Castro's releases: the automated upgrade job moves Neovim to its new patch releases as it moves Node, adopting one only when the tests pass, while a new minor version, where Neovim's Lua API and Tree-sitter change, waits for you ([ADR-0021](0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
