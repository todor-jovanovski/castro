# Phase 3 plan

Status: all six steps, accounts and account lists, switching, the limit prompt, edits through the editor, checkpoints and review, and ask before editing, are built, and the phase was reviewed as a whole; its steps are released together.

Phase 3 is "edits and review" in [SPEC.md](SPEC.md#phase-3-edits-and-review), with per-project accounts brought forward from Phase 5 as its first steps, at your request, since work and personal code already share one Castro.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Steps

Each step is implemented whole and merged before the next, as [AGENTS.md](../AGENTS.md) describes; at your request, the whole phase is reviewed once step 6 is done, and steps 1 to 6 are released together.
Accounts come first, so that work code reaches only work's accounts from the start of daily use.

1. Accounts and account lists: several accounts per provider, the default account list and the lists of folders in `config.toml`, `/login` naming an account and choosing its list, `/account`, and keys from the environment and `models.json` as accounts.
2. Switching: `/model` listing the models under each listed account, a switch taking effect at once, at the end of the turn or through a handoff, the account in the status line, and usage per account.
3. The limit prompt: the `/model` picker opened for you when the session's account hits a limit.
4. Edit and write tools that go through the editor server for open files and straight to disk otherwise.
5. A checkpoint at the start and end of every turn, review by turn, session or task in diffview, and reverting hunks, files and whole turns to a checkpoint.
6. The "ask before editing" switch.

## 1. Accounts and account lists

- Each account is a provider of its own in pi, as [ADR-0024](adr/0024-each-account-is-a-provider-of-its-own.md) has it: Castro wraps pi's provider for the service under the account's id, so pi logs it in, refreshes it and keeps its login in `auth.json` under that id.
  The account's id never changes, such as `anthropic-2`, and sessions record it; its name is yours, and lists use it.
  One `auth.json` per account was the alternative, but agents on two accounts at one provider would share the one file pi rewrites as it refreshes tokens.
- Account lists live in `~/.castro/config.toml`, under `[accounts]`: the default account list, and a list for each folder that has one, such as `"~/projects/work" = ["work-claude"]`.
  The nearest folder with a list wins, so `~/projects/work/client-x` can override `~/projects/work`.
  A folder matches the project's main checkout, not a worktree's path, so a task's worktree made outside `~/projects/work` never falls back to the default list.
  A file of their own, `~/.castro/accounts.toml`, was the alternative; lists in each project's Castro folder were another, but they cover one project, not a folder of projects.
- A folder without a list of its own uses the default account list, which starts with the accounts you had before lists existed, so your Anthropic login keeps working everywhere without setup.
  A work account is used only where a list names it.
  Any account in a folder without a list was the alternative, but personal code would use up a team's quota; asking in each new folder was another, but it asks too often.
  What this leaves to you: a work folder you never list uses the default list.
- A process makes only its folder's listed accounts usable: every other account resolves no credential there, so its models are offered nowhere, not even to `--model`.
- `/login` names the account it adds, suggesting a name from what the provider says of the login, such as the email's domain and the plan, or else the provider's name, so the usual login is one Enter.
  Names chosen by Castro, such as `todor@company.com (Claude Max)`, and numbered ones, such as `anthropic-2`, were the alternatives, but names in `config.toml` should mean something and stay put.
  The Anthropic login you have becomes the account `anthropic`, in the default list, without a question.
- `/login` then asks which list the account goes in: the folders from the project's checkout up to your home folder, the nearest with a list first, the default list, or none for now.
  A folder getting its first list holds only the new account, so choosing `~/projects/work` also keeps your personal account from work code; an existing list gets the account at its end.
  Always the default list was the alternative, but every project could use a work account until you listed it elsewhere; always the project's own folder was another, but each work repository would need its own list.
- `/login` for a provider where you have an account asks whether to log in to that account again, as when its login expired, or to add another.
  Which account a login is comes from what the provider says of it, its user and organization, or from the key itself: a login to an account you have renews it rather than adding it again, whichever you chose, and a subscription login to another account than the one you log in to again asks whether to add it instead.
  The provider picker says so under its list, since pi's picker reads as configuring the one login a provider has.
- `/account` manages accounts: every account with its provider, its kind (subscription or API key) and the lists that name it, where you rename one, log out, add it to or remove it from the current folder's list, and reorder that list.
  Renaming updates the lists that name it.
  No command, with lists edited by hand, was the alternative, but nothing would rename an account safely; `/login` doing it all was another, but logging in and managing are different things.
- A key from an environment variable, such as `ANTHROPIC_API_KEY`, or from `models.json`, is an account of its own, named after where it comes from, such as `ANTHROPIC_API_KEY` or `models.json: openrouter`, usable only where a list names it, and in the default list if you had it before lists existed.
  `/account` shows it, but you cannot rename it or log it out, since Castro does not own it.
  Ignoring such keys once any list exists was the alternative, but a key set on purpose, as by a work repository's `.envrc`, would stop working without a word; using them everywhere, as pi does, breaks ADR-0009's promise for the keys people set by hand.

### How step 1 is built

- Castro keeps the accounts it manages in `~/.castro/accounts.json`: each login's id, the provider it is at and its name, and the ids of accounts you logged out of, which are never given again.
  A login's credential stays in pi's `auth.json` under its id, which Castro's `/login` writes and its log out removes under the lock pi takes for the file.
- A provider's first login keeps pi's id of the provider, so the Anthropic login you had stays `anthropic`; the next ones are `anthropic-2` and so on.
- A key pi finds without a stored login, from an environment variable or `models.json`, gets an id of its own for pi's built-in providers, such as `anthropic-env`, so pi's own `anthropic` never falls back to it.
  Its account is named after where it comes from, so one key two providers read, such as `OPENCODE_API_KEY`, is one account in the lists.
- An account's provider wraps pi's provider for the service: it hands the service its requests with the service's own id, since pi-ai treats some providers by their id, as GitHub Copilot's headers, and labels the answers with the account's id, so the session records which account answered.
  In the transcript it sends, the account's own answers are the service's, and those of pi's own account there are another's, so thinking and its signatures never cross accounts.
- As pi loads Castro, the accounts' providers stand on pi's providers as pi-ai builds them, so a session recorded on one is restored; as the session starts, Castro takes pi's providers as the runtime composed them, with `models.json` and the catalog pi fetches, builds the accounts' providers on those, and replaces pi's own provider for a service with one that offers no models and resolves nothing where its login is not listed, or where it would fall back to a key.
  It gives pi's provider back as pi reloads its extensions, so the next load finds it as pi made it.
- The first time Castro runs with accounts, every login and key you had becomes an account in the default list, which it writes into `config.toml`.
  A login it did not make, as one `castro import` brings, joins the default list too, as you had it before lists existed; a key that appears later does not, and an agent says once that no list names it.
- Castro takes `/login` and `/logout` over in the message editor's submit, which also takes them as autocomplete completes them, and on Enter while the session still starts; `/logout` logs out one of your logins, as `/account` does.
- `/login` uses pi's own login dialog, so a subscription login opens the browser and a key is entered as in pi.
  It suggests a new login's name from what the provider says of it: the email's domain, or `personal` for a mail provider's, and the plan, as `company-max`, from Anthropic's profile endpoint, which Claude Code reads, or a Codex login's token; otherwise the provider's id.
- Locking an account needs the session to move off it, so the session's account rules of step 2 come with step 1: a new session moves to the listed account at its model's provider without a word, a resumed one is told, and asked when its provider has no listed account.
- While `config.toml` cannot be read, no account is usable, since which are listed is unknown.

## 2. Switching

- A new session takes the first account in its folder's list at its model's provider, and a session keeps its account until you choose another.
  A resumed session keeps its account if the list still names it, and otherwise takes the first listed account at its provider, or asks when there is none.
  Following the list on every turn was the alternative, but editing `config.toml` would move running sessions and lose their prompt caches unannounced.
- `/model` lists the models under each listed account, a subscription or an API key, with its provider and, for a subscription, its limit window closest to running out; picking a model under another account moves the session to that account, and one under its own account changes only the model.
  The session's model is selected first, so the same model on another account is one key down.
  Its key, Ctrl+L as pi has it, and the keymap's global shortcut to switch account open the same picker; Ctrl+P cycles pi's scoped models as before.
  An account picker of its own beside pi's model picker was the alternative, but changing both would take two steps.
- A switch takes effect at once while the agent is idle and at the end of the turn while it runs; with a large context it hands off to a continued session on the new account instead, since a switch loses the prompt cache and reading a large context again costs most.
  Always handing off was the alternative, but even a quick switch with a small context would start a new session.
- The status line shows the session's account beside its model, and its limit windows are that account's.
- Usage is recorded per account: agents read each account's limit windows from its responses and ask the provider's usage endpoint with that account's login, and `/usage` shows every subscription account by name.

### How step 2 is built

- Castro takes `/model` over in the message editor's submit, as it does `/login`, and pi's model key, Ctrl+L or yours, in the terminal's input while the message editor has your keys.
  The global shortcut to switch account, Ctrl+Option+Shift+M, M for model, runs the herdr plugin's action, which focuses the Castro agent you are in, or else the one the switch between the editor and the agent goes to, and asks it over its session's socket to open the picker; an agent with a dialog open says so instead.
- The picker takes pi's model selector's place and look: a row for each model under each account, grouped by model, the session's model first, then the default model, then the rest by provider, and each model's accounts in the list's order after the session's own.
  A row shows the account's name, its provider and kind, a subscription, another login or an API key, and a subscription's limit window closest to running out; the selected row shows every window with when it resets.
  It searches by model, provider and account, Tab shows the session's scoped models, as pi's does, and it refreshes the model catalogs and asks the listed subscriptions' usage endpoints as it opens.
- `/model` followed by a model's id after its provider's id or its account's name takes that account's model without the picker; its id alone, or after its service's id, takes it on the session's account where it has it, or else the first the list names.
- pi's save key, Ctrl+S, makes a model the default in pi's settings, under pi's lock, by its service, as `anthropic`, rather than its account, so a new session, unless castro was started with `--model`, takes the default model on the first account its folder's list names at that service.
- A switch hands off while handoffs are automatic and the context is past the idle handoff's size, `idle-threshold`, which the threshold caps: the size Castro already renews before a prompt cache expires, which a switch loses the same way.
  Past the threshold itself, which a run's end hands off at, an idle session hardly ever is.
  The handoff is written on the account whose cache holds the context, and the continued session goes on with the new account; a switch whose handoff does not happen, as when Esc cancels it, moves the session itself.
- A switch chosen while the agent works waits for the turn to end, or for a dialog open as it ends to close; a later choice replaces it, and one chosen during a handoff is refused.
- The status line names the session's account beside its model; `/usage` names each subscription by its account beside its provider, and shows those the folder's list does not name with what other agents learned, since no agent there uses their logins.

## 3. The limit prompt

- When the session's account hits a limit, Castro opens the `/model` picker for you, headed by what ran out and when it resets, such as "work-claude hit its 5-hour limit, which resets at 15:00"; picking a model under another account continues the turn there, under the handoff rule, and Esc leaves the session stopped, as today.
- Waiting for the reset and resuming then stays in Phase 5, with the rest of usage, since it needs a timer that outlives the agent.
  All of it now was the alternative, and nothing now was another, but this is when you most need to switch, and the picker it reuses is built in step 2.

### How step 3 is built

- A failed answer hit a limit of its account when the response it came in says so in its headers, told by their names rather than the provider's id, so a gateway that copies them counts too: Anthropic's unified status `rejected`, with the claim naming the window that ran out and its reset, or Codex's windows at 100% on a refused request.
  Otherwise its error's words tell it: ChatGPT's usage limit with its reset, a spent quota, allowance or credit, which pi too counts as account limits, or a wait the provider asks for past the minute pi waits.
  A refused request without such a sign, as an API key's per-minute rate limit, stays pi's to wait out and retry.
- A weekly limit of one family of models, as Anthropic's `seven_day_opus`, binds only the model asked for, so the account's other models stay usable and the picker says so.
- Castro replaces the failed answer's error, as pi lets an extension replace a message as it ends, with what ran out and when it resets, such as "work-claude hit its 5-hour limit, which resets at 15:00, in 2h 13m", in words pi's retry does not match, so pi does not ask a spent account three more times first; the provider's own words go to Castro's log.
  This holds in every mode, `-p` included.
- The account's limit windows record that it reached a limit, until the reset, from that response and from every later one, so the picker and `/usage` show "limit reached" until then.
- The picker opens once the run has settled, as `/model`'s does, so a session that quits or is stopped while it waits never hangs on it.
  Opening it before the run settles was the alternative, which would carry the run on with no message of Castro's, but pi waits for a run to end as it quits, and nothing closes a dialog that runs inside one.
- It is headed by what ran out, opens on every model even where the session has scoped ones, marks the spent account's rows, or the spent model's, and selects the session's model on the next account that has not reached a limit.
  The orchestrator and herdr see the session waiting on you, with what ran out as its question.
- A model you pick moves the session, and a message saying where it moved and why starts its next run, which carries the work on from where it stopped; pi leaves the failed answer out of what it sends.
  Under the handoff rule, a model under another account with the context past the size a switch hands off at hands off instead: the session moves first, so the handoff is written by the new account, and the continued session starts with the same message.
- A model you chose while the run worked answers the limit without the picker, as the switch it waited for; a limit that the handoff's own turn hits fails the handoff, which says what ran out, and the session goes on as it was.

## 4. Edits through the editor

- Castro's `edit`, `write` and `read` are pi's own, as the model knows them, with the file operations they use replaced, as pi lets a tool's be for a remote machine, so pi's matching, its diffs and how its calls are drawn stay as they are.
  Tools of Castro's own were the alternative, but models know pi's, and nothing an edit through the editor does needs others.
- A file is open when the session's workspace's editor server has it loaded: one you opened, one you closed while Neovim kept it, as `:q` in a split or quitting the editor's last window does, and one the agent's own editor tools loaded.
  An edit to it goes through that loaded copy and saves it; every other file, and every file while no editor server runs, is written straight to disk.
  Only files shown in an editor's window was the alternative, but a closed file Neovim still holds would go stale under your next keystroke and its language server; the agent never sees which way an edit went.
- Before an edit goes through a loaded copy, the copy reads its file again if the file changed on disk, as a `git checkout` or a formatter changes it, and the copy holds no unsaved changes, so an edit always applies to what the agent read and saving never writes over a newer file.
- `read` reads the loaded copy while it holds unsaved changes, in the second before autosave saves them, so what the agent reads and what its edit matches agree.
- A copy holding unsaved changes while its file changed on disk, which autosave does not save and the editor tells you of, is not edited: the edit says so, the agent tells you, and `:w!` or `:e!` settles it.
  Editing the copy was the alternative, but saving it would write over what changed the file; editing the disk was another, but it would widen the conflict.
- One `edit` or `write` is one undo step in its file, and your cursor and view never move, even in the file you look at.
- An editor server that does not answer within 5 seconds leaves the edit to the disk, where Neovim's own rules take the file once it answers again: a copy without unsaved changes reads it again, which `u` undoes, and one with them is a conflict the editor tells you of.
  Each request carries a deadline, past which the editor server drops it, so a late edit never lands twice.
  Waiting 30 seconds and failing, as the editor tools do, was the alternative, but every edit would wait while the editor server is unwell.
- Only the session's workspace's editor server is asked; another workspace's that has the file loaded takes the change from disk, as today.

### How step 4 is built

- Castro registers `edit`, `write` and `read` under pi's names, each a definition pi's `create*ToolDefinition` makes, so pi's matching, diffs, prompt lines and drawing stay; each call builds the definition again with file operations bound to that call, which remember what each file's text was read from.
- The editor server answers two requests, in `nvim/lua/castro/files.lua`: `read`, the loaded copy's text as saving it would write it, with its line endings, the end of its last line and its byte order mark, and its changedtick, or that the file is to be read on disk; and `write`, which makes the loaded copy the new text and saves it.
  They answer at once, rather than by notification as the editor tools' do, since neither waits on anything.
- Files' text travels in base64, since Castro's RPC client reads Neovim's strings as UTF-8, and a line Neovim could not convert to UTF-8 would lose its other bytes on the way.
  pi's edit reads the file as UTF-8 all the same, so a write puts back the bytes of each line that reading changed and the edit left as it was, on disk too, where pi's own edit would write such lines back damaged.
- A file is loaded when a buffer of its name, or of a name leading to the same file through a link, is loaded; looking it up by exact name, rather than `bufnr()`, which takes a pattern, also fixes the editor tools for names such as `app/[id]/page.tsx`.
- An edit reads the copy, and writes it back with the changedtick it read: a copy changed in between, as by a key you typed in that moment, or loaded since the agent read the file on disk, makes the edit again, at most three times.
- The new text goes in only where its lines differ, so Neovim moves every mark, cursor and view with their text; the undo step before it, such as the one your typing in insert mode holds open, is closed first and its own after, so it is one step of its own.
- A copy without changes whose file changed on disk is read again with `:edit`, as Neovim reads a file that changed, so saving never asks whether to write over a newer file and `u` undoes it, and each window's cursor and view are then moved through the changes, so they stay on their text; the editor tools read a changed file again the same way.
- A save Neovim refuses, other than for being busy, undoes the change, keeping the views, and the edit says why; a file Neovim may not write is written on disk, whose error says why.
- Each request carries its deadline, 5 seconds after it is made, which the editor server checks as it takes it, answering "late" in place of making it.
  A request the editor server is too busy for, as in the middle of a mapping, is made again until then; after it, the call goes on on disk and asks no more, and a write of an edit read from the copy makes the edit again on disk, unless the file already holds its text, as when only the answer came late.
  Stopping a call, as with Esc, stops it waiting.
- An editor server that is stopping answers so, and the call goes on on disk; one without `castro.files`, from an older version, fails the request, which the disk takes too.
- The requests use the agent's connection while it has one, and otherwise, as in print mode, connect to the workspace's editor server if one runs, never starting one.
- `read` asks only whether the loaded copy holds unsaved changes, reading them if so; an unchanged copy is its file on disk, images included, which pi reads as before.

## 5. Checkpoints and review

- A turn is the agent working, from when it starts until it stops and waits, whoever started it: one of your messages, a background command's end, a limit's carry-on or a continued session's start; steering and queued messages belong to the turn they join.
  pi's turns, one for each request to the model, were the alternative, but a review of one would show a single step of an answer.
- Castro takes a checkpoint at the start and at the end of every turn, so the changes you make between turns stay out of a turn's review; those you make while the agent works are in it, since nothing tells them apart.
  A checkpoint hashes only the files that changed since the last one, and one where nothing changed is the last one again.
  Only at the start was the alternative, but each turn would take in what you changed before the next.
- A checkpoint covers the session's checkout: the files git tracks and the untracked ones it does not ignore, leaving out untracked files over 10 MB, which review names; files the agent changes outside the checkout are not covered.
  A folder outside git has no checkpoints, and review says so.
  A repository of Castro's own for such folders was the alternative, but a session in the home folder or Downloads would snapshot whatever is there, with no `.gitignore` to leave out what is large or private; `git init` gives a folder checkpoints.
- Checkpoints are commits under `refs/castro/`, which `git push`, `--all` and `--tags` never send.
  A task's are kept while it is open and for 30 days after it finishes, and those of a session without a task for 30 days after its last turn; Castro deletes only its own refs, and git's housekeeping clears what nothing else refers to.
  Keeping them forever was the alternative, and a fixed age another, but a task can run for weeks and its review needs all of them.
- `/review` in the agent, and the global shortcut Ctrl+Option+0, as Rider's Commit window, open a picker: the last turn, selected, then the session, the task, and the task's earlier turns, newest first, each by the first line of what started it, its time and how many files it changed, grouped by session when the task spans several.
  From the editor, it reviews the agent that Ctrl+Option+A switches to.
- Review opens diffview in the workspace's editor pane, opening one if there is none, and focuses it; closing it leaves you in the editor.
  The last turn, the session and the task compare where they started with your files now, which you edit on the right, and diffview reverts a hunk or a file to the checkpoint.
  An earlier turn shows exactly what it changed, from its start to its end, and reverting a hunk there applies its reverse to your file when it still fits, or says the lines changed since.
  Each against your files was the alternative, but an earlier turn's would mix in everything after it; each exactly was another, but the reviews used most would lose diffview's own reverts.
  A window of the agent's own, as `/task` has, was another, but it would need a diff viewer of its own and could not edit.
- A key on a turn's row in the picker undoes the whole turn, once you confirm: every file it changed goes back to how the turn found it and those it created are deleted, while a file changed since, by a later turn or by you, goes back only where the turn's own change still fits, and is named otherwise, for you to settle in review.
- Your next message carries a line saying what you reverted since your last, such as `Reverted in review: the turn "Add the login form"; src/auth/login.ts, 2 hunks`, so the agent never redoes what you undid; it rides on the message as the location line does.
  Telling the agent at once was the alternative, but it would start a turn you did not ask for.

### How step 5 is built

- A turn opens as pi's `before_agent_start` fires, which pi awaits and which fires for every run that starts while the agent waits, so the checkpoint is taken before the agent does anything; it closes as `agent_settled` fires, once pi will not carry on by itself, after retries, compaction and queued messages, and as the session ends.
  A failed checkpoint is logged and never stops the turn.
- Each session has one ref, `refs/castro/sessions/<session id>`, whose commits form a chain: every turn ends in a commit whose parent is where it started, so what a turn changed is exactly that commit's diff, and a commit of your changes before a turn comes only when they made the start differ from the last end.
  A commit's message is the first line of what started the turn, with trailers for its number, session, task, the tasks of the session's turns, its times, how many files it changed and the files left out, so listing turns is one `git log`, and retention one `git for-each-ref`.
  One ref per turn was the alternative, but a long task would gather thousands of refs.
- A snapshot is made in an index of the session's own, in a folder of the process under the temporary folder, seeded from the checkout's index, so `git add -A` hashes only the files that changed since; untracked files over 10 MB are left out of it, and taken out of the index where an earlier snapshot had them.
  The copy keeps the time the checkout's index was written, to the second, since git checks the content of a file changed in the second its index was written, and a copy dated later would have git trust such a file and miss a change that kept its size; review's own index is seeded the same way.
  The commits are made with `git commit-tree --no-gpg-sign` as Castro, and none of the commands runs a hook, so a hook that checks who commits, or signing, never gets in the way.
- Retention runs once per repository and process as a session starts, in the background: a session's checkpoints go once its last one is over 30 days old and none of the tasks its turns worked on is open or finished within 30 days.
- Review is the maintained fork of diffview, [diffview-plus.nvim](https://github.com/dlyongemallo/diffview-plus.nvim), whose module is still `diffview` and whose license is diffview's, GPL-3, since sindrets/diffview.nvim has had no change since June 2024; its lockfile pins its main branch, since its tags, such as v0.39, are not versions vim.pack reads.
- The last turn, the session and the task are diffview's custom view, with Castro's own list of files: `git diff <commit>` compares your files through your index, so a file git does not track that a checkpoint holds shows as deleted.
  The list is made in a snapshot of your files in an index of the review's own, as a checkpoint is, and the left side is read from the checkpoint; the right side is your file, which you edit there.
- diffview's own `X` restores a file with `git checkout <commit> -- <file>`, which also stages it in your index, so in Castro's reviews `X` writes the checkpoint's content itself, through the loaded copy where the editor server has one, or deletes a file the checkpoint has not; `do` and `dp` are Vim's, with Castro noting what they took back.
- An earlier turn is diffview's own view from its start to its end.
  Reverting a change there finds the turn's new lines in your file with up to three lines around them, as few as fit, nearest to where they were, and puts the old lines in their place as one undo step; `X` reverts the turn's changes in the file, change by change, and takes back a file the turn added, or brings back one it deleted, while it is as the turn left it.
- The editor action `revert-change`, Ctrl+Option+Z as Rider's Rollback, reverts the change under the cursor in a review, or the file in its file panel, and outside a review resets the changed lines under the cursor as gitsigns does.
- The editor server notes what you revert for the session whose agent opened the review; the agent takes it as you send your next message, waiting at most 1.5 seconds for it, and adds the turns undone from the picker.
  A message starting with `/`, as a prompt template's or a skill's, leaves it for the next.
- Undoing a whole turn changes each file as the agent's edits do, through the editor server's loaded copy, and takes the turn's change out of a file changed since with `git merge-file`, its result written only when it has no conflict.
- The global shortcut to review, Ctrl+Option+0, runs the herdr plugin's action, which opens the picker of the agent the switch account shortcut would, as it does its model picker.

## 6. Ask before editing

- Ask before editing is a switch of each session, `/ask` or Ctrl+Option+Shift+P in the agent, shown in the status line and kept in the session, as unfocused is; it is off in every new session, but for a continued one, which keeps it, as it goes on with the same work.
  A folder's setting to start it on was the alternative, but checkpoints and review already catch every edit, and one can come once you turn it on every time in a folder.
- While it is on, each `edit` and `write` is a proposed edit: a dialog in the agent shows its diff, and you accept it, or reject it with a reason, which goes back to the agent as the tool's answer while the turn goes on; Esc stops the turn, as it does today.
- A key in the dialog opens the proposed edit in the editor's diffview, your file on the left and the edit on the right, and what you accept is what you leave on the right; the agent is told you changed it, with the diff it ended as.
  diffview alone was the alternative, but most answers are a quick yes or no in the agent; the dialog alone was another, but adjusting an edit needs the editor.
- The orchestrator and herdr show a session with a proposed edit as waiting on you, with its file as the question.
- Only `edit` and `write` ask; `bash` can still change files, so while the switch is on the system prompt has the agent change files only with them.

### How step 6 is built

- The switch is a custom entry in the session, `castro-ask`, read back as the session starts, as unfocused's is; `/ask` toggles it, `/ask on` and `/ask off` set it, and the agent key `toggle-ask`, Ctrl+Option+Shift+P, toggles it.
  The status line says `ask before editing` while it is on.
- A handoff writes the entries of the switches that are on, ask before editing's and unfocused's, into the continued session before it starts.
- While the switch is on, the system prompt's guidelines carry a rule that has the agent change files only with `edit` and `write`, and do what you said rather than make a rejected edit again.
- While it is on, each `edit` and `write` call runs whole in one queue, so the dialogs come one at a time in the order the agent made the calls, and each reads its file as it is when its turn comes.
  pi's own `edit` and `write` make the call, with file operations whose write asks you instead of writing: the proposed edit is the file's bytes as read, through the editor server's loaded copy as every edit reads them, and its bytes as the edit makes them.
  A write makes no folder for its file until you accept it.
- The dialog is an overlay over the transcript, its diff drawn as pi draws an edit's: Enter accepts the edit, `n` rejects it with what you type, which the agent gets as the tool's error, and Esc stops the run, as it does while the agent works; a run stopped otherwise, as the orchestrator stops it, closes the dialog.
  The orchestrator and herdr show the session waiting, with `Edit src/app.ts?`, or `Create` or `Write`, as its question; herdr now gets the question of every dialog of Castro's that asks one, as the orchestrator did, so the limit prompt's shows there too.
- A run without the terminal interface, as `castro -p` in a session that asks, has no one to ask, so its edits fail, saying so.
- `e` in the dialog writes the edited file into a folder of the process under the temporary folder, and opens it in the workspace's editor as a review opens: diffview's view of two files, your file on the left, or an empty one where yours is not there yet, and the edit on the right.
  The editor makes the edit's buffer before diffview loads it, as a buffer written only by Castro, so no language server starts for it, and autosave, set-aside changes and the agent's file requests leave it alone; it writes the buffer to its file as Neovim writes a file, with its encoding and line endings, as you change it and on `:w`.
  It writes it beside the file and renames it over it, unlike your own files, which are overwritten in place, so the dialog, which reads the file as you change it and as you answer, never reads it half written.
  diffview's view of two files needs no git, so a folder outside git has proposed edits in the editor too.
- While the edit is open in the editor, the dialog reads its file twice a second and shows the diff it has become.
  Accepting asks the editor to write the buffer once more, then reads the file, which still holds what you left there if the editor server stopped meanwhile, and closes the edit in the editor.
- An accepted edit is made as the agent's edits are, through the loaded copy where the editor server has one: the bytes you accepted where the file is still as the edit found it, or else your accepted change merged into the file as it is now, as `git merge-file` does, which fails the call where the two changed the same lines, telling the agent to read the file again and you why.
- The agent is told the patch the file changed by where you changed the edit, and that its edit was merged where the file changed while you looked; the transcript draws the diff that was made.

## Settings

The settings live in `~/.castro/config.toml`:

- `[accounts]`: `default`, the default account list, and one list per folder, such as `"~/projects/work" = ["work-claude", "work-openai"]`, each in order of preference.
