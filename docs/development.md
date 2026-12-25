# Developing Castro

What working on Castro itself teaches that its code and its errors do not say.

## Tests

- The package and pi tests run a copy of `dist/castro`, which their setup builds again when a source changed after the last build.
- Installing Castro writes thousands of files, which CI's Macs are slow at.
  Tests that only look at what an install left share one, through a fixture for the whole file, as `test/package/update.test.ts` does.
- A castro run from the package's folder rather than installed links no ripgrep or fd, so a pi test whose agent searches links them itself, as `test/pi/links.test.ts` does.
- `test/package/update-across-versions.test.ts` updates to Castro's newest release and back, from GitHub, so it also shows when that release or GitHub is at fault.

## The terminal UI

- `npm run look` builds castro and takes pictures of its terminal UI into `.build/look`, each scene of `test/look/scenes.ts` played by the built castro with a model that answers from a script: `npm run look -- turn ask --theme all --size 64x24`, with `--list` for the scenes.
  Look at the pictures before and after a change; an agent can read them.
  They need Chrome, which draws them, and use Casterm's font where its checkout is beside this one.
- The look relies on parts of pi that its types keep to themselves, named in `src/agent/look/pi-screen.ts` ([ADR-0028](adr/0028-castro-draws-the-agents-screen-over-an-unforked-pi.md)); when `pi-screen.test.ts` fails after an upgrade of pi, read what changed there before mending the test.
- A part of the page is drawn again only when its `key` changes or something in it asked for another frame, so what a part shows has to be in its key.
- `Motion.keep`, `flow`, `breath` and `wake` ask for one more frame each, so whatever moves asks again as it is drawn, and nothing has to be stopped.
  What goes on and on, `flow` and `breath`, rests half a minute after the last `touch`, unless the motion's `rests` is off, as the look's is while the agent works.

## pi

- pi runs its `input` handlers before it expands a prompt template, whose arguments run to the end of the message, so nothing can follow them there.
- pi's TUI draws a user message from `message_start`, so a message that `message_end` replaces keeps showing as it was.
- `ctx.ui.getAllThemes()` and `ctx.ui.getTheme()` return nothing outside pi's interactive mode, so tests of themes drive Castro in a pseudo-terminal.
- pi's default tools leave `grep`, `find` and `ls` out unless `--tools` names them.
- pi writes a session's file only after its first message, so a session is resumed by its path, which starts one there, rather than by its id, which fails until then.
- Setting `process.title`, as pi and Castro do, replaces the command line `ps` shows, so Castro tells which versions run from the records agents keep in `~/.castro/install/running`.

## CI and releases

- CI's Macs are Intel ones, and nothing on it runs on Apple silicon ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)), so what depends on the processor is yours to try.
- On CI a test that runs castro gets a second try; the run's summary on GitHub names those that needed it, and one that shows up there again is a defect to fix.
  The job's log says why the first try failed: search it for `Passed on its second try`.
  `taskpolicy -b npx vitest run ...` keeps a run on the slow cores, about as slow as a loaded CI Mac, which brings such failures out here.
- Renaming, adding or removing a job of `ci.yml` changes what the rule on `main` requires: change `REQUIRED_CHECKS` in `build/github-settings.ts` with it, and ask the user to run `node build/github-settings.ts --apply`, or the pull request never merges.
  GitHub looks at a pull request's auto-merge as a check ends, not as the rule changes: once the settings are set, run its `lint` job again, which takes half a minute, and it merges itself.
- A job that "failed" after 15 to 20 minutes with no runner and no steps never got a runner, and the merge queue runs it again; check with `gh api repos/todor-jovanovski/castro/actions/jobs/<id> -q '[.conclusion,.runner_name,(.steps|length)]'` before reading logs.
- CodeQL is not a required check, so a pull request can merge before its alerts are read: look at `gh pr checks` early, and push a fix while the Mac checks still run; once merged, a fix needs a pull request of its own.
  An `Analyze` job that "could not process any code" means the last file in that language is gone: take the language out of `CODEQL_LANGUAGES` in `build/github-settings.ts`, and ask the user to apply it.
- A release run whose check fails on a flaky test is run again with `gh run rerun <run id> --failed`, since the tag never moves; the flaky test is fixed on a branch of its own.
- Pushing a release's tag prints "Cannot create ref due to creations being restricted" and creates it anyway, since the ruleset that keeps release tags to the repository's admin lets the admin by.
- A release's build is its version alone, so a test that expects a local build's id, `<version>+<commit>`, fails only on a tag's run; tests that read the build id accept both.
- `actions/download-artifact` extracts a single artifact without its folder, even when `pattern` finds it, and one named by `artifact-ids` lands directly in `path`.
- Dependabot's security updates read every manifest in the repository, pi's installer lockfile included, whatever the `directory` entries say; an entry for that folder that ignores every dependency stops their pull requests, though each alert's job still runs about once a day and fails.
