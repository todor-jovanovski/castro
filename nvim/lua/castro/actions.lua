-- Castro's actions in the editor (ADR-0010, docs/phase-1-plan.md's "Starter keymap"): the IDE actions the keymap's
-- editor section binds in every mode (castro.keymap), and the searches the global shortcuts open in the workspace's
-- editor from any pane, which the herdr plugin runs over RPC. Each leaves the mode it was pressed in as it needs to:
-- those that work where you type stay in insert mode, those that work on a selection take it, and the rest go to
-- Normal mode first.
local M = {}

local function snacks() return require("snacks") end

---@class castro.Action
---@field run fun()
---@field insert? boolean works in insert mode without leaving it
---@field selection? boolean works on the visual selection when there is one

--- Moves through the jumplist, as Ctrl+O and Ctrl+I do, by the count typed before the key.
---@param key string
local function jump(key) vim.cmd(string.format([[execute "normal! %d\%s"]], vim.v.count1, key)) end

--- Goes to the next error, or the next warning in a file without errors, as Rider's F2 does, and shows it.
---@param count integer
local function next_problem(count)
  local severity = vim.diagnostic.severity
  local errors = #vim.diagnostic.get(0, { severity = severity.ERROR }) > 0
  vim.diagnostic.jump({
    count = count * vim.v.count1,
    severity = errors and severity.ERROR or severity.WARN,
    -- The float of the problem jumped from may still be open, and would take the focus instead.
    on_jump = function(diagnostic)
      if diagnostic then vim.diagnostic.open_float({ scope = "cursor", focus = false }) end
    end,
  })
end

--- The file's symbols as a tree, from its language server, or from Tree-sitter without one.
local function file_structure()
  local symbols = #vim.lsp.get_clients({ bufnr = 0, method = "textDocument/documentSymbol" }) > 0
  if symbols then return snacks().picker.lsp_symbols({ tree = true }) end
  snacks().picker.treesitter()
end

--- Asks for a line, or line:column, and goes there, with the jump on the jumplist, as Rider's Go to Line does.
local function go_to_line()
  local window = vim.api.nvim_get_current_win()
  local cursor = vim.api.nvim_win_get_cursor(window)
  vim.ui.input({ prompt = "Go to line[:column]", default = string.format("%d:%d", cursor[1], cursor[2] + 1) }, function(
    answer
  )
    local line, column = (answer or ""):match("^%s*(%d+)%s*:?%s*(%d*)%s*$")
    if not line or not vim.api.nvim_win_is_valid(window) then return end
    vim.api.nvim_set_current_win(window)
    vim.cmd("normal! m'")
    local buffer = vim.api.nvim_win_get_buf(window)
    local row = math.min(math.max(tonumber(line), 1), vim.api.nvim_buf_line_count(buffer))
    local text = vim.api.nvim_buf_get_lines(buffer, row - 1, row, false)[1] or ""
    local ok, byte = pcall(vim.str_byteindex, text, "utf-32", math.max((tonumber(column) or 1) - 1, 0), false)
    vim.api.nvim_win_set_cursor(window, { row, ok and byte or 0 })
    vim.cmd("normal! zvzz")
  end)
end

--- Comments or uncomments the line, the lines a count covers, or the selection, with Neovim's own gc.
local function comment()
  local mode = vim.api.nvim_get_mode().mode
  if mode:match("^[vV\22]") then return vim.api.nvim_feedkeys("gc", "m", false) end
  -- In Select mode, as a snippet's placeholder is, keys type over the selection, so it becomes Visual mode first.
  if mode:match("^[sS\19]") then return vim.api.nvim_feedkeys(vim.keycode("<C-g>gc"), "m", false) end
  vim.cmd("normal " .. vim.v.count1 .. "gcc")
end

