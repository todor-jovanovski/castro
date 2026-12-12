-- The agent's editor tools in the editor server (the spec's "Agent and editor"): definitions, usages and diagnostics,
-- answered by the language servers you share with the agent. A request returns at once and answers its agent by
-- notification, "castro_request" with its id, so it never blocks the editor server or any editor attached to it:
-- progress while a tool is installed or a language server loads, then a result or an error. The agent abandons a
-- request it no longer waits for, which cancels it in the language server.
local csharp = require("castro.csharp")
local disk = require("castro.disk")
local files = require("castro.files")

local M = {}

---@class castro.Job
---@field channel integer
---@field id integer
---@field done boolean
---@field stops fun()[] what stops its timers and its language server requests
---@field progress string? the progress last reported
---@field asked boolean? whether it asked its agent for the C# solution

---@type table<string, castro.Job>
local jobs = {}
---@type table<integer, table<string, string>> each language server's work in progress, by client and token
local working = {}
---@type table<string, integer> when each language server attached to each buffer, by client and buffer
local attached = {}
---@type table<integer, { tick: integer, at: integer }> each buffer's text when its diagnostics last changed
local diagnosed = {}
---@type table<string, integer> when each language server last reported a buffer's diagnostics, by client and buffer
local reported = {}
---@type string? the job whose agent is asked for the C# solution
local asking_solution

--- How often a job checks whether the language server is ready.
local POLL_MS = 200
--- How long a language server has after attaching to a buffer to report its diagnostics, the sign it has loaded what
--- the file needs, before a request trusts its answers anyway, for a server that reports none.
local LOADING_MS = 15000
--- How long diagnostics must stay unchanged to count as settled, after the first set for the file's text.
local QUIET_MS = 500
--- How long a ready language server has to report a file's diagnostics, after which the answer says it reported none.
local DIAGNOSTICS_MS = 10000

local function now_ms() return vim.uv.hrtime() / 1e6 end

local function key(channel, id) return channel .. ":" .. id end

---@param job castro.Job
local function send(job, message)
  if job.done then return end
  if not pcall(vim.rpcnotify, job.channel, "castro_request", job.id, message) then job.done = true end
end

---@param job castro.Job
local function finish(job, message)
  send(job, message)
  job.done = true
  jobs[key(job.channel, job.id)] = nil
  for _, stop in ipairs(job.stops) do
    pcall(stop)
  end
  if asking_solution == key(job.channel, job.id) then asking_solution = nil end
end

---@param job castro.Job
---@param text string
local function progress(job, text)
  if job.progress == text then return end
  job.progress = text
  send(job, { progress = text })
end

--- Runs check every POLL_MS until it returns true, or the job is done, or its agent has gone, which ends the job.
---@param job castro.Job
---@param check fun(): boolean?
local function poll(job, check)
  local timer = assert(vim.uv.new_timer())
  local function stop()
    if not timer:is_closing() then
      timer:stop()
      timer:close()
    end
  end
  table.insert(job.stops, stop)
  timer:start(
    0,
    POLL_MS,
    vim.schedule_wrap(function()
      if timer:is_closing() then return end
      if job.done then return stop() end
      -- An agent that quit while it waited, as one asked for the C# solution may, so another can be asked.
      if next(vim.api.nvim_get_chan_info(job.channel)) == nil then return finish(job, {}) end
      local ok, finished = pcall(check)
      if not ok then
        stop()
        return finish(job, { error = "The editor server failed: " .. tostring(finished) })
      end
      if finished then stop() end
    end)
  )
end

--- A file's buffer, loaded without a swap file if it was not, with its file type, which starts its language servers.
--- A buffer without changes whose file changed on disk is read again, so answers are about what is on disk.
---@param path string
---@return integer? buffer, string? err
local function load(path)
  local existing = files.buffer(path)
  if not vim.uv.fs_stat(path) and not existing then
    return nil, vim.fn.fnamemodify(path, ":.") .. " does not exist"
  end
  local buffer = existing or vim.fn.bufadd(path)
  if not vim.api.nvim_buf_is_loaded(buffer) then
    -- Another Neovim with the file open leaves a swap file, which none of the agent's buffers needs.
    vim.bo[buffer].swapfile = false
    vim.fn.bufload(buffer)
  elseif not vim.bo[buffer].modified and disk.changed(buffer) then
    files.reload(buffer)
  end
  if vim.bo[buffer].filetype == "" then
    vim.api.nvim_buf_call(buffer, function() vim.cmd("filetype detect") end)
  end
  return buffer
