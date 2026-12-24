# Building Castro

`npm run build` builds Castro's package into `dist/castro`, as [ADR-0014](../docs/adr/0014-one-bundle-built-with-pis-own-build-script.md) describes:

- `package.json`: Castro's version, and under `castro` the id of this build, the Node it runs on and the Neovim it runs, which installing reads ([ADR-0016](../docs/adr/0016-castro-runs-on-its-own-pinned-node.md), [ADR-0017](../docs/adr/0017-castro-runs-its-own-pinned-neovim.md)), and where its releases come from, which `castro update` reads ([ADR-0021](../docs/adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
- `bin/castro.js`: the `castro` launcher.
- `bin/npm`: npm on the Node an installed version runs on, which pi's package installs use.
- `pi/`: pi's npm package with its unbundled modules left out, a `piConfig` that names it `castro`, and `dist/bundle`, which holds pi and Castro built by pi's own build script.
- `node_modules/`: the packages the bundle loads at runtime, copied from pi's installed packages.
- `nvim/`: Castro's Neovim configuration.
- `herdr-plugin/`: Castro's herdr plugin, its manifest naming the build's id as its version, which every installed version holds and the current one has linked in herdr.
- `LICENSE`, and `THIRD-PARTY-NOTICES.md`: the license notices of every package whose code the package carries, those of pi's installer lockfile and Castro's own production dependencies, with pi's license from `pi/<version>/LICENSE` for pi's packages, which ship none.

A build's id is Castro's version and the commit it was built from, such as `0.1.0+3306900`, with `.dirty.` and the time added when the working tree has uncommitted changes, so every such build installs beside the others.
A release's build is its version alone, such as `0.2.0`: CI makes one when `CASTRO_RELEASE_TAG` names the tag it builds, and only from a clean checkout of that tag.

## Castro's Node

Castro runs on the Node in `.node-version`, which CI and the tests use too.
`node/<version>.json` pins the SHA-256 of that Node's macOS downloads from nodejs.org, and the build copies it into the package.
`npm run pin-node` writes it after checking the signature of Node's `SHASUMS256.txt` against Node's release keys with `gpg`; run it whenever `.node-version` changes.

## Castro's Neovim

`neovim/<version>.json` pins the Neovim that editor servers and editors run, with the SHA-256 of its macOS downloads, and the build copies it into the package.
`npm run pin-neovim -- <version>` replaces it: Neovim signs nothing, so it takes the digests GitHub recorded when the release's files were uploaded and checks each download against them.

## pi's files

`pi/<version>/` holds what the build takes from pi's repository at the tag `v<version>`, unchanged, for the version `package.json` pins:

- `build-coding-agent-bundle.mjs`: from `scripts/`.
- `install-lock/`: pi's installer lockfile and its `package.json`, from `packages/coding-agent/install-lock/`.
- `LICENSE`: pi's license, from the repository's root, which the package's third-party notices give for pi's packages, since they ship none.
- `castro.patch`: Castro's patch to the build script, the one file here that is Castro's.

The patch points the script at pi's installed packages instead of pi's monorepo, and adds Castro's entry through `castro-build-hooks.ts`.
The build installs pi's packages from the lockfile the way pi's installer does, into `.build/pi-<version>/install`, and writes the patched script next to it.
It lays the package out in `.build/package` and moves it to `dist/castro` only once it is complete, holding a lock in `.build` that the reproduction check and the tests' copy of the package also take.

To change the patch, edit a copy of the patched script and regenerate it:

```sh
diff -u --label a/build-coding-agent-bundle.mjs --label b/build-coding-agent-bundle.mjs \
  build/pi/<version>/build-coding-agent-bundle.mjs edited.mjs > build/pi/<version>/castro.patch
```

## Checks

- The build stops if the patch no longer applies to the script.
- `npm run test:reproduce` builds pi without Castro and compares the result with the bundle in pi's npm package.
- The smoke tests in `test/pi` load every lazily loaded file, the themes and the HTML export templates, and run sessions with pi's scripted test model.
  Like every pi integration test, they run a copy of the package outside the repository, so nothing resolves from the repository's own `node_modules`.

## Releases

