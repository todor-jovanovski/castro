# CI tests each change once, on the Macs GitHub has

CI ran the whole suite on Apple silicon and on Intel, and the end-to-end level again on the oldest herdr, four times for a change on its way to a release: on its pull request, on `main` after the merge, on the release's commit and on its tag.
In CI's first three weeks, from December 2 to 24, 2026, GitHub gave no runner to 165 of the 541 jobs that asked for an Apple silicon Mac, and to 2 of the 218 that asked for an Intel one, since it has been short of Apple silicon since November, under every label ([actions/runner-images#15291](https://github.com/actions/runner-images/issues/15291)).
A pull request that passed took 31 minutes in the median, and 70 from December 22, 0.8.0's release over two and a half hours, and a third of the runners' time went to files that had passed already.

So CI's Macs are Intel ones, and a change is tested once:

- A pull request runs `lint` on Linux, which also covers the workflows, and `test package`, `test pi`, `test nvim` and `test e2e` at the same time, the unit tests beside `test package`, the shortest.
- `main` has no run of its own: a pull request merges only once it passed on a branch up to date with `main`, so the merge holds the very files that passed.
- A release's tag tests what a release adds to files that passed: the package level on the package built as that version, that it installs from scratch, updates from and to other versions and starts, and the end-to-end level on the oldest herdr the plugin supports.
- `npm run release` first tests on your Mac that the package installs from scratch and starts, which covers Apple silicon.
- A test that runs castro runs once more when it failed on CI.

The slowest job of the pull request that brought this took 12 minutes, against 35 for the one before it.

## Considered Options

- Apple silicon runners with their jobs run again until one is found, as the merge queue did: each try takes 15 minutes to fail, and a run took up to nine.
- Apple silicon in a job that no pull request waits for: it would still fail most days, and a failure nobody has to look at is soon not looked at.
- The tests on Linux, whose runners are plentiful: Castro installs its Node, Neovim and tools for macOS alone, so 45 of the 700 unit tests fail there, and the other levels test what only a Mac has.
- Paid runners, or your own Mac as one: the first costs money, and the second would run pull requests' code from a public repository on your Mac.
- The oldest herdr on every pull request: it never found a fault of its own, since the six times it failed alone were tests that failed now and then, and GitHub gives the repository five Macs at a time, which every pull request shares.
- Tests without a second try, each flaky one fixed: the ones left were some twenty tests that failed once or a few times each in 216 Intel runs, on a wait that ran out on a busy Mac, so there was no one fault to fix.
- Caches of plugins and tools between runs: a broken install could hide behind them, and pull requests share only what a run on `main` cached.

## Consequences

- Nothing on CI runs on Apple silicon, so a fault only it has shows on your Mac, as you develop, or as you cut a release.
- A test that passed only on its second try is named in the run's summary on GitHub; one that shows up there again is a defect to fix.
- The oldest herdr's failure shows as a release is cut, which then waits for a fix.
- A commit pushed to `main` itself has no run, so releasing it asks for one, started by hand.
- The rule on `main` names CI's jobs, so changing their names takes `node build/github-settings.ts --apply`, which is yours to run, before the pull request that changes them can merge.
- GitHub drops the macOS 15 images by November 29, 2027 ([actions/runner-images#15456](https://github.com/actions/runner-images/issues/15456)), so CI moves to `macos-26-intel` before that, or back to Apple silicon once GitHub has enough; `ci.yml`, `release.yml` and `upgrade-component.yml` name the runner.
