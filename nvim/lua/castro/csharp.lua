-- One C# solution per editor server, as a Rider window opens one solution (the spec's "C# solutions"). roslyn.nvim
-- would pick a solution for each buffer as it enters a window, which files the agent loads never do, so Castro pins
-- the one chosen for the workspace. The choice is remembered per project, as a path within the checkout, so the
-- project's worktrees and a restarted editor server reuse it without asking.
local M = {}

---@type { root: string, projectDir: string, projectIdentity: string }
local workspace
---@type string|false|nil the solution loaded, false for Roslyn's project mode, nil until decided
local current
---@type fun()[] what waits for the solution to be decided
local waiting = {}
local asking = false
--- Whether the workspace's solutions are being looked for, to decide on one.
local finding = false
---@type table<integer, boolean> the Roslyns that have loaded their solution, by client id
local loaded = {}
--- Which switch of solution is the latest, the only one that starts Roslyn again.
local switches = 0

local SOLUTIONS = { "*.sln", "*.slnx", "*.slnf" }
--- Build output and dependencies, which the walk outside git skips.
local SKIPPED = { ".git", "bin", "obj", "node_modules", "packages" }
--- How long a switch waits for the Roslyn of the solution it leaves to stop, before starting the next one anyway.
local STOP_MS = 10000

local function relative(path) return vim.fs.relpath(workspace.root, path) or path end

--- How many projects a solution holds, from its own format.
---@param path string
local function project_count(path)
  local ok, lines = pcall(vim.fn.readfile, path)
  if not ok then return 0 end
  local text = table.concat(lines, "\n")
  local extension = vim.fn.fnamemodify(path, ":e")
  if extension == "slnf" then
    local decoded, filter = pcall(vim.json.decode, text)
    return decoded and filter.solution and #(filter.solution.projects or {}) or 0
  end
  local count = 0
  if extension == "slnx" then
    for _ in text:gmatch("<Project%s+Path=") do
      count = count + 1
    end
  else
    -- Solution folders are entries too, without a project file.
    for project in text:gmatch('\nProject%("[^"]*"%)%s*=%s*"[^"]*",%s*"([^"]*)"') do
      if project:match("proj$") then count = count + 1 end
    end
  end
  return count
end

--- Joins a find expression's alternatives with -o, in parentheses.
---@param test string
---@param values string[]
local function any_of(test, values)
  local expression = { "(" }
  for index, value in ipairs(values) do
    if index > 1 then table.insert(expression, "-o") end
    vim.list_extend(expression, { test, value })
  end
  table.insert(expression, ")")
  return expression
end

--- Runs a command, calling back on the main loop with how it ended, or with nil if it could not start.
---@param command string[]
---@param callback fun(result: vim.SystemCompleted?)
local function run(command, callback)
  local started = pcall(vim.system, command, {}, vim.schedule_wrap(callback))
  if not started then vim.schedule(function() callback(nil) end) end
end

--- Calls back with every solution in the workspace: among the files git does not ignore, or outside git by a walk that
--- skips build output and dependencies. Both run as processes of their own, since a large workspace takes them a while,
--- during which the editor server keeps answering its editors and agents.
---@param callback fun(solutions: { path: string, projects: integer }[])
function M.solutions(callback)
  local root = workspace.root
  ---@param paths string[]
  local function found(paths)
    table.sort(paths)
    callback(vim.tbl_map(function(path) return { path = path, projects = project_count(path) } end, paths))
  end
  local git = { "git", "-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--" }
  run(vim.list_extend(git, SOLUTIONS), function(listed)
    if listed and listed.code == 0 then
      local files = vim.split(listed.stdout, "\0", { trimempty = true })
      return found(vim.tbl_map(function(file) return vim.fs.joinpath(root, file) end, files))
    end
    local walk = { "find", root, "-mindepth", "1", "-maxdepth", "20" }
    vim.list_extend(walk, any_of("-name", SKIPPED))
    vim.list_extend(walk, { "-type", "d", "-prune", "-o" })
    vim.list_extend(walk, any_of("-name", SOLUTIONS))
    vim.list_extend(walk, { "-type", "f", "-print0" })
    -- find fails on a folder it may not read, after printing what it found in the others.
    run(walk, function(walked)
      local paths = vim.split(walked and walked.stdout or "", "\0", { trimempty = true })
      found(vim.tbl_map(vim.fs.normalize, paths))
    end)
  end)
end

local function memory_file() return vim.fs.joinpath(workspace.projectDir, "csharp.json") end

--- The solution last chosen in this project, if it is in this checkout.
---@return string?
local function remembered()
  local ok, lines = pcall(vim.fn.readfile, memory_file())
  if not ok then return nil end
  local decoded, memory = pcall(vim.json.decode, table.concat(lines, "\n"))
  if not decoded or type(memory.solution) ~= "string" then return nil end
  local path = vim.fs.joinpath(workspace.root, memory.solution)
  return vim.uv.fs_stat(path) and path or nil
