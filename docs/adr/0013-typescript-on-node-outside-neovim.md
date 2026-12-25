# TypeScript on Node for everything outside Neovim

Partly superseded by [ADR-0030](0030-castro-is-the-harness-alone.md): with no Neovim and no herdr plugin, all of Castro is TypeScript on Node.

Everything in Castro outside Neovim is TypeScript on Node: the `castro` command, its pi extensions and the herdr plugin's scripts.
Lua is used only for the Neovim configuration and castro.nvim.
pi loads extensions as TypeScript modules inside its own process, and almost all of Castro lives there, so TypeScript is unavoidable for the core.

## Considered Options

- Go for the commands outside the agent: their cost is process startup, where Node's roughly 20 ms is already well under the delay anyone notices, and the commands share data with the agent, so Go would mean the same logic in two languages or Go calling into TypeScript.
- Bun instead of Node: pi supports embedding in Bun and Bun can build a single executable, but pi's own installer runs on Node, which is the better-trodden path.

## Consequences

- Frequently used commands load only what they need from a small entry point, never pi unless they start an agent, and use Node's compile cache.
- If a command ever feels slow, that one command is rewritten; the language choice is not revisited for it.
