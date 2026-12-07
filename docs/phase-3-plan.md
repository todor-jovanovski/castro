# Phase 3 plan

Status: the decisions for steps 1 to 3, per-project accounts, are made; steps 4 to 6, edits and review, are planned in a grilling session of their own once step 3 is built.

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

## 2. Switching

- A new session takes the first account in its folder's list at its model's provider, and a session keeps its account until you choose another.
  A resumed session keeps its account if the list still names it, and otherwise takes the first listed account at its provider, or asks when there is none.
  Following the list on every turn was the alternative, but editing `config.toml` would move running sessions and lose their prompt caches unannounced.
- `/model` lists the models under each listed account, a subscription or an API key, with its provider and, for a subscription, its limit window closest to running out; picking a model under another account moves the session to that account, and one under its own account changes only the model.
  The session's model is selected first, so the same model on another account is one key down.
  Its key, Ctrl+L as pi has it, and the keymap's global shortcut to switch account open the same picker; Ctrl+P cycles pi's scoped models as before.
  An account picker of its own beside pi's model picker was the alternative, but changing both would take two steps.
- A switch takes effect at once while the agent is idle and at the end of the turn while it runs; past the handoff threshold it hands off to a continued session on the new account instead, since a switch loses the prompt cache and reading a large context again costs most.
  Always handing off was the alternative, but even a quick switch with a small context would start a new session.
- The status line shows the session's account beside its model, and its limit windows are that account's.
- Usage is recorded per account: agents read each account's limit windows from its responses and ask the provider's usage endpoint with that account's login, and `/usage` shows every subscription account by name.

## 3. The limit prompt

- When the session's account hits a limit, Castro opens the `/model` picker for you, headed by what ran out and when it resets, such as "work-claude hit its 5-hour limit, which resets at 15:00"; picking a model under another account continues the turn there, under the handoff rule, and Esc leaves the session stopped, as today.
- Waiting for the reset and resuming then stays in Phase 5, with the rest of usage, since it needs a timer that outlives the agent.
  All of it now was the alternative, and nothing now was another, but this is when you most need to switch, and the picker it reuses is built in step 2.

## Settings

The settings live in `~/.castro/config.toml`:

- `[accounts]`: `default`, the default account list, and one list per folder, such as `"~/projects/work" = ["work-claude", "work-openai"]`, each in order of preference.
