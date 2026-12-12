-- Castro's Neovim configuration, which every editor server and attached editor runs (ADR-0012).
local castro = require("castro.environment").setup()

-- A hit-enter prompt in any editor attached to the editor server holds every RPC request until someone dismisses it,
-- so messages never wait for a key.
vim.o.messagesopt = "wait:0,history:500"

local plugins = require("castro.plugins")

-- The steps castro runs Neovim for, besides an editor server: each writes its result for castro once it has finished,
-- which is how castro knows it did, and quits, or fails with an error status, so castro never waits on a Neovim that
-- stopped at an error.
local steps = {
  ["install-plugins"] = function() plugins.install() end,
  ["lock-plugins"] = function() plugins.lock(castro.update) end,
  ["list-parsers"] = function()
    plugins.load(castro.plugins)
    local treesitter = require("castro.treesitter")
    local languages = castro.languages and #castro.languages > 0 and castro.languages or treesitter.configured
    return treesitter.closure(languages)
  end,
  ["compile-parsers"] = function()
    plugins.load(castro.plugins)
    return require("castro.treesitter").compile(castro.plugins, castro.sources)
  end,
  ["install-mason"] = function()
    plugins.load(castro.plugins)
    require("castro.added_servers").install(castro)
  end,
  -- What an editor server maps, without Castro's keymap, whose keys castro keys checks against it.
  ["list-keys"] = function()
    require("castro.options")
    plugins.load(castro.plugins)
    require("castro.editing").setup()
    require("castro.attached").setup()
    return require("castro.keymap").taken()
  end,
}
local step = steps[castro.mode]
if step then
  local ok, result = xpcall(step, debug.traceback)
  if not ok then
    io.stderr:write(tostring(result), "\n")
    return vim.cmd.cquit(1)
  end
  -- Whole or not at all, since its being there says the step finished. The installer of an older version, which
  -- installs this one's plugins on castro update, asks for no result of some steps, judging them by the exit status.
  if castro.output then
    local partial = castro.output .. ".partial"
    local file = assert(io.open(partial, "w"))
    file:write(vim.json.encode(result))
    file:close()
    assert(vim.uv.fs_rename(partial, castro.output))
  end
  return vim.cmd.qall({ bang = true })
end

-- An editor server, and the editors attached to it.
require("castro.options")
plugins.load(castro.plugins)
require("castro.log").setup(castro)
require("castro.tools").setup(castro)
require("castro.editors").setup()
require("castro.disk").setup()
require("castro.autosave").setup()
require("castro.disk_watch").setup()
require("castro.set_aside").setup(castro)
require("castro.idle").setup(castro)
require("castro.herdr").setup()
require("castro.attached").setup()
require("castro.treesitter").setup(castro.plugins)
require("castro.treesitter").highlight()
require("castro.editing").setup()
require("castro.csharp").setup(castro)
require("castro.languages").setup()
require("castro.added_servers").setup(castro)
require("castro.request").setup()
require("castro.debug").setup()
require("castro.review").setup()
require("castro.proposed_edit").setup()
require("castro.agents").setup()
require("castro.keymap").setup(castro)
-- Last, so the buffers it restores get everything above, such as their language servers.
require("castro.set_aside").restore()
