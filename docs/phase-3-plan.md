# Phase 3 plan

Status: steps 1 to 3, accounts and account lists, switching, and the limit prompt, are built; steps 4 to 6, edits and review, are planned in a grilling session of their own, which comes next.

Phase 3 is "edits and review" in [SPEC.md](SPEC.md#phase-3-edits-and-review), with per-project accounts brought forward from Phase 5 as its first steps, at your request, since work and personal code already share one Castro.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Steps

Each step is implemented whole, released, and used daily before the next, as [AGENTS.md](../AGENTS.md) describes.
Accounts come first, so that work code reaches only work's accounts from the start of daily use.

1. Accounts and account lists: several accounts per provider, the default account list and the lists of folders in `config.toml`, `/login` naming an account and choosing its list, `/account`, and keys from the environment and `models.json` as accounts.
2. Switching: `/model` listing the models under each listed account, a switch taking effect at once, at the end of the turn or through a handoff, the account in the status line, and usage per account.
3. The limit prompt: the `/model` picker opened for you when the session's account hits a limit.
4. Edit and write tools that go through the editor server for open files and straight to disk otherwise.
5. A checkpoint every turn, review by turn, session or task in diffview, and reverting hunks to a checkpoint.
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

## Settings

The settings live in `~/.castro/config.toml`:

- `[accounts]`: `default`, the default account list, and one list per folder, such as `"~/projects/work" = ["work-claude", "work-openai"]`, each in order of preference.
