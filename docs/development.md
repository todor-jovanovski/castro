# Developing Castro

What working on Castro itself teaches that its code and its errors do not say.

## Tests

- The package, pi, nvim and e2e tests run a copy of `dist/castro`, which their setup builds again when a source changed after the last build.
- A pi test that drives the terminal and needs an editor server, as the debug and editor tools do, starts the installed `castro`: `install(sandbox)`, then `TerminalSession.start(join(sandbox.home, ".local", "bin", "castro"), ...)`, as `test/pi/debug.test.ts` does.
  `sandbox.startTerminal` runs the development launcher, whose editor tools refuse to start an editor server.
- Installing Castro writes some 16,000 files, and on CI's Macs four installs at once have taken over two minutes each.
  Tests that only look at what an install left share one, through a fixture for the whole file, as `test/package/update.test.ts` does.
- Try Neovim Lua against the Neovim Castro pins, the newest folder in `.build/neovim`, not the installed Castro's, which may be older.
- When nvim-dap does nothing in an editor server, start it with `CASTRO_DAP_LOG_LEVEL=TRACE` and read `stdpath('log')/dap.log`.
  nvim-dap reports through `vim.notify`, which `:messages` does not always show.
  An adapter that exits at once shows there as "command ... of adapter ... exited with 1"; run that command by hand to see why.

## The terminal UI

- `npm run look` builds castro and takes pictures of its terminal UI into `.build/look`, each scene of `test/look/scenes.ts` played by the built castro with a model that answers from a script: `npm run look -- turn ask --theme all --size 64x24`, with `--list` for the scenes.
  Look at the pictures before and after a change; an agent can read them.
  They need Chrome, which draws them, and use Casterm's font where its checkout is beside this one.
- The look relies on parts of pi that its types keep to themselves, named in `src/agent/look/pi-screen.ts` ([ADR-0028](adr/0028-castro-draws-the-agents-screen-over-an-unforked-pi.md)); when `pi-screen.test.ts` fails after an upgrade of pi, read what changed there before mending the test.
- A part of the page is drawn again only when its `key` changes or something in it asked for another frame, so what a part shows has to be in its key.
- `Motion.keep`, `flow`, `breath` and `wake` ask for one more frame each, so whatever moves asks again as it is drawn, and nothing has to be stopped.
  What goes on and on, `flow` and `breath`, rests half a minute after the last `touch`, unless the motion's `rests` is off, as the look's is while the agent works.

## Phones

- Android experiments and tests run on a throwaway emulator, made and deleted for them, never on yours, with the SDK's `cmdline-tools/<version>/bin` and `emulator` on the `PATH`:

  ```sh
  avdmanager create avd -n castro_<name> -k "system-images;android-35;google_apis_playstore;arm64-v8a" -d pixel_7
  emulator -avd castro_<name> -no-window -no-audio -no-boot-anim -no-snapshot
  adb -s emulator-5554 emu kill; avdmanager delete avd -n castro_<name>
  ```

  Raise `disk.dataPartition.size` to 8G and `hw.ramSize` to 4096 in its `config.ini` before it starts.

## CI and releases

- CI's Macs are Intel ones, and nothing on it runs on Apple silicon ([ADR-0029](adr/0029-ci-tests-each-change-once-on-the-macs-github-has.md)), so what depends on the processor is yours to try.
- On CI a test that runs castro gets a second try; the run's summary on GitHub names those that needed it, and one that shows up there again is a defect to fix.
  The job's log says why the first try failed: search it for `Passed on its second try`.
  `taskpolicy -b npx vitest run ...` keeps a run on the slow cores, about as slow as a loaded CI Mac, which brings such failures out here.
- Renaming, adding or removing a job of `ci.yml` changes what the rule on `main` requires: change `REQUIRED_CHECKS` in `build/github-settings.ts` with it, and ask the user to run `node build/github-settings.ts --apply`, or the pull request never merges.
  GitHub looks at a pull request's auto-merge as a check ends, not as the rule changes: once the settings are set, run its `lint` job again, which takes half a minute, and it merges itself.
- A job that "failed" after 15 to 20 minutes with no runner and no steps never got a runner, and the merge queue runs it again; check with `gh api repos/todor-jovanovski/castro/actions/jobs/<id> -q '[.conclusion,.runner_name,(.steps|length)]'` before reading logs.
- CodeQL is not a required check, so a pull request can merge before its alerts are read: look at `gh pr checks` early, and push a fix while the Mac checks still run; once merged, a fix needs a pull request of its own.
- A release run whose check fails on a flaky test is run again with `gh run rerun <run id> --failed`, since the tag never moves; the flaky test is fixed on a branch of its own.
