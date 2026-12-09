-- The agent's edit, write and read tools in the editor server (ADR-0006, the spec's "Edits and review"): a file the
-- editor server has loaded, whether or not a window shows it, is edited through that loaded copy and saved, so your
-- unsaved changes are kept, u undoes an agent's edit as one step, and every window's cursor and view stay on their
-- text. A copy holding unsaved changes while its file changed on disk is never edited. Each request carries the
-- agent's deadline, past which the agent wrote the file on disk instead, so a request answered late is dropped.
-- Files' text travels in base64, since the agent's RPC client reads Neovim's strings as UTF-8, and a line Neovim could
-- not convert to UTF-8 would lose its other bytes on the way.
local disk = require("castro.disk")

local M = {}

local BOM = "\239\187\191"
local SEPARATORS = { unix = "\n", dos = "\r\n", mac = "\r" }

local function wall_ms()
  local seconds, microseconds = vim.uv.gettimeofday()
  return seconds * 1000 + microseconds / 1000
end

---@param buffer integer
local function loaded_file(buffer) return vim.api.nvim_buf_is_loaded(buffer) and vim.bo[buffer].buftype == "" end

--- The loaded buffer of a file, by its exact name or, for a link or a name through one, by where it leads. Unlike
--- bufnr(), which takes a pattern, a name such as app/[id]/page.tsx is never matched against other files.
---@param path string absolute
---@return integer?
function M.buffer(path)
  local buffers = vim.tbl_filter(loaded_file, vim.api.nvim_list_bufs())
  for _, buffer in ipairs(buffers) do
    if vim.api.nvim_buf_get_name(buffer) == path then return buffer end
  end
  local real = vim.uv.fs_realpath(path)
  if not real then return nil end
  for _, buffer in ipairs(buffers) do
    local name = vim.api.nvim_buf_get_name(buffer)
    if name ~= "" and vim.uv.fs_realpath(name) == real then return buffer end
  end
  return nil
end

---@param buffer integer
local function shown(buffer) return vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ":~:.") end

--- Whether a buffer's text is held as UTF-8 in its file, where a byte order mark is the three bytes of BOM.
---@param buffer integer
local function utf8(buffer)
  local encoding = vim.bo[buffer].fileencoding
  return encoding == "" or encoding == "utf-8" or encoding == "utf8"
end

--- Whether a buffer is empty, which Neovim writes as no bytes, rather than one empty line.
---@param buffer integer
local function empty(buffer)
  if vim.api.nvim_buf_line_count(buffer) > 1 then return false end
  if vim.api.nvim_buf_get_lines(buffer, 0, 1, true)[1] ~= "" then return false end
  return vim.api.nvim_buf_call(buffer, function() return vim.fn.wordcount().bytes end) == 0
end

--- A buffer's text as saving it would write it, in UTF-8: its line endings, the end of its last line, and its byte
--- order mark.
---@param buffer integer
---@return string
local function text_of(buffer)
  if empty(buffer) then return "" end
  local bo = vim.bo[buffer]
  local separator = SEPARATORS[bo.fileformat] or "\n"
  local last = (bo.endofline or (bo.fixendofline and not bo.binary)) and separator or ""
  local bom = bo.bomb and utf8(buffer) and BOM or ""
  return bom .. table.concat(vim.api.nvim_buf_get_lines(buffer, 0, -1, true), separator) .. last
end

