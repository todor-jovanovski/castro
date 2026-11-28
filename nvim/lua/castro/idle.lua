-- An editor server stops itself after a while with no editor attached and no request from an agent, counting only
-- time the Mac is awake (ADR-0011, the spec's "Processes"). It never stops while it holds work of yours that would end
-- or work of Castro's in progress; unsaved changes keep nothing running, since every stop but :CastroStop! sets them
-- aside first (castro.set_aside). A command claims it before using it, so it never stops under a command that just
-- found it.
local log = require("castro.log")
local set_aside = require("castro.set_aside")

local M = {}

---@type castro.Neovim
local castro
---@type integer when something last used the editor server, in Neovim's monotonic clock, which stands still while
--- the Mac sleeps
local last_used = vim.uv.hrtime()
local stopping = false
---@type string? why the last stop could not set the unsaved changes aside
local last_failure
local CHECK_EVERY_MS = 60 * 1000
--- How long a claim holds off the idle stop, for the command that made it to attach or send its request.
local CLAIM_MS = 60 * 1000

local function now_ms() return vim.uv.hrtime() / 1e6 end

--- Marks the editor server as used, as every request from an agent does.
function M.touch() last_used = vim.uv.hrtime() end

--- What a command calls before using the editor server: "ok", which holds off the idle stop long enough for it, or
--- "stopping", in which case it starts another. A command run in a herdr pane names the herdr workspace it uses it for.
---@param herdr { session: string, workspace: string }?
---@return "ok"|"stopping"
function M.claim(herdr)
  if stopping then return "stopping" end
  local hold = math.min(CLAIM_MS, castro.idleStopMs)
  last_used = math.max(last_used, vim.uv.hrtime() + (hold - castro.idleStopMs) * 1e6)
  if herdr and herdr ~= vim.NIL then require("castro.herdr").remember(herdr.session, herdr.workspace) end
  return "ok"
end

--- What of yours stopping would end: a running terminal job or a debug session.
---@return string?
function M.yours()
  for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
    if vim.bo[buffer].buftype == "terminal" then
      local job = vim.b[buffer].terminal_job_id
      if job and vim.fn.jobwait({ job }, 0)[1] == -1 then return "a running terminal job" end
    end
  end
  if package.loaded.dap and require("dap").session() then return "a debug session" end
  return nil
end

--- Why the editor server cannot stop now, if it cannot: what of yours it holds, or what Castro is doing in it.
---@return string?
function M.busy()
  local yours = M.yours()
  if yours then return yours end
  local working = require("castro.tools").working()
  if working then return working end
  return nil
end

--- Stops the editor server: it sets its unsaved changes aside, unless told to discard them, then stops its language
--- servers, so shared ones such as Roslyn's daemon see it leave, and exits. From the moment it is called, claims
--- answer "stopping". Returns false, and keeps running, if the changes could not be set aside.
---@param reason string
---@param opts { discard: boolean? }?
---@return boolean stopped, string? err
function M.stop(reason, opts)
  if stopping then return true end
  stopping = true
  local discard = opts and opts.discard
  local ok, kept = true, {}
  if not discard then ok, kept = pcall(set_aside.set_aside) end
  if not ok then
    stopping = false
    -- The idle stop tries again every minute; the log says so once.
    if tostring(kept) ~= last_failure then
      log.write("not stopping the editor server for " .. castro.workspace.root .. ": " .. tostring(kept))
    end
    last_failure = tostring(kept)
    return false, last_failure
  end
  local set = #kept > 0 and ("; set aside unsaved changes in " .. set_aside.list(kept)) or ""
  log.write("stopping the editor server for " .. castro.workspace.root .. ": " .. reason .. set)
  local ticks = {}
  for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
    ticks[buffer] = vim.api.nvim_buf_get_changedtick(buffer)
  end
  -- After the request or command that stopped it has its answer.
  vim.schedule(function()
    for _, client in ipairs(vim.lsp.get_clients()) do
      client:stop()
    end
    vim.wait(5000, function() return #vim.lsp.get_clients() == 0 end, 100)
    -- A change made since, as by a key typed right after :CastroStop, is set aside too.
    if not discard then
      for _, buffer in ipairs(set_aside.buffers()) do
        if ticks[buffer] ~= vim.api.nvim_buf_get_changedtick(buffer) then
          pcall(set_aside.set_aside)
          break
        end
      end
    end
    -- Its record stays until it has exited: Neovim removes its socket as it exits, and a command that found no
    -- record could start the next editor server at that socket a moment before.
    vim.cmd.qall({ bang = true })
  end)
  return true
end

local function check()
  if stopping then return end
  if #vim.api.nvim_list_uis() > 0 then return M.touch() end
  local idle_ms = now_ms() - last_used / 1e6
  if idle_ms < castro.idleStopMs then return end
  if M.busy() then return end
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