`npm run release -- <patch|minor|major|version>` cuts a release ([ADR-0021](../docs/adr/0021-releases-built-by-ci-upgrades-merged-by-tests.md)).
It refuses unless you are on a clean `main` that matches GitHub's and merged a pull request whose head CI passed on with the very same files, since merges start no CI on `main`; a commit pushed to `main` itself needs a run started by hand, `gh workflow run ci.yml --ref main`.
Then it builds the package and tests on your Mac that it installs from scratch and starts, sets the version in `package.json`, commits it and tags the commit `v<version>`.
The first release, of the version `package.json` already has, tags `HEAD` without a commit.
Pushing is yours: `git push --atomic origin main v<version>`.

The tag runs [release.yml](../.github/workflows/release.yml):

1. A clean Mac builds the package, in a job that can only read; `release-assets.ts` packs it as `castro-<version>.tar.gz`, writes `install.sh` with the package's SHA-256 and the pinned Node's, and writes the notes from the commits since the previous tag.
   Then `npm run test:release` tests that the package installs from scratch, updates from and to other versions and starts; the rest of the suite passed on the same files already ([ADR-0029](../docs/adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)).
2. Another runs the end-to-end level on the oldest herdr the plugin supports.
3. Once both passed, GitHub's attest action signs the package's build provenance through Sigstore, as release.yml at that tag, and the release is published with the package, the provenance as `castro-<version>.tar.gz.sigstore.json`, and `install.sh`, as a draft first and then for real, by a job that runs neither npm nor the repository's code.

`castro update` verifies that provenance against Sigstore's trust root before it installs a release, and `install.sh` checks the package and Node against the hashes written into it.
When a test fails on a tag, nothing is published: fix it on `main`, delete the tag (`git push --delete origin v<version>` and `git tag --delete v<version>`) and cut the release again; a run that failed for another reason can be run again from GitHub.
A run whose jobs no runner took runs them again by itself, through the merge queue (below), and publishes once a runner is found.

## Upgrades

[upgrade.yml](../.github/workflows/upgrade.yml) runs [upgrade-component.yml](../.github/workflows/upgrade-component.yml) for each component daily: `npm run upgrade -- <component>` on a clean Mac, in a job that can only read, then [propose-upgrade.ts](propose-upgrade.ts), which proposes the upgrade as a pull request on the branch `upgrade/<component>` that merges itself once CI passes on it, but for those that wait for you.
It proposes as Castro's GitHub App (below), since a pull request the workflow's own token opens runs no CI until you approve it, and CI the workflow starts on the branch never counts for the pull request.
Proposing refuses a change beyond what the component moves, since preparing it ran code the upgrade brought: a file outside the component's, one made anything but a plain file, and in an allowed file anything but the versions it moves.
Proposing takes the artifact its own preparing job uploaded, by the id that job reported, and the component from the workflow, so whatever another component's preparing job ran cannot pass for this component's upgrade; whether an upgrade waits for you is the component's to say, in `upgrade-components.ts`, not what the preparing job wrote.
Proposing also closes the pull request of a component found at its newest version:

- `pi`: pi's newest release, its build script, installer lockfile and license from its tag, and the packages Castro shares with pi at pi's versions; the pull request says whether Castro's patch still applies, with pi's change to the script when it does not.
- `node` and `node-major`: the newest Node of the major version Castro runs on, pinned by `npm run pin-node`, and the newest LTS of a newer major version, which waits.
- `neovim` and `neovim-minor`: the newest patch release of Castro's Neovim, pinned by `npm run pin-neovim`, and a newer minor version, which waits.
- `plugins`: `npm run lock-plugins -- --update`, then `npm run lock-tools -- --plugins`.
- `tools`: `npm run lock-tools -- --tools`.
- `herdr`, `dotnet` and `dotnet-major`: the herdr and the .NET SDK CI tests with, in `ci-tools.json`, where a newer .NET major version waits.

`npm run upgrade -- <component>` does the same in your checkout, leaving the change for you to commit.

