-- The agent's probes and pauses in the editor server (docs/phase-4-plan.md's step 2): breakpoints of the agent's, each
-- on a line of a file the editor server keeps loaded, shown with a sign of its own beside your breakpoints. Each sits on
-- an extmark, so edits through the editor server, the agent's included, move it with its line; a file read again from
-- disk finds each line again by its text, and a mark whose line is gone says so rather than moving to another.
local M = {}

---@class castro.Mark
---@field id string "p1" for a probe, "b1" for a pause
---@field kind "probe"|"pause"
---@field owner string the session of the agent that set it
---@field buffer integer
---@field extmark integer
---@field text string its line's text, trimmed, by which it is found again
---@field line integer its line when last seen
---@field condition string?
---@field expressions string[]? what a probe records; nil for the locals
---@field count integer? how many hits a probe records before it is removed
---@field hits integer how many hits it has had
---@field gone string? why its line is gone, once it is
---@field created integer

local NAMESPACE = vim.api.nvim_create_namespace("castro.debug.marks")
local SIGNS = {
  probe = { text = "◇", hl = "CastroProbe" },
  pause = { text = "■", hl = "CastroPause" },
}
--- Above nvim-dap's breakpoints, at 21, and below the line a stopped app is on, at 22.
local PRIORITY = 21

---@type table<string, castro.Mark>
local marks = {}
local numbers = { probe = 0, pause = 0 }
---@type table<integer, boolean> the buffers whose changes are watched
local watched = {}
---@type fun(mark: castro.Mark)? called once a mark's line is gone
local on_gone

---@param mark castro.Mark
local function sign_of(mark)
  return {
    id = mark.extmark,
    sign_text = SIGNS[mark.kind].text,
    sign_hl_group = SIGNS[mark.kind].hl,
    priority = PRIORITY,
    invalidate = true,
  }
end

--- The line a mark is on now, or nil once its line is gone.
---@param mark castro.Mark
---@return integer?
function M.line(mark)
  if mark.gone or not vim.api.nvim_buf_is_valid(mark.buffer) then return nil end
  local found = vim.api.nvim_buf_get_extmark_by_id(mark.buffer, NAMESPACE, mark.extmark, { details = true })
  if #found == 0 or (found[3] and found[3].invalid) then return nil end
  return found[1] + 1
end

---@param buffer integer
---@param line integer
local function text_at(buffer, line) return vim.trim(vim.api.nvim_buf_get_lines(buffer, line - 1, line, false)[1] or "") end

--- Whether a line's text is what the agent gave, whole, or a part long enough to tell it apart.
---@param line string trimmed
---@param given string trimmed
local function matches(line, given) return line == given or (#given >= 3 and line:find(given, 1, true) ~= nil) end

--- The lines of a buffer whose text matches, or with exact, whose text is the same, nearest to a line first.
---@param buffer integer
---@param text string
---@param near integer
---@param exact boolean?
---@return integer[]
local function lines_with(buffer, text, near, exact)
  local found = {}
  for index, line in ipairs(vim.api.nvim_buf_get_lines(buffer, 0, -1, false)) do
    local trimmed = vim.trim(line)
    if exact and trimmed == text or not exact and matches(trimmed, text) then table.insert(found, index) end
  end
  table.sort(found, function(a, b) return math.abs(a - near) < math.abs(b - near) end)
  return found
end

---@param mark castro.Mark
---@param why string
local function lose(mark, why)
  if mark.gone then return end
  mark.gone = why
  pcall(vim.api.nvim_buf_del_extmark, mark.buffer, NAMESPACE, mark.extmark)
  if on_gone then on_gone(mark) end
end

---@param buffer integer
local function watch(buffer)
  if watched[buffer] then return end
  watched[buffer] = true
  local scheduled = false
  vim.api.nvim_buf_attach(buffer, false, {
    on_lines = function()
      if not watched[buffer] then return true end
      if scheduled then return end
      scheduled = true
      vim.schedule(function()
        scheduled = false
        if vim.api.nvim_buf_is_valid(buffer) then M.check(buffer) end
      end)
    end,
    on_reload = function() end,
    on_detach = function() watched[buffer] = nil end,
  })
end

--- Checks the marks of a buffer after a change: each keeps its line, with the line's new text, or is gone.
---@param buffer integer
function M.check(buffer)
  for _, mark in pairs(marks) do
    if mark.buffer == buffer and not mark.gone then
      local line = M.line(mark)
      if line then
        mark.line = line
        mark.text = text_at(buffer, line)
      else
        lose(mark, "its line was deleted")
      end
    end
  end
end

--- Places a buffer's marks again by their text, after the buffer was read again from disk.
---@param buffer integer
local function refind(buffer)
  for _, mark in pairs(marks) do
    if mark.buffer == buffer and not mark.gone then
      local found = lines_with(buffer, mark.text, mark.line, true)[1]
      if found then
        mark.line = found
        vim.api.nvim_buf_set_extmark(buffer, NAMESPACE, found - 1, 0, sign_of(mark))
      else
        lose(mark, "its line is gone from " .. vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ":."))
      end
    end
  end
  watch(buffer)
end

--- A file's buffer, loaded without a swap file if it was not, and kept loaded.
---@param path string
---@return integer? buffer, string? err
function M.load(path)
  local existing = vim.fn.bufnr(path)
  if existing == -1 and not vim.uv.fs_stat(path) then
    return nil, vim.fn.fnamemodify(path, ":.") .. " does not exist"
  end
  local buffer = existing ~= -1 and existing or vim.fn.bufadd(path)
  if not vim.api.nvim_buf_is_loaded(buffer) then
    vim.bo[buffer].swapfile = false
    vim.fn.bufload(buffer)
  end
  return buffer
