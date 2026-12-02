-- The editors attached to the editor server, which autosave, the idle stop, herdr's check, the agents' location line
-- and what waits to tell or ask someone follow. Neovim fires UIEnter and UILeave as an editor attaches and detaches,
-- but not while another autocommand runs and waits, which can be just when an editor detaches, so a check four times
-- a second catches what those events did not say.
local M = {}

local CHECK_EVERY_MS = 250

---@type fun(attached: integer, before: integer)[] called each time the number of attached editors changes
local changes = {}
---@type fun()[] called once, when an editor next attaches
local next_attach = {}
local attached = 0

local function check()
  local now = #vim.api.nvim_list_uis()
  if now == attached then return end
  local before = attached
  attached = now
  for _, callback in ipairs(changes) do
    callback(now, before)
  end
  if now < before then return end
  local waiting = next_attach
  next_attach = {}
  for _, callback in ipairs(waiting) do
    callback()
  end
end

--- Calls back on the main loop each time an editor attaches or detaches, with how many are attached and were before.
---@param callback fun(attached: integer, before: integer)
function M.on_change(callback) table.insert(changes, callback) end

--- Calls back on the main loop once, when an editor next attaches.
---@param callback fun()
function M.on_next_attach(callback) table.insert(next_attach, callback) end

function M.setup()
  attached = #vim.api.nvim_list_uis()
  vim.api.nvim_create_autocmd({ "UIEnter", "UILeave" }, {
    group = vim.api.nvim_create_augroup("castro.editors", {}),
    callback = function() vim.schedule(check) end,
  })
  local timer = assert(vim.uv.new_timer())
  timer:start(CHECK_EVERY_MS, CHECK_EVERY_MS, vim.schedule_wrap(check))
end

return M
