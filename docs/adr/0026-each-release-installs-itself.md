# Each release installs itself, and castro update only finds and checks it

`castro update` used to install a release with the installer of the version you had, which read the new release's files with code written before them.
0.5.0's installer refused 0.6.0's tool lockfile, whose Go source for Delve it did not know, so 0.5.0 can never update to 0.6.0 or later by itself; earlier, 0.1.0's installer asked for no result where a later configuration needed one, and flags such as `writesKeys` and `currentStep` in a package's `package.json` exist only so older installers know what a newer version can do.
Now `castro update` finds the newest release, downloads it and checks its provenance as before, then has the release install itself: it runs the release's own `bin/castro.js update --self --from <its folder>`, on the release's own pinned Node, as `install.sh` does.
`castro update --from <folder>` has the package there install itself the same way, unless it is the running package, which installs with the code running; that is how a self-install and `install.sh` end.
We chose this because a release's files are then only ever read by the code that came with them, so what an installed version relies on in a newer release shrinks to a few things that are written down here and tested on every build.

## What an installed version relies on in a newer release

These stay as they are, since every installed version from this one on reads them:

- GitHub's `releases/latest` redirect names the newest release, and each release has `castro-<version>.tar.gz` and its provenance, `castro-<version>.tar.gz.sigstore.json`.
- The provenance is signed by `.github/workflows/release.yml` in `todor-jovanovski/castro`, for the release's tag, as the installed version's `castro.releases` names them; moving the repository or renaming the workflow needs a release that accepts both names first ([ADR-0021](0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
- The package extracts to a `castro` folder whose `package.json` has `"name": "castro"`, `castro.build`, the release's version for a release, and `castro.node`, the Node it runs on: its `version` and, for each Mac, `downloads.<darwin-arm64|darwin-x64>` with Node's own `file` name and its `sha256`.
- `node bin/castro.js update --self --from <that folder> [--force]`, on that Node, installs the package and makes it current, saying what it does as it goes, and exits with 0 once it has and with another status when it could not.

## Considered Options

- Keeping the installed version's installer, with every format kept readable by every version installed anywhere: each change to a format then needs a path for older installers kept forever, as `writesKeys` and `currentStep` are, and one missed breaks updating for good, as 0.6.0's tool lockfile did.
- Running the release's `install.sh`: it downloads the package again and checks it only against the SHA-256 written into itself, which the provenance does not cover, and a local build has none.
- Running the release's installer on the installed version's Node: the release may need a newer Node than the one installed.
- Checking the provenance in the release's own code: the release would vouch for itself, so the check has to stay in the version you trust already.

## Consequences

- CI checks on every build that its package keeps what is listed above, that the newest release updates to it, and that it updates to the newest release, which installs itself.
- Versions up to 0.6.0 install a release with their own installer, so a release they cannot read needs `install.sh`: 0.5.0 cannot install 0.6.0 or later, and CI checks that 0.6.0 updates to each build until a change needs otherwise, which is then your call.
- Running `install.sh` again repairs an install, or updates one `castro update` cannot.
- A self-install costs nothing more when the release's Node is installed already; otherwise it is downloaded once into a temporary folder, from which the release's installer installs it.
- A release's installer runs with the environment `castro` was started with, so what Castro sets for its own process does not leak into it.
- Downloading a release, its Node and Neovim, and asking GitHub for the newest release try again on a dropped connection or a server error, three times in all.