end

---@class castro.MarkSpec
---@field kind "probe"|"pause"
---@field owner string
---@field path string absolute
---@field line integer
---@field text string
---@field condition string?
---@field expressions string[]?
---@field count integer?

--- Sets a mark on the line the agent named, if it holds the text the agent gave, or else on the one line that does,
--- nearest first; says where it went and why it moved, or why it could not be set.
---@param spec castro.MarkSpec
---@return castro.Mark? mark, string? note_or_err
function M.add(spec)
  local buffer, missing = M.load(spec.path)
  if not buffer then return nil, missing end
  local file = vim.fn.fnamemodify(spec.path, ":.")
  local given = vim.trim(spec.text or "")
  if given == "" then return nil, "Give the line's text, so a stale line number never sets it on another line" end
  local count = vim.api.nvim_buf_line_count(buffer)
  local line, note = spec.line, nil
  if line < 1 or line > count or not matches(text_at(buffer, line), given) then
    local found = lines_with(buffer, given, spec.line)
    if #found == 0 then
      local reads = line >= 1 and line <= count and (", which reads: " .. text_at(buffer, line)) or ""
      return nil, string.format("%s has no line with %q; line %d%s", file, given, spec.line, reads)
    end
    if #found > 1 and math.abs(found[1] - spec.line) == math.abs(found[2] - spec.line) then
      return nil, string.format("%q is on lines %d and %d of %s; give the line number", given, found[1], found[2], file)
    end
    note = string.format("line %d reads otherwise, so it is on line %d, which holds the text", spec.line, found[1])
    line = found[1]
  end
  numbers[spec.kind] = numbers[spec.kind] + 1
  ---@type castro.Mark
  local mark = {
    id = (spec.kind == "probe" and "p" or "b") .. numbers[spec.kind],
    kind = spec.kind,
    owner = spec.owner,
    buffer = buffer,
    extmark = 0,
    text = text_at(buffer, line),
    line = line,
    condition = spec.condition,
    expressions = spec.expressions,
    count = spec.count,
    hits = 0,
    created = os.time(),
  }
  local options = sign_of(mark)
  options.id = nil
  mark.extmark = vim.api.nvim_buf_set_extmark(buffer, NAMESPACE, line - 1, 0, options)
  marks[mark.id] = mark
  watch(buffer)
  return mark, note
end

--- Takes a mark off.
---@param mark castro.Mark
function M.remove(mark)
  marks[mark.id] = nil
  pcall(vim.api.nvim_buf_del_extmark, mark.buffer, NAMESPACE, mark.extmark)
end

---@param id string
---@return castro.Mark?
function M.get(id) return marks[id] end

--- Every mark, by when it was set.
---@return castro.Mark[]
function M.all()
  local list = vim.tbl_values(marks)
  table.sort(list, function(a, b)
    if a.kind ~= b.kind then return a.kind == "probe" end
    return tonumber(a.id:sub(2)) < tonumber(b.id:sub(2))
  end)
  return list
end

--- The marks of a buffer that are set, by line.
---@param buffer integer
---@return table<integer, castro.Mark[]>
function M.by_line(buffer)
  local lines = {}
  for _, mark in pairs(marks) do
    if mark.buffer == buffer then
      local line = M.line(mark)
      if line then
        lines[line] = lines[line] or {}
        table.insert(lines[line], mark)
      end
    end
  end
  return lines
end

--- The buffers that hold marks.
---@return table<integer, boolean>
function M.buffers()
  local buffers = {}
  for _, mark in pairs(marks) do
    if not mark.gone then buffers[mark.buffer] = true end
  end
  return buffers
end

--- Where a mark is, as the agent reads it.
---@param mark castro.Mark
function M.place(mark)
  local path = vim.api.nvim_buf_is_valid(mark.buffer) and vim.api.nvim_buf_get_name(mark.buffer) or "?"
  return { path = path, line = M.line(mark) or mark.line, text = mark.text }
end

---@param callback fun(mark: castro.Mark)
function M.setup(callback)
  on_gone = callback
  vim.api.nvim_set_hl(0, "CastroProbe", { default = true, link = "DiagnosticInfo" })
  vim.api.nvim_set_hl(0, "CastroPause", { default = true, link = "DiagnosticWarn" })
  local group = vim.api.nvim_create_augroup("castro.debug.marks", {})
  -- A file read again from disk, as by a git checkout or a reload, replaces every line, and with them the extmarks,
  -- which Neovim leaves where they were as it empties the buffer, before BufReadPre, so each mark is found again by
  -- the text it last had.
  vim.api.nvim_create_autocmd("BufReadPost", {
    group = group,
    callback = function(event) refind(event.buf) end,
  })
  -- A buffer wiped out takes its extmarks with it, so the file is loaded again and each mark found by its text.
  vim.api.nvim_create_autocmd("BufWipeout", {
    group = group,
    callback = function(event)
      local path = vim.api.nvim_buf_get_name(event.buf)
      local moving = vim.tbl_filter(
        function(mark) return mark.buffer == event.buf and not mark.gone end,
        vim.tbl_values(marks)
      )
      if #moving == 0 or path == "" then return end
      watched[event.buf] = nil
      vim.schedule(function()
        local buffer = M.load(path)
        for _, mark in ipairs(moving) do
          if not buffer then
            lose(mark, vim.fn.fnamemodify(path, ":.") .. " is gone")
          else
            mark.buffer = buffer
            local options = sign_of(mark)
            options.id = nil
            mark.extmark = vim.api.nvim_buf_set_extmark(buffer, NAMESPACE, 0, 0, options)
          end
        end
        if buffer then refind(buffer) end
      end)
    end,
  })
end

return M
