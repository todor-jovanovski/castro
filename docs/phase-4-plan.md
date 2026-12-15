# Phase 4 plan

Status: the six steps, runs, the debugger for .NET and Node, commands under the debugger, the browser, phone apps, and the debuggers for Python, Go and Rust, are built, after experiment 5, and were reviewed as a whole; the phase's "Done when" check on a work web project and the work MAUI app is next.

Phase 4 is "running and debugging" in [SPEC.md](SPEC.md#phase-4-running-and-debugging), built for the agent first, as [ADR-0025](adr/0025-running-and-debugging-built-for-the-agent.md) has it: you do nearly all your work through the agent, so the agent runs, drives and debugs the project's apps, when you ask or on its own to check a change, and the editor shows what it does.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## What the phase holds to

- Nothing needs setting up before the agent can act: it can start, debug and drive any app Castro finds, and the run file holds no list of what the agent may do, since its shell could do it anyway.
- The run file is the agent's notes on how to run the project's apps, which it writes and you may edit.
- The agent has three tools, `runs`, `debug` and `ui`, each taking actions as `background` does, with compact answers, so they cost little of its context; the phone part of `ui` is offered only in projects that have a phone app.
- The agent chooses how to find a problem, by logs, a probe, a pause, a test or a print statement; each tool's description says when it pays off, and nothing prescribes a procedure.

## Steps

Each step is implemented whole and merged before the next, as [AGENTS.md](../AGENTS.md) describes.
Runs come first, since everything after them attaches to a run; the debugger comes next, on the two runtimes the work projects use, then the browser and phones, which reach the bar, and the remaining languages last.

1. Runs: discovering run configurations, the run file, runs in the runs tab with their logs and readiness, run groups, the restart shortcut, and the `runs` tool.
2. The debugger for .NET and Node: nvim-dap in the editor server with netcoredbg and js-debug, attaching to runs, probes, exceptions and pauses, the `debug` tool, what the editor shows, and sending the current debugger frame to the agent.
3. Commands under the debugger: tests above all, with probes set before they start.
4. The browser: the project's own Chrome, the `ui` tool driving it through Playwright's core library, and probes in front-end code.
5. Phone apps: experiment 5 first, then MAUI run configurations, Android through adb and iOS through `simctl`, `devicectl` and AXe, in the `ui` tool, and MAUI apps under the debugger.
6. Debuggers for Python, Go and Rust: debugpy, Delve and CodeLLDB.

Done when, on a work web project with nothing set up beforehand, the agent starts the API and the front end, reproduces a bug through the API or the browser, finds its cause from probe hits without adding logging to the code, and checks its fix the same way; and when it installs, opens and navigates the work MAUI app on an Android emulator and an iOS simulator, reading the app's logs.

## 1. Runs

- Run configurations are discovered live from the files git does not ignore, or outside git by a walk that skips `bin`, `obj`, `node_modules` and the like, as C# solutions are found, each time the `runs` tool lists or starts them, so a teammate's change to a shared file is never shadowed by a copy.
  - `launchSettings.json`: each profile whose `commandName` is `Project`, run as `dotnet run --project <project> --launch-profile <profile>`, and each `Executable` profile; IIS Express and Docker profiles are left out, since neither runs on a Mac outside Visual Studio.
  - npm scripts, from every `package.json` but those under `node_modules`, run with the package manager its lockfile names (npm, pnpm, Yarn or Bun); lifecycle scripts such as `install` and `prepare` are left out.
  - Makefile targets, from the explicit rules of the project's Makefiles, and just recipes, from `just --dump --dump-format json` where just is installed.
  - `.vscode/tasks.json`: `shell`, `process` and `npm` tasks, with VS Code's variables, such as `${workspaceFolder}`, resolved, `dependsOn` as dependencies, and a background task's `endsPattern` as its readiness signal.
  - `.vscode/launch.json`: each configuration, run without the debugger until step 2 starts it under one, and each compound as a run group.
  - docker compose services, from `compose.yaml` and its older names, run as `docker compose up <service>`.
- A run configuration's name says where it comes from: `dotnet:Api/https`, `npm:web/dev`, `make:test`, `just:build`, `task:Build`, `launch:Debug API` and `compose:db`.
  npm scripts, Makefile targets, just recipes and compose services carry their file's folder in the checkout, as `npm:web/dev` for `web/package.json`, so a name is the same in every worktree; .NET profiles carry their project's name, and its folder only where two projects share one.
  The run file's own have bare names.
  Bare names, qualified only when two clash, was the alternative, but a name would change when another source gained the same one, and the agent's notes would point at the wrong thing.
- The run file is TOML, as Castro's other configuration is, private at `runs.toml` in the project's Castro folder, or committed at `.castro/runs.toml`; both are read, and the private file's entries win by name.
  - `[runs.<name>]` defines a run configuration of its own, with `command`, `cwd` and `env`, or adds to a discovered one what it cannot say: `ready`, a log line's pattern, a port or an address that answers, `after`, the runs it waits for, `env`, and `device`, from step 5.
  - `[groups.<name>]` names the runs a group starts, in order.
  - The agent writes the private file with its edit tools, as its notes, and the committed one only when you ask; the `runs` tool's description says where the file is and what it holds.
    An action of the `runs` tool that writes notes was the alternative, but the agent already edits files well, and one more action is one more thing to learn.
  - A mistake in the file is named by the `runs` tool's `list`, with the line of one that makes the file unreadable and the table and key of any other, and the rest of the file is used.
- Each run gets its own pane in its herdr workspace's runs tab, a tab named "runs" made with the first run, its panes laid out as a grid, each named after its run configuration.
  - The pane runs Castro's run wrapper, `castro __run`, which starts the command in the pane's terminal through macOS's `script`, so it keeps its colors and takes your keys while its output also goes to a log.
    The wrapper records the run's process ids and how it ended, and keeps the pane after the run ends, saying how it ended, until it restarts or you close the pane.
    Reading the pane through herdr was the alternative, but its scrollback is bounded and holds wrapped lines, and a run's end would go unrecorded.
  - Runs belong to the herdr workspace they started in and outlive the agent; any agent in that workspace sees, starts and stops them.
  - Restarting stops the run's process group with SIGTERM, and SIGKILL 10 seconds later, since docker compose takes up to that long to stop its containers, and starts it again in the same pane, with the previous log kept beside the new one.
  - Once a run ends, r in its pane runs it again and q closes the pane, which forgets the run.
  - A global shortcut restarts the run in the focused pane, or the herdr workspace's last started run from any other pane, through the herdr plugin; the shortcut that goes to the runs tab comes in this step too.
- A run is ready when its readiness signal says so: the run file's `ready`, a task's `endsPattern`, or what Castro knows of common servers, ASP.NET's "Now listening on", a `launchSettings.json` profile's `applicationUrl` answering, and the lines Vite, Next.js and their like print once they serve.
  A run without one counts as started, and the agent waits for a pattern of its own when it needs one.
  A group starts its runs in order, each once the runs it comes `after` are ready, or ended well, as a build does; one that comes after a run with no readiness signal of its own waits for a known server's line a minute at most, and the answer says to give that run a signal.
- The `runs` tool's actions:
  - `list`: the run configurations, by name with where each comes from, and the runs, each with whether it is starting, ready or ended and how, for how long, and its pane.
  - `start`: a run configuration or a group; one already running is left running, and the answer says so.
  - `restart` and `stop`.
  - `read`: what a run wrote since the agent last read it, its last lines, or the lines matching a pattern, cut to pi's output limits, with the log's path for the rest.
  - `wait`: until a run is ready, writes a pattern or ends, 10 minutes at most by default, as long as the agent's call is not stopped.
- A run the agent started that ends on its own reaches that agent as a message, with how it ended and its last 20 lines, as a background command's end does, starting a turn when the agent is idle; one you or an agent stopped is not told.
- Runs need herdr, where Castro always runs its agents for you; outside it, as in a test's own pi, the `runs` tool says so.

### How step 1 is built

- Discovery is `src/runs/discover.ts`, with one module per source in `src/runs/sources`: `git ls-files` names the source files git does not ignore, tracked or not, and VS Code's files and `launchSettings.json` are read as JSON with comments and trailing commas.
  just and docker compose read their own files, `just --dump` and `docker compose config --services` in the file's folder, so docker merges an override file as it does for you; a missing just or docker leaves their files out, saying so.
  A Makefile is the one make reads in its folder, the first of `GNUmakefile`, `makefile` and `Makefile`, and its targets are those of explicit rules, without special targets, patterns, variables, assignments or what `define` holds.
  A VS Code variable Castro has no value for, such as `${file}` or `${input:...}`, leaves its configuration out, saying which.
- The run file is `src/runs/run-file.ts`, read with smol-toml: a mistake names its table and key, or the line where the file stops being TOML, and an entry for a discovered run that sets `command` or `cwd` is named too, since those come from the discovered file.
- A run's folder lives in `~/.castro/runs`, under one folder per herdr workspace and checkout, as the spec's "Storage" has it: `spec.json`, what to run, `request.json`, the last request made of it, `run.json`, its record, and `output.log` and `output.previous.log`.
  The temporary folder was the alternative, but herdr's plugin actions and the agents in its panes may be given different ones.
- A run's pane is the herdr plugin's `run` pane, opened with `plugin.pane.open` and the agent's commands' environment, without the variables herdr sets for each pane itself and those that tell tools an agent runs them, such as `AI_AGENT`, which test runners report differently for, since a run is yours to watch too, and with the run's folder in `CASTRO_RUN_DIR`; the first opens as the runs tab, and each further one splits the largest pane there, across its longer side.
  herdr refuses a split that names its workspace as well as the pane it splits, so a split names the pane alone.
- The wrapper, `src/runs/wrapper.ts`, runs `script -q -F <log>` with pi's shell and the command, records the command's process, and tells readiness from the log's new lines, read every 200 ms, or by asking the port or address every second; an address is ready once it answers at all, with any status, or with a certificate Castro does not trust, as a development server's own, which the check still checks, so it sends nothing to such a server.
  Starting, restarting and stopping, the shortcut's restart included, write `request.json` under the run's lock and send the wrapper SIGUSR1, then wait until its record answers the request; a run whose pane is gone opens a new one.
  The command's process group is that of script's child, which script makes the leader of a session of its own, so stopping reaches the whole command and leaves script to end with it.
- The `runs` tool and the run-end messages are `src/agent/runs.ts`; the agent checks the runs it started every second, and a run's end message is `castro-run`, which the session history searches and the session facts read as a background command's end.
- The global shortcuts are the plugin's `runs` and `restart-run` actions, Ctrl+Option+4, as Rider's Run window is Cmd+4, and Ctrl+Option+R, as Rider's Rerun is Cmd+R.
- The tests are `src/runs/discover.test.ts` and `src/runs/readiness.test.ts`, `test/pi/runs.test.ts` for the tool outside herdr, and `test/e2e/runs.test.ts`, in a throwaway herdr with castro installed: runs in the runs tab, their readiness, the shortcut, stopping, r, the agent's restart, closing a pane, and an agent that starts a run and a group and hears of the run's end.

## 2. The debugger for .NET and Node

- Debug sessions live in the editor server, through nvim-dap, as the specification's Neovim configuration has it, so they outlive the agent's restarts and the editor shows them.
  netcoredbg debugs .NET, and js-debug Node, both pinned in Castro's tool lockfile from their GitHub releases, netcoredbg's own build for Apple silicon included.
  A debug adapter client of Castro's own in the agent was the alternative, but its sessions would end with the agent and the editor would not show them (ADR-0025).
- `debug attach` attaches to a run without restarting it, or to a process by its id, as one the agent started in the background, and `debug detach` leaves it running.
  - A .NET run is attached by its process id, the app's own process under `dotnet run`; a Node run by opening its inspector, as js-debug's attach by process id does.
  - An attached run stays attached across its restarts, by you, the agent or `dotnet watch`: Castro attaches again to its new process and sets the same probes.
  - A `launch.json` configuration runs as a run, as step 1 has it, and the debugger attaches to it as to any other; in the editor, resume starts one under the debugger, as VS Code would, through nvim-dap.
  Launching every run under the debugger was the alternative, but a run then pays for a debugger it rarely needs, and attaching needs no restart.
- `debug probe` sets a probe at a file and line, with the line's text, the expressions to record, or else the locals of its frame, an optional condition, and how many hits, five by default.
  A line that does not hold the text sets the probe on the nearest line that does, and says so, and with none, or two as near, the probe is refused, so a stale line number never probes the wrong line.
  - The editor server records each hit's values and the top frames of the stack, and continues at once, so a hit costs the app milliseconds whether or not the agent is connected; values are cut short, strings at 200 characters, collections at 10 items and objects at two levels deep.
  - The editor server keeps the probe's file loaded, so edits through it, the agent's own included, move the probe with its line; a file changed on disk finds its line again by its text, and a probe whose line is gone says so rather than moving to another.
  - Probes are plain breakpoints that Castro continues itself, for every adapter: netcoredbg has no logpoints, and one way for all keeps the hits the same everywhere.
- `debug exceptions` records thrown exceptions, or only unhandled ones, as a probe records hits: the exception's type and message, the frames and the locals where it was thrown; then the app goes on.
- `debug break` sets a pause: when the app stops there, the agent gets the place, the top frames and the locals, and `debug inspect` evaluates expressions and reads deeper into values, `debug step` steps over, into or out, and `debug continue` lets the app go on.
- Probe hits and exceptions come back in the answers of `debug wait`, which waits for hits, a pause or a time, and of the other actions; those the agent is not waiting for reach it as a message once a second passes without a new one, or a probe reaches its count, so you can reproduce a problem yourself while it waits.
  Each agent gets the hits of its own probes, over its connection to the editor server ([ADR-0020](adr/0020-agents-keep-a-connection-to-their-editor-server.md)), and a continued session those of the session it carries on.
- `debug list` gives the debug sessions, the probes with their hit counts, the pauses, and your breakpoints, and `debug remove` takes off a probe or pause.
- In the editor, the agent's probes and pauses show beside your breakpoints, each with its own sign, a paused app shows its line, and nvim-dap-view shows the session.
  Editor shortcuts toggle a breakpoint, continue, step over, into and out, stop, and open the debug view, as Ctrl+Option chords ([ADR-0019](adr/0019-ctrl-option-chords-rather-than-cmd.md)).
  Stopping detaches from the apps the debugger is attached to, which run on, and ends those it started.
  Sending from the editor adds the current debugger frame, as the specification's "Agent and editor" has it.

### How step 2 is built

- nvim-dap and nvim-dap-view are in the plugin lockfile, nvim-dap at its master branch, since its last tag is from March 2025; netcoredbg and js-debug are in the tool lockfile.
  netcoredbg 3.2 brought its own build for Apple silicon and dropped the Intel one, so `npm run lock-tools` takes, for each Mac, the newest release that has its build, and the lockfile names the release an Intel Mac's file comes from.
  js-debug runs on Castro's Node, and its archive has no `package.json`, so its folder gets one saying CommonJS; without it, Node takes the kind of module the nearest `package.json` above names, as a checkout's `"type": "module"` does for a tools folder inside it.
- The debugger is `nvim/lua/castro/debug.lua`, with `debug_targets.lua`, which finds a run's processes, `debug_marks.lua`, the probes and pauses, and `debug_values.lua`, what a stopped app shows.
  The agent's requests come through `castro.request`, as the editor tools' do, and what the debugger records goes to the agents of the session that asked, through `castro.agents`, which keeps it while none is connected.
- A run's processes are those below its command, from `ps`.
  .NET apps are told by the diagnostics socket every .NET runtime opens in its temporary folder, read with `lsof`, which also gives that folder: netcoredbg finds an app's debugging pipes there, and attaching fails when its own temporary folder differs, as the editor server's may.
  The .NET SDK's own commands, such as `dotnet run` and MSBuild's nodes, and the package managers that run Node scripts are left out.
- A Node app's inspector opens with SIGUSR1, as js-debug's attach by process id opens it, and Castro attaches js-debug to its port; runs get `--inspect-port=0` in `NODE_OPTIONS`, unless they choose their own inspector, so the inspector opens on a free port rather than 9229, where a second app would fail.
- An attachment watches its run's record every second, and looks for new processes every three seconds and whenever one of its sessions ends, so it attaches to the new process after a restart, `dotnet watch`'s included, and the breakpoints nvim-dap sends a new session carry the probes.
- No debug adapter outlives its editor server.
  nvim-dap starts an adapter that serves over a port, as js-debug does, in a session of its own, and stops it only as its debug session closes, which an exit alone never does: the editor server ends its debug sessions as it exits, as stopping debugging does, and js-debug loads `debugger/exit-with-parent.cjs` first, which ends it once the editor server is gone, as after a crash.
  Adapters over standard input end as it closes, and Delve and CodeLLDB serve one session and end with its connection.
- Castro wraps nvim-dap's Session:
  - its breakpoints requests carry the probes and pauses of each file beside your breakpoints, one breakpoint a line; where several share a line, the breakpoint has no condition, and Castro decides each one's at the stop, yours with its hit condition and log message;
  - a stopped event is Castro's to look at first: a stop at a probe records the hit and goes on without nvim-dap hearing of it, and Castro's own requests are answered without nvim-dap's listeners, so neither your cursor nor the debug view moves;
  - a stop for the agent goes on to nvim-dap with its focus hint, so your cursor stays, and Castro shows the line with a sign of its own;
  - exception filters are taken at the request, since nvim-dap-view sends its own after every session's configuration, and the agent's are added to yours.
- The agent's side is `src/agent/debug.ts`, the tool and the messages, and `src/agent/debug-format.ts`, how answers read; an agent registers the sessions it has worked in with the editor server, so a continued session gets the hits of the probes the one before it set.
- The editor's keys are Ctrl+Option+8 to toggle a breakpoint, as Rider's Cmd+F8, Ctrl+Option+Shift+R to resume, as Rider's Cmd+Option+R, Ctrl+Option+N, Ctrl+Option+Shift+I and Ctrl+Option+Shift+U to step over, into and out, Ctrl+Option+2 to stop, as Rider's Cmd+F2, and Ctrl+Option+5 for the debug view, as Rider's Cmd+5.
- The tests are `test/nvim/debug.test.ts`, the debugger against a real Node app and a real .NET app, with a stand-in for a run that restarts, `test/pi/debug.test.ts`, the tool in an installed Castro, `test/e2e/runs.test.ts`, an agent in herdr attaching to a run it started, and `src/agent/debug-format.test.ts`.

## 3. Commands under the debugger

- `debug run` runs a command under the debugger, with the agent's probes set before it starts, above all a test, since tests are how the agent checks most changes.
  - `dotnet test` runs with its test host waiting for the debugger, as VSTest's `VSTEST_HOST_DEBUG` and Microsoft.Testing.Platform's wait for attach provide, and Castro attaches, sets the probes and lets it go on.
  - Node commands, such as Vitest, Jest or `node --test`, run with js-debug's auto-attach, which follows every Node process the command starts.
- The command runs as the tool's call, with bash's environment, and the key that moves bash's command to the background moves it too, as `background` starts it there; its answer carries its output's last lines, the processes the debugger followed, and the hits.

### How step 3 is built

- `debug run` asks the editor server for the command's environment, runs the command through bash's own code, `runCommand` in `src/agent/background-tools.ts`, so its output, how it is cut, its timeout and the move to the background are bash's, tells the editor server its process as it starts, and once it ends asks which processes the debugger followed.
  That answer comes over the same connection as the hits, after every one the command's processes had, so the tool's answer carries them all.
- Node: the editor server launches js-debug with `console: "integratedTerminal"` and takes js-debug's request to run the program in a terminal itself.
  The request's environment, js-debug's bootloader in `NODE_OPTIONS` and `VSCODE_INSPECTOR_OPTIONS`, goes to the agent's command, and its answer is the command's process, which js-debug watches to end with it.
  Each Node process the command starts, through any shell or package manager, opens its inspector and waits for js-debug, which follows it in a session of its own, a child of the command's, that nvim-dap starts with the probes set.
  js-debug's `node-terminal` type was the alternative, but it needs VS Code's own API, which the standalone adapter lacks.
- .NET: the command's environment has `VSTEST_HOST_DEBUG` and `VSTEST_DEBUG_NOBP`, and `TESTINGPLATFORM_WAIT_ATTACH_DEBUGGER`, so VSTest's test host and Microsoft.Testing.Platform's test apps wait, checking every second, until a debugger attaches.
  The editor server looks through the command's processes every 500 ms and attaches netcoredbg to each .NET app among them, as to a run's; netcoredbg attaches at `configurationDone`, after the breakpoints, so the probes bind before a test runs.
  Microsoft.Testing.Platform breaks once the debugger is attached, which netcoredbg reports as a pause, so the editor server lets a stop whose stack is in a wait for the debugger go on itself.
  Other .NET apps a command starts are attached once they are found, so code they run in their first moments goes without probes.
  .NET's diagnostics port, which can hold any app at its start, was the alternative, but it holds the SDK's own processes too, and MSBuild's nodes and the compiler server, which outlive the command, would carry it into later builds.
- A .NET process the debugger cannot attach to stops the command, as stopping debugging in the editor does, since a test host would wait for the debugger forever, and so does an editor server that stops while the command runs; the agent hears why in the answer, or as a message for a command in the background.
- The answer leaves out what the debugger makes Node print: `Debugger attached.`, `Waiting for the debugger to disconnect...`, and the error js-debug's bootloader prints in `node --test`'s own process, which has no inspector in any Node version, while the test files' processes have one.
- A background command's line in the background tool gives its process while it runs, so the debugger can attach to one by its id.
- The tests are `test/nvim/debug.test.ts`, `node --test`, Vitest on TypeScript, and `dotnet test` on VSTest and on Microsoft.Testing.Platform, each with a probe set before it runs, and stopping debugging while a command runs; `test/pi/debug.test.ts`, the tool in an installed Castro running a test, a command that fails, one moved to the background, where the debugger follows it to its end, and one whose editor server is killed; and `src/agent/debug-format.test.ts`.

## 4. The browser

- Castro opens a browser of the project's own: the Chrome you have installed, or Chrome for Testing from the tool lockfile where you have none, with a profile in the project's Castro folder, so logins stay, and remote debugging on a free local port.
  It runs unseen, unless the agent or you show it, which starts it again as a window on the same profile, to log in or watch, with its tabs and its cookies, the session's own too; `ui show` and `ui hide` do it for the agent, and `/browser` and `/browser hide` for you.
  Your own Chrome profile was the alternative, but Chrome refuses remote debugging on it, and the agent would act in your tabs.
- Every agent of the project shares the browser, each with a tab of its own, and it runs while one of them holds it: the last agent that used it stops it as it quits.
- The `ui` tool drives it through Playwright's core library, connected over the Chrome DevTools Protocol:
  - `ui open` opens an address;
  - `ui look` gives the page as Playwright's snapshot for AI, its elements with references;
  - `ui act` clicks, types, selects, presses keys and scrolls, on an element by its reference, waiting until it can, as Playwright does, and answers with the page as it then is;
  - `ui screenshot` gives an image, for when the look matters;
  - `ui logs` gives the console's messages and the failed network requests since the agent last asked;
  - `ui evaluate` runs JavaScript in the page, as to read its storage, and `ui show` and `ui hide` show the browser and make it unseen again.
  Chrome DevTools MCP or agent-browser, each a program of its own, was the alternative, but each brings its own tools and lifetime, and `ui` keeps one shape for the browser and phones.
- The front end's code takes probes like any other: `debug attach` with `browser` attaches js-debug to the same browser, which maps its scripts to the source files through their source maps, so a probe on a `.tsx` line works as one on a C# line.

### How step 4 is built

- The browser is `src/browser/browser.ts`, with `chrome.ts`, which finds the Chrome to run.
  Its folder in the project's Castro folder holds Chrome's profile, its record, `browser.json`, with Chrome's process, its port and whether it is shown, what Chrome wrote, and a file for each agent holding it.
  - Chrome starts detached from the agent, with `--remote-debugging-port=0`, so it takes a free port and writes it into the profile's `DevToolsActivePort`, and `--headless` while unseen; the agents of the project find it by its record, and start it under the folder's lock.
  - It runs with `--use-mock-keychain`, so cookies are encrypted with a key of Chrome's own rather than one in your keychain: Chrome for Testing asks before it reads the keychain, in a dialog an unseen Chrome may never show, and a Chrome whose home folder has no keychain, as in the tests, waited forever on its first request.
    The profile is the project's alone, in a folder only you can read.
  - Showing or hiding the browser starts Chrome again, since a Chrome cannot leave headless mode; Castro takes every cookie, the session's included, which Chrome keeps only while it runs, sets them in the new Chrome before its tabs open again at their addresses, and the agents find their tabs by their place or address.
  - Each agent that connects writes a file named by its pid, and as it exits it removes it and stops Chrome with SIGTERM unless another live agent holds it; an agent a restart replaced keeps its pid, and finds its file as it starts.
    Stopping the browser after a while unused was the alternative, but nothing would be left running to do it, as no background service runs (ADR-0011).
- Playwright's core library, `playwright-core`, is a dependency the bundle leaves out: bundled, it fails on reading files beside its own through `__dirname`, which an ES module lacks, so the build copies it into the package's `node_modules` with what it depends on, which is nothing, and the agent loads it with `createRequire` only when the `ui` tool or the debugger needs the browser (`src/unbundled.ts`).
- Chrome for Testing is a tool of the tool lockfile, its newest Stable release from Google's JSON API, whose archives `npm run lock-tools` downloads and hashes, since Google publishes no hashes; it is installed the first time a project needs a browser on a Mac without Google Chrome.
- The `ui` tool is `src/agent/ui.ts`, connected to the browser over the Chrome DevTools Protocol with `connectOverCDP`, which leaves Chrome running as it disconnects.
  - The agent acts in a tab of its own, the one it opened or went to, and in the tabs its actions open; the tab Chrome opens with is the first agent's.
  - `look` is `page.ariaSnapshot({ mode: "ai" })`, and an element's reference is `page.getByRef`; a reference the page no longer has is refused at once rather than waited on, and an action waits 10 seconds for its element by default.
  - An action answers once what it started settles: the requests it made, five seconds at most, and a navigation's load; then it gives what changed on the page since the agent last saw it (`src/browser/snapshot.ts`), the lines that are new or changed with the elements holding them, and the elements that went, or the whole page after a navigation or where most of it changed, with how many errors, warnings and failed requests the logs gathered meanwhile.
    Lines are matched by their text, without the mark of the focused element, which moves with every action, and a change inside an element without a reference of its own, as an option's or a text's, marks the element holding it.
  - Dialogs an action opens are accepted, or dismissed as it asks, and its answer says what they said; in an unseen browser, the agent's other dialogs are accepted and logged, as no one could answer them, and in a shown one they are yours.
  - The logs are the console's messages, uncaught errors, failed requests and answers of 400 and above, of the agent's tabs; Chrome's own console line for a failed request is left out, since the request's entry says it better.
  - A screenshot goes through pi's image resizing, as images the read tool gives do.
- Front-end probes: `debug attach` with `browser` starts the browser if it does not run and asks the editor server to attach js-debug to it, `pwa-chrome` attach to its port, which takes every page in a session of its own; the editor server follows the browser's record every second, so a new Chrome, as after showing or hiding it, gets the debugger as a run's new process does, and a browser that stopped ends the attachment.
  - js-debug maps a script's address to a file under its web root, so a dev server's `/src/App.tsx` is the web root's `src/App.tsx`, and only the folder the dev server serves makes that right: Castro takes the folder of the package that uses a front end's dev server or framework, such as Vite, Next.js or Angular's builder, or the one the agent names with `root`, and the answer names the checkout's other front ends (`src/browser/web-root.ts`).
  - js-debug's own path overrides for webpack's source maps come with that web root, and Turbopack's project with the nearest folder holding a lockfile, as Next.js finds it.
  - The attach keeps the network cache on, which js-debug's attach turns off by default, since it would slow the app.
  - A hit in the browser names the page's session, and leaves out a plain function's `this`, which is the window.
- The tests are `src/browser/browser.test.ts`, who holds the browser and when it stops, `src/browser/snapshot.test.ts`, `src/browser/web-root.test.ts` and `src/agent/ui.test.ts`; `test/nvim/debug.test.ts`, a probe on TypeScript bundled with a source map, served from a folder of its own by `test/support/static-server.ts`, followed as the browser starts again; and `test/pi/ui.test.ts`, the tool in an installed Castro opening, looking, acting, reading the logs, taking a screenshot and evaluating, with the browser stopped as the agent quits, and the debugger attached to the browser through the tool, with a probe's hits.

## 5. Phone apps

- Experiment 5 came first, as the specification's [findings](SPEC.md#findings) have it: .NET Meteor 6.2.8's debugger debugs the work MAUI app, which is on .NET 10 and so on Mono, on an Android emulator, so MAUI apps take probes through the `debug` tool.
- Phone runs take the debugger as every other run does: the app starts with Mono's debugger agent listening, and Castro's build of Meteor's debugger attaches to it while it runs, and leaves it running as it detaches.
  Meteor as it is, which starts the app under the debugger and ends it on detach, was the alternative.
  An iOS app's runtime takes a debugger only as it starts, so attaching to an iOS app starts it again, connecting to the debugger.
- A project that builds an app whose target frameworks include `-android` or `-ios` gets a run configuration per phone platform, such as `dotnet:App/android`, which builds, installs, starts and follows the app on the device the run file's `device` names, or else the one running; the run's pane shows the app's log, and the run ends when the app does.
- Android goes through adb, from the Android SDK MAUI already uses; iOS through Xcode's `simctl` for simulators and `devicectl` for iPhones, with AXe, pinned in the tool lockfile, for the screen of both.
  AXe is GPL-3.0, so Castro runs it as a program of its own and includes none of its code.
  idb was the alternative for iOS, but it reads the screen only on simulators.
- The `ui` tool gains phones, through its `device`:
  - `ui devices` lists emulators, simulators and phones, and starts an emulator or simulator;
  - `ui look`, `ui act` and `ui screenshot` work on a phone as in the browser, over Castro's own layer on adb's `uiautomator dump` and `input`, and on AXe's accessibility tree and input, which waits for the screen to settle and acts by reference;
  - `ui open` starts an app or opens a deep link, and `ui logs` reads the app's log, logcat by the app's process or a simulator's log by the app;
  - `adb reverse` lets an Android phone reach the project's runs on the Mac at the same address.
- The phone part of `ui` is offered only in projects with a phone app.

### How step 5 is built

- Castro's build of Meteor's debugger is `build/meteor-debugger.ts`, run by `npm run build`, which now needs the .NET SDK, as CI's Macs have it.
  - Meteor cannot be built whole from its sources: its profiling code comes from a fork of Microsoft's diagnostics tools that builds only with Microsoft's own build kit and package feeds.
    So the build compiles only the two assemblies Castro changes, against Meteor's release's own profiling assemblies: `DotNet.Meteor.Debugger.dll`, with an attach request and a disconnect that detaches (`build/meteor/meteor-attach.patch`), and `Mono.Debugging.Soft.dll`, which takes an agent's start event without its main thread (`build/meteor/mono-debugging-vm-start.patch`).
  - Their sources are Meteor's 6.2.8 tag and its `Mono.Debugger` fork at the commit the tag pins, archives checked against their SHA-256 in `build/meteor/sources.json`; NuGet restores from nuget.org alone, whatever your NuGet settings say, in locked mode against `build/meteor/locks`, which `node build/meteor-debugger.ts --lock` writes again.
  - The two assemblies go in the package's `debugger/meteor`, with Meteor's and Mono.Debugger's MIT notices; a build of the same sources, patches, locks and SDK is kept in `.build/meteor`, so a build takes seconds after the first.
- Meteor's release is the tool lockfile's `meteor`, pinned at its 6.2.8 release rather than its newest, which debugs CoreCLR alone; a GitHub tool may now name the release to lock.
  A tool's `overlay` names a folder of Castro's package whose files go over the tool's as it installs, into a copy of the tool's folder named after the tool's and a hash of those files, so every build of them installs once and pruning keeps it with its tool (`src/editor/tools/install.ts`).
  The debug adapter runs on your `dotnet`, any from 6 on, which a MAUI project needs anyway.
- The attach request connects to an agent that listens (`connect`, Android), listens for an app that connects as it starts (`listen`, iOS simulators), or connects to an app that waits for the IDE's command (`handshake`, for iPhones, unused yet).
- A phone app's run is `castro __phone-run android|ios --project … --framework …` (`src/phone/phone-run.ts`), discovered from a project file whose `OutputType` is `Exe` and whose target frameworks, followed through properties and `Directory.Build.props` whatever their conditions, include `-android` or `-ios`, the newest .NET's for each (`src/runs/sources/maui.ts`).
  A MAUI app's launch profiles, which are Visual Studio's on Windows, are left out.
  The run wrapper gives its command the run's folder in `CASTRO_RUN_FOLDER`, where the runner writes `phone.json`, how the debugger reaches the app.
  - Android: `dotnet build -t:Install` on the device, `debug.mono.extra` set to the agent's port with `server=y` and `debug.mono.env` to `suspend=n`, the app started, the port forwarded with adb, and both properties cleared once the app's agent listens, as `/proc/net/tcp` shows its user id there, so no other app takes them.
    Each app's port is near 10000, chosen by its id where it is free on the Mac and on the device, so two apps never share one.
    The runner prints the app's logcat by its process until the app is gone twice in a row, keeps the device reaching the project's ready runs at the same ports with `adb reverse`, and stops the app when the run stops.
  - iOS: `dotnet build` for the simulator's or iPhone's runtime, the app installed with `simctl` or `devicectl`, and started with its console, which is the run's output.
    The debugger writes `phone-debug.json` and sends the runner SIGUSR2, and the app starts again with `__XAMARIN_DEBUG_HOSTS__` and `__XAMARIN_DEBUG_PORT__`, so its runtime connects to the debugger listening there.
  - A project named through a link, as `/var` is `/private/var`, is built by its real path, since MSBuild otherwise finds its files twice.
- The editor server attaches to a phone run by its `phone.json`, with Meteor as the `meteor` adapter, and names the app and its device in hits; Meteor claims no `configurationDone`, so nvim-dap sends none.
- The phone part of `ui` is `src/phone/phone-ui.ts`, offered when the checkout has an Android manifest, an Xcode project or a MAUI app's platform folders (`src/phone/phone-apps.ts`), as the `ui` tool registered again when the session starts.
  - The screen is read into one tree for both platforms (`src/phone/screen.ts`): Android's from `uiautomator dump`, without the system UI's windows, and iOS's from AXe's `describe-ui --minimal-keys`, in a second rather than six.
    Each element shown gets a reference kept by its role, its id or name and its place, so it keeps its reference while it stays on the screen, and an action finds it again on the screen as it is, waiting until it is enabled.
  - An action answers once two reads agree, four seconds at most, with what changed, as the browser's do.
  - uiautomator reads a screen only once it stops changing for a second; an app that keeps redrawing is read again twice, then said to be.
  - Android types ASCII alone through `input text`; a field is cleared with the delete key for each character it holds.
  - A dozing Android phone is woken before its screen is read.
  - An iPhone's log is not read: its app's output is its run's.
- The tests are `src/phone/screen.test.ts`, the phone sources in `src/runs/discover.test.ts`, the overlay in `src/editor/tools/install.test.ts` and `prune.test.ts`, and `test/nvim/phone.test.ts`, which runs only where `CASTRO_TEST_ANDROID` names an Android device and `CASTRO_TEST_IOS_SIMULATOR` a simulator, since GitHub's Macs run no Android emulator: a MAUI app from the SDK's template with `test/fixtures/phone` over it, run as its run configuration does, attached to, probed, left running and attached to again, and driven by the `ui` tool's phone part.
- Debugging an app on an iPhone is not built: it needs the app's runtime listening over the device's tunnel, untested without an iPhone in Developer Mode, so attaching to an iPhone run says so.

## 6. Debuggers for Python, Go and Rust

- debugpy debugs Python, in the project's own interpreter, Delve debugs Go, and CodeLLDB debugs Rust, C, C++ and the other languages LLDB knows, all through the same `debug` tool, attached to runs and processes, and following commands under the debugger.
- Each is pinned in the tool lockfile: debugpy and CodeLLDB as their releases publish them, and Delve, which publishes no builds, at a version the project's own `go` builds.
- A Python process takes the debugger as it runs, without starting again, as a Node process does: every Python process of a run has Castro's hook, which starts debugpy as the debugger attaches.
  Attaching debugpy to a process without it, through LLDB, as debugpy's own attach by process id does, was the alternative, but it needs macOS's permission to debug and stops the process for a moment in native code.
- Go and native programs are attached by their process id, through macOS's debugserver, which asks for your password the first time in a while unless developer tools access is on (`sudo DevToolsSecurity -enable`); an attach that fails says so.
- In a command under the debugger, every Python process waits for the debugger at its start, as .NET's test hosts do, and the programs `go test`, `go run` and `cargo` build start stopped at their first instruction until it attaches, so probes apply from their start in every language.
- A run's programs that the debugger attaches to are those the project builds: Go's, from the project's folders or `go run`, and native ones from the project's folders, as Rust's in `target/`, but not programs a package installed, as esbuild's in `node_modules`, or the tools that run them.
- `launch.json`'s Python, Go and LLDB configurations become run configurations too, as .NET's and Node's are.

### How step 6 is built

- The debugger meets the processes it debugs in a folder only you can open, `/tmp/castro-<uid>/debug`, or `CASTRO_DEBUG_DIR`, as tests set it, through files named by each process's id: what a process says as it waits for the debugger, the editor server's answer, and the port a Python process's debugpy listens on.
  A request makes a process load code, so a process takes one only from a folder that is yours alone.
- The Python hook is `debugger/python/sitecustomize.py`, which the run wrapper puts first on `PYTHONPATH`, with the folder, so Python imports it as it starts; it then imports the `sitecustomize` it hides, if another is on `sys.path`.
  - In a run, it takes SIGINFO, which macOS's processes otherwise ignore, as the editor server's signal to read its request, which names debugpy's folder, and starts debugpy listening on a free port; attached again, as after a detach, it answers with the same port, where its debugpy still listens.
  - In a command under the debugger, where `CASTRO_DEBUG_WAIT` is set, each Python process says it waits, takes the editor server's answer, and waits until the debugger attached, a minute at most, then runs on without it; tools that manage Python's packages, such as pip, Poetry and tox, and code given with `-c` go on at once, but for the workers multiprocessing and pytest-xdist start that way, as uvicorn's `--reload` runs its server in one, which a run's attach takes too.
  - debugpy runs in each process on its own, with its adapter in an environment without the hook, and follows no child process, since each waits for the debugger itself.
  - It never stops a process: whatever goes wrong, the process runs on without the debugger, and an interpreter too old for debugpy says so.
- debugpy is the tool lockfile's `debugpy`, from PyPI, whose pure wheel serves every Python debugpy supports, 3.10 and later, on both Macs; `npm run lock-tools` takes its newest release and the SHA-256 PyPI records.
  The editor server attaches with `justMyCode` off, so a probe in a library's file is hit too, and counts debugpy's `userUnhandled`, an exception your code let a library catch, as a web framework catches a view's, as unhandled.
  Conditions are Python's, asked as `bool(...)`.
- Delve is the tool lockfile's `delve`, a Go module at the version Go's proxy names newest, built by `go install` into Castro's tools folder, where go checks it against Go's checksum database; settings that skip that check for private modules are left out of the build.
  Its server, `dlv dap`, attaches to a Go program by its process id; its exception filters, a panic nothing recovers and the runtime's fatal errors, count as exceptions thrown and unhandled.
- CodeLLDB is the tool lockfile's `codelldb`, its release's VSIX for each Mac, run as `adapter/codelldb --port`, which attaches to a native program by its process id; CodeLLDB stops on every C++ exception thrown by default, which Castro turns off, as it would halt an app the agent attached to.
  An adapter that loads LLDB first takes a few seconds to listen, and js-debug's, started for each debug session, starts slowly on a busy Mac, so nvim-dap waits 30 seconds for js-debug's, Delve's and CodeLLDB's servers, and a server that never listens fails its attach or command at once with why, which nvim-dap would only notify.
- A run's Go and native programs are found by their executables, the first file `lsof` lists as text for each, and Go's by `go version`, which reads a program's build information; a native program under a Cargo `target/` folder is debugged as Rust.
- In a command under the debugger, `GOFLAGS` gets `-exec` naming `debugger/go-exec`, after the command's own flags, with `-count=1`, since a cached test result runs nothing, and Cargo's runner for both Macs names `debugger/cargo-runner`.
  `GOFLAGS` also gets `-toolexec` naming `debugger/go-compile`, since `GOFLAGS` takes no value with a space, such as `-gcflags=all=-N -l`: it has the compiler build without optimizations and inlining, as `dlv test` would, and the linker keep the debug information `go test` and `go run` otherwise leave out; it adds to the compiler's and the linker's version lines, by which go's build cache keys what they build, so those builds never stand in for yours.
  A run's Go programs are built as its command builds them, since a run may build what you ship, so Delve reads fewer of an optimized build's variables.
  Both run `debugger/run-suspended`, which says it waits, and once the editor server answers, execs into LLDB's `darwin-debug`, from the Xcode or command line tools `xcode-select` names, which hands over its process's id through a socket the editor server listens on and starts the program in its own place, stopped at its first instruction.
  The program is the same process as the helper, so it keeps the command's output and gives the command its exit status, and the editor server attaches to it once `ps` shows the process is the program; `darwin-debug` clears the terminal first, so its `PATH` starts with a folder whose `clear` does nothing.
  Where the editor server answers with why it cannot attach, or not at all, the program runs without the debugger, saying so; a program the debugger then cannot attach to would wait forever, so it is ended, and the command sees it fail.
- The answers name the processes a command's debugger followed by kind, .NET, Python, Go and native, beside js-debug's Node processes.
- The tests are `test/nvim/debug.test.ts`: a Python app's run attached as it runs, probed where a condition holds, its exception recorded, detached and attached again; `python -m unittest` with a child process and a spawned multiprocessing worker, each waiting for the debugger, and which processes given their code with `-c` are taken; and, where developer tools access is on, as on GitHub's Macs, a Go and a Rust app's run attached and probed, and `go test` and `cargo test` under the debugger; the editor server's exit and death, which end js-debug's server; `src/runs/discover.test.ts` for the launch configurations, and `src/runs/wrapper.test.ts` for a run's environment.
  CI sets up Go at the version the Go fixture's module names; Python and Rust come with GitHub's Macs.
