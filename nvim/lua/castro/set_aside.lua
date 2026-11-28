-- Set-aside changes (CONTEXT.md, the spec's "Processes"): an editor server that stops first writes the unsaved changes
-- it holds, those in buffers with no file included, into ~/.castro/set-aside/<id>, named like its socket, so they hold
-- no memory and no Castro version while no editor server runs, and survive a restart of the Mac. The next editor
-- server of the workspace restores them as unsaved changes, with their undo history, and says so. A file that changed
-- on disk since its changes were set aside, or while they were unsaved, is never put over silently: its changes are
-- restored into its buffer as ever, and shown beside the file on disk.
local log = require("castro.log")

local M = {}

---@type string? the folder this workspace's set-aside changes live in
local dir

--- What is kept beside one buffer's text, in <entry>.json, which is written last, so an entry without it is incomplete.
---@class castro.SetAside
---@field file string? the buffer's file, absolute; nil for a buffer with no file
---@field disk { exists: boolean, sha256: string?, changedWhileOpen: boolean } the file on disk when they were set aside
---@field options table<string, any> the buffer options that say how its file is written
---@field filetype string? for a buffer with no file, its file type
---@field undo boolean whether its undo history is in <entry>.undo

--- The buffer options a change to which is an unsaved change too.
local WRITE_OPTIONS = { "fileformat", "fileencoding", "bomb", "endofline", "fixendofline" }

---@type table<integer, string> what each buffer's text is based on: its file on disk as it was when the buffer last
--- read or wrote it, by its time and size
local based_on = {}

--- A file on disk, by its time and size, or that it is gone.
---@param path string
local function disk_state(path)
  local stat = vim.uv.fs_stat(path)
  if not stat then return "gone" end
  return string.format("%d.%09d:%d", stat.mtime.sec, stat.mtime.nsec, stat.size)
end

---@param settings castro.Neovim
function M.setup(settings)
  dir = settings.setAsideDir
  local group = vim.api.nvim_create_augroup("castro.set_aside", {})
  vim.api.nvim_create_autocmd({ "BufReadPost", "BufNewFile", "BufWritePost", "FileChangedShellPost" }, {
    group = group,
    callback = function(event) based_on[event.buf] = disk_state(vim.api.nvim_buf_get_name(event.buf)) end,
  })
  -- A buffer given another file's name holds text that file never had.
  vim.api.nvim_create_autocmd({ "BufFilePost", "BufWipeout" }, {
    group = group,
    callback = function(event) based_on[event.buf] = nil end,
  })
end

--- Whether a buffer holds changes that stopping would lose. A buffer with no file and no text has none, however it got
--- marked modified, as the first buffer does when you type in it and delete what you typed.
---@param buffer integer
function M.unsaved(buffer)
  if not (vim.api.nvim_buf_is_loaded(buffer) and vim.bo[buffer].modified and vim.bo[buffer].buftype == "") then
    return false
  end
  if vim.api.nvim_buf_get_name(buffer) ~= "" then return true end
  local lines = vim.api.nvim_buf_get_lines(buffer, 0, -1, false)
  return #lines > 1 or lines[1] ~= ""
end

--- The buffers holding unsaved changes.
---@return integer[]
function M.buffers() return vim.tbl_filter(M.unsaved, vim.api.nvim_list_bufs()) end

--- How a buffer is named to you: its file relative to the workspace, or that it has none.
---@param file string?
function M.describe(file)
  if not file or file == "" then return "a buffer with no file" end
  return vim.fn.fnamemodify(file, ":~:.")
end

--- The names of buffers, as one phrase.
---@param names string[]
function M.list(names)
  if #names <= 1 then return names[1] or "" end
  return table.concat(names, ", ", 1, #names - 1) .. " and " .. names[#names]
end

---@param path string
---@return string? content
local function read(path)
  local handle = io.open(path, "rb")
  if not handle then return nil end
  local content = handle:read("a")
  handle:close()
  return content
end

---@param path string
---@param content string
local function write(path, content)
  local handle = assert(io.open(path, "wb"))
  assert(handle:write(content))
  assert(handle:close())
end

--- The SHA-256 of a file's bytes, or nil if there is no file.
---@param path string
local function disk_sha256(path)
  local content = read(path)
  return content and vim.fn.sha256(content) or nil
end

--- Whether a buffer's file changed on disk since the buffer last read or wrote it, which Neovim warns of only once it
--- checks; a buffer whose text is based on no known state of its file counts as changed.
---@param buffer integer
local function changed_while_open(buffer)
  return based_on[buffer] ~= disk_state(vim.api.nvim_buf_get_name(buffer))
end

---@type string? the prefix of this editor server's entries, the same however often it sets changes aside
local stamp
--- How many times this editor server has set its changes aside. Each time writes a generation of entries of its own,
--- which replaces the one before only once it is complete.
local generation = 0

--- Removes this editor server's entries of the generations picked.
---@param picked fun(generation: integer): boolean
local function remove_own(picked)
  if not (dir and stamp) or vim.fn.isdirectory(dir) == 0 then return end
  local pattern = "^" .. vim.pesc(stamp) .. "%-(%d+)%-"
  for name in vim.fs.dir(dir) do
    local of = name:match(pattern)
    if of and picked(tonumber(of)) then os.remove(vim.fs.joinpath(dir, name)) end
  end
  -- Only once empty.
  vim.uv.fs_rmdir(dir)
end

--- Writes one generation of entries, one for each buffer.
---@param buffers integer[]
---@param of integer the generation
---@return string[] names
local function write_entries(buffers, of)
  -- Each file is read before its time and size are checked, so a file written in between, as by an agent, is caught by
  -- the one or the other.
  ---@type table<integer, string|false>
  local sha256s = {}
  ---@type table<integer, boolean>
  local changed = {}
  for _, buffer in ipairs(buffers) do
    local file = vim.api.nvim_buf_get_name(buffer)
    sha256s[buffer] = file ~= "" and disk_sha256(file) or false
    changed[buffer] = file ~= "" and changed_while_open(buffer)
  end
  local names = {}
  for _, buffer in ipairs(buffers) do
    local entry = vim.fs.joinpath(dir, string.format("%s-%d-%d", stamp, of, buffer))
    local file = vim.api.nvim_buf_get_name(buffer)
    local options = {}
    for _, option in ipairs(WRITE_OPTIONS) do
      options[option] = vim.bo[buffer][option]
    end
    -- Buffer lines never hold a newline, so joining them keeps every other byte as it is.
    write(entry .. ".txt", table.concat(vim.api.nvim_buf_get_lines(buffer, 0, -1, false), "\n"))
    local undo = pcall(
      vim.api.nvim_buf_call,
      buffer,
      function() vim.cmd("silent wundo! " .. vim.fn.fnameescape(entry .. ".undo")) end
    )
    local sha256 = sha256s[buffer] or nil
    ---@type castro.SetAside
    local kept = {
      file = file ~= "" and file or nil,
      disk = { exists = sha256 ~= nil, sha256 = sha256, changedWhileOpen = changed[buffer] == true },
      options = options,
      filetype = file == "" and vim.bo[buffer].filetype or nil,
      undo = undo,
    }
    write(entry .. ".json.tmp", vim.json.encode(kept))
    assert(os.rename(entry .. ".json.tmp", entry .. ".json"))
    table.insert(names, M.describe(file))
  end
  return names
end

--- Writes every buffer's unsaved changes into the set-aside folder, in place of what this editor server set aside
--- before, so what is there is what it held when it last set them aside. Errors if any could not be written, keeping
--- what it set aside before, so the caller keeps running rather than lose them.
---@return string[] what was set aside, as named to you
function M.set_aside()
  local buffers = M.buffers()
  -- Saved since it last set them aside, as by a write right after :CastroStop.
  if #buffers == 0 then
    remove_own(function() return true end)
    return {}
  end
  if not dir then error("this editor server has no folder to set unsaved changes aside in") end
  assert(vim.fn.mkdir(dir, "p", tonumber("700", 8)) ~= 0 or vim.fn.isdirectory(dir) == 1, "cannot create " .. dir)
  if not stamp then
    local seconds, microseconds = vim.uv.gettimeofday()
    stamp = string.format("%013d-%d", seconds * 1000 + math.floor(microseconds / 1000), vim.fn.getpid())
  end
  generation = generation + 1
  local this = generation
  local ok, names = pcall(write_entries, buffers, this)
  if not ok then
    remove_own(function(of) return of == this end)
    error(names, 0)
  end
  remove_own(function(of) return of ~= this end)
  return names
end

--- Removes what this editor server set aside, as when it stops discarding its unsaved changes.
function M.discard() remove_own(function() return true end) end

--- Says something in the editor, once one is attached if none is yet, as when the editor server has just started.
---@param message string
---@param level integer
local function tell(message, level)
  if #vim.api.nvim_list_uis() > 0 then return vim.notify(message, level) end
  vim.api.nvim_create_autocmd("UIEnter", {
    group = vim.api.nvim_create_augroup("castro.set_aside.tell", { clear = false }),
    once = true,
    callback = function() vim.schedule(function() vim.notify(message, level) end) end,
  })
end

--- Loads a file into a listed buffer of its own. Beside another Neovim's swap file it loads without asking, since
--- Castro's 'shortmess' holds A (castro.options).
---@param file string
---@return integer buffer
local function load(file)
  local buffer = vim.fn.bufadd(file)
  vim.fn.bufload(buffer)
  vim.bo[buffer].buflisted = true
  return buffer
end

--- Shows the file on disk beside a buffer holding changes set aside before it changed, in a tab of their own.
---@param buffer integer
---@param disk string[] the file's lines on disk
---@return integer the tab's number
local function show_beside(buffer, disk)
  local current = vim.api.nvim_get_current_tabpage()
  local name = vim.api.nvim_buf_get_name(buffer)
  -- At the end, so the numbers of the tabs shown before stay as they were said to be.
  vim.cmd("$tabnew")
  local scratch = vim.api.nvim_get_current_buf()
  vim.bo[scratch].buftype = "nofile"
  vim.bo[scratch].bufhidden = "wipe"
  vim.bo[scratch].swapfile = false
  vim.api.nvim_buf_set_lines(scratch, 0, -1, false, disk)
  vim.api.nvim_buf_set_name(scratch, name .. " (on disk)")
  vim.bo[scratch].filetype = vim.bo[buffer].filetype
  vim.bo[scratch].modifiable = false
  vim.cmd.diffthis()
  vim.cmd("rightbelow vsplit")
  vim.api.nvim_win_set_buf(0, buffer)
  vim.cmd.diffthis()
  local tab = vim.api.nvim_tabpage_get_number(0)
  vim.api.nvim_set_current_tabpage(current)
  return tab
end

--- Restores one entry; returns how to name it, and what to say about its file if it changed on disk.
---@param entry string
---@return string name, string? changed
local function restore_one(entry)
  ---@type castro.SetAside
  local kept = vim.json.decode(assert(read(entry .. ".json")))
  local lines = vim.split(assert(read(entry .. ".txt")), "\n", { plain = true })
  local buffer, disk
  if kept.file then
    buffer = load(kept.file)
    disk = vim.api.nvim_buf_get_lines(buffer, 0, -1, false)
  else
    buffer = vim.api.nvim_create_buf(true, false)
  end
  vim.api.nvim_buf_set_lines(buffer, 0, -1, false, lines)
  for option, value in pairs(kept.options or {}) do
    pcall(function() vim.bo[buffer][option] = value end)
  end
  if kept.filetype and kept.filetype ~= "" then vim.bo[buffer].filetype = kept.filetype end
  -- Neovim reads undo history only onto the very text it was written for, which the buffer now holds.
  if kept.undo then
    pcall(vim.api.nvim_buf_call, buffer, function() vim.cmd("silent rundo " .. vim.fn.fnameescape(entry .. ".undo")) end)
  end
  vim.bo[buffer].modified = true
  local name = M.describe(kept.file)
  if not kept.file then return name end
  local sha256 = disk_sha256(kept.file)
  if not kept.disk.changedWhileOpen and sha256 == kept.disk.sha256 then return name end
  if sha256 == nil then
    based_on[buffer] = "an older file"
    return name, string.format("%s is gone from disk, so its changes are all there is of it until you save them", name)
  end
  -- Its text stays based on an older file than the one on disk, until you save it or load the file again.
  based_on[buffer] = "an older file"
  local tab = show_beside(buffer, disk)
  local what = kept.disk.exists and "changed on disk since you last saved it"
    or "is on disk now, though it was not when its changes were set aside"
  return name,
    string.format("%s %s; your changes are in its buffer, beside the file on disk in tab %d", name, what, tab)
end

--- Restores what an earlier editor server of this workspace set aside, as unsaved changes, and says so. An entry that
--- cannot be restored stays where it is, and the log says why.
function M.restore()
  if not dir or vim.fn.isdirectory(dir) == 0 then return end
  local entries = {}
  for name, kind in vim.fs.dir(dir) do
    if kind == "file" and name:match("%.json$") then table.insert(entries, (name:gsub("%.json$", ""))) end
  end
  if #entries == 0 then return M.tidy() end
  table.sort(entries)
  local restored, changed, failed = {}, {}, {}
  for _, name in ipairs(entries) do
    local entry = vim.fs.joinpath(dir, name)
    local ok, kept_name, note = pcall(restore_one, entry)
    if ok then
      table.insert(restored, kept_name)
      if note then table.insert(changed, note) end
      for _, suffix in ipairs({ ".json", ".txt", ".undo" }) do
        os.remove(entry .. suffix)
      end
    else
      table.insert(failed, name)
      log.write(string.format("could not restore the set-aside changes %s: %s", entry, kept_name))
    end
  end
  log.write(string.format("restored set-aside changes in %d buffers", #restored))
  if #restored > 0 then
    tell(
      string.format("Restored the unsaved changes set aside when this workspace's editor server stopped: %s.", M.list(restored)),
      vim.log.levels.INFO
    )
  end
  for _, note in ipairs(changed) do
    tell(note .. ".", vim.log.levels.WARN)
  end
  if #failed > 0 then
    tell(
      string.format("Some set-aside changes could not be restored and are still in %s; Castro's log says why.", dir),
      vim.log.levels.ERROR
    )
  end
  M.tidy()
end

--- Removes what a set-aside that never completed left, which only an editor server just started may do, since no other
--- editor server of its workspace runs then.
function M.tidy()
  if not dir then return end
  local complete = {}
  for name in vim.fs.dir(dir) do
    if name:match("%.json$") then complete[name:gsub("%.json$", "")] = true end
  end
  for name in vim.fs.dir(dir) do
    local entry = name:match("^(.*)%.txt$") or name:match("^(.*)%.undo$")
    if name:match("%.tmp$") or (entry and not complete[entry]) then os.remove(vim.fs.joinpath(dir, name)) end
  end
  vim.uv.fs_rmdir(dir)
end

return M
