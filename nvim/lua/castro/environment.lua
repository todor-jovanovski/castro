-- Castro starts its Neovim with XDG folders of its own (src/editor/neovim-environment.ts), so Neovim never reads or
-- writes yours, but the programs Neovim starts, such as language servers, git and terminals, must see your
-- environment as castro was started with it. Neovim reads stdpath() from the environment each time it is called, so
-- this fixes Castro's folders first, for Lua and for Neovim itself, then gives the environment back.
local M = {}

--- Castro's settings for this Neovim: what it runs for, and where its plugins are.
---@class castro.Neovim
---@field mode "editor-server"|"install-plugins"|"list-parsers"|"compile-parsers"|"install-mason"|"lock-plugins"|"list-keys"
---@field plugins string the plugin folder, laid out as an XDG data folder
---@field castro { node: string, script: string }? for an editor server, how to run castro
---@field toolsDir string? for an editor server, where tools are installed
---@field languageServers string? for an editor server, the file keeping the language servers you added
---@field workspace { root: string, projectDir: string, projectIdentity: string }? for an editor server, its workspace
---@field logFile string? for an editor server, Castro's log
---@field setAsideDir string? for an editor server, the folder its workspace's set-aside changes live in
---@field idleStopMs integer? for an editor server, how long it stays up unused
---@field keysFile string? for an editor server, the keymap's editor section, which castro keys writes
---@field package string? in "install-mason", the package to install
---@field masonRoot string? in "install-mason", the mason root to install it into
---@field registry string? in "install-mason", the mason registry release to install from
---@field update boolean? in "lock-plugins", whether to move every plugin to its newest allowed version
---@field languages string[]? in "list-parsers", the languages whose parsers to list; all configured ones if empty
---@field sources table<string, string>? in "compile-parsers", each parser's checked source folder
---@field output string? in every mode but "editor-server", the file to write the step's result to, as JSON, once it has
--- finished; the installers of versions before 0.1.1 ask for none in "install-plugins" and "lock-plugins"

---@return castro.Neovim
function M.setup()
  local encoded = vim.env.CASTRO_NEOVIM
  if not encoded then error("Castro's Neovim configuration runs only when castro starts Neovim") end
  local settings = vim.json.decode(encoded)

  local paths = {}
  for _, what in ipairs({ "config", "data", "state", "cache", "log", "run", "config_dirs", "data_dirs" }) do
    paths[what] = vim.fn.stdpath(what)
  end
  local stdpath = vim.fn.stdpath
  ---@diagnostic disable-next-line: duplicate-set-field
  vim.fn.stdpath = function(what)
    local path = paths[what]
    if path == nil then return stdpath(what) end
    return type(path) == "table" and vim.deepcopy(path) or path
  end
  -- Neovim finds its other files through options it set from these folders at startup, except the ShaDa file.
  vim.o.shadafile = vim.fs.joinpath(paths.state, "shada", "main.shada")

  for name, value in pairs(settings.caller) do
    vim.env[name] = value ~= vim.NIL and value or nil
  end
  vim.env.CASTRO_NEOVIM = nil

  settings.caller = nil
  return settings
end

return M
