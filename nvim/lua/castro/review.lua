-- Review of the agent's work (ADR-0006, the spec's "Edits and review"), in diffview, which the agent opens here from
-- its review picker. The last turn, the session and the task compare the checkpoint where they started with your files
-- now, which you edit on the right, and diffview's own reverts, do and dp on a change and X on a file, take a change
-- back to the checkpoint. An earlier turn shows exactly what it changed, from its start to its end, and reverting a
-- change there applies its reverse to your file when it still fits, or says the lines changed since. Castro keeps what
-- you reverted for the session that asked for the review, which your next message to its agent names.
local files = require("castro.files")
local log = require("castro.log")
local tell = require("castro.tell")

local M = {}

--- Untracked files larger than this are left out of checkpoints, as the agent leaves them out (src/checkpoints).
local LEFT_OUT_BYTES = 10 * 1024 * 1024
--- How many lines around a change of an earlier turn must still be as they were for its reverse to fit.
local CONTEXT = 3

---@class castro.Review
---@field root string the checkout's root
---@field session string the session whose agent asked for it
---@field label string what is reviewed, as your next message names it, such as the turn "Add the form"
---@field base string the checkpoint it starts from
---@field to? string the checkpoint it ends at, for an earlier turn; your files otherwise
---@field index? string the index your files' snapshot is made in, for what differs from the checkpoint

---@type table<integer, castro.Review> the reviews open, by their tab page
local reviews = {}
---@type table<string, { label: string, files: table<string, integer|"file"> }[]> what you reverted, by session
local reverted = {}

---@param root string
---@param args string[]
---@param opts? { index?: string, input?: string }
---@return string? stdout, string? err
local function git(root, args, opts)
  opts = opts or {}
  local env = { GIT_OPTIONAL_LOCKS = "0", GIT_TERMINAL_PROMPT = "0" }
  if opts.index then env.GIT_INDEX_FILE = opts.index end
  local cmd = vim.list_extend({ "git", "-C", root }, args)
  local result = vim.system(cmd, { env = env, stdin = opts.input, text = false }):wait()
  if result.code ~= 0 then return nil, vim.trim(result.stderr or "") end
  return result.stdout or ""
end

---@param text string
local function split0(text) return vim.tbl_filter(function(item) return item ~= "" end, vim.split(text, "\0", { plain = true })) end

