# Castro runs on its own pinned Node

Each Castro release names the exact Node version it was tested on, with the SHA-256 of that Node's macOS downloads, and installing Castro downloads that Node, checks it against those hashes and keeps it beside the installed versions.
The `castro` launcher runs that Node by its full path, so what runs is exactly what the tests ran, whatever nvm, Homebrew or the terminal's environment put first on the `PATH`.
We chose this because a typical Mac has several Nodes that change underneath, and a command another program starts can find a different one than your shell does: nvm's Node, say, is on the `PATH` only in interactive shells, and behind it can be Homebrew's of another major version or an installer's that is too old for pi.

## Considered Options

- Whatever `node` comes first on the `PATH`, checked against a minimum version: no download, but Castro would run on Node versions it was never tested on, and pi packages with compiled parts would break whenever that Node's major version changed.
- pi's installer behaviour, using the `PATH`'s Node when it is new enough and installing one only when it is not: the same as the first option on any machine that already has Node.

## Consequences

- Castro's Node is never put on the `PATH` of commands the agent runs, so projects keep the Node they choose.
- pi's package installs run on Castro's own npm, so packages with compiled parts are built for the Node that loads them, and each Node major version keeps them in folders of its own, since versions on two major versions run side by side ([ADR-0022](0022-package-folders-per-node-major-version.md)).
- Every installed version keeps the Node it was released with, so a rollback runs on its own Node, and versions that share a Node share its install.
- Node's security releases reach Castro only through Castro's releases: the automated upgrade job moves Node within its major version as it moves pi, adopting a new version only when the tests pass, while a new major version waits for you, since it can break pi packages in ways the tests do not cover ([ADR-0021](0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
- The ripgrep and the fd that pi searches with are pinned, downloaded, checked and kept the same way, since pi would otherwise download their newest releases unchecked.