end

--- What a language server is still doing that makes its answers partial, if anything.
---@param client vim.lsp.Client
---@param buffer integer
---@return string?
local function loading(client, buffer)
  if client.name == "roslyn" and not csharp.loaded(client.id) then return "Roslyn is loading the solution" end
  for _, title in pairs(working[client.id] or {}) do
    return client.name .. ": " .. title
  end
  -- Until it has loaded the project, a server such as vtsls answers from the file alone, as with the import that
  -- brings a name in for its definition; its diagnostics for the file come once it has.
  local since = attached[client.id .. ":" .. buffer]
  if not since then return "starting " .. client.name end
  local seen = reported[client.id .. ":" .. buffer]
  if (not seen or seen < since) and now_ms() - since < LOADING_MS then
    return client.name .. " is loading what " .. vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ":t") .. " needs"
  end
  return nil
end

--- The language servers configured for a file type that have not attached yet, and those that could not start.
---@param filetype string
---@return string[] pending, string[] failed
local function expected(filetype)
  local languages = require("castro.languages")
  local pending, failed = {}, {}
  for name in pairs(languages.servers) do
    if vim.list_contains(vim.lsp.config[name].filetypes or {}, filetype) then
      table.insert(languages.state(name) == "failed" and failed or pending, name)
    end
  end
  for name, state in pairs(require("castro.added_servers").states(filetype)) do
    table.insert(state == "failed" and failed or pending, name)
  end
  return pending, failed
end

--- Asks the job's agent which C# solution to load, when nobody looks at a C# file in the editor to be asked there.
---@param job castro.Job
local function ask_for_solution(job)
  if job.asked or asking_solution then return end
  job.asked = true
  local asking = key(job.channel, job.id)
  asking_solution = asking
  local root = vim.fn.getcwd()
  csharp.solutions(function(solutions)
    if job.done then return end
    -- Chosen in the editor meanwhile.
    if csharp.current() ~= nil then
      if asking_solution == asking then asking_solution = nil end
      return
    end
    send(job, {
      solution = {
        prompt = "Which C# solution should " .. vim.fs.basename(root) .. " load?",
        solutions = vim.tbl_map(
          function(solution)
            return {
              path = solution.path,
              label = (vim.fs.relpath(root, solution.path) or solution.path)
                .. (solution.projects == 1 and " (1 project)" or " (" .. solution.projects .. " projects)"),
            }
          end,
          solutions
        ),
      },
    })
  end)
end

--- Whether a buffer's language server can answer a method now: "ready" with the client, "waiting" with what it waits
--- for, or "failed" with why it never will.
---@param job castro.Job
---@param buffer integer
---@param method string? nil for any language server, as diagnostics need
---@return "ready"|"waiting"|"failed", vim.lsp.Client|string
local function readiness(job, buffer, method)
  local filetype = vim.bo[buffer].filetype
  if filetype == "cs" and csharp.current() == nil then
    if csharp.finding() then return "waiting", "looking for the C# solutions" end
    if csharp.someone_looking() then return "waiting", "waiting for you to choose the C# solution in the editor" end
    ask_for_solution(job)
    return "waiting", "waiting for the C# solution to be chosen"
  end
  -- Not one stopping, as Roslyn does while another solution loads.
  local clients = vim.tbl_filter(
    function(client) return not client:is_stopped() end,
    vim.lsp.get_clients({ bufnr = buffer })
  )
  local able = vim.tbl_filter(function(client) return not method or client:supports_method(method, buffer) end, clients)
  if #able > 0 then
    for _, client in ipairs(able) do
      local busy = loading(client, buffer)
      if busy then return "waiting", busy end
    end
    return "ready", able[1]
  end
  local pending, failed = expected(filetype)
  if #pending > 0 then
    local installing = require("castro.tools").installing()
    if #installing > 0 then return "waiting", "installing " .. table.concat(installing, ", ") end
    return "waiting", "starting " .. table.concat(pending, ", ")
  end
  local file = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ":.")
  if #clients > 0 then
    local names = table.concat(vim.tbl_map(function(client) return client.name end, clients), ", ")
    return "failed", string.format("%s, the language server for %s, does not answer %s", names, file, method)
  end
  if #failed > 0 then
    local languages = require("castro.languages")
    local problems = vim.iter(failed):map(languages.problem):totable()
    local why = #problems > 0 and ": " .. table.concat(problems, "; ") or ""
    return "failed",
      string.format("%s, the language server for %s, could not start%s", table.concat(failed, ", "), file, why)
  end
  if filetype == "" then return "failed", "Castro does not know what language " .. file .. " is in" end
  return "failed",
    string.format(
      "There is no language server for %s files such as %s; opening one in the editor offers to install one",
      filetype,
      file
    )
