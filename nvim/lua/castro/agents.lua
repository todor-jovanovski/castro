-- The agents connected to this editor server (ADR-0020). Each agent keeps one connection to its workspace's editor
-- server whenever one runs, and registers here, with its herdr pane when it runs in one. The editor server pushes your
-- location to them as it changes, for the location line, and delivers what you send from the editor to one of them,
-- or holds it for an agent opened to take it. A connection alone never counts as use for the idle stop.
local location = require("castro.location")

local M = {}

---@class castro.ConnectedAgent
---@field channel integer
---@field pid integer
---@field sessions table<string, boolean> the sessions the agent has worked in, whose probes' hits it gets
---@field herdr { session: string, pane: string }?
---@field registered integer when it registered, in milliseconds since the epoch
---@field messaged integer? when you last sent it a message

---@type table<integer, castro.ConnectedAgent>
local agents = {}
---@type { attached: boolean, location: castro.Location? }? the location last pushed
local pushed
---@type { pane: string, payload: table, until_ms: integer }[] what waits for the agent opened in a pane to take it
local held = {}
--- How long what you sent waits for the agent opened to take it, which takes a few seconds to start.
local HOLD_MS = 2 * 60 * 1000
---@type table<string, table[]> what the debugger has for sessions whose agent is not connected, by session
local undelivered = {}
--- How many of the debugger's events wait for an agent at most, the latest kept.
local UNDELIVERED = 500
--- How long the location waits for you to stop moving before it is pushed.
local DEBOUNCE_MS = 100
local timer = assert(vim.uv.new_timer())

local function now_ms()
  local seconds, microseconds = vim.uv.gettimeofday()
  return seconds * 1000 + math.floor(microseconds / 1000)
end

--- Notifies an agent, forgetting it if its connection is gone.
---@param agent castro.ConnectedAgent
---@return boolean
local function notify(agent, method, ...)
  local ok = pcall(vim.rpcnotify, agent.channel, method, ...)
  if not ok or next(vim.api.nvim_get_chan_info(agent.channel)) == nil then
    agents[agent.channel] = nil
    return false
  end
  return true
end

--- Forgets the agents whose connection closed.
local function prune()
  for channel in pairs(agents) do
    if next(vim.api.nvim_get_chan_info(channel)) == nil then agents[channel] = nil end
  end
end

--- Where you are, as pushed to agents: whether an editor is attached, and the file window's location if there is one.
local function state()
  local current = location.current()
  return { attached = current ~= false, location = current or nil }
end

local function push()
  local now = state()
  if vim.deep_equal(now, pushed) then return end
  pushed = now
  for _, agent in pairs(agents) do
    notify(agent, "castro_location", now)
  end
end

local function schedule_push()
  if next(agents) == nil then return end
  timer:stop()
  timer:start(DEBOUNCE_MS, 0, vim.schedule_wrap(push))
end

--- Delivers to the agent on a channel what the debugger kept for its session while it was not connected.
---@param agent castro.ConnectedAgent
local function deliver_undelivered(agent)
  for session in pairs(agent.sessions) do
    local waiting = undelivered[session]
    undelivered[session] = nil
    for _, event in ipairs(waiting or {}) do
      notify(agent, "castro_debug", event)
    end
  end
end

--- Registers the agent on a channel, and answers where you are and what waits for it.
---@param channel integer
---@param info { pid: integer, sessions: string[]?, herdr: { session: string, pane: string }? }
---@return { location: { attached: boolean, location: castro.Location? }, sends: table[] }
function M.register(channel, info)
  local herdr = info.herdr ~= vim.NIL and info.herdr or nil
  local sessions = {}
  for _, session in ipairs(info.sessions ~= vim.NIL and info.sessions or {}) do
    sessions[session] = true
  end
  agents[channel] = { channel = channel, pid = info.pid, sessions = sessions, herdr = herdr, registered = now_ms() }
  vim.schedule(function()
    if agents[channel] then deliver_undelivered(agents[channel]) end
  end)
  pushed = state()
  local sends = {}
  local now = now_ms()
  for index = #held, 1, -1 do
    local entry = held[index]
    if entry.until_ms < now then
      table.remove(held, index)
    elseif herdr and entry.pane == herdr.pane then
      table.insert(sends, 1, entry.payload)
      table.remove(held, index)
    end
  end
  return { location = pushed, sends = sends }
