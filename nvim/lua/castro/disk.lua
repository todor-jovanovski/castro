-- What each buffer's text is based on: its file on disk as it was when the buffer last read or wrote it, by its time
-- and size. Neovim checks a file's time only when it next waits for a key, as :checktime from Lua or RPC without a
-- buffer is put off until then, or a moment after the file changed (castro.disk_watch), so Castro keeps its own record,
-- to tell a file that changed on disk while a buffer held changes to it: autosave never writes over one
-- (castro.autosave), and set-aside changes say so (castro.set_aside).
local M = {}

---@type table<integer, string> each buffer's file as it was when the buffer last read or wrote it
local based_on = {}
--- What a buffer's text is based on when it is an older file than the one on disk, as when set-aside changes were
--- restored over a file that changed since.
local OLDER = "an older file"

--- A file on disk, by its time and size, or that it is gone.
---@param path string
function M.state(path)
  local stat = vim.uv.fs_stat(path)
  if not stat then return "gone" end
  return string.format("%d.%09d:%d", stat.mtime.sec, stat.mtime.nsec, stat.size)
end

function M.setup()
  local group = vim.api.nvim_create_augroup("castro.disk", {})
  -- Only reading and writing the file: a buffer whose changes were kept over a file that changed stays based on the
  -- file it had (castro.autosave).
  vim.api.nvim_create_autocmd({ "BufReadPost", "BufNewFile", "BufWritePost" }, {
    group = group,
    callback = function(event) based_on[event.buf] = M.state(vim.api.nvim_buf_get_name(event.buf)) end,
  })
  -- A buffer given another file's name holds text that file never had.
  vim.api.nvim_create_autocmd({ "BufFilePost", "BufWipeout" }, {
    group = group,
    callback = function(event) based_on[event.buf] = nil end,
  })
end

--- Whether a buffer's file changed on disk since the buffer last read or wrote it; one whose text is based on no known
--- state of its file counts as changed.
---@param buffer integer
function M.changed(buffer) return based_on[buffer] ~= M.state(vim.api.nvim_buf_get_name(buffer)) end

--- How a buffer's file differs from what its text is based on, if it is known to: "changed" or "gone" on disk since
--- the buffer last read or wrote it, or "older" when its text is based on an older file than the one on disk.
---@param buffer integer
---@return "changed"|"gone"|"older"|nil
function M.conflict(buffer)
  local based = based_on[buffer]
  if based == OLDER then return "older" end
  if based == nil then return nil end
  local now = M.state(vim.api.nvim_buf_get_name(buffer))
  if now == based then return nil end
  return now == "gone" and "gone" or "changed"
end

--- Records that a buffer's text is its file on disk as it is now, as one read again without :edit is
--- (castro.files).
---@param buffer integer
function M.read(buffer) based_on[buffer] = M.state(vim.api.nvim_buf_get_name(buffer)) end

--- Marks a buffer's text as based on an older file than the one on disk, until it is saved or its file read again.
---@param buffer integer
function M.based_on_older(buffer) based_on[buffer] = OLDER end

return M
