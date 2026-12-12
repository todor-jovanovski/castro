-- The debugger in the editor server (the spec's "Debugging", docs/phase-4-plan.md's step 2): nvim-dap's sessions,
-- which outlive the agent's restarts and which the editor shows, with netcoredbg for .NET and js-debug for Node.
-- The agent attaches them to its runs, which stay attached across their restarts, and sets probes, pauses and
-- exception records; its requests come through castro.request, and what it records goes to it through castro.agents.
--
-- Castro sits between nvim-dap and its debug adapters, around nvim-dap's Session:
--   - every breakpoints request carries the agent's probes and pauses beside your breakpoints, one breakpoint a line,
--     whose conditions Castro decides itself where several share a line;
--   - a stop at a probe is Castro's alone: it records the hit and lets the app go on, and nvim-dap never sees it, so
--     neither your cursor nor the debug view moves;
--   - a stop at a pause of the agent's, or after the agent steps, goes on to nvim-dap without moving your cursor, and
--     the editor shows the line it stopped at;
--   - exception filters carry the agent's beside yours.
local log = require("castro.log")
local marks = require("castro.debug_marks")
local targets = require("castro.debug_targets")
local values = require("castro.debug_values")

local M = {}

local dap, breakpoints, Session

--- The adapters whose conditions are JavaScript, which Castro evaluates by their truthiness.
local JAVASCRIPT = { ["pwa-node"] = true, ["pwa-chrome"] = true, ["pwa-msedge"] = true, node = true }
--- The exception filters that stop on exceptions nothing handles, as each adapter names them.
local UNHANDLED = { "uncaught", "user-unhandled", "unhandled" }
--- How many hits a probe records by default before it is removed, and exceptions a record takes.
M.PROBE_HITS = 5
M.EXCEPTIONS = 10
--- How long an attach waits for a run's app to start, as while it builds, before it answers that it goes on waiting.
local APP_WAIT_MS = 120000
--- How long the debugger has to attach to a process.
local ATTACH_MS = 30000
--- How long a step waits for the app to stop again before it answers that the app runs on.
local STEP_MS = 10000
local WATCH_MS = 1000
--- How often an attachment looks for new processes of its run, in watch ticks.
local SCAN_TICKS = 3
--- How long after a process of a run ends its attachment looks for the next every second.
local RESTART_MS = 30000

---@class castro.SentLine
---@field line integer
---@field user table? your breakpoint there, as nvim-dap has it
---@field marks string[] the agent's marks there
---@field shared boolean whether several share the line, so Castro decides each one's condition
---@field verified boolean?
---@field message string?

---@class castro.SentFile
---@field buffer integer
---@field lines table<integer, castro.SentLine> by the line asked for, and the line the adapter put it on
---@field ids table<integer, castro.SentLine> by the adapter's breakpoint id

---@class castro.Stop
---@field thread integer
---@field owner string? the agent the stop is for; nil for yours
---@field frames castro.Frame[]
---@field reason string
---@field at integer

---@class castro.SessionState
---@field private table<integer, boolean> Castro's own requests, whose answers nvim-dap's listeners never see
---@field sent table<string, castro.SentFile> the breakpoints sent, by real path
---@field buffers table<integer, boolean> the buffers whose breakpoints were sent
---@field ready boolean whether its breakpoints were sent once, as after its initialized event
---@field user_exceptions { filters: string[], filterOptions: table[]?, exceptionOptions: table[]? }? your exception
---  filters, as nvim-dap or the debug view last sent them
---@field expect table<integer, string> the threads the agent let go on, whose next stop is the agent's
---@field swallow table<integer, boolean> the threads Castro let go on after a probe, whose continued event nvim-dap
---  never needs
---@field counts table<string, integer> the hits of your breakpoints on lines Castro decides, for their hit conditions
---@field stopped castro.Stop? where it stopped for the agent
---@field sign integer? the extmark showing that line

---@type table<table, castro.SessionState>
local states = setmetatable({}, { __mode = "k" })
local with_agent_filters

---@param session table
---@return castro.SessionState
local function state_of(session)
  local state = states[session]
  if not state then
    state = { private = {}, sent = {}, buffers = {}, ready = false, expect = {}, swallow = {}, counts = {} }
    states[session] = state
  end
  return state
end

local real_paths = {}
---@param path string?
---@return string?
local function real(path)
  if not path then return nil end
  local found = real_paths[path]
  if found == nil then
    found = vim.uv.fs_realpath(path) or path
    real_paths[path] = found
  end
  return found
end

local function now_ms()
  local seconds, microseconds = vim.uv.gettimeofday()
  return seconds * 1000 + math.floor(microseconds / 1000)
end

---@param owner string
---@param event table
local function deliver(owner, event) require("castro.agents").notify_session(owner, event) end

--- A request of Castro's own to a session, answered without nvim-dap's listeners, so the debug view stays as it is.
---@param session table
---@return castro.Request
local function private(session)
  return function(command, arguments, callback)
    if session.closed then return callback({ message = "the debug session ended" }, nil) end
    state_of(session).private[session.seq] = true
    session:request(command, arguments, callback)
  end
end

--- Each session, children included, as js-debug makes one for each process it attaches to.
---@param fn fun(session: table)
local function each_session(fn)
  local function visit(session)
    fn(session)
    for _, child in pairs(session.children or {}) do
      visit(child)
    end
  end
  for _, session in pairs(dap.sessions()) do
    visit(session)
  end
end

--- The session at the root of a session's family, which Castro started.
---@param session table
local function root_of(session)
  while session.parent do
    session = session.parent
  end
  return session
end

---@param session table
local function javascript(session) return JAVASCRIPT[root_of(session).config.type] == true end

-- Attachments: the runs and processes the debugger is attached to.

---@class castro.Target
---@field pid integer
---@field kind "dotnet"|"node"
---@field command string
---@field state "attaching"|"attached"|"failed"|"ended"
---@field error string?
---@field session table?
---@field since integer

---@class castro.Attachment
---@field key string
---@field name string
---@field owner string the agent that attached it last
---@field dir string? a run's folder
---@field pid integer? a process attached by its id
---@field root integer? the process its targets are below
---@field generation integer?
---@field mtime integer?
---@field targets table<integer, castro.Target>
---@field timer uv.uv_timer_t?
---@field ticks integer
---@field scanning boolean
---@field scanned boolean? whether it has looked for its run's processes once
---@field ended string? why it ended
---@field listeners fun()[] what waits for its targets to change

---@type table<string, castro.Attachment>
local attachments = {}

