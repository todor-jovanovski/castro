-- Each editor server remembers the herdr workspaces that use it (the spec's "Processes"): a Castro command run in a
-- herdr pane names its herdr session and workspace when it claims the editor server, and a workspace with a pane
-- showing an editor of it, as one you moved there, uses it too. herdr names only the id of a workspace that closed, and
-- closes one whose last pane's program exited without saying so, so the herdr plugin tells every editor server which
-- workspaces of its session are open whenever one may have closed, and the editor server stops once no herdr
-- workspace that used it is open and no editor is attached. One never used from herdr is never stopped this way.
local log = require("castro.log")

local M = {}

---@type table<string, table<string, integer>> for each herdr session, by its socket, when each of its workspaces last
--- claimed the editor server, in milliseconds since the epoch
local used = {}
local used_from_herdr = false

local function now_ms()
  local seconds, microseconds = vim.uv.gettimeofday()
  return seconds * 1000 + math.floor(microseconds / 1000)
end

---@param session string
---@param workspace string
function M.remember(session, workspace)
  used[session] = used[session] or {}
  used[session][workspace] = now_ms()
  used_from_herdr = true
end

--- Whether any herdr workspace that used the editor server may still be open.
local function in_use() return next(used) ~= nil end

--- Stops the editor server if no herdr workspace that used it is open and no editor is attached, and says what it did:
--- "stopping", or why it keeps running.
---@return string
function M.check()
  if not used_from_herdr then return "never used from herdr" end
  if in_use() then return "used by an open herdr workspace" end
  if #vim.api.nvim_list_uis() > 0 then return "an editor is attached" end
  local idle = require("castro.idle")
  if idle.stopping() then return "stopping" end
  -- Its idle stop handles it once that is over.
  local busy = idle.busy()
  if busy then return busy end
  local stopped, err = idle.stop("no herdr workspace that used it is open and no editor is attached")
  return stopped and "stopping" or ("its unsaved changes could not be set aside: " .. err)
end

--- Forgets the herdr sessions that are gone: a session's socket is in its folder, which herdr session delete removes,
--- and which stays while the session's server is stopped.
local function forget_gone_sessions()
  for session in pairs(used) do
    if vim.fn.isdirectory(vim.fs.dirname(session)) == 0 then
      used[session] = nil
      log.write(string.format("herdr session %s is gone, so none of its workspaces uses this editor server", session))
    end
  end
end

--- Forgets the workspaces of a herdr session that are not open, as listed at a time; a workspace that claimed the
--- editor server since then is kept, since the list cannot have known of it. The open workspaces that show an editor
--- of it use it too, as one you moved an editor pane to does. Then checks whether to stop.
---@param session string
---@param open string[] the session's open workspaces
---@param listed_at integer when they were listed, in milliseconds since the epoch
---@param showing string[]? those of them with a pane that shows an editor attached to this editor server
---@return string what check() said
function M.forget(session, open, listed_at, showing)
  if showing and showing ~= vim.NIL then
    for _, workspace in ipairs(showing) do
      M.remember(session, workspace)
    end
  end
  forget_gone_sessions()
  local remembered = used[session]
  if remembered then
    local is_open = {}
    for _, workspace in ipairs(open) do
      is_open[workspace] = true
    end
    for workspace, claimed in pairs(remembered) do
      if not is_open[workspace] and claimed < listed_at then
        remembered[workspace] = nil
        log.write(string.format("herdr workspace %s of %s no longer uses this editor server", workspace, session))
      end
    end
    if next(remembered) == nil then used[session] = nil end
  end
  return M.check()
end

--- What the editor server remembers, for tests and for finding out why it keeps running.
---@return table<string, table<string, integer>>
function M.remembered() return vim.deepcopy(used) end

function M.setup()
  -- An editor that detaches after its workspace closed, as when herdr ends its pane, was what kept it running.
  vim.api.nvim_create_autocmd("UILeave", {
    group = vim.api.nvim_create_augroup("castro.herdr", {}),
    callback = function()
      vim.schedule(function()
        if used_from_herdr and not in_use() then M.check() end
      end)
    end,
  })
end

return M
