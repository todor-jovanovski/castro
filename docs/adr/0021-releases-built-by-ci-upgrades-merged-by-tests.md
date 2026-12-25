# Releases are cut by hand and built by CI, and upgrades merge when the tests pass

Castro's repository is public, and its releases are GitHub releases that only CI builds.
You cut a release by tagging a commit with `npm run release`; the tag builds the package on a clean Mac and tests what a release adds to files that passed CI already ([ADR-0029](0029-ci-tests-each-change-once-on-the-macs-github-has.md)), and that package is attested with GitHub's build provenance and published.
`castro update` installs a release only once its attestation, published beside it as a Sigstore bundle, verifies against Sigstore's trust root and names Castro's release workflow, the tag, Castro's repository and the very file downloaded.
The upgrade job opens one pull request per upgrade, as Castro's GitHub App, which merges itself once CI passes; a new major version of Node or .NET, or a new minor version of Neovim, waits for you.
We chose this because every release is then a deliberate act of yours, made only of what CI tested on a clean Mac, while pi's weekly releases, the tools' and the security releases of Node and Neovim reach Castro's repository without you, and reach users with your next release.

## Considered Options

- A private repository whose releases `castro update` reads with a token: only people with access could update, and CI on macOS would be paid by the minute.
- A public repository for releases only, with the source private: the bundle is Castro's whole code as readable JavaScript, so it would publish what it meant to keep private.
- Releases built on your Mac: whatever your machine held would ship, never installed from scratch.
- Every merge to `main` released as a patch release: releases would stop being deliberate, and minor and major versions would still need a step.
- Upgrades as pull requests you merge by hand: pi alone releases about once a week.
- Upgrade pull requests opened with the workflow's own token, with CI started on their branches by the job: GitHub never counts the checks of a run started that way for a pull request, and since June 2026 the pull request's own CI waits for your approval, so nothing would merge without you; this was the first design, which its first run disproved.
- That CI also reporting its result as commit statuses, which GitHub counts: no secret, but every upgrade would still wait for approval in the pull request, and merges would still start no CI on `main`.
- GitHub's own merge queue: it exists only for repositories owned by an organization, and moving the repository needs a release that accepts both names first.
- Checking only the SHA-256 GitHub records: it says the file is what GitHub stores, not that Castro's workflow built it from the tag.
- A signing key of Castro's: kept in CI, it proves no more than the attestation; kept on your Mac, it makes every release a manual build again.

## Consequences

- Releases need no credentials of yours, and the upgrade job and the merge queue act as Castro's GitHub App, which you own and installed on the repository alone: its pull requests run CI as anyone's, its merges start workflows on `main`, and its commits are its bot's.
  Its key is the one secret, in an environment that only workflows on `main` can read, and the jobs that use it run no package's code.
- A rule on `main` requires CI and branches up to date with it, so upgrades merge one at a time, each tested on top of the last; after each merge and each CI run, and hourly, the merge queue brings the oldest pull request left behind up to date; you can still push to `main` yourself.
- The merge queue also runs again, after each CI and release run, the jobs GitHub cancelled because no runner took them, a pull request's and the last release's, up to 10 attempts of a run, so a release publishes once a runner is found without anyone stepping in; a job that failed, timed out or that someone cancelled leaves its run failed.
- GitHub's auto-merge now and then never acts on a pull request that passed, so the merge queue turns auto-merge off and on again on one that passed a couple of minutes ago without merging, once a pass, which merges it at once; one that changes a workflow is left to you, since the App may not merge it.
- Merges start no CI on `main`, so `npm run release` takes CI that passed on the pull request a merge brought, with the same files.
- `castro update` verifies attestations with Sigstore's verifier and Sigstore's trust root, fetched through TUF, so it needs Sigstore's servers as well as GitHub's.
- `castro update` reads GitHub's release pages and files rather than its API, whose limit of 60 requests an hour without a token is shared by everyone behind one address, which is why the attestation is published as a release file rather than read from GitHub's attestations API.
- An installed version verifies releases against the repository and workflow it names, so moving the repository or renaming the release workflow needs a release that accepts both names before the move.
- A new Node major can break pi packages in ways the tests do not cover, though each major has package folders of its own ([ADR-0022](0022-package-folders-per-node-major-version.md)), and a new Neovim minor changes its Lua API and Tree-sitter, so those upgrades open pull requests that wait for whoever finishes them.
- Public CI runs pull requests from forks without secrets or write access, and no workflow but those on `main` can read the App's key.
- The jobs that can write the repository or sign run no npm package's code and none of what an upgrade brings: preparing an upgrade and writing a release's files happen in jobs that can only read.
- Code an upgrade brings could change any file while the upgrade is prepared, so proposing it takes only what its own component's job prepared and refuses changes beyond what that component moves, since an upgrade merges into `main` without you.