end

--- Calls back with a language server ready to answer for a buffer, reporting progress meanwhile.
---@param job castro.Job
---@param buffer integer
---@param method string?
---@param callback fun(client: vim.lsp.Client)
local function when_ready(job, buffer, method, callback)
  poll(job, function()
    local state, detail = readiness(job, buffer, method)
    if state == "waiting" then
      progress(job, detail --[[@as string]])
      return false
    end
    if state == "failed" then
      finish(job, { error = detail })
      return true
    end
    local client = detail --[[@as vim.lsp.Client]]
    if vim.bo[buffer].filetype ~= "cs" then
      callback(client)
      return true
    end
    -- Roslyn answers nothing about a file outside the loaded solution, which says which solutions hold it.
    csharp.outside(buffer, function(outside)
      if job.done then return end
      if outside then return finish(job, { error = outside }) end
      local ok, err = pcall(callback, client)
      if not ok then finish(job, { error = "The editor server failed: " .. tostring(err) }) end
    end)
    return true
  end)
end

--- The byte at which a symbol's occurrence on a line starts: as a whole word where it is one, else anywhere.
---@param text string
---@param symbol string
---@param occurrence integer 1-based
---@return integer? 0-based
local function find_symbol(text, symbol, occurrence)
  local function find(whole)
    local count, from = 0, 1
    while true do
      local start, finish = text:find(symbol, from, true)
      if not start then return nil end
      local before, after = text:sub(start - 1, start - 1), text:sub(finish + 1, finish + 1)
      if not whole or (not before:match("[%w_]") and not after:match("[%w_]")) then
        count = count + 1
        if count == occurrence then return start - 1 end
      end
      from = start + 1
    end
  end
  return find(true) or find(false)
end

--- Locations as the agent's tools answer them: in files, with their line's text, and the others by their address.
---@param result lsp.Location|lsp.Location[]|lsp.LocationLink[]|nil
---@param client vim.lsp.Client
local function locations(result, client)
  if result == nil or result == vim.NIL then return { files = {}, others = {} } end
  if result.uri or result.targetUri then result = { result } end
  local in_files, others = {}, {}
  for _, location in ipairs(result) do
    local uri = location.targetUri or location.uri
    local range = location.targetSelectionRange or location.range
    if uri and range and uri:match("^file:") then
      table.insert(in_files, { uri = uri, range = range })
    elseif uri then
      table.insert(others, uri)
    end
  end
  local files = {}
  for _, item in ipairs(vim.lsp.util.locations_to_items(in_files, client.offset_encoding)) do
    local text = item.text or ""
    table.insert(files, {
      path = item.filename,
      line = item.lnum,
      column = vim.fn.strchars(text:sub(1, item.col - 1)) + 1,
      text = text,
    })
  end
  return { files = files, others = others }
end

local METHODS = { definition = "textDocument/definition", usages = "textDocument/references" }

--- The symbol's position on its line, in the client's encoding, or why there is none.
---@param buffer integer
---@param params { path: string, line: integer, symbol: string, occurrence: integer? }
---@param encoding string?
---@return lsp.Position|nil, string?
local function position(buffer, params, encoding)
  local file = vim.fn.fnamemodify(params.path, ":.")
  local count = vim.api.nvim_buf_line_count(buffer)
  if params.line < 1 or params.line > count then
    return nil, string.format("%s has %d lines, so it has no line %d", file, count, params.line)
  end
  local text = vim.api.nvim_buf_get_lines(buffer, params.line - 1, params.line, false)[1] or ""
  local occurrence = params.occurrence ~= vim.NIL and params.occurrence or 1
  local byte = find_symbol(text, params.symbol, occurrence)
  if not byte then
    local which = occurrence > 1 and string.format("occurrence %d of ", occurrence) or ""
    local missing = string.format("%s%q is not on line %d of %s", which, params.symbol, params.line, file)
    return nil, missing .. ", which reads: " .. vim.trim(text)
  end
  return { line = params.line - 1, character = vim.str_utfindex(text, encoding or "utf-16", byte, false) }