--- A file's lines in a checkpoint, or nil if it has none there.
---@param root string
---@param commit string
---@param path string relative to the root
---@return string[]?
local function lines_at(root, commit, path)
  local text = git(root, { "cat-file", "blob", commit .. ":" .. path })
  if not text then return nil end
  local lines = vim.split(text, "\n", { plain = true })
  if lines[#lines] == "" then lines[#lines] = nil end
  -- A file of Windows line endings, which its buffer holds without them.
  if #lines > 0 and vim.iter(lines):all(function(line) return line:sub(-1) == "\r" end) then
    lines = vim.tbl_map(function(line) return line:sub(1, -2) end, lines)
  end
  return lines
end

--- Copies the checkout's index to be the review's own, with the time the checkout's was written, to the second, as
--- checkpoints seed theirs (seedIndex): git checks the content of a file changed in the second its index was written,
--- which a copy made later would have it trust, leaving out a change that kept the size.
---@param checkout_index string
---@param index string
local function seed_index(checkout_index, index)
  local written = vim.uv.fs_stat(checkout_index)
  if not written or not vim.uv.fs_copyfile(checkout_index, index) then return end
  if not vim.uv.fs_utime(index, written.atime.sec, written.mtime.sec) then os.remove(index) end
end

--- Your files' snapshot in the review's own index, as a checkpoint is made, and what differs from the checkpoint.
---@param review castro.Review
---@return { path: string, status: string, left_null: boolean, right_null: boolean }[]
local function differing(review)
  if not vim.uv.fs_stat(review.index) then
    local index = git(review.root, { "rev-parse", "--path-format=absolute", "--git-path", "index" })
    if index then seed_index(vim.trim(index), review.index) end
  end
  -- As checkpoints leave them out: files too large for them, and repositories of their own in the checkout.
  local left_out = {}
  for _, path in ipairs(split0(git(review.root, { "ls-files", "-z", "--others", "--exclude-standard" }) or "")) do
    local stat = vim.uv.fs_lstat(vim.fs.joinpath(review.root, path))
    if path:sub(-1) == "/" then
      table.insert(left_out, path:sub(1, -2))
    elseif stat and stat.type == "file" and stat.size > LEFT_OUT_BYTES then
      table.insert(left_out, path)
    end
  end
  local function specs(magic) return vim.tbl_map(function(path) return ":(" .. magic .. ")" .. path .. "\0" end, left_out) end
  local pathspecs = table.concat(vim.list_extend({ ".\0" }, specs("exclude,literal")))
  git(review.root, { "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul" }, { index = review.index, input = pathspecs })
  if #left_out > 0 then
    git(
      review.root,
      { "rm", "--cached", "-f", "-q", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul" },
      { index = review.index, input = table.concat(specs("literal")) }
    )
  end
  local out = git(review.root, { "diff", "--cached", "-z", "--no-renames", "--name-status", review.base }, { index = review.index })
  local fields = split0(out or "")
  local found = {}
  for at = 1, #fields - 1, 2 do
    local status = fields[at]:sub(1, 1)
    table.insert(found, { path = fields[at + 1], status = status, left_null = status == "A", right_null = status == "D" })
  end
  return found
end

--- Notes something you reverted in a review, for your next message to the agent of its session.
---@param review castro.Review
---@param path string relative to the root
---@param what "hunk"|"file"
local function note(review, path, what)
  local list = reverted[review.session] or {}
  reverted[review.session] = list
  local entry = vim.iter(list):find(function(each) return each.label == review.label end)
  if not entry then
    entry = { label = review.label, files = {} }
    table.insert(list, entry)
  end
  local before = entry.files[path]
  if what == "file" or before == "file" then
    entry.files[path] = "file"
  else
    entry.files[path] = (before or 0) + 1
  end
  log.write(string.format("you reverted %s of %s in review of %s", what == "file" and "all" or "a change", path, review.label))
end

--- What you reverted in reviews for a session's agent since it last asked, which it names in your next message.
---@param session string
function M.take(session)
  local list = reverted[session] or {}
  reverted[session] = nil
  return list
end

---@return castro.Review?, table? view
local function current()
  local tab = vim.api.nvim_get_current_tabpage()
  local review = reviews[tab]
  if not review then return nil end
  return review, require("diffview.lib").get_current_view()
end

--- The path of the file a window of a review's view shows, relative to the root.
---@param view table
local function current_path(view)
  local file = view.panel and view.panel.cur_file
  return file and file.path
end

--- Takes a change back with Vim's diffget or diffput, noting it when the file changed.
---@param command "diffget"|"diffput"
local function take_back(command)
  local review, view = current()
  if not review or not view then return vim.cmd("normal! " .. (command == "diffget" and "do" or "dp")) end
  if review.to then return M.revert_change() end
  local layout = view.cur_layout
  local target = command == "diffget" and vim.api.nvim_get_current_buf() or (layout and layout.b.file.bufnr)
  if not target then return end
  local tick = vim.api.nvim_buf_get_changedtick(target)
  local ok, err = pcall(vim.cmd, command)
  if not ok then return tell(tostring(err):match("E%d+:.*") or tostring(err), vim.log.levels.WARN) end
  local path = current_path(view)
  if path and vim.api.nvim_buf_get_changedtick(target) ~= tick then note(review, path, "hunk") end
end

--- The file a review's change is in, with its lines at the turn's start and end.
---@param review castro.Review
---@param path string
local function turn_texts(review, path)
  return lines_at(review.root, review.base, path) or {}, lines_at(review.root, review.to, path) or {}
end

--- The change of an earlier turn under the cursor, as vim.text.diff's indices, or nil.
---@param view table
---@param before string[]
---@param after string[]
local function change_at_cursor(view, before, after)
  local layout = view.cur_layout
  local window = vim.api.nvim_get_current_win()
  local left = layout and layout.a.id == window
  local line = vim.api.nvim_win_get_cursor(window)[1]
  local changes = vim.text.diff(
    table.concat(before, "\n") .. "\n",
    table.concat(after, "\n") .. "\n",
    { result_type = "indices", algorithm = "histogram" }
  ) --[[@as integer[][] ]]
  for _, change in ipairs(changes) do
    local start, count = change[left and 1 or 3], change[left and 2 or 4]
    -- A side without lines shows the change as filler after its start line.
    if (count == 0 and (line == start or line == start + 1)) or (line >= start and line < start + count) then return change end
  end
end

--- Where a block of lines is in a list, the place nearest to where it was expected; 1-based, or nil.
---@param lines string[]
---@param block string[]
---@param expected integer
local function find_block(lines, block, expected)
  local best
  for start = 1, #lines - #block + 1 do
    local found = true
    for offset = 1, #block do
      if lines[start + offset - 1] ~= block[offset] then
        found = false
        break
      end
    end
    if found and (not best or math.abs(start - expected) < math.abs(best - expected)) then best = start end
  end
  return best
end

--- How to put a turn's change back in your lines: the 0-based lines to replace and what with, or nil and why not.
---@param lines string[] your file's
---@param before string[] the file at the turn's start
---@param after string[] the file at the turn's end
---@param change integer[] vim.text.diff's indices
---@return integer?, integer|string?, string[]?
local function reversed(lines, before, after, change)
  local start_old, count_old, start_new, count_new = unpack(change)
  local old = count_old == 0 and {} or vim.list_slice(before, start_old, start_old + count_old - 1)
  local from = count_new == 0 and start_new + 1 or start_new
  local new = vim.list_slice(after, from, from + count_new - 1)
  for context = CONTEXT, 0, -1 do
    local lead = vim.list_slice(after, math.max(1, from - context), from - 1)
    local trail = vim.list_slice(after, from + count_new, from + count_new + context - 1)
    local block = vim.iter({ lead, new, trail }):flatten():totable()
    local at
    if #block > 0 then
      at = find_block(lines, block, from - #lead)
    elseif #lines == 0 then
      at = 1
    end
    if at then
      local first = at - 1 + #lead
      return first, first + count_new, old
    end
  end
  return nil, "its lines changed since"
end

--- Reverts the change of an earlier turn under the cursor in your file, if it still fits there.
---@param review castro.Review
---@param view table
local function revert_turn_change(review, view)
  local path = current_path(view)
  if not path then return end
  local before, after = turn_texts(review, path)
  local change = change_at_cursor(view, before, after)
  if not change then return tell("No change of the turn under the cursor", vim.log.levels.INFO) end
  local why = files.change(
    vim.fs.joinpath(review.root, path),
    function(lines) return reversed(lines, before, after, change) end
  )
  if why then return tell(string.format("Did not revert the change in %s: %s", path, why), vim.log.levels.WARN) end
  note(review, path, "hunk")
  tell(string.format("Reverted the change in %s", path), vim.log.levels.INFO)
end

--- Deletes a file of your checkout, with its buffer, unless the buffer holds unsaved changes; returns why not.
---@param path string absolute
---@return string? why
local function remove(path)
  local buffer = files.buffer(path)
  if buffer then
    if vim.bo[buffer].modified then return vim.fn.fnamemodify(path, ":~:.") .. " holds unsaved changes" end
    require("snacks").bufdelete({ buf = buffer, force = true })
  end
  local ok, err = os.remove(path)
  if not ok and vim.uv.fs_stat(path) then return err end
end

--- Makes a file of your checkout what a checkpoint holds, or deletes it where the checkpoint has none, as diffview's X
--- would, without touching your index, which its git checkout would; returns why not.
---@param review castro.Review
---@param path string relative to the root
---@param commit string
---@return string? why
local function restore_to(review, path, commit)
  local absolute = vim.fs.joinpath(review.root, path)
  local text = git(review.root, { "cat-file", "blob", commit .. ":" .. path })
  if text then return files.put(absolute, text) end
  return remove(absolute)
end

--- Your file's lines now, from its loaded copy when there is one; nil if it does not exist.
---@param path string absolute
---@return string[]?
local function current_lines(path)
  local buffer = files.buffer(path)
  if buffer then return vim.api.nvim_buf_get_lines(buffer, 0, -1, true) end
  if not vim.uv.fs_stat(path) then return nil end
  local lines = vim.fn.readfile(path)
  return vim.tbl_map(function(line) return (line:gsub("\r$", "")) end, lines)
end

--- Reverts all an earlier turn changed in a file: a file it added goes, and one it deleted comes back, while they are as
--- the turn left them; otherwise change by change from the last, where each still fits.
---@param review castro.Review
---@param path string
local function revert_turn_file(review, path)
  local absolute = vim.fs.joinpath(review.root, path)
  local started, ended = lines_at(review.root, review.base, path), lines_at(review.root, review.to, path)
  if not started or not ended then
    local now = current_lines(absolute)
    local as_left = (ended and now and vim.deep_equal(now, ended)) or (not ended and not now)
    local why = as_left and restore_to(review, path, review.base) or "it changed since"
    if why then return tell(string.format("Did not revert %s: %s", path, why), vim.log.levels.WARN) end
    note(review, path, "file")
    return tell(string.format("Reverted the turn's changes in %s", path), vim.log.levels.INFO)
  end
  local before, after = started, ended
  local changes = vim.text.diff(
    table.concat(before, "\n") .. "\n",
    table.concat(after, "\n") .. "\n",
    { result_type = "indices", algorithm = "histogram" }
  ) --[[@as integer[][] ]]
  local done, left = 0, 0
  for index = #changes, 1, -1 do
    local why = files.change(
      vim.fs.joinpath(review.root, path),
      function(lines) return reversed(lines, before, after, changes[index]) end
    )
    if why then
      left = left + 1
    else
      done = done + 1
    end
  end
  if done > 0 then note(review, path, left == 0 and "file" or "hunk") end
  if left > 0 then
    tell(string.format("Reverted %d of %d changes in %s; the others' lines changed since", done, done + left, path), vim.log.levels.WARN)
  else
    tell(string.format("Reverted the turn's changes in %s", path), vim.log.levels.INFO)
  end
end

--- The files diffview's X would restore: those selected in the file panel, or the one or folder under the cursor.
---@param view table
local function restore_targets(view)
  local selected = view.panel:get_selected_files()
  if #selected > 0 then return vim.tbl_map(function(file) return file.path end, selected) end
  local item = view:infer_cur_file(true)
  if not item then return {} end
  if type(item.collapsed) == "boolean" then
    return vim.tbl_map(function(leaf) return leaf.data and leaf.data.path end, item._node and item._node:leaves() or {})
  end
  return { item.path }
end

--- diffview's X: restores files to the review's checkpoint, noting those it restores; in an earlier turn, reverts the
--- turn's changes in the file. Outside Castro's reviews, diffview's own.
local function restore()
  local review, view = current()
  if not review or not view then return require("diffview.actions").restore_entry() end
  if review.to then
    local item = view:infer_cur_file(false)
    if item then revert_turn_file(review, item.path) end
    return
  end
  for _, path in ipairs(restore_targets(view)) do
    local why = restore_to(review, path, review.base)
    if why then
      tell(string.format("Did not restore %s: %s", path, why), vim.log.levels.WARN)
    else
      note(review, path, "file")
    end
  end
  view:update_files()
end

--- Reverts the change under the cursor in a review, or the file in its file panel, as Rider's Rollback does; outside a
--- review, the changed lines under the cursor go back to the index's, as gitsigns resets a hunk.
function M.revert_change()
  local review, view = current()
  if not review or not view then
    local ok, gitsigns = pcall(require, "gitsigns")
    if ok then gitsigns.reset_hunk() end
    return
  end
  if view.panel:is_focused() then return restore() end
  if review.to then return revert_turn_change(review, view) end
  local layout = view.cur_layout
  if layout and layout.a.id == vim.api.nvim_get_current_win() then return take_back("diffput") end
  take_back("diffget")
end

--- Closes the reviews open, so a new one takes their place.
local function close_reviews()
  for tab in pairs(reviews) do
    if vim.api.nvim_tabpage_is_valid(tab) then
      local view = require("diffview.lib").tabpage_to_view(tab)
      if view then view:close() end
    end
  end
end

--- Forgets the reviews whose tab page closed, with the indexes of their snapshots.
local function forget_closed()
  for tab, review in pairs(reviews) do
    if not vim.api.nvim_tabpage_is_valid(tab) then
      reviews[tab] = nil
      if review.index then os.remove(review.index) end
    end
  end
end

---@param size integer
local function megabytes(size) return string.format("%d MB", math.floor(size / 1024 / 1024 + 0.5)) end

---@class castro.ReviewSpec
---@field root string
---@field session string
---@field label string
---@field base string
---@field to? string
---@field left_out? { path: string, size: integer }[]

--- Opens a review in a tab page of its own, which closing leaves you in the editor; another review open closes first.
---@param spec castro.ReviewSpec
function M.open(spec)
  close_reviews()
  forget_closed()
  ---@type castro.Review
  local review = { root = spec.root, session = spec.session, label = spec.label, base = spec.base }
  local view
  if spec.to ~= nil and spec.to ~= vim.NIL then
    review.to = spec.to
    view = require("diffview.lib").diffview_open({ "-C" .. spec.root, spec.base .. ".." .. spec.to })
    if view then view:open() end
  else
    review.index = vim.fn.tempname() .. ".index"
    local api = require("diffview.api.views.diff.diff_view")
    view = api.CDiffView({
      git_root = spec.root,
      left = api.Rev(api.RevType.COMMIT, spec.base),
      right = api.Rev(api.RevType.LOCAL),
      files = { working = differing(review) },
      update_files = function() return { working = differing(review) } end,
      get_file_data = function(_, path, side)
        if side ~= "left" then return {} end
        return lines_at(spec.root, spec.base, path) or {}
      end,
    })
    require("diffview.lib").add_view(view)
    view:open()
  end
  if not view then error("diffview did not open the review") end
  reviews[view.tabpage] = review
  local left_out = spec.left_out ~= vim.NIL and spec.left_out or {}
  if #left_out > 0 then
    local named = vim.tbl_map(function(file) return file.path .. " (" .. megabytes(file.size) .. ")" end, left_out)
    tell("Left out of the checkpoints, as untracked files over 10 MB: " .. table.concat(named, ", "), vim.log.levels.INFO)
  end
  log.write(string.format("opened the review of %s in %s", spec.label, spec.root))
end

--- The review open in the current tab page, for tests.
function M.current() return (current()) end

function M.setup()
  require("diffview").setup({
    use_icons = false,
    keymaps = {
      view = {
        { "n", "do", function() take_back("diffget") end, { desc = "Take the change back from the left" } },
        { "n", "dp", function() take_back("diffput") end, { desc = "Put the change back on the right" } },
      },
      file_panel = {
        { "n", "X", restore, { desc = "Restore the file to the left side" } },
      },
    },
  })
  vim.api.nvim_create_autocmd("TabClosed", {
    group = vim.api.nvim_create_augroup("castro.review", {}),
    callback = forget_closed,
  })
end

return M
