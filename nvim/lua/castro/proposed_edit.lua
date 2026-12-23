-- A proposed edit of the agent's in the editor (docs/phase-3-plan.md step 6), which the agent's dialog opens here:
-- diffview's view of two files, your file on the left and the proposed edit on the right, which you change there; what
-- you leave on the right is what you accept, in the agent's dialog or here, with the accept-edit and reject-edit
-- actions or :CastroAccept and :CastroReject, which give the agent your answer over its connection (ADR-0020). The
-- proposed edit is a file in the agent's temporary folder, whose buffer Castro makes before diffview loads it, as one
-- written only by Castro: no language server starts for it, autosave, set-aside changes and the agent's file requests
-- leave it alone, and each change is written to its file, so the agent reads what you leave there, even once the
-- editor server stops. Saving it, as :w does, only writes it once more, since you may save out of habit mid-change.
local agents = require("castro.agents")
local log = require("castro.log")
local tell = require("castro.tell")

local M = {}

---@class castro.ProposedEdit
---@field path string your file, absolute
---@field buffer integer the proposed edit's buffer
---@field empty? integer the buffer of the empty file shown in place of yours, which is not there yet
---@field tab? integer the tab page its view is open in
---@field agent? integer the pid of the agent that proposed it, which takes your answer here; none from older agents

---@type table<string, castro.ProposedEdit> the proposed edits the agent opened here, by their file
local opened = {}

--- Writes a proposed edit's buffer to its file, as Neovim writes a file, with its encoding, line endings and the end
--- of its last line, and without the autocommands of a save, as a formatter's; returns why not. It is written beside
--- the file and renamed over it, so the agent, which reads the file as you change it and as you answer, never reads
--- one half written, as it could while a write overwrote it in place, as Castro has your own files written.
---@param buffer integer
---@return string? why
local function write(buffer)
  local file = vim.api.nvim_buf_get_name(buffer)
  local writing = file .. ".writing"
  local why
  vim.api.nvim_buf_call(buffer, function()
    local ignored = vim.o.eventignore
    vim.o.eventignore = "all"
    vim.bo[buffer].buftype = ""
    local ok, err = pcall(vim.cmd, "silent noautocmd keepalt write! " .. vim.fn.fnameescape(writing))
    vim.bo[buffer].buftype = "acwrite"
    vim.o.eventignore = ignored
    if not ok then why = tostring(err):match("(E%d+:[^\n]*)") or tostring(err) end
  end)
  if not why then
    local _, err = vim.uv.fs_rename(writing, file)
    why = err
  end
  if why then
    os.remove(writing)
    return why
  end
  vim.bo[buffer].modified = false
end

--- The buffer of a proposed edit's file, made before diffview loads it: one Castro writes, which no language server
--- attaches to and autosave leaves alone, written to its file as it changes.
---@param file string
---@param path string your file, whose type the proposed edit is
---@return integer
local function edit_buffer(file, path)
  local buffer = vim.fn.bufadd(file)
  vim.bo[buffer].buftype = "acwrite"
  vim.bo[buffer].bufhidden = "hide"
  vim.bo[buffer].swapfile = false
  vim.fn.bufload(buffer)
  -- Written as it was read, so an edit you leave as it is stays the agent's to the byte.
  vim.bo[buffer].fixendofline = false
  local filetype = vim.filetype.match({ filename = path, buf = buffer })
  if filetype and filetype ~= vim.bo[buffer].filetype then vim.bo[buffer].filetype = filetype end
  local group = vim.api.nvim_create_augroup("castro.proposed_edit." .. buffer, {})
  vim.api.nvim_create_autocmd({ "BufWriteCmd", "TextChanged", "InsertLeave" }, {
    group = group,
    buffer = buffer,
    callback = function(event)
      local why = write(buffer)
      if why and event.event == "BufWriteCmd" then
        tell("Could not keep your change to the proposed edit: " .. why, vim.log.levels.WARN)
      end
    end,
  })
  vim.api.nvim_create_autocmd("BufWipeout", {
    group = group,
    buffer = buffer,
    callback = function()
      for key, edit in pairs(opened) do
        if edit.buffer == buffer then opened[key] = nil end
      end
    end,
  })
  return buffer
end

--- Closes a proposed edit's view, if it is open.
---@param edit castro.ProposedEdit
local function close_view(edit)
  local tab = edit.tab
  edit.tab = nil
  if not tab or not vim.api.nvim_tabpage_is_valid(tab) then return end
  local view = require("diffview.lib").tabpage_to_view(tab)
  if view then view:close() end
end

--- The buffer of the empty file a view shows in place of yours, which is not there yet, for the view only.
---@param file string
---@return integer
local function empty_buffer(file)
  local buffer = vim.fn.bufadd(file)
  vim.bo[buffer].swapfile = false
  vim.fn.bufload(buffer)
  vim.bo[buffer].modifiable = false
  vim.bo[buffer].readonly = true
  return buffer
end

--- How you run an action here: its first key, if your keymap gives it one, or its command.
---@param action string
---@param command string
---@return string
local function how(action, command)
  for _, each in ipairs(require("castro.keymap").actions()) do
    if each.name == action and each.shortcuts[1] then return string.format("%s, :%s", each.shortcuts[1], command) end
  end
  return ":" .. command
end

---@class castro.ProposedEditSpec
---@field path string your file, absolute
---@field file string the proposed edit's file, absolute
---@field left string the file on the left: yours, or an empty one where yours is not there yet
---@field shown string your file as the agent names it, such as src/app.ts
---@field agent? integer the pid of the agent that proposes it

