# Neovim plugins belong to an installed version, and tools are locked and stored once per version

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Castro keeps its Neovim plugins in one folder per plugin lockfile, `~/.castro/install/nvim-plugins/<lockfile hash>`, which `castro update` fills before the version becomes current.
Tools are stored one per folder, `~/.castro/tools/<name>@<version>+<hash>`, where the hash is of the tool's entry in the lockfile, so a tool locked again at the same version with other files never reuses the earlier install; an editor server runs those its version names.
We chose this because editor servers live for hours, so after an update old and new versions run side by side, and a folder shared between them would have one reinstalling what the other is running, such as Roslyn.

The tools Castro configures are locked to the byte, and Castro installs them itself rather than through mason.
Castro's tool lockfile records each tool's source, version and commands, and for each Mac platform every file it downloads with its hash: GitHub release assets with SHA-256, NuGet packages with SHA-512, and npm tools with a full npm lockfile, installed with `npm ci` so their dependencies cannot drift.
npm tools run on Castro's own Node ([ADR-0016](0016-castro-runs-on-its-own-pinned-node.md)), so basedpyright comes from its npm release rather than from PyPI, and Castro's Python support needs no Python.
We chose this because mason checks no hash on what it downloads, installs npm tools with their dependencies floating, runs them on whatever `node` the `PATH` has, ties PyPI tools to a system Python that an upgrade removes, and its registry's default version can lag behind what Castro needs, as Roslyn's did behind roslyn.nvim's minimum.

mason installs only the language servers you add for file types Castro has not configured, from mason's registry pinned by tag and SHA-256 in Castro's tool lockfile, which Castro downloads and checks itself, since mason checks no registry it downloads against anything.
Each goes into a mason root of its own, `~/.castro/tools/mason/<package>@<version>`, never moved once installed, since mason links its programs by absolute path.
Castro keeps only their names, in `~/.castro/language-servers.json`, and installs the version that its own pinned registry names, so they update with Castro and go back with a rollback.

## Considered Options

- Castro's tools installed by mason, from a pinned registry at pinned versions: less code, but none of the problems above solved.
- One mason root per tool lockfile: every change to the lockfile downloads every tool again, Roslyn included, since mason links its `bin` folder by absolute paths.
- One plugin folder and one mason root shared by every version: running editor servers of two versions break each other, and a rollback downloads again.
- Locking the tools you add as thoroughly as Castro's own: it would mean reimplementing every kind of mason installer, so they keep mason's level of trust, HTTPS without hashes.

## Consequences

- `npm run lock-tools` resolves the versions, downloads every file for every platform and writes the lockfile; the automated upgrade job runs it, and adopts the result only when the tests pass.
- Tree-sitter parsers are compiled into the plugin folder they belong to, from sources checked against SHA-256 hashes in the tool lockfile, which nvim-treesitter itself does not check, with the tree-sitter CLI the tool lockfile pins.
- Files a plugin would download for itself, such as blink.cmp's fuzzy matcher, are pinned in the tool lockfile and placed in the plugin folder by Castro, and the plugin's own download is turned off.
- Roslyn runs on your `dotnet`, since it builds with the project's SDK, and Castro says when that is missing or too old.
- mason's `:Mason` window shows only the tools you added.
- A tool is downloaded once per version, and a rollback needs no download.
- A failed plugin install fails the update, so a version never becomes current without its plugins.
- Pruning removes plugin folders and tools that no kept version and no running editor server uses.
- A tool installs in a staging folder named after the process installing it, and moves into place once complete, so pruning also removes what an install killed midway left behind.
