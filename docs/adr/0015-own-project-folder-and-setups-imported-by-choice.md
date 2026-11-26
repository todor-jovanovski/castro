# Castro reads its own project folder, and other setups come over only when you import them

Castro reads a project's `.castro` folder where pi reads `.pi`, and keeps its own settings folder, so nothing configured for pi or Claude Code reaches Castro on its own.
Instead, `castro import` copies the parts of an existing setup that you choose, from pi or Claude Code, for yourself or for one project.
We chose this so that Castro's configuration stays yours to decide: a pi extension written without Castro in mind, such as one that replaces the edit tools, never loads into Castro unasked, and a project folder can hold Castro's own committed files next to its pi resources.

## Considered Options

- Sharing `.pi` with pi: a project set up for pi works in Castro unchanged, but every pi extension and setting in it applies to Castro too, whether it fits or not.
- Linking imported files instead of copying them: they would stay in step with pi, but later changes would flow into Castro unasked.

## Consequences

- Nothing is imported automatically: the first `castro` run offers an import once when it finds a pi setup, and a project with `.pi` but no `.castro` gets a one-line offer at its first session, which remembers a "no".
- Packages are reinstalled from their sources at the same versions, with the files they keep in the settings folder.
- API keys are copied, but subscription logins are not: pi saves a new refresh token on every refresh, so two copies would log each other out.
  Castro offers to sign in instead, or to move pi's login, which logs pi out.
- Sessions are offered but not ticked by default, and keybindings are never imported, because the keymap writes them.
