-- Castro's Neovim configuration, which every editor server and attached editor runs.

-- A hit-enter prompt in any editor attached to the editor server holds every RPC request until someone dismisses it,
-- so messages never wait for a key.
vim.o.messagesopt = "wait:0,history:500"