---@param attachment castro.Attachment
local function changed(attachment)
  for _, listener in ipairs(vim.list_slice(attachment.listeners)) do
    listener()
  end
end

---@param target castro.Target
---@param attachment castro.Attachment
---@param why string
local function fail(attachment, target, why)
  target.state = "failed"
  target.error = why
  changed(attachment)
end

--- The full environment with another temporary folder, for netcoredbg, which finds a .NET app's debugging pipes in the
--- app's temporary folder.
---@param tmpdir string?
local function environment(tmpdir)
  local env = vim.fn.environ()
  if tmpdir then env.TMPDIR = tmpdir end
  local list = {}
  for name, value in pairs(env) do
    table.insert(list, name .. "=" .. value)
  end
  return list
end

--- An adapter that installs its tool first, as for your own launch configurations too.
---@param tool string
---@param build fun(config: table): table
local function installing(tool, build)
  return function(callback, config)
    require("castro.tools").ensure(tool, function(folder, err)
      vim.schedule(function()
        if not folder then
          return vim.notify("The debugger needs " .. tool .. ": " .. tostring(err), vim.log.levels.ERROR)
        end
        callback(build(config))
      end)
    end)
  end
end

local function define_adapters()
  local tools = require("castro.tools")
  dap.adapters.coreclr = installing("netcoredbg", function(config)
    local castro = config.castro or {}
    return {
      type = "executable",
      command = tools.command("netcoredbg")[1],
      args = { "--interpreter=vscode" },
      options = { env = environment(castro.tmpdir) },
    }
  end)
  dap.adapters.netcoredbg = dap.adapters.coreclr
  dap.adapters["pwa-node"] = installing("js-debug", function()
    local command = tools.command("js-debug")
    return {
      type = "server",
      host = "127.0.0.1",
      port = "${port}",
      executable = { command = command[1], args = { command[2], "${port}", "127.0.0.1" } },
    }
  end)
  -- VS Code's name for js-debug's Node configurations, as launch.json files have them.
  dap.adapters.node = function(callback, config)
    if config.type == "node" then config.type = "pwa-node" end
    dap.adapters["pwa-node"](callback, config)
  end
end

---@param attachment castro.Attachment
---@param target castro.DebugTarget
local function attach_target(attachment, target)
  ---@type castro.Target
  local entry = { pid = target.pid, kind = target.kind, command = target.command, state = "attaching", since = now_ms() }
  attachment.targets[target.pid] = entry
  changed(attachment)
  local castro = { attachment = attachment.key, pid = target.pid, tmpdir = target.tmpdir }
  local name = string.format("%s (process %d)", attachment.name, target.pid)
  local function run(config)
    config.castro = castro
    config.name = name
    dap.run(config, { new = true, filetype = target.kind == "dotnet" and "cs" or "javascript" })
  end
  local tool = target.kind == "dotnet" and "netcoredbg" or "js-debug"
  require("castro.tools").ensure(tool, function(folder, err)
    vim.schedule(function()
      if entry.state ~= "attaching" then return end
      if not folder then return fail(attachment, entry, "Castro could not install " .. tool .. ": " .. tostring(err)) end
      if target.kind == "dotnet" then
        return run({ type = "coreclr", request = "attach", processId = target.pid })
      end
      targets.open_inspector(target.pid, function(port, problem)
        vim.schedule(function()
          if entry.state ~= "attaching" then return end
          if not port then return fail(attachment, entry, problem or "its inspector did not open") end
          run({
            type = "pwa-node",
            request = "attach",
            address = "127.0.0.1",
            port = port,
            continueOnAttach = true,
            skipFiles = { "<node_internals>/**" },
          })
        end)
      end)
    end)
  end)
  vim.defer_fn(function()
    if entry.state == "attaching" then
      fail(attachment, entry, string.format("the debugger did not attach within %d s", ATTACH_MS / 1000))
    end
  end, ATTACH_MS)
end

---@param pid integer
local function alive(pid) return pid and vim.uv.kill(pid, 0) == 0 end

--- A run's record, as its wrapper writes it, if its wrapper still runs.
---@param dir string
---@return table?
local function run_record(dir)
  local ok, lines = pcall(vim.fn.readfile, vim.fs.joinpath(dir, "run.json"))
  if not ok then return nil end
  local decoded, record = pcall(vim.json.decode, table.concat(lines, "\n"))
  if not decoded or type(record) ~= "table" or not alive(record.wrapper) then return nil end
  return record
end

--- Ends an attachment: its sessions leave their apps running, and the agent that attached it hears why, unless it
--- detached itself.
---@param attachment castro.Attachment
---@param why string
---@param by_agent boolean?
local function end_attachment(attachment, why, by_agent)
  attachment.ended = why
  if not by_agent then deliver(attachment.owner, { kind = "detached", app = attachment.name, why = why, at = now_ms() }) end
  if attachment.timer and not attachment.timer:is_closing() then attachment.timer:close() end
  for _, target in pairs(attachment.targets) do
    if target.session and not target.session.closed then target.session:disconnect({ terminateDebuggee = false }) end
  end
  if attachments[attachment.key] == attachment then attachments[attachment.key] = nil end
  changed(attachment)
end

--- Looks for the processes of an attachment's run, and attaches to those it is not attached to.
---@param attachment castro.Attachment
local function scan(attachment)
  if attachment.scanning or attachment.ended or not attachment.root then return end
  attachment.scanning = true
  targets.find(attachment.root, attachment.pid ~= nil, function(found)
    vim.schedule(function()
      attachment.scanning = false
      if attachment.ended or not found then return end
      local present = {}
      for _, target in ipairs(found) do
        present[target.pid] = true
        if not attachment.targets[target.pid] then attach_target(attachment, target) end
      end
      for pid, target in pairs(attachment.targets) do
        if not present[pid] and target.state ~= "attached" and target.state ~= "attaching" then
          attachment.targets[pid] = nil
        end
      end
      attachment.scanned = true
      changed(attachment)
    end)
  end)
end

