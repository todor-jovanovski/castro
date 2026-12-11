-- Autosave (the spec's "Neovim configuration"): every change to a file is saved on its own, as Rider saves, about a
-- second after the last change to it in any mode, and at once when you leave its buffer, the editor loses focus or it
-- detaches, so a closed editor, a crash or a restart of the Mac loses at most that second. Changes made in a buffer you
-- are not looking at, as by a rename across files, are saved the same way.
-- It never writes over a file that changed on disk since its buffer last read or wrote it, a file Neovim cannot write
-- or a buffer with no file: it says so once, and an editor server that stops sets them aside (castro.set_aside).
-- Neovim's own questions about a file that changed on disk would hold every request to the editor server until someone
-- answered them, so Castro answers them, as soon as the file changes (castro.disk_watch): a buffer without changes is
-- read again from the file on disk, with every cursor and view kept on their text (castro.files), and one with changes
-- keeps them, and is said to hold changes to a file that changed. Saving never formats (castro.editing).
local disk = require("castro.disk")
local files = require("castro.files")
local log = require("castro.log")
local tell = require("castro.tell")

local M = {}

--- How long after the last change to a file it is saved; a test that checks the saves made at once lengthens it, so
--- only those can save.
M.delay_ms = 1000

---@type table<integer, integer> when each watched buffer last changed, in milliseconds of Neovim's monotonic clock
local changed_at = {}
---@type table<integer, integer> the changedtick each buffer had when autosave last tried and failed to save it, so it
--- tries again only once it changes or you leave it
local tried = {}
---@type table<integer, string> what each buffer that could not be saved was last told about, so it is told once
local told = {}
---@type table<integer, boolean>
local watched = {}
local timer = assert(vim.uv.new_timer())

local function now_ms() return vim.uv.hrtime() / 1e6 end

--- Whether a buffer holds changes to a file autosave writes: a loaded file buffer, modified, modifiable and not
--- read-only.
---@param buffer integer
local function holds_changes(buffer)
  return vim.api.nvim_buf_is_loaded(buffer)
    and vim.bo[buffer].modified
    and vim.bo[buffer].buftype == ""
    and vim.bo[buffer].modifiable
    and not vim.bo[buffer].readonly
    and vim.api.nvim_buf_get_name(buffer) ~= ""
end

--- Says once why a buffer is not saved, until it is saved or the reason changes.
---@param buffer integer
---@param message string
local function tell_once(buffer, message)
  if told[buffer] == message then return end
  told[buffer] = message
  log.write(message)
  tell(message, vim.log.levels.WARN)
end

---@param buffer integer
local function name(buffer) return vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ":~:.") end

local CONFLICTS = {
  changed = "%s changed on disk since you opened or last saved it, so your changes are not saved over it on their own: "
    .. ":w! saves yours over it, :e! loads the one on disk",
  gone = "%s is gone from disk, so it is not saved on its own: :w writes it again",
}

--- Neovim refuses some commands while it is busy with something else, as in the middle of a mapping, which a later
--- try gets past.
---@param err string
local function not_now(err) return err:match("E523:") or err:match("E565:") or err:match("E11:") end

--- Saves a buffer's changes if it holds any it can save, as :update does, without asking anything. Returns true if
--- Neovim was too busy to, and it is worth trying again in a moment.
---@param buffer integer
---@return boolean? later
local function save(buffer)
  if not holds_changes(buffer) then return end
  local tick = vim.api.nvim_buf_get_changedtick(buffer)
  local conflict = disk.conflict(buffer)
  -- One restored from set-aside changes over a newer file was said to be when it was restored.
  if conflict == "older" then return end
  if conflict then
    tried[buffer] = tick
    return tell_once(buffer, string.format(CONFLICTS[conflict], name(buffer)))
  end
  -- 'confirm' would turn a refusal, as for a file you may not write, into a question that holds every request to the
  -- editor server until someone answers it.
  local confirm = vim.o.confirm
  vim.o.confirm = false
  local typing = buffer == vim.api.nvim_get_current_buf() and vim.api.nvim_get_mode().mode:match("^[iR]")
  local ok, err = pcall(vim.api.nvim_buf_call, buffer, function()
    vim.cmd("silent lockmarks update")
    -- Writing the undo file ends the undo step, so what one insert types would take more than one u to undo.
    if typing then pcall(vim.cmd.undojoin) end
  end)
  vim.o.confirm = confirm
  if ok then
    told[buffer], tried[buffer] = nil, nil
    return
  end
  -- Neovim's message alone, without the Lua around it.
  err = tostring(err):match("(E%d+:[^\n]*)") or tostring(err):match("^[^\n]*")
  if not_now(err) then return true end
  tried[buffer] = tick
  tell_once(buffer, string.format("Could not save %s, so it stays unsaved: %s", name(buffer), err))
