-- Castro's Neovim configuration, which every editor server and attached editor runs (ADR-0012).
local castro = require("castro.environment").setup()

-- A hit-enter prompt in any editor attached to the editor server holds every RPC request until someone dismisses it,
-- so messages never wait for a key.
vim.o.messagesopt = "wait:0,history:500"

local plugins = require("castro.plugins")
if castro.mode == "install-plugins" then return plugins.install() end
if castro.mode == "lock-plugins" then return plugins.lock(castro.update) end

plugins.load(castro.plugins)
