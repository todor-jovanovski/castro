-- The editing plugins of Phase 1's set (docs/phase-1-plan.md), with no shortcuts of Castro's own yet: every shortcut
-- comes from the keymap (ADR-0010), and until it exists the plugins are reached by their commands.
local tools = require("castro.tools")

local M = {}

function M.setup()
  -- Neovim's own status line, with the C# solution loaded.
  vim.o.statusline = "%<%f %h%w%m%r%=%{v:lua.require'castro.csharp'.status()}%-14.(%l,%c%V%) %P"

  require("rose-pine").setup({})
  vim.cmd.colorscheme("rose-pine")

  require("snacks").setup({
    bigfile = {},
    explorer = {},
    input = {},
    notifier = {},
    picker = { ui_select = true },
    -- Notifications wrap rather than cut off what they say, such as a path or an error.
    styles = { notification = { wo = { wrap = true } } },
  })

  require("blink.cmp").setup({
    -- Castro put the fuzzy matcher pinned in its tool lockfile where blink.cmp looks for it, so it never downloads one.
    fuzzy = { implementation = "prefer_rust_with_warning", prebuilt_binaries = { download = false } },
    completion = { documentation = { auto_show = true, auto_show_delay_ms = 200 } },
    signature = { enabled = true },
  })

  require("gitsigns").setup({})
  require("which-key").setup({})

  -- Formatting is done when asked for, never on save, so a file's unrelated lines never change on their own.
  require("conform").setup({
    default_format_opts = { lsp_format = "fallback" },
    formatters_by_ft = { python = { "ruff_organize_imports", "ruff_format" } },
    formatters = {
      ruff_format = { command = function() return tools.command("ruff")[1] end },
      ruff_organize_imports = { command = function() return tools.command("ruff")[1] end },
    },
  })
end

return M