end

local function remember(solution)
  vim.fn.mkdir(workspace.projectDir, "p")
  local identity = vim.fs.joinpath(workspace.projectDir, "project.json")
  if not vim.uv.fs_stat(identity) then
    vim.fn.writefile({ vim.json.encode({ identity = workspace.projectIdentity }) }, identity)
  end
  vim.fn.writefile({ vim.json.encode({ solution = relative(solution) }) }, memory_file())
end

local check_membership

local function decide(solution)
  current = solution
  if solution then require("roslyn.store").set_selected_target(solution) end
  local callbacks = waiting
  waiting = {}
  for _, callback in ipairs(callbacks) do
    callback()
  end
  -- The C# file in view, which came into view before there was a solution to check it against.
  local buffer = vim.api.nvim_get_current_buf()
  if solution and vim.bo[buffer].filetype == "cs" then
    vim.schedule(function()
      if vim.api.nvim_buf_is_valid(buffer) then check_membership(buffer) end
    end)
  end
end

--- Shows the solutions, the given one first, and calls back with the one chosen, or nil.
---@param solutions { path: string, projects: integer }[]
---@param first string?
---@param prompt string
---@param callback fun(solution: string?)
local function choose(solutions, first, prompt, callback)
  table.sort(solutions, function(a, b)
    if a.path == first or b.path == first then return a.path == first end
    return a.path < b.path
  end)
  vim.ui.select(solutions, {
    prompt = prompt,
    format_item = function(item)
      local count = item.projects == 1 and "1 project" or item.projects .. " projects"
      return relative(item.path) .. " (" .. count .. ")"
    end,
  }, function(item) callback(item and item.path) end)
end

--- Whether someone is looking at a C# file, and so can be asked.
function M.someone_looking()
  if #vim.api.nvim_list_uis() == 0 then return false end
  return vim.bo[vim.api.nvim_get_current_buf()].filetype == "cs"
end

local ask
--- Which wait for someone to look ask_later set last, the only one that may ask.
local waits = 0

--- Asks once someone next looks at a C# file, as a buffer enters a window or an editor attaches: after what opens the
--- current one, whose own window events would otherwise ask again at once.
local function ask_later()
  waits = waits + 1
  local this_wait = waits
  local function looked()
    if this_wait ~= waits then return end
    waits = waits + 1
    vim.schedule(ask)
  end
  vim.schedule(function()
    vim.api.nvim_create_autocmd("BufWinEnter", {
      group = vim.api.nvim_create_augroup("castro.csharp.ask", {}),
      once = true,
      callback = looked,
    })
    require("castro.editors").on_next_attach(looked)
  end)
end

--- Decides on the only solution found, or on none, or asks which of several to load, once someone looks at C#.
---@param solutions { path: string, projects: integer }[]
local function settle(solutions)
  if asking or current ~= nil then return end
  if #solutions == 0 then return decide(false) end
  if #solutions == 1 then return decide(solutions[1].path) end
  if not M.someone_looking() then return ask_later() end
  asking = true
  local name = vim.fs.basename(workspace.root)
  choose(solutions, nil, "Which C# solution should " .. name .. " load?", function(solution)
    asking = false
    -- Dismissed, it is asked again the next time a C# file comes into view, not at once.
    if not solution then return ask_later() end
    remember(solution)
    decide(solution)
  end)
end

--- Asks which solution to load, from the solutions as they are now, which may have changed since they were found.
ask = function()
  if asking or current ~= nil then return end
  if not M.someone_looking() then return ask_later() end
  M.solutions(settle)
end

--- Calls back once the workspace's solution is decided: remembered, the only one, none, or asked for.
---@param callback fun()
function M.ensure_target(callback)
  if current ~= nil then return callback() end
  table.insert(waiting, callback)
  if #waiting > 1 then return end
  local solution = remembered()
  if solution then return decide(solution) end
  finding = true
  M.solutions(function(solutions)
    finding = false
    settle(solutions)
  end)
end

--- Whether the workspace's solutions are being looked for, before anyone is asked which to load.
function M.finding() return finding end

--- Settles the solution as the agent's pane chose it, when the agent needed C# first; the editor's question, if it
--- asks later, no longer does.
---@param solution string
function M.chosen_in_agent(solution)
  if current ~= nil then return end
  remember(solution)
  decide(solution)
end

--- Whether the Roslyn of a client has loaded its solution, before which it answers from what it has loaded so far.
---@param client_id integer
function M.loaded(client_id) return loaded[client_id] == true end

