# Each Node major version has pi package folders of its own

pi installs packages into folders it names `npm` and `git`, yours in Castro's folder, `~/.castro/agent`, and a project's in its `.castro` folder, running their install scripts on Castro's npm, so their compiled parts are built for the Node that installs them ([ADR-0016](0016-castro-runs-on-its-own-pinned-node.md)).
Castro gives each Node major version that installed versions run on folders of its own: Node 24's keep pi's names, which every version of Castro used before, and another's add its major version, as `npm-node26` and `git-node26` do, and so do the folders of packages loaded for one session with `-e`.
`castro update` and `castro rollback` install your packages into the folders of the version that becomes current, and pi fills a project's as it installs every configured package that is missing when an agent starts.
The folders of a major version no installed version runs any more are removed: yours as the version that becomes current is switched to, and a project's as an agent of an installed version starts in it, since project folders cannot be listed.
We chose this because the versions on either side of a move to a new Node major run side by side: agents and frozen sessions keep running on the old Node after an update, reloading their packages and installing new ones, and a rollback returns to the old Node.

## Considered Options

- Rebuilding the compiled parts in place, with `npm rebuild` on the Node of the version that becomes current: it breaks the packages of agents still running on the other Node, and rebuilds on every update and rollback across the move.
- Folders per installed version: every update would install every package again, within a major version too.
- Folders named for Node's module ABI, `process.versions.modules`, rather than its major version: the same split, since each major version has an ABI of its own, under a name nobody recognises.
- Folders of its own for Node 24 too: versions on Node 24 from before would use pi's names while newer ones used others, so one Node would install every package twice.

## Consequences

- Castro moves pi's package folders by wrapping the methods of pi's package manager that name them, which pi's types keep private; the tests fail when a pi upgrade changes them, and the folders of a pi setup that `castro import` reads stay pi's.
- A package that is not pinned to a version can be at different versions in two major versions' folders, since `castro update --extensions` updates the folders of the Node it runs on.
- Castro follows pi's resolving of packages too, to say why packages install again and, offline, which ones pi left out, since pi skips them without a word.
- The first agent in a project after a move to a new major version waits for the project's packages to install, and offline starts without them.
- A new Node major version can still break pi packages in ways the tests do not cover, so its upgrade waits for you ([ADR-0021](0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