[merge-queue.yml](../.github/workflows/merge-queue.yml) runs [merge-queue.ts](merge-queue.ts) after each push to `main`, after each CI run on the repository's own branches, after each release run, and hourly, as the App too.
`main` takes a pull request only once CI passed on a branch up to date with it, so each merge leaves the others behind: while none up to date is still being tested, the queue brings the oldest one behind `main` up to date, Dependabot's included, which starts CI on it.
It also runs again the jobs GitHub cancelled because no runner took them, a pull request's and the last release's, up to 10 attempts of a run: GitHub says so in the job's annotations, and no runner and no step ran it.
A job that failed, timed out or that someone cancelled leaves its run failed, for you.
Once one has passed, the queue waits for it to merge itself, a few minutes at most, and moves on after it, since a merge that auto-merge makes with a workflow's own token, as Dependabot's are, starts no workflow.
The hourly run is a fallback: GitHub runs scheduled workflows only now and then.
One GitHub refuses to bring up to date, as when `main` changed a workflow since, which the App may not write, waits for you, or for Dependabot to rebase its own.
Dependabot moves Castro's own npm packages and the workflows' Actions under the same rules, but for pi's packages and the ones Castro shares with pi, which the `pi` upgrade moves, and pi's installer lockfile, which stays pi's own at its tag, even for a security update.
A security update of a package beneath pi's moves them all the same, whatever `dependabot.yml` ignores, so [dependabot-auto-merge.yml](../.github/workflows/dependabot-auto-merge.yml) closes such a pull request rather than queue one CI can never pass.

## Audit

`npm run audit`, which [audit.yml](../.github/workflows/audit.yml) runs daily, checks the npm packages Castro ships against known vulnerabilities: Castro's own production dependencies, and pi's, as the installer lockfile its bundle is built from pins them.
It fails on an advisory unless `audit-exceptions.json` records why it does not reach Castro and until when, and names the exceptions that no longer appear, so they can go.
pi's own advisories are fixed by pi; the pi upgrade brings the fix when pi's lockfile moves.

## CI's tools

`ci-tools.json` pins what CI tests Castro with besides Castro's own pins: herdr's newest release, which users run, the oldest herdr the plugin supports, its `min_herdr_version`, which the end-to-end level runs on for each release, and the .NET SDK the C# fixture is built with; the fixture's `global.json` takes any SDK of that major version from the one it names.
The minimum herdr changes only by hand, with the plugin's `min_herdr_version`, which a test keeps the two agreeing on.

CI's jobs install Castro's npm packages, and the audit checks their registry signatures, through `node build/npm-retry.ts`, which runs the npm command again when the network or the registry fails it, after 15 seconds and once more after a minute, since npm retries a request only until its response begins, so a download that stalls after that fails a whole install, and a response the registry garbled fails the check.

## Castro's GitHub App

The upgrade job and the merge queue act as a GitHub App of the repository owner's, installed on this repository alone, whose pull requests run CI as anyone's and whose merges start workflows on `main`.
To set it up once:

1. Create it at [github.com/settings/apps/new](https://github.com/settings/apps/new): any free name, such as `castro-upgrades-<you>`, the repository as its homepage, its webhook turned off, installable only on your account, and these repository permissions: Actions read and write, Checks read, Commit statuses read, Contents read and write, Pull requests read and write.
2. Install it on this repository only, and generate a private key, which downloads a `.pem` file.
3. `node build/github-settings.ts --apply` creates the `upgrade` environment, which only workflows on `main` can read.
4. `gh variable set APP_CLIENT_ID --env upgrade --body <the App's client ID>` and `gh secret set APP_PRIVATE_KEY --env upgrade < <the .pem file>`, then delete the `.pem` file.

## GitHub's settings

`node build/github-settings.ts` prints the settings the public repository needs, and `--apply` sets them through `gh`: the rule that `main` takes only what passed CI on a branch up to date with it, release tags that only you create, auto-merge with merge commits, which keep each branch's commits, Actions limited to GitHub's own and the two others the workflows use, pinned to a commit, the `upgrade` environment for the App's key, private vulnerability reporting, Dependabot's alerts and security updates, secret scanning, CodeQL and immutable releases.
They apply to a public repository only, since GitHub keeps rulesets, auto-merge and attestations from private ones on its free plan.
