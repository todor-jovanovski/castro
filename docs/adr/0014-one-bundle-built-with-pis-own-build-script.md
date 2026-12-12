# Castro and pi are built into one bundle with pi's own build script

Castro ships as one Node bundle containing pi and Castro, built the way pi builds the bundle its `pi` command runs: Castro takes pi's own build script from the pinned release tag, applies a small patch (paths for the installed package layout and Castro's entry point), and builds against pi's installer lockfile.
Inside Castro's package, the bundle sits in a folder laid out like pi's own package, with pi's assets, pi's version, and a `piConfig` that makes pi call itself `castro`.
We chose this because Castro's code then runs as plain modules in the same module graph as pi, which it must share (pi's libraries keep global state, such as whether the Kitty keyboard protocol is on), starts as fast as `pi` itself, and gets its own name through pi's documented mechanism.

## Considered Options

- pi's public export, with Castro's code passed to `main()`: only public API, but about 315 ms to start against about 125 ms.
- pi's prebuilt bundle, imported from a file outside its package exports, with Castro's code loaded by pi's extension loader: about 145 ms, but Castro's code goes through jiti (a cold start of about a second after each update, transformed stack traces), and pi would still call itself `pi`.
- A hand-written copy of pi's build script: it encodes pi's internals, such as the list of lazily loaded login flows, and a missed change breaks only the feature that needs it, at runtime.

## Consequences

- The automated pi upgrade job adds three checks before Castro's tests:
  - the patch applies to the new version's build script, or the job stops and shows pi's change;
  - built without Castro, the patched script reproduces the bundle in pi's npm package: the same files, names and chunk counts, with sizes within a small tolerance;
  - smoke tests on the built `castro` load every lazily loaded file (each login flow, Bedrock, the image-resize and codemode workers), the themes and the HTML export templates, and run a session with pi's scripted test model.
- Castro's release must ship what pi reads relative to its package: themes, interactive assets, export templates, and pi's README, changelog, docs and examples, which pi's system prompt points the agent at.
- That folder keeps pi's version, not Castro's: pi.dev serves model catalogs by the version in pi's User-Agent, and pi shows its changelog by it.
  Castro's own version lives in Castro's `package.json`.
- Castro's code inside pi is written as an ordinary pi extension that imports pi's packages, so moving to pi's prebuilt bundle later is a build change, not a rewrite.
- Commands that do not start an agent must still not load pi, so the bundle's `castro` entry imports pi lazily.
- A dependency that bundling breaks, as Playwright's core library, which reads files beside its own through `__dirname`, ships unbundled in the package's `node_modules`, and loads with `createRequire` only when something needs it (`src/unbundled.ts`).