--- Reformats the file, or the lines of the selection. conform.nvim reads a selection only in charwise and linewise
--- Visual mode, and formats the whole file from blockwise Visual or Select mode, so their lines are its range.
local function reformat()
  local range
  if vim.api.nvim_get_mode().mode:match("^[\22sS\19]") then
    local first, last = vim.fn.line("v"), vim.fn.line(".")
    if first > last then
      first, last = last, first
    end
    range = { start = { first, 0 }, ["end"] = { last, #vim.fn.getline(last) } }
  end
  require("conform").format({ async = true, range = range })
end

--- Castro's actions with their keys, as Find action and Search everywhere list them.
local function action_items()
  return vim.tbl_map(
    function(action)
      return {
        text = action.description .. " " .. action.name,
        label = action.description,
        keys = table.concat(action.shortcuts, ", "),
        action = action.name,
      }
    end,
    require("castro.keymap").actions()
  )
end

local function format_item(item)
  return { { item.label }, { item.keys ~= "" and ("  " .. item.keys) or "", "SnacksPickerComment" } }
end

--- Runs the action or Neovim command picked, once the picker is gone; a command that takes arguments goes on the
--- command line, to type them.
local function confirm_item(picker, item)
  picker:close()
  if not item then return end
  vim.schedule(function()
    if item.action then return M.run(item.action) end
    if item.nargs == "0" then return vim.cmd(item.command) end
    vim.api.nvim_feedkeys(":" .. item.command .. " ", "n", false)
  end)
end

--- Castro's actions with their keys, then Neovim's commands, as Rider's Find Action lists its actions.
local function find_action()
  local items = action_items()
  local user = vim.api.nvim_get_commands({ builtin = false })
  for _, name in ipairs(vim.fn.getcompletion("", "command")) do
    table.insert(items, { text = name, label = ":" .. name, keys = "", command = name, nargs = user[name] and user[name].nargs })
  end
  snacks().picker.pick({
    title = "Find action",
    items = items,
    format = format_item,
    layout = { preset = "select" },
    confirm = confirm_item,
  })
end

local TYPES = { "Class", "Interface", "Struct", "Enum" }

--- Runs a search once Castro's fd and ripgrep are there to run it.
---@param fn fun()
local function search(fn) require("castro.search").with_tools(fn) end

--- Files, symbols and actions in one picker, as Rider's Search Everywhere lists them.
local function search_everywhere()
  snacks().picker.pick({
    title = "Search everywhere",
    multi = {
      "files",
      "lsp_workspace_symbols",
      { source = "castro_actions", finder = action_items, format = format_item, confirm = confirm_item },
    },
  })
end

---@type table<string, castro.Action>
local actions = {
  -- The editor section's actions.
  ["go-to-declaration"] = { run = function() snacks().picker.lsp_definitions() end },
  ["find-usages"] = { run = function() snacks().picker.lsp_references() end },
  ["go-to-symbol"] = { run = function() snacks().picker.lsp_workspace_symbols() end },
  ["go-to-type"] = { run = function() snacks().picker.lsp_workspace_symbols({ filter = { default = TYPES } }) end },
  ["recent-files"] = { run = function() snacks().picker.recent({ filter = { cwd = true } }) end },
  ["file-structure"] = { run = file_structure },
  back = { run = function() jump("<C-o>") end },
  forward = { run = function() jump("<C-i>") end },
  ["next-error"] = { run = function() next_problem(1) end },
  ["previous-error"] = { run = function() next_problem(-1) end },
  ["error-description"] = { run = function() vim.diagnostic.open_float({ scope = "cursor" }) end, insert = true },
  ["quick-documentation"] = { run = function() vim.lsp.buf.hover() end, insert = true },
  ["parameter-info"] = { run = function() vim.lsp.buf.signature_help() end, insert = true },
  ["context-actions"] = { run = function() vim.lsp.buf.code_action() end, selection = true },
  ["reformat"] = { run = reformat, selection = true },
  comment = { run = comment, insert = true, selection = true },
  ["go-to-line"] = { run = go_to_line },
  ["find-action"] = { run = find_action },
  ["close-tab"] = { run = function() snacks().bufdelete() end },
  switcher = { run = function() snacks().picker.buffers({ current = false }) end },
  ["file-explorer"] = { run = function() snacks().explorer() end },
  problems = { run = function() snacks().picker.diagnostics() end },
  git = { run = function() snacks().picker.git_status() end },
  ["revert-change"] = { run = function() require("castro.review").revert_change() end },
  ["accept-edit"] = { run = function() require("castro.proposed_edit").accept() end },
  ["reject-edit"] = { run = function() require("castro.proposed_edit").reject() end },
  ["switch-solution"] = { run = function() require("castro.csharp").choose() end },
  ["send-to-agent"] = { run = function() require("castro.send").run() end, insert = true, selection = true },
  -- The debugger's, on nvim-dap's sessions, the agent's included (castro.debug).
  ["toggle-breakpoint"] = { run = function() require("dap").toggle_breakpoint() end, insert = true },
  resume = { run = function() require("dap").continue() end, insert = true },
  ["step-over"] = { run = function() require("dap").step_over() end, insert = true },
  ["step-into"] = { run = function() require("dap").step_into() end, insert = true },
  ["step-out"] = { run = function() require("dap").step_out() end, insert = true },
  ["stop-debugging"] = { run = function() require("castro.debug").stop() end, insert = true },
  ["debug-view"] = { run = function() require("dap-view").toggle() end },
  -- The searches the global section's shortcuts open here, from any pane, with Castro's own fd and ripgrep.
  ["go-to-file"] = { run = function() search(function() snacks().picker.files() end) end },
  ["find-in-files"] = { run = function() search(function() snacks().picker.grep() end) end },
  ["search-everywhere"] = { run = function() search(search_everywhere) end },
}

--- Whether this version of Castro has an action, which a key file written by another version may not.
---@param name string
function M.has(name) return actions[name] ~= nil end

--- Runs an action, leaving the mode it was pressed in first unless the action works there. An action works on the
--- editor, so a picker you are in closes first, as Rider's next search replaces the last; one you are not in, such as
--- the file explorer, stays.
---@param name string
function M.run(name)
  local action = assert(actions[name], "Castro has no action " .. name)
  for _, picker in ipairs(snacks().picker.get()) do
    if picker:is_focused() then picker:close() end
  end
  local mode = vim.api.nvim_get_mode().mode
  if mode == "n" or (mode:match("^i") and action.insert) or (mode:match("^[vV\22sS\19]") and action.selection) then
    return action.run()
  end
  if mode:match("^i") then
    -- Leaving insert mode takes effect once the key's mapping is done, wherever the action has moved to by then.
    vim.cmd.stopinsert()
    return action.run()
  end
  -- Visual, select, operator-pending, command-line and terminal mode: Normal mode first, once the key is done.
  vim.api.nvim_feedkeys(vim.keycode("<C-\\><C-n>"), "n", false)
  vim.schedule(action.run)
end

return M
