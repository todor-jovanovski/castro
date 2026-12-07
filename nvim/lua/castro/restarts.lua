-- Language servers that exit without being asked to, as one that crashes does, start again in the files they had
-- (the spec's "Neovim configuration"), as :lsp restart starts them: Roslyn's daemon, for one, crashes now and then on
-- a .NET with a bug, taking the C# of every editor server with it. One that keeps exiting is left stopped, and says so.
local log = require("castro.log")

local M = {}

--- How many times a server starts again within the window, before Castro leaves it stopped.
local LIMIT = 3
local WINDOW_MS = 3 * 60 * 1000
--- A pause before starting again, so what crashed has gone, as a daemon's socket has.
local DELAY_MS = 1000

---@type table<string, boolean>
local watched = {}
---@type table<string, integer[]> when each server last started again, by name
local restarts = {}

--- Whether the editor server or Neovim itself is stopping, which stops its servers on purpose.
local function stopping()
  return vim.v.exiting ~= vim.NIL or require("castro.idle").stopping()
end

---@param name string
---@param config vim.lsp.ClientConfig
---@param buffers integer[]
---@param code integer
---@param signal integer
local function exited(name, config, buffers, code, signal)
  if stopping() then return end
  local how = string.format("exit code %d, signal %d", code, signal)
  local now = vim.uv.now()
  local recent = vim.tbl_filter(function(at) return now - at < WINDOW_MS end, restarts[name] or {})
  restarts[name] = recent
  if #recent >= LIMIT then
    local said = string.format(
      "%s quit unexpectedly again, after starting again %d times in %d minutes, so Castro leaves it stopped; "
        .. ":edit starts it in a file",
      name,
      LIMIT,
      WINDOW_MS / 60000
    )
    log.write(said .. " (" .. how .. ")")
    return vim.notify(said, vim.log.levels.WARN)
  end
  table.insert(recent, now)
  log.write(name .. " quit unexpectedly (" .. how .. ")")
  vim.defer_fn(function()
    -- Disabled meanwhile, as by a solution switch, which starts it itself; or left with none of its files.
    local loaded = vim.tbl_filter(vim.api.nvim_buf_is_loaded, buffers)
    if stopping() or not vim.lsp.is_enabled(name) or #loaded == 0 then return end
    local id = vim.lsp.start(config, { attach = false })
    if not id then return log.write("could not start " .. name .. " again") end
    for _, buffer in ipairs(loaded) do
      vim.lsp.buf_attach_client(buffer, id)
    end
    log.write("started " .. name .. " again")
    vim.notify(name .. " quit unexpectedly, so Castro started it again", vim.log.levels.INFO)
  end, DELAY_MS)
end

--- Has a configured server start again when it exits without being asked to, keeping what its configuration already
--- does on exit, such as roslyn.nvim's own.
---@param name string
function M.watch(name)
  if watched[name] then return end
  watched[name] = true
  local on_exit = vim.lsp.config[name].on_exit
  local callbacks = type(on_exit) == "function" and { on_exit } or vim.list_extend({}, on_exit or {})
  table.insert(callbacks, function(code, signal, client_id)
    local client = vim.lsp.get_client_by_id(client_id)
    -- Client:stop marks one asked to stop, as by a solution switch, :lsp stop or :lsp restart; its buffers are still
    -- attached here, and are detached once this returns.
    if not client or client._is_stopping then return end
    local config, buffers = client.config, vim.tbl_keys(client.attached_buffers)
    vim.schedule(function() exited(name, config, buffers, code, signal) end)
  end)
  vim.lsp.config(name, { on_exit = callbacks })
end

return M
