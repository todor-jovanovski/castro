-- Files that change on disk while open, as by a git checkout, a formatter or a command the agent runs, noticed as they
-- change. Neovim 0.13's 'autoread' watches files too, but reads a buffer without changes again itself, keeping each
-- cursor on its line number rather than its text, and without asking FileChangedShell. So 'autoread' is off
-- (castro.options), and Castro watches the files of file buffers itself: a change to one has Neovim check its buffer,
-- and castro.autosave answers what Neovim finds, reading a buffer without changes again with every cursor and view
-- kept on their text (castro.files).
-- It watches each file's folder rather than the file, so a file replaced, as by a save that renames a new file over
-- it, or deleted and written again, as git checkout writes it, is still noticed.
local log = require("castro.log")

local M = {}

--- How long a file must go unchanged before its buffer is checked, so a write made in several steps is checked once.
local SETTLE_MS = 100
--- How long after its folder's watch is asked for a buffer is checked: macOS starts the watch a moment later, on a
--- thread of libuv's, and a change made before it runs, or since the file was read, is told to no one.
local STARTING_MS = 1000

---@class castro.WatchedFolder
---@field event uv.uv_fs_event_t
---@field buffers table<integer, true>

---@class castro.WatchedBuffer
---@field folder string
---@field name string its file's name in its folder, in lower case, as macOS's file system ignores case by default
---@field timer uv.uv_timer_t

---@type table<string, castro.WatchedFolder> each watched folder, by its path
local folders = {}
---@type table<integer, castro.WatchedBuffer>
local watched = {}

--- Has Neovim check a watched buffer's file, as :checktime does for it, unless it is no longer watched.
---@param buffer integer
---@param watch castro.WatchedBuffer
local function check(buffer, watch)
  if watched[buffer] ~= watch or not vim.api.nvim_buf_is_loaded(buffer) then return end
  local ok, err = pcall(vim.cmd.checktime, buffer)
  if not ok then log.write("Could not check " .. vim.api.nvim_buf_get_name(buffer) .. " on disk: " .. tostring(err)) end
end

--- Checks a buffer once its file has settled. Called as libuv reports a change, when nothing but this may be done.
---@param buffer integer
local function changed(buffer)
  local watch = watched[buffer]
  if not watch then return end
  watch.timer:start(SETTLE_MS, 0, function()
    vim.schedule(function() check(buffer, watch) end)
  end)
end

---@param buffer integer
local function unwatch(buffer)
  local watch = watched[buffer]
  if not watch then return end
  watched[buffer] = nil
  watch.timer:close()
  local folder = folders[watch.folder]
  if not folder then return end
  folder.buffers[buffer] = nil
  if next(folder.buffers) == nil then
    folder.event:close()
    folders[watch.folder] = nil
  end
end

--- Stops watching a folder that can no longer be watched, as when it was deleted, and its buffers with it.
---@param path string
local function drop(path)
  local folder = folders[path]
  if not folder then return end
  folders[path] = nil
  folder.event:close()
  for buffer in pairs(folder.buffers) do
    unwatch(buffer)
  end
end

--- Starts watching a folder, or answers false if it cannot be watched, as when it does not exist.
---@param path string
---@return boolean
local function watch_folder(path)
  if folders[path] then return true end
  local event = assert(vim.uv.new_fs_event())
  local started = event:start(path, {}, function(err, filename)
    local folder = folders[path]
    if not folder then return end
    if err then return vim.schedule(function() drop(path) end) end
    -- A change libuv names no file for, as when macOS could only say that something in the folder changed, may be
    -- to any of them.
    local name = filename and filename:match("[^/]+$")
    name = name and name:lower()
    for buffer in pairs(folder.buffers) do
      local watch = watched[buffer]
      if watch and (not name or name == "" or watch.name == name) then changed(buffer) end
    end
  end)
  if not started then
    event:close()
    return false
  end
  folders[path] = { event = event, buffers = {} }
  return true
end

--- Watches a file buffer's file, from where its name now leads.
---@param buffer integer
local function watch(buffer)
  if not vim.api.nvim_buf_is_loaded(buffer) or vim.bo[buffer].buftype ~= "" then return unwatch(buffer) end
  local path = vim.api.nvim_buf_get_name(buffer)
  if path == "" then return unwatch(buffer) end
  local folder, name = vim.fs.dirname(path), vim.fs.basename(path):lower()
  local current = watched[buffer]
  if current and current.folder == folder and current.name == name then return end
  unwatch(buffer)
  if not watch_folder(folder) then return end
  folders[folder].buffers[buffer] = true
  local entry = { folder = folder, name = name, timer = assert(vim.uv.new_timer()) }
  watched[buffer] = entry
  vim.defer_fn(function() check(buffer, entry) end, STARTING_MS)
end

function M.setup()
  local group = vim.api.nvim_create_augroup("castro.disk_watch", {})
  -- Written as well as read, since a new file's folder may only now exist.
  vim.api.nvim_create_autocmd({ "BufReadPost", "BufNewFile", "BufWritePost", "BufFilePost" }, {
    group = group,
    callback = function(event) watch(event.buf) end,
  })
  vim.api.nvim_create_autocmd({ "BufUnload", "BufWipeout" }, {
    group = group,
    callback = function(event) unwatch(event.buf) end,
  })
  -- Open handles left to Neovim's exit can keep it from exiting cleanly.
  vim.api.nvim_create_autocmd("VimLeavePre", {
    group = group,
    callback = function()
      for buffer in pairs(watched) do
        unwatch(buffer)
      end
    end,
  })
  for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
    watch(buffer)
  end
end

return M