--- Loads another solution, which reloads Roslyn: the next one starts once the one that loaded the solution left has
--- stopped, which the editor server waits for while it goes on answering its editors and agents.
---@param solution string
function M.switch(solution)
  remember(solution)
  if solution == current then return end
  decide(solution)
  if #vim.lsp.get_clients({ name = "roslyn" }) == 0 then return end
  switches = switches + 1
  local this_switch = switches
  vim.lsp.enable("roslyn", false)
  local since = vim.uv.now()
  local timer = assert(vim.uv.new_timer())
  timer:start(
    100,
    100,
    vim.schedule_wrap(function()
      if timer:is_closing() then return end
      local stopped = #vim.lsp.get_clients({ name = "roslyn" }) == 0
      if not stopped and vim.uv.now() - since < STOP_MS then return end
      timer:stop()
      timer:close()
      -- Not into an editor server stopping its language servers on its way out.
      if this_switch == switches and not require("castro.idle").stopping() then vim.lsp.enable("roslyn") end
    end)
  )
end

--- Asks which solution to load, the current one first.
function M.choose()
  M.solutions(function(solutions)
    if #solutions == 0 then
      return vim.notify("There is no C# solution in " .. workspace.root, vim.log.levels.WARN)
    end
    choose(solutions, current or nil, "Which C# solution should be loaded?", function(solution)
      if solution then M.switch(solution) end
    end)
  end)
end

--- The solution loaded, for the status line of C# files.
function M.status()
  if not current or vim.bo.filetype ~= "cs" then return "" end
  return "C#: " .. relative(current) .. " "
end

--- The solution loaded, false in project mode, or nil until decided.
function M.current() return current end

--- Calls back with the solutions here that hold a C# file, if the given solution does not, or with nil if it does.
---@param buffer integer
---@param solution string
---@param callback fun(others: { path: string, projects: integer }[]?)
local function holding(buffer, solution, callback)
  local sln_api = require("roslyn.sln.api")
  local project = require("roslyn.sln.discovery").find_project(buffer)
  if project and sln_api.exists_in_target(solution, project) then return callback(nil) end
  if not project then return callback({}) end
  M.solutions(function(solutions)
    callback(vim.tbl_filter(function(other) return sln_api.exists_in_target(other.path, project) end, solutions))
  end)
end

--- Calls back with why the agent's editor tools get no answer for a C# file, if it is outside the loaded solution:
--- which solutions here hold it; or with nil if it is in it.
---@param buffer integer
---@param callback fun(why: string?)
function M.outside(buffer, callback)
  local solution = current
  if not solution then return callback(nil) end
  local file = relative(vim.api.nvim_buf_get_name(buffer))
  holding(buffer, solution, function(others)
    if not others then return callback(nil) end
    local message = file .. " is not in the loaded solution, " .. relative(solution)
    if #others == 0 then return callback(message .. ", nor in any other solution here") end
    local names = vim.tbl_map(function(other) return relative(other.path) end, others)
    callback(message .. "; it is in " .. table.concat(names, ", ") .. ", which you can switch to in the editor")
  end)
end

---@type table<integer, boolean>
local checked = {}

--- Says so when a C# file someone opens is outside the loaded solution, and offers a solution that holds it.
---@param buffer integer
check_membership = function(buffer)
  local solution = current
  if not solution or checked[buffer] or #vim.api.nvim_list_uis() == 0 then return end
  checked[buffer] = true
  local file = relative(vim.api.nvim_buf_get_name(buffer))
  holding(buffer, solution, function(others)
    -- Nothing to offer once another solution has been chosen meanwhile.
    if not others or current ~= solution then return end
    local message = file .. " is not in " .. relative(solution)
    if #others == 0 then return vim.notify(message .. ", nor in any other solution here", vim.log.levels.WARN) end
    choose(others, nil, message .. "; switch to a solution that holds it?", function(chosen)
      if chosen then M.switch(chosen) end
    end)
  end)
end

---@param settings castro.Neovim
function M.setup(settings)
  workspace = settings.workspace
  require("roslyn").setup({ lock_target = true })
  -- Until Roslyn has loaded the solution it answers from the projects it has loaded so far, which the agent's editor
  -- tools wait out.
  local initialized = require("roslyn.lsp.handlers")["workspace/projectInitializationComplete"]
  vim.lsp.config("roslyn", {
    handlers = {
      ["workspace/projectInitializationComplete"] = function(err, result, ctx)
        loaded[ctx.client_id] = true
        return initialized(err, result, ctx)
      end,
    },
  })
  -- roslyn.nvim forgets the selected solution when a Roslyn exits, as one does when switching; Castro's choice stands.
  local store = require("roslyn.store")
  local select = store.set_selected_target
  ---@diagnostic disable-next-line: duplicate-set-field
  store.set_selected_target = function(solution) select(solution or current or nil) end
  vim.api.nvim_create_user_command("CastroSolution", M.choose, { desc = "Choose the C# solution to load" })
  vim.api.nvim_create_autocmd("BufWinEnter", {
    group = vim.api.nvim_create_augroup("castro.csharp", {}),
    pattern = { "*.cs" },
    callback = function(event)
      vim.schedule(function()
        if vim.api.nvim_buf_is_valid(event.buf) then check_membership(event.buf) end
      end)
    end,
  })
end

return M
