# Releases are cut by hand and built by CI, and upgrades merge when the tests pass

Castro's repository is public, and its releases are GitHub releases that only CI builds.
You cut a release by tagging a commit with `npm run release`; the tag runs the full suite on clean Macs, and the package that run built and tested is attested with GitHub's build provenance and published.
`castro update` installs a release only once its attestation, published beside it as a Sigstore bundle, verifies against Sigstore's trust root and names Castro's release workflow, the tag, Castro's repository and the very file downloaded.
The upgrade job opens one pull request per upgrade, which merges itself once CI passes; a new major version of Node or .NET, or a new minor version of Neovim, waits for you.
We chose this because every release is then a deliberate act of yours, made only of what CI tested on a clean Mac, while pi's weekly releases, the tools' and the security releases of Node and Neovim reach Castro's repository without you, and reach users with your next release.

## Considered Options

- A private repository whose releases `castro update` reads with a token: only people with access could update, and CI on macOS would be paid by the minute.
- A public repository for releases only, with the source private: the bundle is Castro's whole code as readable JavaScript, so it would publish what it meant to keep private.
- Releases built on your Mac: whatever your machine held would ship, never installed from scratch.
- Every merge to `main` released as a patch release: releases would stop being deliberate, and minor and major versions would still need a step.
- Upgrades as pull requests you merge by hand: pi alone releases about once a week.
- Checking only the SHA-256 GitHub records: it says the file is what GitHub stores, not that Castro's workflow built it from the tag.
- A signing key of Castro's: kept in CI, it proves no more than the attestation; kept on your Mac, it makes every release a manual build again.

## Consequences

- Releases and the upgrade job need no credentials of yours: the workflows use their own token, and merges and the job's commits are `github-actions[bot]`'s.
- Pushes made with a workflow's token start no workflows, so the upgrade job starts CI on its own branches.
- A rule on `main` requires CI and branches up to date with it, so upgrades merge one at a time, each tested on top of the last; you can still push to `main` yourself.
- `castro update` verifies attestations with Sigstore's verifier and Sigstore's trust root, fetched through TUF, so it needs Sigstore's servers as well as GitHub's.
- `castro update` reads GitHub's release pages and files rather than its API, whose limit of 60 requests an hour without a token is shared by everyone behind one address, which is why the attestation is published as a release file rather than read from GitHub's attestations API.
- An installed version verifies releases against the repository and workflow it names, so moving the repository or renaming the release workflow needs a release that accepts both names before the move.
- A new Node major can break the compiled parts of the pi packages that every installed version shares, and a new Neovim minor changes its Lua API and Tree-sitter, so those upgrades open pull requests that wait for whoever finishes them.
- Public CI runs pull requests from forks without secrets or write access, and Castro's workflows hold no secrets.
- The jobs that can write the repository or sign run no npm package's code and none of what an upgrade brings: preparing an upgrade and writing a release's files happen in jobs that can only read.
- Code an upgrade brings could change any file while the upgrade is prepared, so proposing it takes only what its own component's job prepared and refuses changes beyond what that component moves, since an upgrade merges into `main` without you.
