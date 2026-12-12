-- Sending to the agent (the spec's "Agent and editor"): the selection, the errors under the cursor, or with neither
-- the cursor's line, and the current debugger frame once there is one, go into your next message in the agent the
-- switch between the editor and the agent would go to.
-- The agent writes what it receives into its editor; which agent that is, and taking you there, are castro's to work
-- out from herdr, in a process of its own, so the editor server never waits on herdr.
local agents = require("castro.agents")
local tools = require("castro.tools")

local M = {}

---@class castro.Sent
---@field path string absolute
---@field from integer the first line, 1-based
---@field to integer the last line
---@field column integer? the cursor's column, 1-based, in characters, when no selection was sent
---@field filetype string
---@field text string? the selected text
---@field diagnostics castro.SentDiagnostic[]
---@field frame { path: string?, line: integer?, name: string?, app: string }? where a debugged app is stopped

---@class castro.SentDiagnostic
---@field line integer
---@field column integer
---@field severity string
---@field code string?
---@field source string?
---@field message string
---@field text string the text of its line

---@type table<string, castro.Sent> what was sent, until castro has delivered it
local outgoing = {}
local next_id = 0

local SEVERITIES = { "error", "warning", "info", "hint" }

--- The diagnostics whose range holds the cursor.
---@param buffer integer
---@param row integer 1-based
---@param col integer 0-based byte
local function under_cursor(buffer, row, col)
  local found = {}
  for _, diagnostic in ipairs(vim.diagnostic.get(buffer, { lnum = row - 1 })) do
    local end_lnum = diagnostic.end_lnum or diagnostic.lnum
    local end_col = diagnostic.end_col or diagnostic.col
    local starts_before = diagnostic.lnum < row - 1 or diagnostic.col <= col
    local ends_after = end_lnum > row - 1 or end_col > col or (end_col == diagnostic.col and col == diagnostic.col)
    if starts_before and ends_after then table.insert(found, diagnostic) end
  end
  table.sort(found, function(a, b) return a.severity < b.severity end)
  return found
end

--- What the key sends from the current window, or nil and why there is nothing. From a window without a file, such as
--- the debug view, it sends the line a debugged app is stopped at.
---@return castro.Sent?, string?
function M.payload()
  local window = vim.api.nvim_get_current_win()
  local buffer = vim.api.nvim_win_get_buf(window)
  local path = vim.api.nvim_buf_get_name(buffer)
  local frame = package.loaded["castro.debug"] and require("castro.debug").current_frame() or nil
  if vim.bo[buffer].buftype ~= "" or path == "" then
    if frame and frame.path and frame.line then
      return { path = frame.path, from = frame.line, to = frame.line, filetype = "", diagnostics = {}, frame = frame }
    end
    return nil, "Only a file's lines can be sent to the agent"
  end
  local sent = { path = path, filetype = vim.bo[buffer].filetype, diagnostics = {}, frame = frame }
  local mode = vim.api.nvim_get_mode().mode
  if mode:match("^[vV\22sS\19]") then
    local start, finish = vim.fn.getpos("v"), vim.fn.getpos(".")
    local kind = ({ s = "v", S = "V", ["\19"] = "\22" })[mode:sub(1, 1)] or mode:sub(1, 1)
    sent.from, sent.to = math.min(start[2], finish[2]), math.max(start[2], finish[2])
    sent.text = table.concat(vim.fn.getregion(start, finish, { type = kind }), "\n")
    return sent
  end
  local cursor = vim.api.nvim_win_get_cursor(window)
  local line = vim.api.nvim_buf_get_lines(buffer, cursor[1] - 1, cursor[1], false)[1] or ""
  sent.from, sent.to = cursor[1], cursor[1]
  sent.column = vim.fn.strchars(line:sub(1, cursor[2])) + 1
  for _, diagnostic in ipairs(under_cursor(buffer, cursor[1], cursor[2])) do
    local text = vim.api.nvim_buf_get_lines(buffer, diagnostic.lnum, diagnostic.lnum + 1, false)[1] or ""
    table.insert(sent.diagnostics, {
      line = diagnostic.lnum + 1,
      column = vim.fn.strchars(text:sub(1, diagnostic.col)) + 1,
      severity = SEVERITIES[diagnostic.severity] or "error",
      code = diagnostic.code ~= nil and tostring(diagnostic.code) or nil,
      source = diagnostic.source,
      message = diagnostic.message,
      text = text,
    })
  end
  return sent
end

--- Sends the selection, the errors under the cursor or the cursor's line to the agent, and goes back to Normal mode.
function M.run()
  local sent, why = M.payload()
  vim.api.nvim_feedkeys(vim.keycode("<C-\\><C-n>"), "n", false)
  if not sent then return vim.notify(why, vim.log.levels.WARN) end
  next_id = next_id + 1
  local id = tostring(next_id)
  outgoing[id] = sent
  tools.run_castro({ "send-to-agent", "--socket", vim.v.servername, "--send", id }, function(result, err)
    outgoing[id] = nil
    if err then return vim.notify("Could not send to the agent: " .. err, vim.log.levels.WARN) end
    if result and type(result.message) == "string" then vim.notify(result.message, vim.log.levels.INFO) end
  end)
end

--- What castro needs to choose the agent: the connected agents, the herdr workspaces that use this editor server, the
--- most recent first, and the workspace's root, where an agent opened for it starts.
function M.context()
  local uses = {}
  for session, workspaces in pairs(require("castro.herdr").remembered()) do
    for workspace, at in pairs(workspaces) do
      table.insert(uses, { session = session, workspace = workspace, at = at })
    end
  end
  table.sort(uses, function(a, b) return a.at > b.at end)
  return { agents = agents.list(), uses = uses, root = vim.fn.getcwd() }
end

--- Delivers what was sent to the agent in a herdr pane, or outside herdr to the agent you last sent a message; says
--- whether one took it.
---@param id string
---@param pane string?
function M.deliver(id, pane)
  local sent = outgoing[id]
  return sent ~= nil and agents.deliver(sent, pane)
end

--- Holds what was sent for the agent castro opened in a herdr pane.
---@param id string
---@param pane string
function M.hold(id, pane)
  local sent = outgoing[id]
  if sent then agents.hold(sent, pane) end
end

return M
