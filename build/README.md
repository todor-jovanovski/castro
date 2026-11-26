# Building Castro

`npm run build` builds Castro's package into `dist/castro`, as [ADR-0014](../docs/adr/0014-one-bundle-built-with-pis-own-build-script.md) describes:

- `bin/castro.js`: the `castro` launcher.
- `pi/`: pi's npm package with its unbundled modules left out, a `piConfig` that names it `castro`, and `dist/bundle`, which holds pi and Castro built by pi's own build script.
- `node_modules/`: the packages the bundle loads at runtime, copied from pi's installed packages.

## pi's files

`pi/<version>/` holds what the build takes from pi's repository at the tag `v<version>`, unchanged, for the version `package.json` pins:

- `build-coding-agent-bundle.mjs`: from `scripts/`.
- `install-lock/`: pi's installer lockfile and its `package.json`, from `packages/coding-agent/install-lock/`.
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
