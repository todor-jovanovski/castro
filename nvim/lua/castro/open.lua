-- Opening a file or folder in the editor, as a link click and `castro editor <file>[:line[:column]]` do (the spec's
-- "Processes"). Whoever calls this has first left insert, visual or command-line mode, which takes a key Neovim
-- processes between requests.
local M = {}

--- Whether a window is one to edit a file in, rather than a floating window, an explorer or a terminal.
---@param window integer
local function editing_window(window)
  if vim.api.nvim_win_get_config(window).relative ~= "" then return false end
  local buffer = vim.api.nvim_win_get_buf(window)
  return vim.bo[buffer].buftype == "" and not vim.wo[window].winfixbuf
end

--- Makes a window of the current tab to edit in current: this one if it is one, else the last one used.
local function go_to_editing_window()
  if editing_window(0) then return end
  local previous = vim.fn.win_getid(vim.fn.winnr("#"))
  if previous ~= 0 and editing_window(previous) then return vim.api.nvim_set_current_win(previous) end
  for _, window in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    if editing_window(window) then return vim.api.nvim_set_current_win(window) end
  end
  -- None, as when the tab holds only an explorer: a window of its own beside it.
  vim.cmd("rightbelow vnew")
end

--- Opens a file as :drop does: in a window of the current tab that shows it, or in the current window, and puts the
--- cursor on the line, centred, with the jump on the jumplist.
---@param path string absolute
---@param line integer? 1-based
---@param column integer? 1-based, in characters
function M.file(path, line, column)
  -- What castro left out arrives as nil over RPC.
  if line == vim.NIL then line = nil end
  if column == vim.NIL then column = nil end
  go_to_editing_window()
  -- Going to the line as :drop's own command puts the jump on the jumplist, from wherever it came, and never the
  -- position a file opens at on its way there.
  vim.cmd("drop " .. (line and string.format("+%d ", line) or "") .. vim.fn.fnameescape(path))
  if not line then return end
  if column then
    local cursor = vim.api.nvim_win_get_cursor(0)
    local text = vim.api.nvim_get_current_line()
    local ok, byte = pcall(vim.str_byteindex, text, "utf-32", math.max(column - 1, 0), false)
    vim.api.nvim_win_set_cursor(0, { cursor[1], ok and byte or #text })
  else
    vim.cmd("normal! ^")
  end
  vim.cmd("normal! zvzz")
end

--- Shows a folder in the file explorer: revealed in the explorer of the workspace when it is inside it, otherwise in
--- an explorer of its own.
---@param path string absolute
function M.folder(path)
  go_to_editing_window()
  local root = vim.fn.getcwd()
  if vim.fs.relpath(root, path) then
    require("snacks").explorer.reveal({ file = path })
  else
    require("snacks").explorer.open({ cwd = path })
  end
end

return M
