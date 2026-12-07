-- The language servers Castro configures, as LazyVim does (ADR-0012): Roslyn for C#, vtsls for TypeScript and
-- JavaScript, and basedpyright with ruff for Python. Each starts once a file of its type opens and its tool, which
-- castro installs on that first use, is in place; until then the server stays disabled, so nothing runs a program
-- that is not there.
local tools = require("castro.tools")

local M = {}

---@class castro.Server
---@field tool string the tool from Castro's tool lockfile that runs it
---@field command string? the tool's program, the tool's own name by default
---@field args string[]
---@field config vim.lsp.Config? what Castro adds to the configuration nvim-lspconfig or the server's plugin provides
---@field needs (fun(): string?)? why the server cannot start on this Mac, if it cannot
---@field before (fun(callback: fun()))? what must be settled before it starts, such as the C# solution
---@field environment (fun(cmd: string[], callback: fun(env: table<string, string>?, problem: string?)))? what the
--- installed server needs in its environment besides yours, or why it cannot start

local function dotnet_missing()
  if vim.fn.executable("dotnet") == 0 then return "Roslyn needs the .NET SDK, and no dotnet is on the PATH" end
end

---@type table<string, castro.Server>
M.servers = {
  roslyn = {
    tool = "roslyn-language-server",
    -- As roslyn.nvim starts it, from the tool Castro installed rather than from the PATH or mason.
    args = {
      "--stdio",
      "--daemon-mode",
      "--clientProcessId",
      tostring(vim.uv.os_getpid()),
      "--extensionLogDirectory",
      vim.fs.joinpath(vim.fn.stdpath("log"), "roslyn"),
    },
    needs = dotnet_missing,
    before = function(callback) require("castro.csharp").ensure_target(callback) end,
    environment = function(cmd, callback)
      require("castro.dotnet").environment(cmd[1] .. ".runtimeconfig.json", callback)
    end,
  },
  vtsls = {
    tool = "vtsls",
    args = { "--stdio" },
    -- LazyVim's settings for vtsls.
    config = {
      settings = {
        complete_function_calls = true,
        vtsls = {
          enableMoveToFileCodeAction = true,
          -- A project's own TypeScript, when it has one.
          autoUseWorkspaceTsdk = true,
          experimental = {
            maxInlayHintLength = 30,
            completion = { enableServerSideFuzzyMatch = true },
          },
        },
        typescript = {
          updateImportsOnFileMove = { enabled = "always" },
          suggest = { completeFunctionCalls = true },
          inlayHints = {
            enumMemberValues = { enabled = true },
            functionLikeReturnTypes = { enabled = true },
            parameterNames = { enabled = "literals" },
            parameterTypes = { enabled = true },
            propertyDeclarationTypes = { enabled = true },
            variableTypes = { enabled = false },
          },
        },
      },
    },
  },
  basedpyright = { tool = "basedpyright", command = "basedpyright-langserver", args = { "--stdio" } },
  ruff = {
    tool = "ruff",
    args = { "server" },
    config = {
      -- basedpyright answers hovers; ruff's would repeat its lint messages.
      on_attach = function(client) client.server_capabilities.hoverProvider = false end,
    },
  },
}

---@type table<string, "starting"|"started"|"failed">
local state = {}
---@type table<string, string> why each server that failed could not start
local problems = {}

---@param name string
---@param problem string
local function fail(name, problem)
  state[name] = "failed"
  problems[name] = problem
end

--- Installs a server's tool if needed, then configures and enables the server, which starts it in every buffer of
--- its file types.
---@param name string
function M.start(name)
  if state[name] then return end
  local server = M.servers[name]
  local problem = server.needs and server.needs()
  if problem then
    fail(name, problem)
    return vim.notify(problem, vim.log.levels.WARN)
  end
  state[name] = "starting"
  local before = server.before or function(callback) callback() end
  before(function() M.install_and_enable(name, server) end)
end

---@param name string
---@param server castro.Server
function M.install_and_enable(name, server)
  -- tools.ensure says itself why a tool could not be installed.
  tools.ensure(server.tool, function(folder, err)
    if not folder then return fail(name, "Could not install " .. server.tool .. ": " .. tostring(err)) end
    local cmd = vim.list_extend(tools.command(server.tool, server.command), server.args)
    local environment = server.environment or function(_, callback) callback({}) end
    environment(cmd, function(env, problem)
      if not env then
        fail(name, assert(problem))
        return vim.notify(problem, vim.log.levels.WARN)
      end
      local settings = { cmd = cmd, cmd_env = next(env) and env or nil }
      vim.lsp.config(name, vim.tbl_extend("force", server.config or {}, settings))
      require("castro.restarts").watch(name)
      state[name] = "started"
      vim.lsp.enable(name)
    end)
  end)
end

--- Whether a server has been started, is being installed, or could not be.
---@param name string
function M.state(name) return state[name] end

--- Why a server could not start, if it could not.
---@param name string
---@return string?
function M.problem(name) return problems[name] end

function M.setup()
  -- Completion's capabilities, for every server.
  vim.lsp.config("*", { capabilities = require("blink.cmp").get_lsp_capabilities() })
  -- roslyn.nvim enables Roslyn as it loads; it starts once its tool is installed.
  vim.lsp.enable("roslyn", false)
  local group = vim.api.nvim_create_augroup("castro.languages", {})
  for name in pairs(M.servers) do
    vim.api.nvim_create_autocmd("FileType", {
      group = group,
      pattern = vim.lsp.config[name].filetypes,
      callback = function() M.start(name) end,
    })
  end
end

return M
