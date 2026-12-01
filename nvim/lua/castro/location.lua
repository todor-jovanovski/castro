-- Where you are in the editor, for the location line the agent adds to your messages (the spec's "Agent and
-- editor"): the file window you were last in, as against the explorer, a picker or a terminal, with its cursor, the
-- word under it, the selection and the file's error count. Nothing while no editor is attached.
local M = {}

---@class castro.Location
---@field path string absolute
---@field line integer 1-based
---@field column integer 1-based, in characters
---@field word string? the word under the cursor, without a selection
---@field selection { from: integer, to: integer, text: string? }? the lines it spans, and its text when within one line
---@field errors integer the file's errors

--- How much of a selection within one line the location line quotes.
local QUOTED = 80

---@type integer[] the windows you were in, the most recent first, which may since show something else, as a split
--- does a moment after it opens
local recent = {}
local REMEMBERED = 20

---@param window integer
local function used(window)
  for index, other in ipairs(recent) do
    if other == window then
      table.remove(recent, index)
      break
    end
  end
  table.insert(recent, 1, window)
  recent[REMEMBERED + 1] = nil
end

--- Whether a window shows a file you edit: a normal window with a named file in it.
---@param window integer
local function file_window(window)
  if not vim.api.nvim_win_is_valid(window) or vim.api.nvim_win_get_config(window).relative ~= "" then return false end
  local buffer = vim.api.nvim_win_get_buf(window)
  return vim.bo[buffer].buftype == "" and vim.api.nvim_buf_get_name(buffer) ~= ""
end

--- The file window you are in, or were last in.
---@return integer?
local function current_file_window()
  local window = vim.api.nvim_get_current_win()
  if file_window(window) then
    used(window)
    return window
  end
  for _, other in ipairs(recent) do
    if file_window(other) then return other end
  end
  return nil
end

--- The selection in the current window, if it is one in Visual or Select mode.
---@param buffer integer
---@return { from: integer, to: integer, text: string? }?
local function selection(buffer)
  local mode = vim.api.nvim_get_mode().mode
  if not mode:match("^[vV\22sS\19]") then return nil end
  local start, finish = vim.fn.getpos("v"), vim.fn.getpos(".")
  local from, to = math.min(start[2], finish[2]), math.max(start[2], finish[2])
  if from ~= to or not mode:match("^[vs]") then return { from = from, to = to } end
  local first, last = math.min(start[3], finish[3]), math.max(start[3], finish[3])
  local line = vim.api.nvim_buf_get_lines(buffer, from - 1, from, false)[1] or ""
  -- To the end of the last character, which may take several bytes.
  local text = line:sub(first, last + vim.str_utf_end(line, last))
  if vim.fn.strchars(text) > QUOTED then text = vim.fn.strcharpart(text, 0, QUOTED) .. "…" end
  return { from = from, to = to, text = text }
end

--- Where you are, or nil while no editor is attached or no file window is open.
---@return castro.Location|false|nil false while no editor is attached, nil with no file window
function M.current()
  if #vim.api.nvim_list_uis() == 0 then return false end
  local window = current_file_window()
  if not window then return nil end
  local buffer = vim.api.nvim_win_get_buf(window)
  local cursor = vim.api.nvim_win_get_cursor(window)
  local text = vim.api.nvim_buf_get_lines(buffer, cursor[1] - 1, cursor[1], false)[1] or ""
  local selected = window == vim.api.nvim_get_current_win() and selection(buffer) or nil
  local word
  if not selected then
    -- <cword> also names the next word on the line when the cursor is not on one.
    word = vim.api.nvim_win_call(window, function()
      local under = vim.fn.matchstr(text, [[\%]] .. (cursor[2] + 1) .. [[c.]])
      return vim.fn.match(under, [[^\k$]]) ~= -1 and vim.fn.expand("<cword>") or nil
    end)
    if word == "" then word = nil end
  end
  return {
    path = vim.api.nvim_buf_get_name(buffer),
    line = cursor[1],
    column = vim.fn.strchars(text:sub(1, cursor[2])) + 1,
    word = word,
    selection = selected,
    errors = #vim.diagnostic.get(buffer, { severity = vim.diagnostic.severity.ERROR }),
  }
end

--- Keeps track of the file windows you were in, as you leave them, however quickly you move on.
function M.setup()
  vim.api.nvim_create_autocmd({ "WinLeave", "BufLeave", "WinEnter", "BufEnter" }, {
    group = vim.api.nvim_create_augroup("castro.location", {}),
    callback = function()
      local window = vim.api.nvim_get_current_win()
      if file_window(window) then used(window) end
    end,
  })
end

return M