end

--- Notes a session the agent on a channel works in now, as after a handoff, beside those it worked in before, so a
--- continued session gets the hits of the probes the session before it set.
---@param channel integer
---@param session string
function M.set_session(channel, session)
  local agent = agents[channel]
  if not agent or agent.sessions[session] then return end
  agent.sessions[session] = true
  deliver_undelivered(agent)
end

--- Sends the debugger's event to the agents working in a session, or keeps it until one connects.
---@param session string
---@param event table
function M.notify_session(session, event)
  prune()
  local delivered = false
  for _, agent in pairs(agents) do
    if agent.sessions[session] and notify(agent, "castro_debug", event) then delivered = true end
  end
  if delivered then return end
  local waiting = undelivered[session] or {}
  undelivered[session] = waiting
  table.insert(waiting, event)
  if #waiting > UNDELIVERED then table.remove(waiting, 1) end
end

--- Notes that you sent the agent on a channel a message, which makes it the one to send to outside herdr.
---@param channel integer
function M.messaged(channel)
  if agents[channel] then agents[channel].messaged = now_ms() end
end

--- The connected agents, for choosing one to send to.
---@return { pid: integer, session: string?, pane: string?, messaged: integer?, registered: integer }[]
function M.list()
  prune()
  local listed = {}
  for _, agent in pairs(agents) do
    table.insert(listed, {
      pid = agent.pid,
      session = agent.herdr and agent.herdr.session,
      pane = agent.herdr and agent.herdr.pane,
      messaged = agent.messaged,
      registered = agent.registered,
    })
  end
  return listed
end

--- The agent you last sent a message, or else the one connected last.
---@return castro.ConnectedAgent?
local function most_recent()
  local found
  for _, agent in pairs(agents) do
    local at = agent.messaged or 0
    local best = found and (found.messaged or 0)
    if not found or at > best or (at == best and agent.registered > found.registered) then found = agent end
  end
  return found
end

--- Delivers what you sent to the agent in a herdr pane, or without one to the agent you last sent a message; says
--- whether there was one to take it.
---@param payload table
---@param pane string?
---@return boolean
function M.deliver(payload, pane)
  prune()
  local target
  if pane and pane ~= vim.NIL then
    for _, agent in pairs(agents) do
      if agent.herdr and agent.herdr.pane == pane then target = agent end
    end
  else
    target = most_recent()
  end
  return target ~= nil and notify(target, "castro_send", payload)
end

--- Notifies the connected agent with a pid, as with your answer to an edit it proposed here; says whether it is
--- connected to take it.
---@param pid integer
---@param method string
---@return boolean
function M.notify_pid(pid, method, ...)
  prune()
  for _, agent in pairs(agents) do
    if agent.pid == pid then return notify(agent, method, ...) end
  end
  return false
end

--- Holds what you sent for the agent opened in a herdr pane, which takes it as it registers.
---@param payload table
---@param pane string
function M.hold(payload, pane) table.insert(held, { pane = pane, payload = payload, until_ms = now_ms() + HOLD_MS }) end

function M.setup()
  location.setup()
  vim.api.nvim_create_autocmd({
    "CursorMoved",
    "CursorMovedI",
    "ModeChanged",
    "BufEnter",
    "WinEnter",
    "WinClosed",
    "BufFilePost",
    "DiagnosticChanged",
  }, {
    group = vim.api.nvim_create_augroup("castro.agents", {}),
    callback = schedule_push,
  })
  require("castro.editors").on_change(schedule_push)
end

return M
