-- Editors attach to the editor server, and closing one leaves the editor server and everything in it running
-- (CONTEXT.md). Quitting the last window would stop the editor server, so in Castro's editor the quit commands
-- detach the editor instead whenever they would end it; :CastroStop stops the editor server on purpose, after saving
-- what autosave can and setting the unsaved changes left aside, and :CastroStop! does even when that ends work of
-- yours, discarding those as :qall! does.
local M = {}

--- Quits as asked, detaching the editor instead of stopping the editor server.
---@param kind "quit"|"quitall"|"write-quit"|"write-quitall"|"exit"|"exitall"
---@param bang boolean
function M.quit(kind, bang)
  local suffix = bang and "!" or ""
  if kind == "write-quit" then vim.cmd("write" .. suffix) end
  if kind == "exit" and vim.bo.modified then vim.cmd("write" .. suffix) end
  if kind == "write-quitall" or kind == "exitall" then vim.cmd("wall" .. suffix) end
  local everything = kind == "quitall" or kind == "write-quitall" or kind == "exitall"
  local last_window = #vim.api.nvim_list_tabpages() == 1
    and #vim.tbl_filter(
        function(window) return vim.api.nvim_win_get_config(window).relative == "" end,
        vim.api.nvim_tabpage_list_wins(0)
      )
      == 1
  if everything or last_window then return vim.cmd.detach() end
  vim.cmd("quit" .. suffix)
end

-- What each of Vim's quit commands does, as typed on the command line.
local COMMANDS = {
  q = "quit",
  quit = "quit",
  qa = "quitall",
  qall = "quitall",
  quita = "quitall",
  quitall = "quitall",
  wq = "write-quit",
  x = "exit",
  xi = "exit",
  xit = "exit",
  exi = "exit",
  exit = "exit",
  wqa = "write-quitall",
  wqall = "write-quitall",
  xa = "exitall",
  xall = "exitall",
}

function M.setup()
  vim.api.nvim_create_user_command(
    "CastroQuit",
    -- Typed as q!, the bang follows the kind the abbreviation put there.
    function(command)
      local kind, bang = command.args:match("^(%S-)(!?)$")
      M.quit(kind, command.bang or bang == "!")
    end,
    { nargs = 1, bang = true, desc = "Quit, detaching the editor rather than stopping the editor server" }
  )
  vim.api.nvim_create_user_command("CastroStop", function(command)
    local idle = require("castro.idle")
    local set_aside = require("castro.set_aside")
    local yours = idle.yours()
    -- What Castro is installing finishes in a moment, and is no one's to discard.
    local working = require("castro.tools").working()
    if working or (yours and not command.bang) then
      local hint = working and "try again when it is done" or ":CastroStop! stops it anyway"
      return vim.notify(
        string.format("The editor server keeps running: %s; %s.", working or yours, hint),
        vim.log.levels.WARN
      )
    end
    -- What autosave saves now is neither set aside nor discarded.
    require("castro.autosave").flush()
    if not command.bang then
      local _, err = idle.stop("you asked")
      if err then
        vim.notify(
          "The editor server keeps running: its unsaved changes could not be set aside (" .. err .. ").",
          vim.log.levels.ERROR
        )
      end
      return
    end
    local discarded = vim.tbl_map(
      function(buffer) return "unsaved changes in " .. set_aside.describe(vim.api.nvim_buf_get_name(buffer)) end,
      set_aside.buffers()
    )
    if yours then table.insert(discarded, 1, yours) end
    idle.stop(#discarded > 0 and ("you asked, discarding " .. set_aside.list(discarded)) or "you asked", { discard = true })
  end, {
    bang = true,
    desc = "Stop this workspace's editor server, setting unsaved changes aside; with !, discarding them and ending work of yours",
  })
  for typed, kind in pairs(COMMANDS) do
    -- Only the command itself, typed alone at the start of the command line, becomes Castro's.
    vim.cmd(
      string.format(
        [[cnoreabbrev <expr> %s (getcmdtype() ==# ':' && getcmdline() ==# '%s') ? 'CastroQuit %s' : '%s']],
        typed,
        typed,
        kind,
        typed
      )
    )
  end
  vim.keymap.set("n", "ZZ", "<Cmd>CastroQuit exit<CR>", { desc = "Write if changed and quit" })
  vim.keymap.set("n", "ZQ", "<Cmd>CastroQuit! quit<CR>", { desc = "Quit without writing" })
end

return M