--- Opens a proposed edit in a tab page of its own, your file on the left and the edit on the right, keeping what you
--- changed in it when it was open before; another proposed edit's view open closes first.
---@param spec castro.ProposedEditSpec
function M.open(spec)
  for file, edit in pairs(opened) do
    if file ~= spec.file then close_view(edit) end
  end
  local edit = opened[spec.file]
  if edit and not vim.api.nvim_buf_is_valid(edit.buffer) then edit = nil end
  if edit then
    close_view(edit)
  else
    edit = { path = spec.path, buffer = edit_buffer(spec.file, spec.path) }
    opened[spec.file] = edit
  end
  if spec.left ~= spec.path then edit.empty = empty_buffer(spec.left) end
  edit.agent = spec.agent ~= vim.NIL and spec.agent or nil
  local NullAdapter = require("diffview.vcs.adapters.null").NullAdapter
  local FileDiffView = require("diffview.scene.views.diff.file_diff_view").FileDiffView
  local view = FileDiffView({
    -- Without the scratch guard, which would take the language server from your file when it is in a temporary
    -- folder; the edit's buffer has none anyway.
    adapter = NullAdapter.create({ toplevel = vim.fs.dirname(spec.left), scratch_guard = false }),
    left_path = spec.left,
    right_path = spec.file,
  })
  if not view:is_valid() then error("diffview did not open the proposed edit") end
  require("diffview.lib").add_view(view)
  view:open()
  edit.tab = view.tabpage
  tell(
    string.format(
      "The agent proposes this edit to %s: change it on the right, then accept it (%s) or reject it (%s) here, or answer it in the agent",
      spec.shown,
      how("accept-edit", "CastroAccept"),
      how("reject-edit", "CastroReject")
    ),
    vim.log.levels.INFO
  )
  log.write(string.format("opened the agent's proposed edit to %s", spec.path))
end

--- Writes a proposed edit's buffer to its file once more, for the agent to read what you left there; true when its
--- file holds it, or it has no buffer here, and why not otherwise.
---@param file string
---@return true|{ error: string }
function M.take(file)
  local edit = opened[file]
  if not edit or not vim.api.nvim_buf_is_valid(edit.buffer) then return true end
  local why = write(edit.buffer)
  if why then return { error = why } end
  return true
end

--- Closes a proposed edit's view and forgets its buffers, once you answered it in the agent.
---@param file string
function M.close(file)
  local edit = opened[file]
  if not edit then return true end
  opened[file] = nil
  close_view(edit)
  for _, buffer in ipairs({ edit.buffer, edit.empty }) do
    if vim.api.nvim_buf_is_valid(buffer) then vim.api.nvim_buf_delete(buffer, { force = true }) end
  end
  return true
end

--- The proposed edit open in the current tab page, and its file.
---@return string?, castro.ProposedEdit?
local function in_this_tab()
  local tab = vim.api.nvim_get_current_tabpage()
  for file, edit in pairs(opened) do
    if edit.tab == tab then return file, edit end
  end
end

--- The proposed edit open in the current tab page, for tests.
function M.current()
  local file, edit = in_this_tab()
  if file and edit then return { file = file, path = edit.path, buffer = edit.buffer } end
end

local NONE_HERE = "No proposed edit of the agent's is open in this tab"

--- Gives the agent that proposed the edit open in this tab page your answer, as its dialog would take it; accepting
--- takes what you left on the right, which is written to its file first. Says why not, where it can not.
---@param choice { accept: true }|{ reject: string }
local function answer(choice)
  local file, edit = in_this_tab()
  if not file or not edit then return tell(NONE_HERE, vim.log.levels.WARN) end
  if not edit.agent then
    return tell("The agent that proposed this edit runs an older version of Castro; answer it in the agent", vim.log.levels.WARN)
  end
  local why = write(edit.buffer)
  if why then return tell("Could not keep your change to the proposed edit: " .. why, vim.log.levels.WARN) end
  if not agents.notify_pid(edit.agent, "castro_proposed_edit", vim.tbl_extend("error", { file = file }, choice)) then
    return tell("The agent that proposed this edit is not connected to this editor; answer it in the agent", vim.log.levels.WARN)
  end
  log.write(string.format("%s the agent's proposed edit to %s here", choice.accept and "accepted" or "rejected", edit.path))
end

--- Accepts the proposed edit open in this tab page, as you left it.
function M.accept() answer({ accept = true }) end

--- Rejects the proposed edit open in this tab page, with what the agent should do instead: the reason given, or one
--- asked for, which may be empty.
---@param reason string?
function M.reject(reason)
  if reason then return answer({ reject = reason }) end
  if not in_this_tab() then return tell(NONE_HERE, vim.log.levels.WARN) end
  vim.ui.input({ prompt = "What should the agent do instead? (optional)" }, function(text)
    if text ~= nil then answer({ reject = vim.trim(text) }) end
  end)
end

function M.setup()
  vim.api.nvim_create_user_command("CastroAccept", function() M.accept() end, {
    desc = "Accept the agent's proposed edit open in this tab, as you left it",
  })
  vim.api.nvim_create_user_command(
    "CastroReject",
    function(command) M.reject(command.args ~= "" and command.args or nil) end,
    { nargs = "*", desc = "Reject the agent's proposed edit open in this tab, saying what it should do instead" }
  )
end

return M