end

--- Where the symbol at a position is defined, or where it is used.
---@param job castro.Job
---@param kind "definition"|"usages"
---@param params { path: string, line: integer, symbol: string, occurrence: integer? }
local function symbol_request(job, kind, params)
  local buffer, missing = load(params.path)
  if not buffer then return finish(job, { error = missing }) end
  -- At once, rather than after waiting for the language server.
  local _, wrong = position(buffer, params)
  if wrong then return finish(job, { error = wrong }) end
  local method = METHODS[kind]
  when_ready(job, buffer, method, function(client)
    -- The buffer may have changed while the language server loaded.
    local at, moved = position(buffer, params, client.offset_encoding)
    if not at then return finish(job, { error = moved }) end
    progress(job, "asking " .. client.name)
    local request = { textDocument = { uri = vim.uri.from_buf(buffer) }, position = at }
    if kind == "usages" then request.context = { includeDeclaration = false } end
    local answered = false
    local ok, request_id = client:request(method, request, function(err, result)
      answered = true
      if job.done then return end
      if err then return finish(job, { error = client.name .. " answered: " .. (err.message or vim.inspect(err)) }) end
      finish(job, { result = locations(result, client) })
    end, buffer)
    if not ok then return finish(job, { error = client.name .. " stopped before it could answer" }) end
    table.insert(job.stops, function()
      if not answered then client:cancel_request(request_id) end
    end)
  end)
end

local SEVERITIES = { [vim.diagnostic.severity.ERROR] = "error", [vim.diagnostic.severity.WARN] = "warning" }

--- A buffer's errors and warnings.
---@param buffer integer
local function problems(buffer)
  local found = {}
  for _, diagnostic in ipairs(vim.diagnostic.get(buffer, { severity = { min = vim.diagnostic.severity.WARN } })) do
    local text = vim.api.nvim_buf_get_lines(buffer, diagnostic.lnum, diagnostic.lnum + 1, false)[1] or ""
    table.insert(found, {
      line = diagnostic.lnum + 1,
      column = vim.fn.strchars(text:sub(1, diagnostic.col)) + 1,
      severity = SEVERITIES[diagnostic.severity],
      code = diagnostic.code ~= nil and tostring(diagnostic.code) or nil,
      source = diagnostic.source,
      message = diagnostic.message,
      text = text,
    })
  end
  table.sort(found, function(a, b) return a.line < b.line or (a.line == b.line and a.column < b.column) end)
  return found
end

--- The errors and warnings of files, as of their content on disk, once their language servers have settled on them.
---@param job castro.Job
---@param params { paths: string[] }
local function diagnostics_request(job, params)
  local files = {}
  local remaining = #params.paths
  local function settled(index, answer)
    files[index] = answer
    remaining = remaining - 1
    if remaining == 0 then finish(job, { result = { files = files } }) end
  end
  for index, path in ipairs(params.paths) do
    local buffer = load(path)
    if not buffer then
      settled(index, { path = path, diagnostics = {}, missing = true })
      goto continue
    end
    when_ready(job, buffer, nil, function()
      local ready_at = now_ms()
      poll(job, function()
        local seen = diagnosed[buffer]
        local tick = vim.api.nvim_buf_get_changedtick(buffer)
        if seen and seen.tick == tick and now_ms() - seen.at >= QUIET_MS then
          settled(index, { path = path, diagnostics = problems(buffer) })
          return true
        end
        if (not seen or seen.tick ~= tick) and now_ms() - ready_at >= DIAGNOSTICS_MS then
          local note = "its language server reported nothing about it"
          settled(index, { path = path, diagnostics = problems(buffer), note = note })
          return true
        end
        return false
      end)
    end)
    ::continue::
  end
  if remaining == 0 then finish(job, { result = { files = files } }) end
end

--- What the debugger needs of a request (nvim/lua/castro/debug.lua): to report progress, to answer, and to stop its
--- work when the agent abandons it.
---@class castro.DebugJob
---@field channel integer
---@field progress fun(text: string)
---@field finish fun(message: { result: any }|{ error: string })
---@field done fun(): boolean
---@field on_stop fun(stop: fun())

---@param job castro.Job
---@return castro.DebugJob
local function debug_job(job)
  return {
    channel = job.channel,
    progress = function(text) progress(job, text) end,
    finish = function(message) finish(job, message) end,
    done = function() return job.done end,
    on_stop = function(stop) table.insert(job.stops, stop) end,
  }
