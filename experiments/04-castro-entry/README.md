# Experiment 4: pi from a `castro` entry point

Throwaway code for Phase 0, experiment 4; the findings are in [docs/SPEC.md](../../docs/SPEC.md#findings).

- `src/castro.ts`: the entry point, which owns pi's settings folder and starts pi's interactive mode with inline extensions.
- `src/herdr-reporter.ts`: reports the agent's state and resume command to herdr, and releases the pane when you quit.
- `src/experiment-aids.ts`: a faux model that slowly echoes the prompt, and an `/ask` command that opens a dialog, so the experiment needs no account.
- `bin/castro`: puts the entry point behind a plain `castro` command, as herdr's resume commands require.

## Run it

```sh
npm install
npm run typecheck
```

Test in a throwaway herdr session, never the main one.
The session inherits the environment of the client that starts it, so start it with the experiment on the `PATH`:

```sh
env -u HERDR_ENV -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_SOCKET_PATH -u HERDR_BIN_PATH \
  PATH="$PWD/bin:$PATH" CASTRO_HOME=/tmp/castro-exp04-home CASTRO_HERDR_LOG=/tmp/castro-exp04-herdr.log \
  herdr --session castro-test
```

In its pane, run `castro --model faux/echo`, send a message and try `/ask`.
Stop the session with `herdr session stop castro-test` and start it again with the same command: the pane resumes the session.
Remove it afterwards with `herdr session delete castro-test`.