--- A file's text as a buffer's lines, with whether it starts with a byte order mark and ends its last line.
---@param buffer integer
---@param text string
---@return string[] lines, boolean bom, boolean eol
local function lines_of(buffer, text)
  local bom = text:sub(1, #BOM) == BOM
  if bom then text = text:sub(#BOM + 1) end
  if text == "" then return {}, bom, true end
  local format = vim.bo[buffer].fileformat
  local lines
  if format == "dos" then
    lines = vim.split(text, "\r?\n")
  else
    lines = vim.split(text, SEPARATORS[format] or "\n", { plain = true })
  end
  local eol = lines[#lines] == ""
  if eol then lines[#lines] = nil end
  return lines, bom, eol
end

--- The changes from one list of lines to another, as vim.text.diff's indices: start and count in each.
---@param old string[]
---@param new string[]
---@return integer[][]?
local function hunks(old, new)
  if #old == 0 or #new == 0 then return nil end
  -- A NUL byte, which a line holds as a newline, would split it in two.
  for _, list in ipairs({ old, new }) do
    for _, line in ipairs(list) do
      if line:find("[%z\n]") then return nil end
    end
  end
  return vim.text.diff(
    table.concat(old, "\n") .. "\n",
    table.concat(new, "\n") .. "\n",
    { result_type = "indices", algorithm = "histogram" }
  ) --[[@as integer[][] ]]
end

--- Changes a buffer's lines to new ones, only where they differ, so the marks, cursors and views elsewhere stay on
--- their text, as Neovim moves them for each change.
---@param buffer integer
---@param new string[]
local function replace_lines(buffer, new)
  local old = empty(buffer) and {} or vim.api.nvim_buf_get_lines(buffer, 0, -1, true)
  local changes = hunks(old, new)
  if not changes then return vim.api.nvim_buf_set_lines(buffer, 0, -1, true, new) end
  for index = #changes, 1, -1 do
    local start_old, count_old, start_new, count_new = unpack(changes[index])
    local lines = vim.list_slice(new, start_new, start_new + count_new - 1)
    -- An insertion comes after its start line.
    local from = count_old == 0 and start_old or start_old - 1
    vim.api.nvim_buf_set_lines(buffer, from, from + count_old, true, lines)
  end
end

--- Where a line of the old text is in the new one, through the changes between them: the same text where it was
--- kept, and the start of what replaced it otherwise.
---@param changes integer[][]
---@param line integer
---@return integer
local function moved(changes, line)
  local shift = 0
  for _, change in ipairs(changes) do
    local start_old, count_old, start_new, count_new = unpack(change)
    local before = count_old == 0 and line <= start_old or line < start_old
    if before then break end
    if line < start_old + count_old then return math.max(start_new + math.min(line - start_old, count_new - 1), 1) end
    shift = count_new - count_old + shift
  end
  return line + shift
end

--- Runs a change to a buffer as one undo step of its own, closing the step before, as a user typing in insert mode
--- has open, and its own, so what is typed next is another.
---@param buffer integer
---@param change fun()
local function as_one_undo_step(buffer, change)
  vim.api.nvim_buf_call(buffer, function()
    vim.go.undolevels = vim.go.undolevels
    change()
    vim.go.undolevels = vim.go.undolevels
  end)
end

--- Reads a buffer without changes again from its file, which changed on disk, as Neovim does, which u undoes, keeping
--- every window's cursor and view on their text.
---@param buffer integer
function M.reload(buffer)
  local old = vim.api.nvim_buf_get_lines(buffer, 0, -1, true)
  local views = {}
  for _, window in ipairs(vim.fn.win_findbuf(buffer)) do
    views[window] = vim.api.nvim_win_call(window, vim.fn.winsaveview)
  end
  vim.api.nvim_buf_call(buffer, function() vim.cmd("silent edit") end)
  local changes = hunks(old, vim.api.nvim_buf_get_lines(buffer, 0, -1, true)) or {}
  local count = vim.api.nvim_buf_line_count(buffer)
  for window, view in pairs(views) do
    if vim.api.nvim_win_is_valid(window) then
      view.lnum = math.min(moved(changes, view.lnum), count)
      view.topline = math.min(moved(changes, view.topline), count)
      vim.api.nvim_win_call(window, function() vim.fn.winrestview(view) end)
    end
  end
end

--- Neovim refuses some changes while it is busy with something else, as in the middle of a mapping or while the
--- command-line window is open, which a later try gets past.
---@param err string
local function not_now(err) return err:match("E523:") or err:match("E565:") or err:match("E11:") end

--- Why the agent's edit was not made, by the conflict that stopped it.
local CONFLICTS = {
  changed = "%s holds unsaved changes in the editor, and the file changed on disk since, so it was not changed. Tell the user, who settles it in the editor: :w! saves the editor's copy over the file, :e! loads the one on disk.",
  gone = "%s holds unsaved changes in the editor, and the file is gone from disk since, so it was not changed. Tell the user, who settles it in the editor: :w writes the editor's copy again.",
  older = "%s holds changes in the editor that were set aside over an older version of the file, so it was not changed. Tell the user, who settles it in the editor: :w! saves the editor's copy over the file, :e! loads the one on disk.",
}

--- Why you cannot change a file in the editor now, by the conflict that stops it.
local YOURS = {
  changed = "%s holds unsaved changes, and the file changed on disk since: :w! saves yours over it, :e! loads the one on disk",
  gone = "%s holds unsaved changes, and the file is gone from disk since: :w writes it again",
  older = "%s holds changes set aside over an older version of the file: :w! saves them over it, :e! loads the one on disk",
}

--- The answer that refuses a change for a conflict: why, for the agent, and for you, as when you undo a turn.
---@param buffer integer
---@param conflict "changed"|"gone"|"older"
local function refusal(buffer, conflict)
  return {
    refused = string.format(CONFLICTS[conflict], shown(buffer)),
    yours = string.format(YOURS[conflict], shown(buffer)),
  }
end

--- Makes a buffer ready for a change: the conflict that stops it, if it holds changes to a file that changed on
--- disk, or else the buffer read again if its file changed on disk.
---@param buffer integer
---@return "changed"|"gone"|"older"|nil conflict
local function prepare(buffer)
  if vim.bo[buffer].modified then
    local conflict = disk.conflict(buffer)
    if conflict then return conflict end
  end
  -- Saving over a file Neovim did not read would ask whether to.
  if disk.changed(buffer) and vim.uv.fs_stat(vim.api.nvim_buf_get_name(buffer)) then M.reload(buffer) end
end

--- Whether the agent's edit can go through a buffer: one Neovim lets it change and save; the file of any other is
--- written on disk, as Neovim reads it again or tells of it.
---@param buffer integer
local function editable(buffer) return vim.bo[buffer].modifiable and not vim.bo[buffer].readonly end

--- What answers a request in place of its result: that it came too late, or that the editor server is stopping.
---@param deadline number milliseconds since the epoch
local function unavailable(deadline)
  if wall_ms() > deadline then return { late = true } end
  local idle = require("castro.idle")
  if idle.stopping() then return { stopping = true } end
  idle.touch()
end

--- Answers a request, or that Neovim was too busy to and the agent should ask again in a moment.
---@param answer fun(): table
local function answering(answer)
  local ok, result = pcall(answer)
  if ok then return result end
  if not_now(tostring(result)) then return { later = true } end
  error(result, 0)
end

--- A file as the agent's tools read it: the loaded copy's text, in base64, with its changedtick, or that the file is
--- to be read on disk. For "read", only a copy holding unsaved changes is read, since the file on disk is the same
--- otherwise; for "edit", the copy is made ready for the edit first, and is read whether or not it holds changes.
---@param path string absolute
---@param purpose "read"|"edit"
---@param deadline number milliseconds since the epoch
function M.read(path, purpose, deadline)
  local early = unavailable(deadline)
  if early then return early end
  return answering(function()
    local buffer = M.buffer(path)
    if not buffer then return { disk = true } end
    if purpose == "read" then
      if not vim.bo[buffer].modified then return { disk = true } end
      return { bytes = vim.base64.encode(text_of(buffer)), tick = vim.api.nvim_buf_get_changedtick(buffer) }
    end
    if not editable(buffer) then return { disk = true } end
    local conflict = prepare(buffer)
    if conflict then return refusal(buffer, conflict) end
    return { bytes = vim.base64.encode(text_of(buffer)), tick = vim.api.nvim_buf_get_changedtick(buffer) }
  end)
end

--- Saves a buffer the agent changed, as autosave does; returns why it could not, unless Neovim was only too busy, in
--- which case autosave saves it in a moment.
---@param buffer integer
---@return string?
local function save(buffer)
  local confirm = vim.o.confirm
  vim.o.confirm = false
  local ok, err = pcall(vim.api.nvim_buf_call, buffer, function() vim.cmd("silent lockmarks update") end)
  vim.o.confirm = confirm
  if ok then return nil end
  err = tostring(err):match("(E%d+:[^\n]*)") or tostring(err):match("^[^\n]*")
  if not_now(err) then return nil end
  return err
end

--- Undoes the agent's change to a buffer, keeping every window's cursor and view.
---@param buffer integer
local function undo(buffer)
  local views = {}
  for _, window in ipairs(vim.fn.win_findbuf(buffer)) do
    views[window] = vim.api.nvim_win_call(window, vim.fn.winsaveview)
  end
  vim.api.nvim_buf_call(buffer, function() vim.cmd("silent undo") end)
  for window, view in pairs(views) do
    vim.api.nvim_win_call(window, function() vim.fn.winrestview(view) end)
  end
end

--- Makes a buffer a file's new text, as one undo step, and saves it; undoes it and says why if it cannot be saved.
---@param buffer integer
---@param text string
---@return string? failed
local function put(buffer, text)
  local lines, bom, eol = lines_of(buffer, text)
  as_one_undo_step(buffer, function()
    replace_lines(buffer, lines)
    if #lines > 0 then vim.bo[buffer].endofline = eol end
    if utf8(buffer) then vim.bo[buffer].bomb = bom end
  end)
  local failed = save(buffer)
  if failed then undo(buffer) end
  return failed
end

--- Writes a file's new text, in base64, through its loaded copy, as one undo step, and saves it. base is what the
--- text was made from: the changedtick the copy had when the agent read it, "disk" when the agent read the file on
--- disk, or nil when the text is new, as the write tool's. Answers "changed" when the copy changed since, or was
--- loaded since the agent read the disk, for the agent to make its edit again; "disk" when the agent writes the file
--- on disk.
---@param path string absolute
---@param bytes string base64
---@param base integer|"disk"|nil
---@param deadline number milliseconds since the epoch
function M.write(path, bytes, base, deadline)
  local early = unavailable(deadline)
  if early then return early end
  if base == vim.NIL then base = nil end
  return answering(function()
    local buffer = M.buffer(path)
    if not buffer then
      if base == nil or base == "disk" then return { disk = true } end
      return { changed = true }
    end
    if base == "disk" then return { changed = true } end
    if not editable(buffer) then return { disk = true } end
    if base and vim.api.nvim_buf_get_changedtick(buffer) ~= base then return { changed = true } end
    local conflict = prepare(buffer)
    if conflict then return refusal(buffer, conflict) end
    -- A file Neovim may not write is left to the disk, whose error says why.
    if vim.uv.fs_stat(path) and not vim.uv.fs_access(path, "W") then return { disk = true } end
    local failed = put(buffer, vim.base64.decode(bytes))
    if failed then
      return { refused = string.format("Could not save %s in the editor, so it was not changed: %s", shown(buffer), failed) }
    end
    return { written = true }
  end)
end

--- Makes a file a text, through its loaded copy when the editor server has one, as one undo step that keeps your
--- unsaved changes from being lost to u, and on disk otherwise, as restoring a file in review does. Returns why the
--- file was not changed, if it was not.
---@param path string absolute
---@param text string
---@return string? why
function M.put(path, text)
  local buffer = M.buffer(path)
  if not buffer then
    vim.fn.mkdir(vim.fs.dirname(path), "p")
    local file, err = io.open(path, "wb")
    if not file then return string.format("Could not write %s: %s", vim.fn.fnamemodify(path, ":~:."), err) end
    file:write(text)
    file:close()
    return nil
  end
  if not editable(buffer) then return shown(buffer) .. " cannot be changed" end
  local conflict = prepare(buffer)
  if conflict then return string.format(YOURS[conflict], shown(buffer)) end
  local failed = put(buffer, text)
  if failed then return string.format("Could not save %s: %s", shown(buffer), failed) end
end

--- Changes lines of a file through its loaded copy, loading the file if the editor server has not, as one undo step,
--- and saves it, as a revert in review does. change gets the copy's lines and answers the first line to replace, from
--- 0, the line after the last, and the new lines, or nil and why it makes no change. Returns why the file was not
--- changed, if it was not.
---@param path string absolute
---@param change fun(lines: string[]): integer?, integer|string?, string[]?
---@return string? why
function M.change(path, change)
  local buffer = M.buffer(path)
  if not buffer then
    if not vim.uv.fs_stat(path) then return vim.fn.fnamemodify(path, ":~:.") .. " is gone" end
    buffer = vim.fn.bufadd(path)
    vim.bo[buffer].swapfile = false
    vim.fn.bufload(buffer)
  end
  if not editable(buffer) then return shown(buffer) .. " cannot be changed" end
  local conflict = prepare(buffer)
  if conflict then return string.format(YOURS[conflict], shown(buffer)) end
  local lines = empty(buffer) and {} or vim.api.nvim_buf_get_lines(buffer, 0, -1, true)
  local first, last, new = change(lines)
  if not first then return last --[[@as string]] end
  -- An empty file's buffer holds one empty line, which the new lines take the place of.
  if #lines == 0 then last = -1 end
  as_one_undo_step(buffer, function()
    vim.api.nvim_buf_set_lines(buffer, first, last --[[@as integer]], true, new --[[@as string[] ]])
  end)
  local failed = save(buffer)
  if failed then
    undo(buffer)
    return string.format("Could not save %s: %s", shown(buffer), failed)
  end
end

return M
