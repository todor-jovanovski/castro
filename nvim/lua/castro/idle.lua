-- An editor server stops itself after a while with no editor attached and no request from an agent, counting only
-- time the Mac is awake (ADR-0011, the spec's "Processes"). It never stops while it holds work that would be lost or
-- is in progress, and a command claims it before using it, so it never stops under a command that just found it.
local M = {}

---@type castro.Neovim
local castro
---@type integer when something last used the editor server, in Neovim's monotonic clock, which stands still while
--- the Mac sleeps
local last_used = vim.uv.hrtime()
local stopping = false
local CHECK_EVERY_MS = 60 * 1000
--- How long a claim holds off the idle stop, for the command that made it to attach or send its request.
local CLAIM_MS = 60 * 1000

local function now_ms() return vim.uv.hrtime() / 1e6 end

local function log(message)
  if not castro.logFile then return end
  vim.fn.mkdir(vim.fs.dirname(castro.logFile), "p")
  local file = io.open(castro.logFile, "a")
  if not file then return end
  file:write(os.date("!%Y-%m-%dT%H:%M:%SZ"), " ", vim.fn.getpid(), " editor: ", message, "\n")
  file:close()
end

--- Marks the editor server as used, as every request from an agent does.
function M.touch() last_used = vim.uv.hrtime() end

--- What a command calls before using the editor server: "ok", which holds off the idle stop long enough for it, or
--- "stopping", in which case it starts another.
---@return "ok"|"stopping"
function M.claim()
  if stopping then return "stopping" end
  local hold = math.min(CLAIM_MS, castro.idleStopMs)
  last_used = math.max(last_used, vim.uv.hrtime() + (hold - castro.idleStopMs) * 1e6)
  return "ok"
end

--- Why the editor server cannot stop now, if it cannot.
---@return string?
function M.busy()
  for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_loaded(buffer) and vim.bo[buffer].modified and vim.bo[buffer].buftype == "" then
      return "unsaved changes in " .. vim.api.nvim_buf_get_name(buffer)
    end
    if vim.bo[buffer].buftype == "terminal" then
      local job = vim.b[buffer].terminal_job_id
      if job and vim.fn.jobwait({ job }, 0)[1] == -1 then return "a running terminal job" end
    end
  end
  if package.loaded.dap and require("dap").session() then return "a debug session" end
  local working = require("castro.tools").working()
  if working then return working end
  return nil
end

--- Stops the editor server: its language servers first, so shared ones such as Roslyn's daemon see it leave.
---@param reason string
function M.stop(reason)
  stopping = true
  log("stopping the editor server for " .. castro.workspace.root .. ": " .. reason)
  local clients = vim.lsp.get_clients()
  for _, client in ipairs(clients) do
    client:stop()
  end
  vim.wait(5000, function() return #vim.lsp.get_clients() == 0 end, 100)
  -- The record is the lifecycle's, but this editor server is the one that knows it is gone.
  if castro.record then
    local ok, lines = pcall(vim.fn.readfile, castro.record)
    if ok and vim.json.decode(table.concat(lines, "\n")).pid == vim.fn.getpid() then os.remove(castro.record) end
  end
  vim.cmd.qall({ bang = true })
end

local function check()
  if stopping then return end
  if #vim.api.nvim_list_uis() > 0 then return M.touch() end
  local idle_ms = now_ms() - last_used / 1e6
  if idle_ms < castro.idleStopMs then return end
  local why_not = M.busy()
  if why_not then return end
  M.stop(string.format("no editor and no agent request for %d minutes", math.floor(idle_ms / 60000)))
end

---@param settings castro.Neovim
function M.setup(settings)
  castro = settings
  castro.idleStopMs = castro.idleStopMs or 3 * 60 * 60 * 1000
  vim.api.nvim_create_autocmd({ "UIEnter", "UILeave" }, {
    group = vim.api.nvim_create_augroup("castro.idle", {}),
    callback = M.touch,
  })
  local timer = assert(vim.uv.new_timer())
  local every = math.min(CHECK_EVERY_MS, math.max(100, math.floor(castro.idleStopMs / 4)))
  timer:start(every, every, vim.schedule_wrap(check))
end

--- Whether the editor server is stopping.
function M.stopping() return stopping end

return M
