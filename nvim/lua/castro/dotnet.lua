-- The .NET Roslyn runs on. Roslyn's program looks for .NET in DOTNET_ROOT, and otherwise only where Microsoft's
-- installer puts it, never on the PATH, so a .NET installed anywhere else, as by Homebrew, dotnet-install.sh, mise or
-- CI's setup-dotnet, would leave it unable to start. Unless DOTNET_ROOT names one, Castro gives it the .NET of the
-- dotnet on the PATH, which also builds the projects it loads, and says so when that .NET is too old for it, or has a
-- bug that crashes it.
local M = {}

--- The variable naming .NET for programs of this Mac's architecture, which comes before DOTNET_ROOT.
local ARCH_ROOT = "DOTNET_ROOT_" .. jit.arch:upper()

--- Each .NET runtime that `dotnet --list-runtimes` lists, with the .NET folder holding it.
---@param output string
---@return { version: string, root: string }[]
function M.runtimes(output)
  local found = {}
  for version, folder in output:gmatch("Microsoft%.NETCore%.App (%S+) %[([^%]]+)%]") do
    table.insert(found, { version = version, root = vim.fs.dirname(vim.fs.dirname(folder)) })
  end
  return found
end

--- The runtime version a .NET program's runtimeconfig.json asks for, which any newer release of it satisfies.
---@param path string
---@return vim.Version
function M.required_runtime(path)
  local options = vim.json.decode(table.concat(vim.fn.readfile(path), "\n")).runtimeOptions
  for _, framework in ipairs(options.frameworks or { options.framework }) do
    if framework.name == "Microsoft.NETCore.App" then return assert(vim.version.parse(framework.version)) end
  end
  error(path .. " asks for no Microsoft.NETCore.App")
end

--- Whether a runtime can run a program that asks for the given version: a release no older, as .NET rolls forward
--- to, never to a preview.
---@param version string
---@param required vim.Version
local function satisfies(version, required)
  local parsed = vim.version.parse(version, { strict = true })
  return parsed ~= nil and parsed.prerelease == nil and parsed >= required
end

--- The runtime .NET runs a program on that asks for the given version, of those listed: as .NET rolls forward, the
--- lowest release no older, with its latest patch.
---@param runtimes { version: string }[]
---@param required vim.Version
---@return vim.Version?
function M.runtime_for(runtimes, required)
  local chosen ---@type vim.Version?
  for _, runtime in ipairs(runtimes) do
    if satisfies(runtime.version, required) then
      local version = assert(vim.version.parse(runtime.version, { strict = true }))
      local lower = chosen
        and (version.major < chosen.major or (version.major == chosen.major and version.minor < chosen.minor))
      local newer_patch = chosen
        and version.major == chosen.major
        and version.minor == chosen.minor
        and version.patch > chosen.patch
      if not chosen or lower or newer_patch then chosen = version end
    end
  end
  return chosen
end

--- Whether a runtime has the bug that crashes Roslyn now and then: DriveInfo.GetDrives is not thread-safe on macOS
--- before .NET 10.0.10 (dotnet/runtime#122637).
---@param version vim.Version
function M.crashes_roslyn(version) return version.major == 10 and version.minor == 0 and version.patch < 10 end

--- Calls back with what a .NET program needs in its environment to find a .NET that can run it, or with why none
--- here can: the .NET DOTNET_ROOT names, or else that of the dotnet on the PATH.
---@param runtimeconfig string the program's runtimeconfig.json
---@param callback fun(env: table<string, string>?, problem: string?)
function M.environment(runtimeconfig, callback)
  local ok, required = pcall(M.required_runtime, runtimeconfig)
  if not ok then return callback(nil, "Could not read which .NET Roslyn needs: " .. tostring(required)) end
  local named = vim.env[ARCH_ROOT] or vim.env.DOTNET_ROOT
  local dotnet = named and vim.fs.joinpath(named, "dotnet") or "dotnet"
  local started, err = pcall(vim.system, { dotnet, "--list-runtimes" }, { text = true }, function(out)
    vim.schedule(function()
      local runtimes = M.runtimes(out.stdout or "")
      local root = named or (runtimes[1] and runtimes[1].root)
      if out.code ~= 0 or not root then
        local said = vim.trim((out.stderr or "") .. (out.stdout or ""))
        return callback(nil, dotnet .. " --list-runtimes failed" .. (said ~= "" and ": " .. said or ""))
      end
      local newer = string.format("Roslyn needs .NET %d or newer", required.major)
      local runtime = M.runtime_for(runtimes, required)
      if not runtime then
        local versions = vim.tbl_map(function(runtime) return runtime.version end, runtimes)
        local has = #versions > 0 and "has only " .. table.concat(versions, ", ") or "has none"
        return callback(nil, string.format("%s, and the .NET at %s %s", newer, root, has))
      end
      if M.crashes_roslyn(runtime) then
        vim.notify(
          string.format(
            "Roslyn runs on .NET %s at %s, whose bug crashes it now and then; Castro starts it again, "
              .. "and .NET 10.0.10 or newer fixes it",
            tostring(runtime),
            root
          ),
          vim.log.levels.WARN
        )
      end
      callback(named and {} or { DOTNET_ROOT = root })
    end)
  end)
  if not started then callback(nil, "Could not run " .. dotnet .. ": " .. tostring(err)) end
end

return M
