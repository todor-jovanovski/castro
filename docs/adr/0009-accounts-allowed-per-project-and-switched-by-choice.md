# Each project uses only the accounts it lists, and accounts switch only by your choice

Each project, or a folder of projects, has an account list: the accounts it may use, in order of preference.
A folder without a list of its own uses the default account list, so an account reaches only the folders whose list names it, or every folder without one when the default list does.
Some accounts belong to an employer, so work code must only reach accounts listed for work projects, and personal code must not use up a team's quota.
When the current account hits a limit, Castro asks which listed account to continue on, including other accounts at the same provider, or whether to wait for the reset; it never switches on its own.

## Considered Options

- One shared set of accounts: nothing would stop work code from reaching a personal account.
- Automatic fallback to the next listed account: rejected in favor of a prompt, so every switch is a deliberate choice.
- Any account in a folder without a list: personal code would use up a team's quota; asking in every new folder was the other choice, but it asks too often.

## Consequences

- Castro manages several accounts at the same provider, because pi keeps one login per provider name ([ADR-0024](0024-each-account-is-a-provider-of-its-own.md)).
- Switching between several subscriptions at the same provider may breach that provider's terms; Castro only does it when asked.
