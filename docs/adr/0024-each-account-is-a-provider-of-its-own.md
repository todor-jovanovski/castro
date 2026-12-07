# Each account is a provider of its own in pi

pi keeps one login per provider name in `auth.json`, and a session's model names the provider it runs on, so Castro registers each account beyond a provider's first as a provider of its own, through pi's extension API.
It wraps pi's provider for that service under the account's id, with copies of its models, so pi logs the account in, refreshes its tokens and stores its login under that id like any other provider's.
A session's account is then the provider of its model, recorded in the session file with each model change, and agents on different accounts at one provider run side by side.
Each account has an id that never changes, such as `anthropic-2`, which sessions record, and a name you choose, which account lists use; renaming changes only the name.
A process makes only the accounts its folder's list names usable: every other account's provider resolves no credential there, pi's own `anthropic` included, so its models are offered nowhere, not even to `--model`.

## Considered Options

- One `auth.json` per account, swapped in by Castro: two agents on different accounts at one provider would share the one file pi rewrites as it refreshes tokens.
- A credential store of Castro's handed to pi: pi's `main` builds its own from `auth.json`, and changing that takes a fork, which ADR-0004 rules out.
- Rewriting each request's authorization header: pi would still resolve and refresh the provider's one login, and how it shapes a request for a subscription login follows the token it resolved.

## Consequences

- Account ids are never reused, since old sessions name them.
- pi treats a switch between two accounts as one between providers, and drops what only the previous one can take, such as signed thinking blocks.
- An extension cannot replace pi's built-in `/model` and `/login`, so Castro takes them over in the message editor's submit, which it reaches through raw terminal input, as it does for Down in an empty message editor, and the model key through raw terminal input.
- pi-ai treats some providers by their id, as GitHub Copilot's headers, so an account's provider hands the service its requests under the service's own id and labels the answers with the account's; in the transcript it sends, the account's own answers are the service's, and those of pi's own account there are another's.
- pi's own provider for a service is locked as the session starts, not as pi loads Castro: replacing it at load would hide the provider as the runtime composed it, with `models.json` and the catalog pi fetches, which the accounts' providers stand on.
  Castro gives it back as pi reloads its extensions into the same runtime.
- Wrapping relies on pi-ai's provider interface, which the gate on pi upgrades tests (ADR-0004).
- A key from the environment or `models.json` is an account of its own too, resolved only by its own provider, so the provider it would otherwise fall back to never reaches it.
