-- Language servers you add for file types Castro does not configure (ADR-0018), from mason's registry release that
-- Castro pins, so any language mason knows is supported. Opening a file of such a type in the editor offers the
-- servers nvim-lspconfig configures for it; Castro keeps only the names you chose, and the version is the one its
-- pinned registry names, so your servers update with Castro and go back with a rollback.
local tools = require("castro.tools")

local M = {}

---@type castro.Neovim
local castro
---@type { added: string[], declined: string[] } the packages you added, and the file types you declined offers for
local choices = { added = {}, declined = {} }
---@type table<string, { name: string, source: { id: string }, neovim: { lspconfig: string }? }>? the registry's LSPs
local registry
---@type table<string, string[]>? each file type's packages, among those nvim-lspconfig configures
local by_filetype
---@type table<string, "starting"|"started"|"failed">
local state = {}
---@type table<string, boolean> the file types offered in this editor server, which are not offered again until it restarts
local offered = {}
--- Whether mason's registry could not be read, so no added server starts until the editor server does again.
local registry_failed = false

local function save()
  vim.fn.mkdir(vim.fs.dirname(castro.languageServers), "p")
  vim.fn.writefile({ vim.json.encode(choices) }, castro.languageServers)
end

local function load_choices()
  local ok, lines = pcall(vim.fn.readfile, castro.languageServers)
  if not ok then return end
  local decoded = vim.json.decode(table.concat(lines, "\n"))
  choices.added = decoded.added or {}
  choices.declined = decoded.declined or {}
end

--- The registry's packages and which file types each serves; read once, after castro has put the registry in place.
---@param callback fun(by_filetype: table<string, string[]>?)
---@type fun(by_filetype: table<string, string[]>?)[]?
local reading

local function with_registry(callback)
  if by_filetype then return callback(by_filetype) end
  if reading then return table.insert(reading, callback) end
  reading = { callback }
  local function answer(result)
    local callbacks = reading or {}
    reading = nil
    for _, waiting in ipairs(callbacks) do
      waiting(result)
    end
  end
  tools.run_castro({ "ensure-registry" }, function(result, err)
    if not result then
      vim.notify("Could not read mason's registry: " .. err, vim.log.levels.ERROR)
      registry_failed = true
      return answer(nil)
    end
    registry, by_filetype, registry_failed = {}, {}, false
    for _, pkg in ipairs(vim.json.decode(table.concat(vim.fn.readfile(result.registry), "\n"))) do
      local lspconfig = pkg.neovim and pkg.neovim.lspconfig
      if lspconfig and vim.list_contains(pkg.categories or {}, "LSP") then
        local ok, config = pcall(function() return vim.lsp.config[lspconfig] end)
        if ok and config then
          registry[pkg.name] = pkg
          for _, filetype in ipairs(config.filetypes or {}) do
            by_filetype[filetype] = by_filetype[filetype] or {}
            table.insert(by_filetype[filetype], pkg.name)
          end
        end
      end
    end
    answer(by_filetype)
  end)
end

--- A server's command, run from the mason root its package was installed into rather than from the PATH. Some of
--- nvim-lspconfig's configurations start their server from a function, which runs it with vim.lsp.rpc.start, so that
--- is redirected while the function runs.
---@param cmd string[]|fun(dispatchers: table, config: table): table
---@param bin string the mason root's bin folder
---@param env table<string, string>?
local function in_root(cmd, bin, env)
  local function rooted(argv)
    argv = vim.deepcopy(argv)
    local program = argv[1] and vim.fs.joinpath(bin, argv[1])
    if program and not argv[1]:find("/") and vim.uv.fs_stat(program) then argv[1] = program end
    return argv
  end
  if type(cmd) ~= "function" then return rooted(cmd) end
  return function(dispatchers, config)
    local start = vim.lsp.rpc.start
    ---@diagnostic disable-next-line: duplicate-set-field
    vim.lsp.rpc.start = function(argv, rpc_dispatchers, options)
      options = vim.deepcopy(options or {})
      if env then options.env = vim.tbl_extend("force", options.env or {}, env) end
      return start(rooted(argv), rpc_dispatchers, options)
    end
    local ok, client = pcall(cmd, dispatchers, config)
    vim.lsp.rpc.start = start
    if not ok then error(client, 0) end
    return client
  end
end

--- Installs an added server's package with mason if needed, then starts it in every buffer of its file types.
---@param name string the package
function M.start(name)
  if state[name] then return end
  state[name] = "starting"
  with_registry(function()
    local pkg = registry and registry[name]
    if not pkg then
      state[name] = "failed"
      return vim.notify("mason's registry has no language server " .. name, vim.log.levels.WARN)
    end
    vim.notify("Installing " .. name, vim.log.levels.INFO)
    tools.run_castro({ "ensure-mason", name }, function(result, err)
      if not result then
        state[name] = "failed"
        return vim.notify("Could not install " .. name .. ": " .. err, vim.log.levels.ERROR)
      end
      local lspconfig = pkg.neovim.lspconfig
      -- npm packages run on Castro's own Node, which their programs find first on the PATH.
      local env = pkg.source.id:find("^pkg:npm/")
          and { PATH = vim.fs.dirname(castro.castro.node) .. ":" .. (vim.env.PATH or "") }
        or nil
      local cmd = in_root(vim.lsp.config[lspconfig].cmd, vim.fs.joinpath(result[name], "bin"), env)
      vim.lsp.config(lspconfig, { cmd = cmd, cmd_env = env })
      require("castro.restarts").watch(lspconfig)
      state[name] = "started"
      vim.lsp.enable(lspconfig)
    end)
  end)
