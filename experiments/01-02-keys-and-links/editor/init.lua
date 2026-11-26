-- Editor server for Castro experiments 1 and 2: records Cmd chords and opens Ctrl+clicked files.
local log_path = vim.env.CASTRO_EXP_LOG

-- A hit-enter prompt in any attached editor holds every RPC request to the editor server until it is dismissed.
vim.o.messagesopt = "wait:0,history:500"

local function record(line)
  if log_path then
    local file = io.open(log_path, "a")
    if file then
      file:write("nvim " .. line .. "\n")
      file:close()
    end
  end
  vim.schedule(function() vim.notify(line) end)
end

-- Whatever notation Neovim gives a chord with Cmd in it, so a wrong guess in the mappings below still shows up.
vim.on_key(function(_, typed)
  local key = vim.fn.keytrans(typed or "")
  if key:find("D%-") then record(("received %s in mode %s"):format(key, vim.api.nvim_get_mode().mode)) end
end)

-- The Rider shortcuts the default keymap would use, in every mode the keymap must cover.
for _, key in ipairs({ "<D-b>", "<D-M-b>", "<D-F8>", "<D-S-f>", "<D-F>", "<D-w>" }) do
  vim.keymap.set({ "n", "i", "v", "c" }, key, function()
    record(("mapping %s fired in mode %s"):format(key, vim.api.nvim_get_mode().mode))
  end)
end

--- Called by the herdr link handler over the editor server's socket.
function _G.castro_open(path, line)
  vim.cmd.edit(vim.fn.fnameescape(path))
  if line > 0 then
    vim.api.nvim_win_set_cursor(0, { math.min(line, vim.api.nvim_buf_line_count(0)), 0 })
    vim.cmd("normal! zz")
  end
  record(("opened %s at line %d"):format(path, line))
  return true
end
