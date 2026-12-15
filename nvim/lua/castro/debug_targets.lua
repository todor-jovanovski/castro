-- The processes of a run the debugger attaches to (docs/phase-4-plan.md's steps 2 and 6): its .NET apps, found by the
-- diagnostics socket every .NET runtime opens in its temporary folder, its Node processes, whose inspector opens on
-- SIGUSR1, its Python processes, whose debugpy Castro's hook starts on SIGINFO (debugger/python/sitecustomize.py), and
-- the programs the project builds, Go's by their build information and the rest, as Rust's, C's and C++'s, by their
-- place in the project's folder. A run's own processes are those below the one its wrapper started; the .NET SDK's
-- commands, such as `dotnet run`, its build servers, the package managers that run Node scripts, the tools that manage
-- Python's packages and the programs installed with a package are left out, since the app is what they start.
local M = {}

---@class castro.DebugTarget
---@field pid integer
---@field kind "dotnet"|"node"|"python"|"go"|"native"
---@field command string its command line
---@field program string? for a Go or native program, its executable
---@field tmpdir string? for .NET, the app's temporary folder, where its runtime's debugging pipes are
---@field waiting table? for a process of a command under the debugger, what it wrote as it waits for the debugger

---@class castro.Process
---@field pid integer
---@field ppid integer
---@field args string

--- The scripts of the package managers that run Node scripts, as their command lines name them.
local PACKAGE_MANAGERS = { "npm-cli.js", "npx-cli.js", "/pnpm", "pnpm.cjs", "/yarn", "yarn.js", "corepack" }
--- The tools that manage Python's packages and environments, by their script's or module's name, as the hook knows them.
local PYTHON_TOOLS = {
  pip = true,
  pipx = true,
  poetry = true,
  pdm = true,
  hatch = true,
  tox = true,
  nox = true,
  pipenv = true,
  virtualenv = true,
  venv = true,
  ensurepip = true,
  conda = true,
  mamba = true,
  ["pre-commit"] = true,
  pre_commit = true,
  build = true,
  twine = true,
  debugpy = true,
}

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

--- Whether a Python process given its code with -c is a worker that runs the app's code: multiprocessing's spawned
--- process, as uvicorn's --reload and --workers run the server in, or execnet's, as pytest-xdist runs tests in.
---@param args string
local function python_worker(args)
  return args:find("--multiprocessing-fork", 1, true) ~= nil
    or args:find("exec(eval(sys.stdin.readline()))", 1, true) ~= nil
end

--- Whether a command line is a Python process the debugger attaches to: Python running something other than a tool
--- that manages Python's packages or environments, or code given on its command line, as tools run to ask an
--- interpreter about itself, but for the workers multiprocessing and pytest-xdist start that way.
---@param args string
function M.is_python(args)
  if not program(args):match("^[Pp]ython[%d.]*$") then return false end
  local words = vim.split(args, "%s+", { trimempty = true })
  local index = 2
  while words[index] do
    local word = words[index]
    if word == "-c" then return python_worker(args) end
    if word == "-m" then return not PYTHON_TOOLS[(words[index + 1] or ""):match("^[^.]*")] end
    if word == "-W" or word == "-X" then
      index = index + 2
    elseif word:sub(1, 1) == "-" then
      index = index + 1
    else
      -- debugpy's adapter, which runs below the app for a moment as it starts.
      if word:find("/debugpy/", 1, true) then return false end
      local name = vim.fs.basename(word)
      return not PYTHON_TOOLS[name] and not PYTHON_TOOLS[name:gsub("[%d.]+$", "")]
    end
  end
  -- Python's own prompt.
  return true
end

--- The folder where processes meet the debugger, as Castro's Python hook and the program helpers do, which only you can
--- open: CASTRO_DEBUG_DIR, as tests set it, or a folder of the short socket folder Castro keeps under /tmp
--- (src/socket-paths.ts). Created as it is asked for, and nil with why where it is not yours alone.
---@return string? folder, string? err
function M.meeting()
  local folder = vim.env.CASTRO_DEBUG_DIR
  if not folder or folder == "" then folder = string.format("/tmp/castro-%d/debug", vim.uv.getuid()) end
  for _, each in ipairs({ vim.fs.dirname(folder), folder }) do
    vim.uv.fs_mkdir(each, tonumber("700", 8))
  end
  local stat = vim.uv.fs_stat(folder)
  if not stat or stat.type ~= "directory" or stat.uid ~= vim.uv.getuid() or stat.mode % 64 ~= 0 then
    return nil, folder .. " is not a folder only you can open, so the debugger does not use it"
  end
  return folder
end

--- A file in the meeting folder, by the process it is about.
---@param folder string
---@param pid integer
---@param what "waiting"|"request"|"listening"
function M.meeting_file(folder, pid, what) return string.format("%s/%d.%s", folder, pid, what) end

--- What a JSON file holds, or nil where it is missing or not yet whole.
---@param path string
---@return table?
function M.read_json(path)
  local ok, lines = pcall(vim.fn.readfile, path)
  if not ok then return nil end
  local decoded, value = pcall(vim.json.decode, table.concat(lines, "\n"))
  if not decoded or type(value) ~= "table" then return nil end
  return value
end

--- Writes a JSON file whole, so its reader never finds half of it.
---@param path string
---@param value table
local function write_json(path, value)
  local temporary = path .. ".tmp"
  vim.fn.writefile({ vim.json.encode(value) }, temporary)
  assert(vim.uv.fs_rename(temporary, path))
end

--- Tells a process that waits for the debugger why it does not come, so it runs on without it at once: a Python process,
--- or a program Castro's helper would start stopped (debugger/run-suspended), which reads a line rather than JSON.
---@param pid integer
---@param why string
function M.release(pid, why)
  local folder = M.meeting()
  if not folder then return end
  local waiting = M.meeting_file(folder, pid, "waiting")
  local said = M.read_json(waiting)
  os.remove(waiting)
  -- One that said it could not wait, as on a Python debugpy does not support, runs on already.
  if not said or said.error or vim.uv.kill(pid, 0) ~= 0 then return end
  local request = M.meeting_file(folder, pid, "request")
  if said.kind == "go" or said.kind == "native" then
    vim.fn.writefile({ (why:gsub("\n", " ")) }, request .. ".tmp")
    assert(vim.uv.fs_rename(request .. ".tmp", request))
  else
    write_json(request, { error = why })
  end
end

---@type boolean? whether macOS lets debuggers attach without asking, as DevToolsSecurity says
local developer_tools

--- Why a debugger may not have attached to a Go or native program, where macOS asks first: macOS lets LLDB's
--- debugserver, which Delve and CodeLLDB attach through, attach only once you allow it, with your password, unless
--- developer tools access is on.
---@return string?
function M.developer_tools_hint()
  if developer_tools == nil then
    local ok, status = pcall(vim.fn.system, { "/usr/sbin/DevToolsSecurity", "-status" })
    developer_tools = ok and status:find("enabled", 1, true) ~= nil
  end
  if developer_tools then return nil end
  return "macOS lets a debugger attach to a Go or native program only once you enter your password when it asks, unless"
    .. " you turn on developer tools access with sudo DevToolsSecurity -enable"
end

--- Removes what a process left in the folder where it met the debugger, once it is done with it.
---@param pid integer
function M.forget(pid)
  local folder = M.meeting()
  if not folder then return end
  for _, what in ipairs({ "waiting", "request", "listening", "socket" }) do
    os.remove(M.meeting_file(folder, pid, what))
  end
end

--- How long a program has to start stopped once Castro's helper is told to start it.
local SUSPENDED_MS = 10000

--- Has Castro's helper, which waits in a program's place (debugger/run-suspended), start the program stopped at its first
--- instruction, through LLDB's darwin-debug, which hands over its process's id through a socket the editor server
--- listens on; calls back once the process is the program, or with why it is not.
---@param pid integer the helper's process, which becomes the program's
---@param program string the program, as the helper was given it
---@param callback fun(err: string?)
function M.start_suspended(pid, program, callback)
  local folder, problem = M.meeting()
  if not folder then return callback(problem) end
  local socket = M.meeting_file(folder, pid, "socket")
  os.remove(socket)
  local server = assert(vim.uv.new_pipe(false))
  local bound, bind_err = server:bind(socket)
  if not bound then
    server:close()
    return callback("could not listen for the program: " .. tostring(bind_err))
  end
  local finished = false
  local function finish(err)
    if finished then return end
    finished = true
    if not server:is_closing() then server:close() end
    os.remove(socket)
    callback(err)
  end
  local deadline = vim.uv.now() + SUSPENDED_MS
  -- darwin-debug hands over its id, then starts the program in its place.
  local function started()
    if vim.uv.kill(pid, 0) ~= 0 then return finish(program .. " ended before the debugger attached") end
    vim.system({ "/bin/ps", "-o", "comm=", "-p", tostring(pid) }, { text = true }, vim.schedule_wrap(function(out)
      -- By its name, as ps may give its path through another link, as /var is /private/var.
      if vim.fs.basename(vim.trim(out.stdout or "")) == vim.fs.basename(program) then return finish() end
      if vim.uv.now() > deadline then return finish(program .. " did not start within " .. SUSPENDED_MS / 1000 .. " s") end
      vim.defer_fn(started, 20)
    end))
  end
  server:listen(1, function(listen_err)
    if listen_err then return vim.schedule(function() finish("could not listen for the program: " .. listen_err) end) end
    local client = assert(vim.uv.new_pipe(false))
    server:accept(client)
    client:read_start(function(_, data)
      if data then return end
      client:close()
      vim.schedule(started)
    end)
  end)
  local request = M.meeting_file(folder, pid, "request")
  vim.fn.writefile({ "attach" }, request .. ".tmp")
  assert(vim.uv.fs_rename(request .. ".tmp", request))
  vim.defer_fn(function()
    if not finished and vim.uv.now() > deadline then finish(program .. " did not start within " .. SUSPENDED_MS / 1000 .. " s") end
  end, SUSPENDED_MS + 100)
end

--- How long a Python process has to answer with debugpy's port: it imports debugpy and starts its adapter.
local DEBUGPY_MS = 15000
--- SIGINFO, by its number on macOS, since libuv knows no name for it.
local SIGINFO = 29

--- Asks a Python process to start debugpy, through Castro's hook in it, and calls back with the port debugpy listens on.
--- A run's process is asked with SIGINFO, which it otherwise ignores; a command's waits for the answer.
---@param pid integer
---@param debugpy string debugpy's folder
---@param waiting boolean whether the process waits for the answer, as a command's does
---@param callback fun(port: integer?, err: string?)
function M.start_debugpy(pid, debugpy, waiting, callback)
  local folder, problem = M.meeting()
  if not folder then return callback(nil, problem) end
  local request, listening = M.meeting_file(folder, pid, "request"), M.meeting_file(folder, pid, "listening")
  os.remove(listening)
  write_json(request, { debugpy = debugpy })
  if not waiting and not vim.uv.kill(pid, SIGINFO) then
    os.remove(request)
    return callback(nil, "process " .. pid .. " is gone")
  end
  local deadline = vim.uv.now() + DEBUGPY_MS
  local function check()
    local answer = M.read_json(listening)
    if answer then
      os.remove(listening)
      os.remove(M.meeting_file(folder, pid, "waiting"))
      if type(answer.port) == "number" then return callback(answer.port) end
      return callback(nil, "debugpy did not start: " .. tostring(answer.error))
    end
    if vim.uv.kill(pid, 0) ~= 0 then
      os.remove(request)
      return callback(nil, "process " .. pid .. " ended")
    end
    if vim.uv.now() > deadline then
      os.remove(request)
      return callback(
        nil,
        string.format(
          "Python process %d did not start debugpy within %d s: Castro's hook is only in the Python processes of runs"
            .. " and of commands under the debugger, so restart its run if it started before Castro had one; Python"
            .. " leaves the hook out when it runs with -E, -I or -S, and takes the signal only while its main thread runs"
            .. " Python code",
          pid,
          DEBUGPY_MS / 1000
        )
      )
    end
    vim.defer_fn(check, 100)
  end
  check()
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

--- The executables of processes, from lsof: the first file each maps as text is its program.
---@param pids integer[]
---@param callback fun(found: table<integer, string>)
local function executables(pids, callback)
  if #pids == 0 then return callback({}) end
  local list = table.concat(vim.tbl_map(tostring, pids), ",")
  vim.system({ "/usr/sbin/lsof", "-a", "-d", "txt", "-p", list, "-F", "pn" }, { text = true }, function(out)
    local found, pid = {}, nil
    for line in (out.stdout or ""):gmatch("[^\n]+") do
      local kind, value = line:sub(1, 1), line:sub(2)
      if kind == "p" then
        pid = tonumber(value)
      elseif kind == "n" and pid and not found[pid] then
        found[pid] = value
      end
    end
    callback(found)
  end)
end

---@type table<string, boolean> whether each executable, by its path and modification time, is a Go program
local go_programs = {}

--- Whether an executable is a Go program, as go version reads its build information, by what it prints, since older
--- go versions answer 0 for other programs too; none is without go.
---@param path string
---@param callback fun(yes: boolean)
local function is_go(path, callback)
  local stat = vim.uv.fs_stat(path)
  local key = path .. "@" .. (stat and stat.mtime.sec or 0)
  if go_programs[key] ~= nil then return callback(go_programs[key]) end
  local started = pcall(vim.system, { "go", "version", path }, { text = true }, function(out)
    local said = out.stdout or ""
    go_programs[key] = out.code == 0 and (said:find(": go%d") ~= nil or said:find(": devel go%d") ~= nil)
    callback(go_programs[key])
  end)
  if not started then
    go_programs[key] = false
    callback(false)
  end
end

--- Whether an executable is one a package installed rather than the project built, as esbuild's in node_modules or
--- ruff's in a Python virtual environment, or a Rust package's build script.
---@param path string
local function installed(path)
  return path:find("/node_modules/", 1, true) ~= nil
    or path:find("/site-packages/", 1, true) ~= nil
    or path:find("/.venv/", 1, true) ~= nil
    or path:find("/.tox/", 1, true) ~= nil
    or path:match("/target/[^/]+/build/") ~= nil
end

---@param path string
---@param folder string
local function inside(path, folder) return folder ~= "" and vim.startswith(path, folder:gsub("/$", "") .. "/") end

--- The programs among processes that the project builds, as Go and native targets: Go programs the project's folders
--- hold or `go run` built, and other programs its folders hold, as Rust's in target/; with itself, the root process
--- too, wherever its program is, since it was asked for by its id.
---@param candidates castro.Process[]
---@param folders string[] the project's folders, real paths
---@param root integer?
---@param callback fun(found: castro.DebugTarget[])
local function built_programs(candidates, folders, root, callback)
  executables(vim.tbl_map(function(process) return process.pid end, candidates), function(paths)
    local found, pending = {}, #candidates + 1
    local function settle()
      pending = pending - 1
      if pending == 0 then callback(found) end
    end
    for _, process in ipairs(candidates) do
      local path = paths[process.pid]
      local asked = process.pid == root
      local ours = path and not installed(path) and vim.iter(folders):any(function(folder) return inside(path, folder) end)
      if not path or not (asked or ours or path:find("/go-build", 1, true)) then
        settle()
      else
        is_go(path, function(go)
          if go or ours or asked then
            table.insert(found, { pid = process.pid, kind = go and "go" or "native", command = process.args, program = path })
          end
          settle()
        end)
      end
    end
    settle()
  end)
end

--- The processes below a process that the debugger attaches to, and with itself, the process too. For a command under
--- the debugger, its .NET apps and the processes that wait for the debugger, as its Python processes and the programs
--- Castro's helper starts do, since js-debug follows its Node processes itself.
---@param root integer
---@param itself boolean
---@param callback fun(targets: castro.DebugTarget[]?, err: string?)
---@param command boolean?
---@param folders string[]? the project's folders, whose programs are the project's own
function M.find(root, itself, callback, command, folders)
  M.processes(vim.schedule_wrap(function(processes, err)
    if not processes then return callback(nil, err) end
    local below = M.descendants(processes, root)
    if itself then
      for _, process in ipairs(processes) do
        if process.pid == root then table.insert(below, 1, process) end
      end
    end
    local folder = command and M.meeting() or nil
    local targets, candidates, commands = {}, {}, {}
    for _, process in ipairs(below) do
      commands[process.pid] = process.args
      local waiting = folder and M.read_json(M.meeting_file(folder, process.pid, "waiting"))
      if waiting then
        local kind = waiting.kind or "python"
        table.insert(targets, { pid = process.pid, kind = kind, command = process.args, waiting = waiting, program = waiting.program })
      elseif M.is_node(process.args) then
        if not command then table.insert(targets, { pid = process.pid, kind = "node", command = process.args }) end
      elseif M.is_python(process.args) then
        if not command then table.insert(targets, { pid = process.pid, kind = "python", command = process.args }) end
      elseif program(process.args) ~= "node" and not M.is_sdk(process.args) then
        table.insert(candidates, process)
      end
    end
    dotnet_processes(vim.tbl_map(function(process) return process.pid end, candidates), function(found)
      local rest = {}
      for _, process in ipairs(candidates) do
        if found[process.pid] then
          table.insert(targets, { pid = process.pid, kind = "dotnet", command = process.args, tmpdir = found[process.pid] })
        else
          table.insert(rest, process)
        end
      end
      local function done()
        table.sort(targets, function(a, b) return a.pid < b.pid end)
        callback(targets)
      end
      -- A command's programs wait for the debugger through Castro's helper, which says so.
      if command then return done() end
      built_programs(rest, folders or {}, itself and root or nil, function(programs)
        vim.list_extend(targets, programs)
        done()
      end)
    end)
  end))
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