end

--- Adds a server for good, and starts it.
---@param name string the package
function M.add(name)
  if not vim.list_contains(choices.added, name) then
    table.insert(choices.added, name)
    save()
  end
  M.start(name)
end

-- Prose and git's own files, whose servers are spelling and grammar checkers rather than a language's.
local UNOFFERED = { text = true, gitcommit = true, gitrebase = true, help = true }

--- Offers the servers nvim-lspconfig configures for a file type no server handles, unless you declined it before.
---@param buffer integer
function M.offer(buffer)
  local filetype = vim.bo[buffer].filetype
  if filetype == "" or UNOFFERED[filetype] or vim.bo[buffer].buftype ~= "" then return end
  if vim.list_contains(choices.declined, filetype) then return end
  -- Only someone looking at the file is asked; files the agent opens are not theirs to decide on.
  if #vim.api.nvim_list_uis() == 0 or #vim.fn.win_findbuf(buffer) == 0 then return end
  if #vim.lsp.get_clients({ bufnr = buffer }) > 0 or M.handled(filetype) then return end
  with_registry(function(candidates)
    local names = candidates and candidates[filetype]
    if not names or #names == 0 or M.handled(filetype) or offered[filetype] then return end
    offered[filetype] = true
    local items = vim.list_extend(vim.deepcopy(names), { "Not now", "Never for " .. filetype })
    vim.ui.select(items, { prompt = "Install a language server for " .. filetype .. "?" }, function(choice, index)
      if not choice or choice == "Not now" then return end
      if index == #items then
        table.insert(choices.declined, filetype)
        return save()
      end
      M.add(choice)
    end)
  end)
end

--- Whether Castro or one of your added servers handles a file type.
---@param filetype string
function M.handled(filetype)
  for name in pairs(require("castro.languages").servers) do
    if vim.list_contains(vim.lsp.config[name].filetypes or {}, filetype) then return true end
  end
  for _, name in ipairs(choices.added) do
    local pkg = registry and registry[name]
    if pkg and vim.list_contains(vim.lsp.config[pkg.neovim.lspconfig].filetypes or {}, filetype) then return true end
  end
  return false
end

--- How your added servers for a file type are doing, as the agent's editor tools wait for them: "starting" while
--- mason's registry is read or a server is installed or not yet started, "started", or "failed".
---@param filetype string
---@return table<string, "starting"|"started"|"failed">
function M.states(filetype)
  local states = {}
  for _, name in ipairs(choices.added) do
    local pkg = registry and registry[name]
    if not registry then
      states[name] = registry_failed and "failed" or state[name] or "starting"
    elseif pkg and vim.list_contains(vim.lsp.config[pkg.neovim.lspconfig].filetypes or {}, filetype) then
      states[name] = state[name] or "starting"
    end
  end
  return states
end

---@param settings castro.Neovim
function M.setup(settings)
  castro = settings
  load_choices()
  local group = vim.api.nvim_create_augroup("castro.added_servers", {})
  if #choices.added > 0 then
    -- Started on the first file of their types, as Castro's own servers are.
    with_registry(function()
      for _, name in ipairs(choices.added) do
        local pkg = registry and registry[name]
        if pkg then
          vim.api.nvim_create_autocmd("FileType", {
            group = group,
            pattern = vim.lsp.config[pkg.neovim.lspconfig].filetypes,
            callback = function() M.start(name) end,
          })
          for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
            if vim.list_contains(vim.lsp.config[pkg.neovim.lspconfig].filetypes or {}, vim.bo[buffer].filetype) then
              M.start(name)
            end
          end
        end
      end
    end)
  end
  vim.api.nvim_create_autocmd("BufWinEnter", {
    group = group,
    callback = function(event)
      if offered[vim.bo[event.buf].filetype] then return end
      -- After the file type's own servers have had their chance to attach.
      vim.defer_fn(function()
        if vim.api.nvim_buf_is_valid(event.buf) then M.offer(event.buf) end
      end, 500)
    end,
  })
end

--- Installs a package with mason into the mason root castro prepared, for castro, and fails if mason could not.
function M.install(settings)
  require("mason").setup({
    install_root_dir = settings.masonRoot,
    registries = { "github:mason-org/mason-registry@" .. settings.registry },
    registry_cache = { refresh = false },
  })
  local pkg = require("mason-registry").get_package(settings.package)
  local done, ok, detail = false, false, nil
  pkg:install({}, function(success, result)
    done, ok, detail = true, success, result
  end)
  vim.wait(30 * 60 * 1000, function() return done end, 200)
  if not ok then error("mason could not install " .. settings.package .. ": " .. vim.inspect(detail)) end
end

return M
