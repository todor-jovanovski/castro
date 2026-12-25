# Castro's Neovim configuration is its own, modelled on LazyVim

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Castro owns a small Neovim configuration of about 20 plugins, pinned in a lockfile, in which every shortcut comes from Castro's keymap.
It takes LazyVim as its model: its plugin choices, editor options and language setups are the starting point wherever they fit, but LazyVim is not a dependency.

## Considered Options

- LazyVim underneath with Castro's layer on top: its keymaps would have to be overridden one by one, and its updates would change what Castro's layer sits on.
- kickstart.nvim as a starting template: adds little when every shortcut comes from the keymap anyway.

## Consequences

- LazyVim's keymaps, plugin loader and lazy loading are not used; the editor server is long-lived, so startup time does not matter.
- Plugins are managed by Neovim's built-in `vim.pack` and its lockfile, with lazy.nvim as the fallback if its experimental status causes problems.
- Code copied from LazyVim keeps its Apache-2.0 notice.