--- Follows an attachment's run: its restarts, as by you, the agent or `dotnet watch`, and its new processes.
---@param attachment castro.Attachment
local function tick(attachment)
  if attachment.ended then return end
  attachment.ticks = attachment.ticks + 1
  if attachment.pid then
    if not alive(attachment.pid) then return end_attachment(attachment, "its process ended") end
  else
    local stat = vim.uv.fs_stat(vim.fs.joinpath(attachment.dir, "run.json"))
    if not stat then return end_attachment(attachment, "its run was closed") end
    local mtime = stat.mtime.sec * 1e9 + stat.mtime.nsec
    if mtime ~= attachment.mtime or attachment.ticks % 10 == 0 then
      attachment.mtime = mtime
      local record = run_record(attachment.dir)
      if not record then return end_attachment(attachment, "its run was closed") end
      if record.generation ~= attachment.generation or record.pid ~= attachment.root then
        attachment.generation = record.generation
        attachment.root = record.pid
        for pid, target in pairs(attachment.targets) do
          if target.state ~= "attached" then attachment.targets[pid] = nil end
        end
        return scan(attachment)
      end
    end
  end
  -- A process that ended, as at a restart, is soon followed by the next.
  local waiting = false
  for _, target in pairs(attachment.targets) do
    if target.state == "ended" and now_ms() - target.since < RESTART_MS then waiting = true end
  end
  if waiting or next(attachment.targets) == nil or attachment.ticks % SCAN_TICKS == 0 then scan(attachment) end
end

---@param attachment castro.Attachment
local function follow(attachment)
  if attachment.timer then return end
  attachment.timer = assert(vim.uv.new_timer())
  attachment.timer:start(WATCH_MS, WATCH_MS, vim.schedule_wrap(function() tick(attachment) end))
end

-- Breakpoints: yours and the agent's, one a line.

--- The breakpoints to send for a buffer: yours as nvim-dap has them, and the agent's on their lines, with what Castro
--- needs to know of each line when the app stops there.
---@param buffer integer
---@param user table[]
---@return table[] breakpoints, table<integer, castro.SentLine> lines
local function merge(buffer, user)
  local lines = {}
  for _, bp in ipairs(user) do
    lines[bp.line] = { line = bp.line, user = bp, marks = {}, shared = false }
  end
  for line, on_line in pairs(marks.by_line(buffer)) do
    lines[line] = lines[line] or { line = line, marks = {}, shared = false }
    for _, mark in ipairs(on_line) do
      table.insert(lines[line].marks, mark.id)
    end
  end
  local list = {}
  for line, entry in pairs(lines) do
    entry.shared = #entry.marks + (entry.user and 1 or 0) > 1
    if entry.shared then
      table.insert(list, { line = line })
    elseif entry.user then
      table.insert(list, entry.user)
    else
      table.insert(list, { line = line, condition = marks.get(entry.marks[1]).condition })
    end
  end
  table.sort(list, function(a, b) return a.line < b.line end)
  return list, lines
end

--- Sends a buffer's breakpoints again to every session that has had its breakpoints, after the agent's changed.
---@param buffer integer
local function resend(buffer)
  each_session(function(session)
    local state = states[session]
    if state and state.ready and not session.closed then
      local user = breakpoints.get(buffer)
      session:set_breakpoints({ [buffer] = user[buffer] or {} })
    end
  end)
end

--- The line the adapter stopped at, among those Castro sent.
---@param session table
---@param path string?
---@param line integer?
---@param ids integer[]?
---@return castro.SentLine?, castro.SentFile?
local function sent_line(session, path, line, ids)
  local file = states[session] and states[session].sent[real(path) or ""]
  if not file then return nil end
  for _, id in ipairs(ids or {}) do
    if file.ids[id] then return file.ids[id], file end
  end
  return line and file.lines[line] or nil, file
end

-- Stops.

