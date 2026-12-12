-- The processes of a run the debugger attaches to (docs/phase-4-plan.md's step 2): its .NET apps, found by the
-- diagnostics socket every .NET runtime opens in its temporary folder, and its Node processes, whose inspector opens
-- on SIGUSR1. A run's own processes are those below the one its wrapper started; the .NET SDK's commands, such as
-- `dotnet run`, its build servers and the package managers that run Node scripts are left out, since the app is what
-- they start.
local M = {}

---@class castro.DebugTarget
---@field pid integer
---@field kind "dotnet"|"node"
---@field command string its command line
---@field tmpdir string? for .NET, the app's temporary folder, where its runtime's debugging pipes are

---@class castro.Process
---@field pid integer
---@field ppid integer
---@field args string

--- The scripts of the package managers that run Node scripts, as their command lines name them.
local PACKAGE_MANAGERS = { "npm-cli.js", "npx-cli.js", "/pnpm", "pnpm.cjs", "/yarn", "yarn.js", "corepack" }

--- Every process, by its parent, read with ps.
---@param callback fun(processes: castro.Process[]?, err: string?)
function M.processes(callback)
  vim.system({ "/bin/ps", "-A", "-o", "pid=,ppid=,args=" }, { text = true }, function(out)
    if out.code ~= 0 then return callback(nil, "ps failed: " .. vim.trim(out.stderr or "")) end
    local list = {}
    for line in out.stdout:gmatch("[^\n]+") do
      local pid, ppid, args = line:match("^%s*(%d+)%s+(%d+)%s+(.*)$")
      if pid then table.insert(list, { pid = tonumber(pid), ppid = tonumber(ppid), args = args }) end
    end
    callback(list)
  end)
end

--- The processes below a process, without it.
---@param processes castro.Process[]
---@param root integer
---@return castro.Process[]
function M.descendants(processes, root)
  local children = {}
  for _, process in ipairs(processes) do
    children[process.ppid] = children[process.ppid] or {}
    table.insert(children[process.ppid], process)
  end
  local found, queue = {}, { root }
  while #queue > 0 do
    for _, child in ipairs(children[table.remove(queue, 1)] or {}) do
      table.insert(found, child)
      table.insert(queue, child.pid)
    end
  end
  return found
end

---@param args string
local function program(args) return vim.fs.basename(args:match("^(%S+)") or "") end

--- A process's name, as the answers give it: the program, or for `dotnet` running an app, the app's dll, without
--- their folders, as testhost for VSTest's test host.
---@param args string
function M.name(args)
  if program(args) == "dotnet" then
    for word in args:gmatch("%S+") do
      if word:match("%.dll$") then return (vim.fs.basename(word):gsub("%.dll$", "")) end
    end
  end
  return program(args)
end

--- Whether a command line is a Node process the debugger attaches to: Node running something other than a package
--- manager.
---@param args string
function M.is_node(args)
  if program(args) ~= "node" then return false end
  for _, manager in ipairs(PACKAGE_MANAGERS) do
    if args:find(manager, 1, true) then return false end
  end
  return true
end

--- Whether a .NET process is the SDK's rather than an app's: an SDK command such as `dotnet run` or `dotnet watch`, or
--- a program of the SDK's own, such as MSBuild's nodes and the compiler server.
---@param args string
function M.is_sdk(args)
  if program(args) ~= "dotnet" then return false end
  local words = vim.split(args, "%s+", { trimempty = true })
  local dll
  for index = 2, #words do
    if words[index]:match("%.dll$") then
      dll = words[index]
      break
    end
  end
  if dll then return dll:find("/sdk/", 1, true) ~= nil end
  -- `dotnet exec` and `dotnet <app.dll>` name their dll; anything else is an SDK command.
  return true
end

--- The .NET processes among some, with the temporary folder each runtime opened its diagnostics socket in, read with
--- lsof.
---@param pids integer[]
---@param callback fun(found: table<integer, string>)
local function dotnet_processes(pids, callback)
  if #pids == 0 then return callback({}) end
  local list = table.concat(vim.tbl_map(tostring, pids), ",")
  vim.system({ "/usr/sbin/lsof", "-a", "-U", "-p", list, "-F", "pn" }, { text = true }, function(out)
    local found, pid = {}, nil
    for line in (out.stdout or ""):gmatch("[^\n]+") do
      local kind, value = line:sub(1, 1), line:sub(2)
      if kind == "p" then
        pid = tonumber(value)
      elseif kind == "n" and pid then
        local folder, owner = value:match("^(.*)/dotnet%-diagnostic%-(%d+)%-%d+%-socket$")
        if folder and tonumber(owner) == pid then found[pid] = folder .. "/" end
      end
    end
    callback(found)
  end)
end

--- The processes below a process that the debugger attaches to, and with itself, the process too; with dotnet_only,
--- its .NET apps alone, as for a command whose Node processes js-debug follows itself.
---@param root integer
---@param itself boolean
---@param callback fun(targets: castro.DebugTarget[]?, err: string?)
---@param dotnet_only boolean?
function M.find(root, itself, callback, dotnet_only)
  M.processes(function(processes, err)
    if not processes then return callback(nil, err) end
    local below = M.descendants(processes, root)
    if itself then
      for _, process in ipairs(processes) do
        if process.pid == root then table.insert(below, 1, process) end
      end
    end
    local targets, candidates, commands = {}, {}, {}
    for _, process in ipairs(below) do
      commands[process.pid] = process.args
      if M.is_node(process.args) then
        if not dotnet_only then table.insert(targets, { pid = process.pid, kind = "node", command = process.args }) end
      elseif program(process.args) ~= "node" and not M.is_sdk(process.args) then
        table.insert(candidates, process.pid)
      end
    end
    dotnet_processes(candidates, function(found)
      for _, pid in ipairs(candidates) do
        if found[pid] then
          table.insert(targets, { pid = pid, kind = "dotnet", command = commands[pid], tmpdir = found[pid] })
        end
      end
      table.sort(targets, function(a, b) return a.pid < b.pid end)
      callback(targets)
    end)
  end)
end

--- The ports a process listens on, read with lsof.
---@param pid integer
---@param callback fun(ports: integer[])
local function listening(pid, callback)
  vim.system(
    { "/usr/sbin/lsof", "-a", "-p", tostring(pid), "-iTCP", "-sTCP:LISTEN", "-nP", "-F", "n" },
    { text = true },
    function(out)
      local ports = {}
      for port in (out.stdout or ""):gmatch("\nn[^\n]*:(%d+)") do
        table.insert(ports, tonumber(port))
      end
      callback(ports)
    end
  )
end

--- Whether a port is Node's inspector, which answers /json/version as node.js.
---@param port integer
---@param callback fun(yes: boolean)
local function is_inspector(port, callback)
  vim.system(
    { "/usr/bin/curl", "-s", "--max-time", "1", "http://127.0.0.1:" .. port .. "/json/version" },
    { text = true },
    function(out) callback(out.code == 0 and (out.stdout or ""):find("node.js", 1, true) ~= nil) end
  )
end

--- The port of a Node process's inspector, if it is open.
---@param pid integer
---@param callback fun(port: integer?)
local function inspector_port(pid, callback)
  listening(pid, function(ports)
    local index = 0
    local function next_port()
      index = index + 1
      local port = ports[index]
      if not port then return callback(nil) end
      is_inspector(port, function(yes)
        if yes then return callback(port) end
        next_port()
      end)
    end
    next_port()
  end)
end

--- How long a Node process has to open its inspector after SIGUSR1.
local INSPECTOR_MS = 5000

--- Opens a Node process's inspector, as js-debug's attach to a process does, with SIGUSR1, unless it is open, and calls
--- back with its port. A run's Node opens it on a free port (src/runs/wrapper.ts), others on 9229.
---@param pid integer
---@param callback fun(port: integer?, err: string?)
function M.open_inspector(pid, callback)
  inspector_port(pid, function(open)
    if open then return callback(open) end
    if not vim.uv.kill(pid, "sigusr1") then return callback(nil, "process " .. pid .. " is gone") end
    local deadline = vim.uv.now() + INSPECTOR_MS
    local function check()
      inspector_port(pid, function(port)
        if port then return callback(port) end
        if vim.uv.now() > deadline then
          return callback(nil, "Node process " .. pid .. " did not open its inspector; is its port taken?")
        end
        vim.defer_fn(check, 200)
      end)
    end
    vim.defer_fn(check, 100)
  end)
end

return M
