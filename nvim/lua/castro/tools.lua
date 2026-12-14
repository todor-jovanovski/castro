-- The tools Castro configures, installed by castro itself from its tool lockfile (ADR-0018) the first time a
-- workspace needs each, in a process of its own, so the editor server carries on meanwhile.
local M = {}

---@type castro.Neovim
local castro
local lockfile
---@type table<string, string> each installed tool's folder
local folders = {}
---@type table<string, fun(folder: string?, err: string?)[]> what waits for a tool being installed
local waiting = {}
---@type table<string, integer> the steps castro is running for this editor server, by step
local running = {}

---@param settings castro.Neovim
function M.setup(settings)
  castro = settings
  local path = vim.fs.joinpath(vim.fn.stdpath("config"), "castro-tools-lock.json")
  lockfile = vim.json.decode(table.concat(vim.fn.readfile(path), "\n"))
end

local PLATFORM = vim.uv.os_uname().machine == "arm64" and "darwin-arm64" or "darwin-x64"

--- The version of a tool this Mac installs, which for an archive may come from an earlier release than the tool's.
---@param name string
---@return string
local function version(name)
  local tool = lockfile.tools[name]
  local file = tool.files and tool.files[PLATFORM]
  return file and file.version or tool.version
end

--- The parsers whose sources the tool lockfile pins.
---@return table<string, unknown>
function M.parsers() return lockfile.parsers end

--- The command that runs a tool's program, which must be installed: Node programs run on Castro's own Node, and .NET
--- assemblies on your dotnet.
---@param name string the tool
---@param command string? its program, the tool's own name by default
---@return string[]
function M.command(name, command)
  local folder = assert(folders[name], name .. " is not installed")
  local program = lockfile.tools[name].commands[command or name]
  local path = vim.fs.joinpath(folder, program.path)
  if program.runtime == "node" then return { castro.castro.node, path } end
  if program.runtime == "dotnet" then return { "dotnet", path } end
  return { path }
end

--- An installed tool's folder.
---@param name string
---@return string
function M.folder(name) return assert(folders[name], name .. " is not installed") end

--- Calls back with the tool's folder once it is installed, or with why it could not be.
---@param name string
---@param callback fun(folder: string?, err: string?)
function M.ensure(name, callback)
  if folders[name] then return callback(folders[name]) end
  if not lockfile.tools[name] then return callback(nil, "Castro's tool lockfile pins no " .. name) end
  if waiting[name] then return table.insert(waiting[name], callback) end
  waiting[name] = { callback }
  -- castro answers at once for a tool it installed before, which is no news.
  vim.defer_fn(function()
    if waiting[name] then vim.notify("Installing " .. name .. " " .. version(name), vim.log.levels.INFO) end
  end, 500)
  M.run_castro({ "ensure-tools", name }, function(result, err)
    if result then folders[name] = result[name] end
    local callbacks = waiting[name]
    waiting[name] = nil
    if err then vim.notify("Could not install " .. name .. ": " .. err, vim.log.levels.ERROR) end
    for _, waiter in ipairs(callbacks) do
      waiter(folders[name], err)
    end
  end)
end

--- The tools being installed for this editor server, with their versions, as the agent's editor tools report them.
---@return string[]
function M.installing()
  local names = {}
  for name in pairs(waiting) do
    table.insert(names, name .. " " .. version(name))
  end
  table.sort(names)
  return names
end

--- What castro is installing or compiling for this editor server, if anything.
---@return string?
function M.working()
  local step = next(running)
  return step and ("castro running " .. step) or nil
end

--- Runs `castro __editor <step>` for this editor server, and calls back on the main loop with its JSON result.
---@param args string[]
---@param callback fun(result: any, err: string?)
function M.run_castro(args, callback)
  local command = {
    castro.castro.node,
    castro.castro.script,
    "__editor",
    args[1],
    "--config-home",
    vim.fs.dirname(vim.fn.stdpath("config")),
    "--tools-dir",
    castro.toolsDir,
    "--plugins",
    castro.plugins,
    "--neovim",
    vim.v.progpath,
  }
  vim.list_extend(command, args, 2)
  running[args[1]] = (running[args[1]] or 0) + 1
  vim.system(command, { text = true }, function(out)
    vim.schedule(function()
      running[args[1]] = running[args[1]] - 1
      if running[args[1]] == 0 then running[args[1]] = nil end
      if out.code ~= 0 then return callback(nil, vim.trim(out.stderr ~= "" and out.stderr or out.stdout)) end
      local ok, result = pcall(vim.json.decode, out.stdout)
      if not ok then return callback(nil, "castro answered " .. out.stdout) end
      callback(result)
    end)
  end)
end

return M