---@param frames castro.Frame[]
local function top_frames(frames)
  local top = {}
  for index = 1, math.min(#frames, values.FRAMES) do
    local frame = frames[index]
    table.insert(top, { name = frame.name, path = frame.path, line = frame.line })
  end
  return top
end

--- The first frame with a source file, where the app's own code stopped.
---@param frames castro.Frame[]
local function own_frame(frames)
  for _, frame in ipairs(frames) do
    if frame.path and frame.line then return frame end
  end
  return frames[1]
end

---@param session table
local function app_name(session)
  local castro = root_of(session).config.castro
  local attachment = castro and attachments[castro.attachment]
  if attachment and attachment.pid then return attachment.name end
  if attachment then return string.format("%s, process %d", attachment.name, castro.pid) end
  return root_of(session).config.name or "a debug session"
end

local STOPPED_NAMESPACE

--- Shows the line an app stopped at for the agent, as nvim-dap shows yours, without moving your cursor.
---@param session table
---@param frame castro.Frame
local function show_stop(session, frame)
  local state = state_of(session)
  if not frame.path or not frame.line then return end
  local buffer = marks.load(frame.path)
  if not buffer then return end
  vim.bo[buffer].buflisted = true
  state.sign = vim.api.nvim_buf_set_extmark(buffer, STOPPED_NAMESPACE, frame.line - 1, 0, {
    sign_text = "▶",
    sign_hl_group = "CastroStopped",
    line_hl_group = "debugPC",
    priority = 22,
  })
  state.sign_buffer = buffer
end

---@param session table
local function clear_stop(session)
  local state = states[session]
  if not state then return end
  state.stopped = nil
  if state.sign and state.sign_buffer and vim.api.nvim_buf_is_valid(state.sign_buffer) then
    pcall(vim.api.nvim_buf_del_extmark, state.sign_buffer, STOPPED_NAMESPACE, state.sign)
  end
  state.sign = nil
end

--- Lets an app stopped for a probe go on, without nvim-dap hearing of it.
---@param session table
---@param thread integer
local function resume(session, thread)
  local state = state_of(session)
  state.swallow[thread] = true
  private(session)("continue", { threadId = thread }, function()
    vim.defer_fn(function() state.swallow[thread] = nil end, 1000)
  end)
end

---@type table<string, fun(stop: table)> the agent's step waiting for the app to stop, by agent
local stepping = {}

--- The app stopped for the agent, at its pause or after its step: nvim-dap takes the stop without moving your cursor,
--- the editor shows the line, and the agent hears where it is, with its locals.
---@param session table
---@param stopped table the stopped event, which nvim-dap gets with its focus hint set
---@param pass_on fun(changed: boolean?)
---@param owner string
---@param frames castro.Frame[]
---@param extra table? what else the agent hears, as the pause that stopped it
local function stop_for_agent(session, stopped, pass_on, owner, frames, extra)
  local state = state_of(session)
  local frame = own_frame(frames)
  stopped.preserveFocusHint = true
  pass_on(true)
  state.stopped = { thread = stopped.threadId, owner = owner, frames = frames, reason = stopped.reason, at = now_ms() }
  show_stop(session, frame)
  values.locals(private(session), frame.id, function(locals)
    local event = vim.tbl_extend("force", extra or {}, {
      kind = "paused",
      app = app_name(session),
      reason = stopped.reason,
      thread = stopped.threadId,
      place = { path = frame.path, line = frame.line, name = frame.name },
      frames = top_frames(frames),
      values = locals,
      at = now_ms(),
    })
    local waiting = stepping[owner]
    if waiting then
      stepping[owner] = nil
      waiting(event)
    else
      deliver(owner, event)
    end
  end)
end

---@param mark castro.Mark
---@param why string
local function remove_mark(mark, why)
  marks.remove(mark)
  if why then mark.removed = why end
  resend(mark.buffer)
end

--- Records a probe's hit, and takes the probe off once it has had its hits.
---@param session table
---@param mark castro.Mark
---@param thread integer
---@param frames castro.Frame[]
---@param done fun()
local function record_hit(session, mark, thread, frames, done)
  if marks.get(mark.id) ~= mark or (mark.count and mark.hits >= mark.count) then return done() end
  mark.hits = mark.hits + 1
  local number = mark.hits
  local last = mark.count ~= nil and number >= mark.count
  local frame = frames[1]
  local request = private(session)
  local function delivered(recorded)
    local place = marks.place(mark)
    place.name = frame.name
    deliver(mark.owner, {
      kind = "hit",
      probe = mark.id,
      number = number,
      count = mark.count,
      last = last,
      place = place,
      app = app_name(session),
      thread = thread,
      values = recorded,
      frames = top_frames(frames),
      at = now_ms(),
    })
    if last then remove_mark(mark, "it had its " .. mark.count .. " hits") end
    done()
  end
  if mark.expressions and #mark.expressions > 0 then
    values.evaluate(request, frame.id, mark.expressions, delivered)
  else
    values.locals(request, frame.id, delivered)
  end
end

--- Whether your breakpoint on a line Castro decides would stop the app now: its condition, hit condition and log
--- message, as the adapter would apply them.
---@param session table
---@param path string
---@param user table
---@param frame castro.Frame
---@param callback fun(stops: boolean)
local function user_decides(session, path, user, frame, callback)
  local state = state_of(session)
  local request = private(session)
  local function after_condition()
    if user.hitCondition and user.hitCondition ~= "" then
      local key = path .. ":" .. user.line
      state.counts[key] = (state.counts[key] or 0) + 1
      local count = state.counts[key]
      local op, number = vim.trim(user.hitCondition):match("^([<>=%%]*)%s*(%d+)$")
      number = tonumber(number)
      if number then
        local passes = ({
          [""] = count >= number,
          [">="] = count >= number,
          [">"] = count > number,
          ["=="] = count == number,
          ["="] = count == number,
          ["<"] = count < number,
          ["<="] = count <= number,
          ["%"] = number > 0 and count % number == 0,
        })[op]
        if passes == false then return callback(false) end
      end
    end
    if user.logMessage and user.logMessage ~= "" then
      local message, parts = user.logMessage, {}
      for expression in message:gmatch("{([^}]+)}") do
        table.insert(parts, expression)
      end
      values.evaluate(request, frame.id, parts, function(found)
        local text = message
        for _, value in ipairs(found) do
          text = text:gsub("{" .. vim.pesc(value.name) .. "}", function() return value.value end, 1)
        end
        require("dap.repl").append(text)
        callback(false)
      end)
      return
    end
    callback(true)
  end
  if not user.condition or user.condition == "" then return after_condition() end
  values.holds(request, frame.id, user.condition, javascript(session), function(holds)
    if not holds then return callback(false) end
    after_condition()
  end)
end

--- A stop at a breakpoint: the agent's probes there record their hits, and the app goes on unless you or the agent
--- wanted it to stop there.
---@param session table
---@param stopped table
---@param pass_on fun(changed: boolean?)
---@param expected string? the agent whose step this stop ends
local function at_breakpoint(session, stopped, pass_on, expected)
  local thread = stopped.threadId
  values.frames(private(session), thread, function(frames)
    if not frames or #frames == 0 then return pass_on() end
    local top = frames[1]
    local entry = sent_line(session, top.path, top.line, stopped.hitBreakpointIds)
    if not entry or #entry.marks == 0 then
      if expected then return stop_for_agent(session, stopped, pass_on, expected, frames) end
      return pass_on()
    end
    local probes, pause, user = {}, nil, nil
    local pending = #entry.marks + 1
    local function settle()
      pending = pending - 1
      if pending > 0 then return end
      local index = 0
      local function next_probe()
        index = index + 1
        local mark = probes[index]
        if mark then return record_hit(session, mark, thread, frames, next_probe) end
        if user then return pass_on() end
        if pause then
          pause.hits = pause.hits + 1
          return stop_for_agent(session, stopped, pass_on, pause.owner, frames, { pause = pause.id })
        end
        if expected then return stop_for_agent(session, stopped, pass_on, expected, frames) end
        resume(session, thread)
      end
      next_probe()
    end
    for _, id in ipairs(entry.marks) do
      local mark = marks.get(id)
      if not mark then
        settle()
      elseif not entry.shared or not mark.condition or mark.condition == "" then
        if mark.kind == "probe" then table.insert(probes, mark) else pause = pause or mark end
        settle()
      else
        values.holds(private(session), top.id, mark.condition, javascript(session), function(holds)
          if holds then
            if mark.kind == "probe" then table.insert(probes, mark) else pause = pause or mark end
          end
          settle()
        end)
      end
    end
    if entry.user and entry.shared then
      user_decides(session, real(top.path) or "", entry.user, top, function(stops)
        user = stops or nil
        settle()
      end)
    else
      user = entry.user and true or nil
      settle()
    end
  end)
end

---@type table<string, { mode: "thrown"|"unhandled", count: integer, recorded: integer }> by agent
local recorders = {}

--- The filters of an adapter that stop on exceptions nothing handles.
---@param session table
---@return string?
local function unhandled_filter(session)
  local available = {}
  for _, filter in ipairs(session.capabilities.exceptionBreakpointFilters or {}) do
    available[filter.filter] = true
  end
  for _, name in ipairs(UNHANDLED) do
    if available[name] then return name end
  end
end

--- The ids of your exception filters, those with conditions included.
---@param user { filters: string[], filterOptions: table[]? }?
---@return table<string, boolean>
local function user_filter_ids(user)
  local ids = {}
  for _, filter in ipairs(user and user.filters or {}) do
    ids[filter] = true
  end
  for _, option in ipairs(user and user.filterOptions or {}) do
    if option.filterId then ids[option.filterId] = true end
  end
  return ids
end

--- Whether you asked the session to stop on an exception, by your filters.
---@param session table
---@param unhandled boolean
local function you_want_exception(session, unhandled)
  local ids = user_filter_ids(state_of(session).user_exceptions)
  return ids.all == true or (unhandled and ids[unhandled_filter(session) or ""] == true)
end

--- A stop at an exception: the agents recording exceptions record it, and the app goes on unless you wanted it to
--- stop there, or it ends a step of the agent's.
---@param session table
---@param stopped table
---@param pass_on fun(changed: boolean?)
---@param expected string?
local function at_exception(session, stopped, pass_on, expected)
  local thread = stopped.threadId
  local request = private(session)
  request("exceptionInfo", { threadId = thread }, function(_, info)
    info = info or {}
    -- js-debug says "all" and "uncaught" where the protocol says "always" and "unhandled".
    local unhandled = info.breakMode == "unhandled" or info.breakMode == "userUnhandled" or info.breakMode == "uncaught"
    local details = info.details or {}
    local type_name = details.typeName or details.fullTypeName
    local message = details.message or info.description
    -- js-debug's exception id is the exception as JavaScript prints it, its type and message.
    if not message or message == "" then
      message = info.exceptionId
    elseif not type_name then
      type_name = info.exceptionId
    end
    local exception = { type = type_name, message = values.cut(message), unhandled = unhandled }
    values.frames(request, thread, function(frames)
      frames = frames or {}
      local frame = own_frame(frames)
      local wanting = {}
      for owner, recorder in pairs(recorders) do
        if recorder.mode == "thrown" or unhandled then table.insert(wanting, owner) end
      end
      local function go_on()
        if you_want_exception(session, unhandled) then return pass_on() end
        if expected and frame then
          return stop_for_agent(session, stopped, pass_on, expected, frames, { exception = exception })
        end
        resume(session, thread)
      end
      if #wanting == 0 or not frame then return go_on() end
      values.locals(request, frame.id, function(locals)
        local refilter = false
        for _, owner in ipairs(wanting) do
          local recorder = recorders[owner]
          recorder.recorded = recorder.recorded + 1
          local last = recorder.recorded >= recorder.count
          deliver(owner, {
            kind = "exception",
            exception = exception,
            number = recorder.recorded,
            count = recorder.count,
            last = last,
            app = app_name(session),
            thread = thread,
            place = { path = frame.path, line = frame.line, name = frame.name },
            frames = top_frames(frames),
            values = locals,
            at = now_ms(),
          })
          if last then
            recorders[owner] = nil
            refilter = true
          end
        end
        if refilter then M.refilter() end
        go_on()
      end)
    end)
  end)
end

--- What Castro does with a stopped event before nvim-dap hears of it, if anything.
---@param session table
---@param stopped table
---@param pass_on fun(changed: boolean?)
local function on_stopped(session, stopped, pass_on)
  local state = state_of(session)
  local thread = stopped.threadId
  if not thread then return pass_on() end
  local expected = state.expect[thread]
  state.expect[thread] = nil
  -- Nothing of the agent's to decide: the stop is yours, at once.
  if not expected and next(marks.buffers()) == nil and next(recorders) == nil then return pass_on() end
  if stopped.reason == "exception" then return at_exception(session, stopped, pass_on, expected) end
  if stopped.reason == "breakpoint" or stopped.reason == "function breakpoint" then
    return at_breakpoint(session, stopped, pass_on, expected)
  end
  if expected then
    return values.frames(private(session), thread, function(frames)
      if not frames or #frames == 0 then return pass_on() end
      stop_for_agent(session, stopped, pass_on, expected, frames)
    end)
  end
  pass_on()
end

-- Exception filters: yours and the agent's.

--- The exception filters the agents recording exceptions need of a session.
---@param session table
---@return string[]
local function agent_filters(session)
  local wanted = {}
  for _, recorder in pairs(recorders) do
    if recorder.mode == "thrown" then
      wanted.all = true
    else
      local filter = unhandled_filter(session)
      if filter then wanted[filter] = true end
    end
  end
  return vim.tbl_keys(wanted)
end

--- Your exception filters with the agent's added, for a session.
---@param session table
---@param user { filters: string[], filterOptions: table[]? }
---@return string[]
with_agent_filters = function(session, user)
  local ids = user_filter_ids(user)
  local filters = vim.list_slice(user.filters)
  for _, filter in ipairs(agent_filters(session)) do
    if not ids[filter] then table.insert(filters, filter) end
  end
  return filters
end

--- Sends every session its exception filters again, after the agent's changed.
function M.refilter()
  each_session(function(session)
    local state = states[session]
    if state and state.ready and not session.closed and session.capabilities.exceptionBreakpointFilters then
      local user = state.user_exceptions or { filters = {} }
      session:request("setExceptionBreakpoints", {
        filters = user.filters,
        filterOptions = user.filterOptions,
        exceptionOptions = user.exceptionOptions,
      }, function() end)
    end
  end)
end

-- Around nvim-dap's Session.

local function wrap_session()
  local set_breakpoints = Session.set_breakpoints
  function Session:set_breakpoints(bps, on_done)
    local state = state_of(self)
    local all = {}
    for buffer, list in pairs(bps) do
      all[buffer] = list
    end
    for buffer in pairs(marks.buffers()) do
      if all[buffer] == nil and not state.buffers[buffer] then
        local user = breakpoints.get(buffer)
        all[buffer] = user[buffer] or {}
      end
    end
    for buffer, list in pairs(all) do
      if vim.api.nvim_buf_is_valid(buffer) then
        local merged, lines = merge(buffer, list)
        all[buffer] = merged
        local path = real(vim.api.nvim_buf_get_name(buffer))
        if path then state.sent[path] = { buffer = buffer, lines = lines, ids = {} } end
        state.buffers[buffer] = true
      else
        all[buffer] = nil
      end
    end
    state.ready = true
    return set_breakpoints(self, all, on_done)
  end

  -- Your exception filters reach the adapter from nvim-dap and from the debug view's Exceptions, which asks the adapter
  -- itself, so they are taken here, at the request, and the agent's added.
  local request = Session.request
  function Session:request(command, arguments, on_result)
    if command == "setExceptionBreakpoints" and type(arguments) == "table" then
      local state = state_of(self)
      state.user_exceptions = {
        filters = arguments.filters or {},
        filterOptions = arguments.filterOptions,
        exceptionOptions = arguments.exceptionOptions,
      }
      arguments = vim.tbl_extend("force", arguments, { filters = with_agent_filters(self, state.user_exceptions) })
    end
    return request(self, command, arguments, on_result)
  end

  local step = Session._step
  function Session:_step(command, params)
    clear_stop(self)
    return step(self, command, params)
  end

  local handle_body = Session.handle_body
  function Session:handle_body(body)
    local ok, decoded = pcall(vim.json.decode, body, { luanil = { object = true } })
    if not ok or type(decoded) ~= "table" then return handle_body(self, body) end
    local state = states[self]
    if decoded.request_seq and state and state.private[decoded.request_seq] then
      local seq = decoded.request_seq
      state.private[seq] = nil
      local callback = self.message_callbacks[seq]
      self.message_callbacks[seq] = nil
      self.message_requests[seq] = nil
      if callback then
        local err = not decoded.success and { message = decoded.message or "failed", body = decoded.body } or nil
        local called, problem = pcall(callback, err, decoded.success and (decoded.body or {}) or nil)
        if not called then log.write("debug: " .. tostring(problem)) end
      end
      return
    end
    if decoded.type == "event" and decoded.event == "stopped" and type(decoded.body) == "table" then
      local passed = false
      local function pass_on(with_changes)
        if passed or self.closed then return end
        passed = true
        handle_body(self, with_changes and vim.json.encode(decoded) or body)
      end
      local handled, problem = pcall(on_stopped, self, decoded.body, pass_on)
      if not handled then
        log.write("debug: " .. tostring(problem))
        pass_on()
      end
      return
    end
    if decoded.type == "event" and decoded.event == "continued" and state and type(decoded.body) == "table" then
      local thread = decoded.body.threadId
      if thread and state.swallow[thread] then
        state.swallow[thread] = nil
        return
      end
    end
    return handle_body(self, body)
  end
end

local function listen()
  local id = "castro.debug"
  dap.listeners.after.setBreakpoints[id] = function(session, err, response, request)
    local state = states[session]
    if err or not response or not request or not state then return end
    local file = state.sent[real(request.source and request.source.path) or ""]
    if not file then return end
    for index, bp in ipairs(response.breakpoints or {}) do
      local asked = request.breakpoints and request.breakpoints[index]
      local entry = asked and file.lines[asked.line]
      if entry then
        entry.verified = bp.verified
        entry.message = bp.message
        if bp.id then file.ids[bp.id] = entry end
        if bp.line and bp.line ~= asked.line and not file.lines[bp.line] then file.lines[bp.line] = entry end
      end
    end
  end
  dap.listeners.after.event_breakpoint[id] = function(session, body)
    local state = states[session]
    local bp = body and body.breakpoint
    if not state or not bp or not bp.id then return end
    for _, file in pairs(state.sent) do
      local entry = file.ids[bp.id]
      if entry then
        entry.verified = bp.verified
        entry.message = bp.message
        if bp.line and not file.lines[bp.line] then file.lines[bp.line] = entry end
      end
    end
  end
  dap.listeners.after.attach[id] = function(session, err)
    local castro = session.config and session.config.castro
    local attachment = castro and attachments[castro.attachment]
    local target = attachment and attachment.targets[castro.pid]
    if not target or target.state ~= "attaching" then return end
    if err then return fail(attachment, target, tostring(err.message or err)) end
    target.state = "attached"
    target.session = session
    session.on_close[id] = function()
      vim.schedule(function()
        if target.session == session and target.state == "attached" then
          target.state = "ended"
          target.since = now_ms()
          changed(attachment)
        end
      end)
    end
    changed(attachment)
  end
  dap.listeners.after.configurationDone[id] = function(session, err)
    local castro = session.config and session.config.castro
    local attachment = castro and attachments[castro.attachment]
    local target = attachment and attachment.targets[castro.pid]
    if not err or not target then return end
    local why = "the debugger could not attach: " .. tostring(err.message or err)
    target.session = nil
    fail(attachment, target, why)
    session:disconnect({ terminateDebuggee = false })
  end
  for _, event in ipairs({ "event_continued", "event_terminated" }) do
    dap.listeners.after[event][id] = function(session) clear_stop(session) end
  end
end

-- The agent's requests.

---@param attachment castro.Attachment
local function describe_attachment(attachment)
  local list = {}
  for _, target in pairs(attachment.targets) do
    table.insert(list, { pid = target.pid, kind = target.kind, state = target.state, error = target.error })
  end
  table.sort(list, function(a, b) return a.pid < b.pid end)
  return { name = attachment.name, owner = attachment.owner, targets = list, ended = attachment.ended }
end

---@param mark castro.Mark
local function describe_mark(mark)
  local verified, pending, messages, sessions = 0, 0, {}, 0
  local place = marks.place(mark)
  each_session(function(session)
    local state = states[session]
    local file = state and state.sent[real(place.path) or ""]
    if not file then return end
    for _, entry in pairs(file.lines) do
      if vim.list_contains(entry.marks, mark.id) then
        sessions = sessions + 1
        if entry.verified then
          verified = verified + 1
        else
          pending = pending + 1
          -- js-debug's message names its translation, as it has none of its own.
          local message = entry.message == "breakpoint.provisionalBreakpoint" and "waiting for its code to load"
            or entry.message
          if message then messages[message] = true end
        end
        return
      end
    end
  end)
  return {
    id = mark.id,
    kind = mark.kind,
    owner = mark.owner,
    place = place,
    condition = mark.condition,
    expressions = mark.expressions,
    count = mark.count,
    hits = mark.hits,
    gone = mark.gone,
    sessions = sessions,
    verified = verified,
    pending = pending,
    messages = vim.tbl_keys(messages),
  }
end

--- The app stopped where the agent can look at it: stopped for this agent, for another, or for you.
---@param owner string
---@return table? session, castro.Stop?
local function stopped_app(owner)
  local mine, others, yours
  each_session(function(session)
    local state = states[session]
    if session.closed then return end
    if state and state.stopped then
      if state.stopped.owner == owner then
        mine = mine or { session, state.stopped }
      else
        others = others or { session, state.stopped }
      end
    elseif session.stopped_thread_id then
      local thread = session.threads[session.stopped_thread_id]
      local frames = vim.tbl_map(
        function(frame)
          return { id = frame.id, name = frame.name, path = frame.source and frame.source.path, line = frame.line }
        end,
        thread and thread.frames or {}
      )
      yours = yours or { session, { thread = session.stopped_thread_id, frames = frames, reason = "yours" } }
    end
  end)
  local found = mine or others or yours
  if not found then return nil end
  return found[1], found[2]
end

---@param job castro.DebugJob
---@param params table
local function attach(job, params)
  local key, name
  if params.run then
    key, name = "run:" .. params.run.dir, params.run.name
  else
    key, name = "pid:" .. params.pid, "process " .. params.pid
  end
  local attachment = attachments[key]
  if not attachment then
    attachment = {
      key = key,
      name = name,
      owner = params.owner,
      dir = params.run and params.run.dir or nil,
      pid = params.pid,
      root = params.pid,
      targets = {},
      ticks = 0,
      scanning = false,
      listeners = {},
    }
    if params.run then
      local record = run_record(params.run.dir)
      if not record then return job.finish({ error = "The run " .. name .. " is gone; start it again" }) end
      if not record.pid then
        return job.finish({ error = name .. " is not running; restart it, and attach once it runs" })
      end
      attachment.root, attachment.generation = record.pid, record.generation
    elseif not alive(params.pid) then
      return job.finish({ error = "There is no process " .. params.pid })
    end
    attachments[key] = attachment
    follow(attachment)
  end
  attachment.owner = params.owner
  local started = now_ms()
  local function settled()
    if attachment.ended then return true, attachment.ended end
    local attaching, attached = false, false
    for _, target in pairs(attachment.targets) do
      if target.state == "attaching" then attaching = true end
      if target.state == "attached" then attached = true end
    end
    if attaching then return false end
    if attached then return true end
    if attachment.scanned and next(attachment.targets) ~= nil then return true end
    return now_ms() - started > APP_WAIT_MS
  end
  local function check()
    if job.done() then return true end
    local over = settled()
    if not over then
      local attaching = vim.tbl_filter(function(t) return t.state == "attaching" end, vim.tbl_values(attachment.targets))
      job.progress(
        #attaching > 0 and string.format("attaching to process %d", attaching[1].pid)
          or ("waiting for " .. name .. "'s app to start")
      )
      return false
    end
    job.finish({ result = { attachment = describe_attachment(attachment), marks = #marks.all() } })
    return true
  end
  local function listener()
    if check() then
      attachment.listeners = vim.tbl_filter(function(each) return each ~= listener end, attachment.listeners)
    end
  end
  table.insert(attachment.listeners, listener)
  local timer = assert(vim.uv.new_timer())
  job.on_stop(function()
    if not timer:is_closing() then timer:close() end
  end)
  timer:start(1000, 1000, vim.schedule_wrap(function()
    if check() and not timer:is_closing() then timer:close() end
  end))
  if not attachment.scanning then scan(attachment) end
end

---@param job castro.DebugJob
---@param params table
local function detach(job, params)
  local detached = {}
  for key, attachment in pairs(attachments) do
    local wanted = params.run and key == "run:" .. params.run.dir
      or params.pid and key == "pid:" .. params.pid
      or not params.run and not params.pid
    if wanted then
      table.insert(detached, attachment.name)
      end_attachment(attachment, "detached", true)
    end
  end
  job.finish({ result = { detached = detached } })
end

--- Sets a probe or a pause, and answers once the sessions took it.
---@param job castro.DebugJob
---@param params table
local function add_mark(job, params, kind)
  local mark, note = marks.add({
    kind = kind,
    owner = params.owner,
    path = params.path,
    line = params.line,
    text = params.text,
    condition = params.condition ~= vim.NIL and params.condition or nil,
    expressions = params.expressions ~= vim.NIL and params.expressions or nil,
    count = kind == "probe" and (params.hits ~= vim.NIL and params.hits or M.PROBE_HITS) or nil,
  })
  if not mark then return job.finish({ error = note }) end
  resend(mark.buffer)
  -- The adapters answer the breakpoints at once, but for one that waits for its file's code to load.
  vim.defer_fn(function()
    if not job.done() then job.finish({ result = { mark = describe_mark(mark), note = note } }) end
  end, 500)
end

---@param job castro.DebugJob
---@param params table
local function remove(job, params)
  local removed = {}
  for _, mark in ipairs(marks.all()) do
    if params.id == mark.id or (params.id == "all" and mark.owner == params.owner) then
      table.insert(removed, mark.id)
      remove_mark(mark, nil)
    end
  end
  if params.id == "exceptions" or params.id == "all" then
    if recorders[params.owner] then
      recorders[params.owner] = nil
      M.refilter()
      table.insert(removed, "exceptions")
    end
  end
  if #removed == 0 then return job.finish({ error = "There is no probe or pause " .. tostring(params.id) .. "; list shows them" }) end
  job.finish({ result = { removed = removed } })
end

---@param job castro.DebugJob
---@param params table
local function exceptions(job, params)
  if params.mode == "off" then
    recorders[params.owner] = nil
  else
    recorders[params.owner] = {
      mode = params.mode,
      count = params.hits ~= vim.NIL and params.hits or M.EXCEPTIONS,
      recorded = 0,
    }
  end
  M.refilter()
  local sessions = 0
  each_session(function(session)
    if states[session] and states[session].ready and session.capabilities.exceptionBreakpointFilters then
      sessions = sessions + 1
    end
  end)
  job.finish({ result = { mode = params.mode, count = recorders[params.owner] and recorders[params.owner].count, sessions = sessions } })
end

local function list(job, params)
  local attached = {}
  for _, attachment in pairs(attachments) do
    table.insert(attached, describe_attachment(attachment))
  end
  table.sort(attached, function(a, b) return a.name < b.name end)
  local yours = {}
  for buffer, bps in pairs(breakpoints.get()) do
    for _, bp in ipairs(bps) do
      table.insert(yours, {
        path = vim.api.nvim_buf_get_name(buffer),
        line = bp.line,
        condition = bp.condition,
        hitCondition = bp.hitCondition,
        logMessage = bp.logMessage,
        verified = bp.state and bp.state.verified,
      })
    end
  end
  local stops = {}
  each_session(function(session)
    local state = states[session]
    if session.closed then return end
    local stop = state and state.stopped
    if stop then
      local frame = own_frame(stop.frames)
      table.insert(stops, { app = app_name(session), owner = stop.owner, reason = stop.reason, place = { path = frame.path, line = frame.line, name = frame.name } })
    elseif session.stopped_thread_id then
      local frame = session.current_frame or {}
      table.insert(stops, { app = app_name(session), reason = "yours", place = { path = frame.source and frame.source.path, line = frame.line, name = frame.name } })
    end
  end)
  local recording = {}
  for owner, recorder in pairs(recorders) do
    table.insert(recording, { owner = owner, mode = recorder.mode, count = recorder.count, recorded = recorder.recorded })
  end
  job.finish({
    result = {
      attachments = attached,
      marks = vim.tbl_map(describe_mark, marks.all()),
      breakpoints = yours,
      stops = stops,
      exceptions = recording,
    },
  })
end

---@param job castro.DebugJob
---@param params table
local function inspect(job, params)
  local session, stop = stopped_app(params.owner)
  if not session or not stop then return job.finish({ error = "No app is stopped; set a pause, or wait for one to stop" }) end
  local request = private(session)
  local function answer(frame, found)
    job.finish({
      result = {
        app = app_name(session),
        place = frame and { path = frame.path, line = frame.line, name = frame.name },
        values = found,
      },
    })
  end
  if params.ref and params.ref ~= vim.NIL then
    local node = { name = params.name ~= vim.NIL and params.name or ("#" .. params.ref), value = "", ref = params.ref }
    return values.expand(request, { node }, function() answer(nil, node.children or {}) end)
  end
  local function in_frame(frames)
    if not frames or #frames == 0 then return job.finish({ error = "The stopped app shows no stack" }) end
    local index = params.frame ~= vim.NIL and params.frame or nil
    local frame = index and frames[index] or own_frame(frames)
    if not frame then return job.finish({ error = "The stack has " .. #frames .. " frames" }) end
    if params.expressions and params.expressions ~= vim.NIL and #params.expressions > 0 then
      return values.evaluate(request, frame.id, params.expressions, function(found) answer(frame, found) end)
    end
    values.locals(request, frame.id, function(found) answer(frame, found) end)
  end
  if stop.frames and stop.frames[1] and stop.frames[1].id then return in_frame(stop.frames) end
  values.frames(request, stop.thread, function(frames) in_frame(frames) end)
end

local STEPS = { over = "next", into = "stepIn", out = "stepOut" }

---@param job castro.DebugJob
---@param params table
local function step(job, params)
  local session, stop = stopped_app(params.owner)
  if not session or not stop then return job.finish({ error = "No app is stopped, so there is nothing to step" }) end
  local command = params.action == "continue" and "continue" or STEPS[params.how or "over"]
  if not command then return job.finish({ error = "step goes over, into or out" }) end
  local state = state_of(session)
  local thread = stop.thread
  if command ~= "continue" then
    state.expect[thread] = params.owner
    stepping[params.owner] = function(event)
      if not job.done() then job.finish({ result = { stopped = event } }) end
    end
    vim.defer_fn(function()
      if job.done() then return end
      stepping[params.owner] = nil
      job.finish({ result = { running = not session.closed, ended = session.closed, app = app_name(session) } })
    end, STEP_MS)
  end
  clear_stop(session)
  if session.stopped_thread_id == thread then
    session:_step(command)
  else
    private(session)(command, { threadId = thread }, function() end)
  end
  if command == "continue" then job.finish({ result = { continued = app_name(session) } }) end
end

local ACTIONS = {
  attach = attach,
  detach = detach,
  probe = function(job, params) add_mark(job, params, "probe") end,
  ["break"] = function(job, params) add_mark(job, params, "pause") end,
  remove = remove,
  exceptions = exceptions,
  list = list,
  inspect = inspect,
  step = step,
  continue = step,
}

--- One of the agent's debug tool's requests (src/agent/debug.ts).
---@param job castro.DebugJob
---@param params table
function M.request(job, params)
  local action = ACTIONS[params.action]
  if not action then return job.finish({ error = "The debugger has no action " .. tostring(params.action) }) end
  require("castro.agents").set_session(job.channel, params.owner)
  action(job, params)
end

--- Stops debugging, as the editor's key asks: the debugger leaves the runs and processes it is attached to, which run
--- on, and ends the apps it started itself, as for your own launch configurations.
function M.stop()
  for _, attachment in pairs(attachments) do
    end_attachment(attachment, "you stopped debugging in the editor")
  end
  for _, session in pairs(dap.sessions()) do
    if not session.closed then session:disconnect({ terminateDebuggee = session.config.request == "launch" }) end
  end
end

--- Whether a debug session runs, which keeps the editor server from its idle stop.
function M.running() return dap ~= nil and next(dap.sessions()) ~= nil end

--- The current frame of an app stopped for you or the agent, for what you send the agent from the editor.
---@return { path: string?, line: integer?, name: string?, app: string }?
function M.current_frame()
  if not dap then return nil end
  local session = dap.session()
  if session and session.stopped_thread_id and session.current_frame then
    local frame = session.current_frame
    return { path = frame.source and frame.source.path, line = frame.line, name = frame.name, app = app_name(session) }
  end
  local found
  each_session(function(each)
    local state = states[each]
    if not found and state and state.stopped then
      local frame = own_frame(state.stopped.frames)
      found = { path = frame.path, line = frame.line, name = frame.name, app = app_name(each) }
    end
  end)
  return found
end

---@param mark castro.Mark
local function gone(mark)
  resend(mark.buffer)
  deliver(mark.owner, { kind = "gone", mark = mark.id, place = marks.place(mark), why = mark.gone, at = now_ms() })
end

function M.setup()
  dap = require("dap")
  breakpoints = require("dap.breakpoints")
  Session = require("dap.session")
  STOPPED_NAMESPACE = vim.api.nvim_create_namespace("castro.debug.stopped")
  vim.api.nvim_set_hl(0, "CastroStopped", { default = true, link = "DiagnosticWarn" })
  vim.api.nvim_set_hl(0, "CastroBreakpoint", { default = true, link = "DiagnosticError" })
  vim.api.nvim_set_hl(0, "CastroLogPoint", { default = true, link = "DiagnosticHint" })
  vim.fn.sign_define("DapBreakpoint", { text = "●", texthl = "CastroBreakpoint" })
  vim.fn.sign_define("DapBreakpointCondition", { text = "◆", texthl = "CastroBreakpoint" })
  vim.fn.sign_define("DapLogPoint", { text = "◆", texthl = "CastroLogPoint" })
  vim.fn.sign_define("DapBreakpointRejected", { text = "○", texthl = "CastroBreakpoint" })
  vim.fn.sign_define("DapStopped", { text = "▶", texthl = "CastroStopped", linehl = "debugPC" })
  define_adapters()
  wrap_session()
  listen()
  marks.setup(gone)
  require("dap-view").setup({ auto_toggle = false })
end

return M