end

--- Reads a buffer without changes again from its file, which changed on disk, keeping every cursor and view on their
--- text, or says it holds changes to a file that changed, if it has gained some since.
---@param buffer integer
local function read_again(buffer)
  if not vim.api.nvim_buf_is_loaded(buffer) or not disk.changed(buffer) then return end
  if vim.bo[buffer].modified then return save(buffer) end
  if not vim.uv.fs_stat(vim.api.nvim_buf_get_name(buffer)) then return end
  local ok, err = pcall(files.reload, buffer)
  if ok then return end
  err = tostring(err):match("(E%d+:[^\n]*)") or tostring(err):match("^[^\n]*")
  if not_now(err) then return vim.defer_fn(function() read_again(buffer) end, 200) end
  tell_once(buffer, string.format("Could not read %s again, which changed on disk: %s", name(buffer), err))
end

--- Saves the buffers whose last change was long enough ago, and waits for the rest.
local function save_due()
  local soonest
  for buffer, at in pairs(changed_at) do
    if not holds_changes(buffer) then
      changed_at[buffer] = nil
    elseif tried[buffer] == vim.api.nvim_buf_get_changedtick(buffer) then
      changed_at[buffer] = nil
    else
      local left = at + M.delay_ms - now_ms()
      -- Not in the middle of a mapping, an operator or insert-mode completion, which a write could disturb.
      if left <= 0 and not vim.fn.state():match("[moa]") and not save(buffer) then
        changed_at[buffer] = nil
      else
        soonest = math.min(soonest or math.huge, math.max(left, 50))
      end
    end
  end
  if soonest then timer:start(math.ceil(soonest), 0, vim.schedule_wrap(save_due)) end
end

--- Notes a change to a buffer. Called as the change is made, when nothing but this may be done.
---@param buffer integer
local function changed(buffer)
  changed_at[buffer] = now_ms()
  if not timer:is_active() then timer:start(M.delay_ms, 0, vim.schedule_wrap(save_due)) end
end

--- Watches a file buffer for changes, whatever makes them.
---@param buffer integer
local function watch(buffer)
  if watched[buffer] or not vim.api.nvim_buf_is_loaded(buffer) then return end
  watched[buffer] = vim.api.nvim_buf_attach(buffer, false, {
    on_lines = function() changed(buffer) end,
    on_detach = function() watched[buffer] = nil end,
  })
end

--- Saves at once every buffer holding changes it can save, as when the editor server stops.
function M.flush()
  for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
    changed_at[buffer] = nil
    save(buffer)
  end
end

function M.setup()
  local group = vim.api.nvim_create_augroup("castro.autosave", {})
  vim.api.nvim_create_autocmd({ "BufReadPost", "BufNewFile", "BufFilePost" }, {
    group = group,
    callback = function(event) watch(event.buf) end,
  })
  -- What it was told about a buffer no longer holds once its file was read or written again.
  vim.api.nvim_create_autocmd({ "BufReadPost", "BufWritePost", "BufWipeout" }, {
    group = group,
    callback = function(event) told[event.buf], tried[event.buf] = nil, nil end,
  })
  -- A change to how the file is written changes no line.
  vim.api.nvim_create_autocmd("OptionSet", {
    group = group,
    pattern = { "fileformat", "fileencoding", "bomb", "endofline", "fixendofline" },
    callback = function()
      if vim.v.option_type == "local" then changed(vim.api.nvim_get_current_buf()) end
    end,
  })
  vim.api.nvim_create_autocmd("FileChangedShell", {
    group = group,
    callback = function(event)
      local reason = vim.v.fcs_reason
      -- Neovim's reading the buffer again would keep each cursor on its line number, and the buffer cannot be changed
      -- while this runs, so it is read again in a moment.
      vim.v.fcs_choice = ""
      if vim.bo[event.buf].modified then
        if reason == "conflict" or reason == "changed" or reason == "deleted" then
          vim.schedule(function()
            if vim.api.nvim_buf_is_valid(event.buf) then save(event.buf) end
          end)
        end
      elseif reason == "changed" or reason == "time" then
        -- The same text written again is read again too, or saving would ask whether to write over a file that
        -- changed since it was read.
        vim.schedule(function() read_again(event.buf) end)
      end
    end,
  })
  vim.api.nvim_create_autocmd("BufLeave", {
    group = group,
    callback = function(event)
      vim.schedule(function()
        if vim.api.nvim_buf_is_valid(event.buf) then save(event.buf) end
      end)
    end,
  })
  vim.api.nvim_create_autocmd("FocusLost", {
    group = group,
    callback = function() vim.schedule(M.flush) end,
  })
  require("castro.editors").on_change(function(attached, before)
    if attached < before then M.flush() end
  end)
  for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
    watch(buffer)
  end
end

return M
