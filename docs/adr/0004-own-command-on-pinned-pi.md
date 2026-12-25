# Castro ships as its own command on a pinned pi version

Castro is a `castro` command that depends on one exact version of pi and starts pi's interactive mode with Castro's extensions built in and its own settings folder.
New pi versions are adopted automatically, but only through a gate: an automated flow bumps the pinned version, runs Castro's tests against it, and merges the upgrade only if they pass, so it ships with the next release ([ADR-0021](0021-releases-built-by-ci-upgrades-merged-by-tests.md)).

## Considered Options

- A package inside the user's normal pi: pi updates itself independently, and its extension API breaks between minor versions, so a pi release could break Castro without warning.
- A source fork of pi: merging upstream forever is how omp drifted away from pi.

## Consequences

- The gate is only as good as the tests, so Castro needs tests that exercise, against the real pi, every part of pi's extension API it uses.
- An upgrade that fails the gate does not merge, and its pull request shows why.
- The previous version stays installed, so a bad upgrade can be rolled back with one command.
- Castro reports its own state and resume command to Casterm instead of relying on Casterm recognising pi.