end

--- Starts one of the agent's requests, which answers on the agent's channel, and returns at once.
---@param channel integer
---@param id integer
---@param kind "definition"|"usages"|"diagnostics"|"debug"
---@param params table
function M.start(channel, id, kind, params)
  require("castro.idle").touch()
  ---@type castro.Job
  local job = { channel = channel, id = id, done = false, stops = {} }
  jobs[key(channel, id)] = job
  -- After this request has its answer, so the agent never waits on the work.
  vim.schedule(function()
    local ok, err = pcall(function()
      if kind == "diagnostics" then
        diagnostics_request(job, params)
      elseif kind == "debug" then
        require("castro.debug").request(debug_job(job), params)
      else
        symbol_request(job, kind, params)
      end
    end)
    if not ok then finish(job, { error = "The editor server failed: " .. tostring(err) }) end
  end)
end

--- Abandons a request its agent no longer waits for, cancelling it in its language server.
---@param channel integer
---@param id integer
function M.cancel(channel, id)
  local job = jobs[key(channel, id)]
  if job then finish(job, { error = "cancelled" }) end
end

--- How many requests are under way, for tests and for finding out what an editor server is doing.
function M.pending() return vim.tbl_count(jobs) end

--- The agent's answer to which C# solution to load, or nil if it was dismissed, which fails the request that asked.
---@param channel integer
---@param id integer
---@param solution string?
function M.solution_chosen(channel, id, solution)
  if asking_solution == key(channel, id) then asking_solution = nil end
  if solution and solution ~= vim.NIL then return csharp.chosen_in_agent(solution) end
  local job = jobs[key(channel, id)]
  if job and csharp.current() == nil then
    finish(job, { error = "No C# solution was chosen, so Roslyn cannot answer; the agent asks again next time" })
  end
end

--- Notes which language server reports diagnostics for which buffer, pushed or pulled, around Neovim's own handlers.
local function note_reports()
  local wrap = function(method, uri_of)
    local handle = vim.lsp.handlers[method]
    vim.lsp.handlers[method] = function(err, result, ctx, ...)
      local uri = uri_of(result, ctx)
      -- Without making a buffer for a file it reports on that has none.
      local buffer = not err and uri and uri:match("^file:") and vim.fn.bufnr(vim.uri.to_fname(uri)) or -1
      if buffer ~= -1 then reported[ctx.client_id .. ":" .. buffer] = now_ms() end
      return handle(err, result, ctx, ...)
    end
  end
  wrap("textDocument/publishDiagnostics", function(result) return result and result.uri end)
  wrap("textDocument/diagnostic", function(_, ctx)
    return ctx.params and ctx.params.textDocument and ctx.params.textDocument.uri
  end)
end

function M.setup()
  note_reports()
  local group = vim.api.nvim_create_augroup("castro.request", {})
  vim.api.nvim_create_autocmd("LspProgress", {
    group = group,
    callback = function(event)
      local client, params = event.data.client_id, event.data.params
      local value = params and params.value
      if type(value) ~= "table" or params.token == nil then return end
      working[client] = working[client] or {}
      if value.kind == "end" then
        working[client][tostring(params.token)] = nil
      elseif value.kind == "begin" then
        working[client][tostring(params.token)] = value.title or "working"
      end
    end,
  })
  vim.api.nvim_create_autocmd("LspAttach", {
    group = group,
    callback = function(event) attached[event.data.client_id .. ":" .. event.buf] = now_ms() end,
  })
  vim.api.nvim_create_autocmd("LspDetach", {
    group = group,
    callback = function(event)
      attached[event.data.client_id .. ":" .. event.buf] = nil
      reported[event.data.client_id .. ":" .. event.buf] = nil
      if #vim.lsp.get_clients({ id = event.data.client_id }) == 0 then working[event.data.client_id] = nil end
    end,
  })
  vim.api.nvim_create_autocmd("DiagnosticChanged", {
    group = group,
    callback = function(event)
      if vim.api.nvim_buf_is_valid(event.buf) then
        diagnosed[event.buf] = { tick = vim.api.nvim_buf_get_changedtick(event.buf), at = now_ms() }
      end
    end,
  })
  vim.api.nvim_create_autocmd("BufWipeout", {
    group = group,
    callback = function(event) diagnosed[event.buf] = nil end,
  })
end

return M
