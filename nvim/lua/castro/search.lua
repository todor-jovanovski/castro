-- The editor's file and text searches, snacks.nvim's file and grep pickers, run Castro's own fd and ripgrep, pinned in
-- its tool lockfile (ADR-0018), never whatever versions your PATH has. snacks.nvim finds them by name on the PATH, so
-- their folders go first on the editor server's PATH once the first search has them installed; the programs it starts
-- from then on, such as a terminal's shell, get them first on theirs too.
local tools = require("castro.tools")

local M = {}

---@type table<string, string> each tool's program, by the tool
local PROGRAMS = { fd = "fd", ripgrep = "rg" }

local ready = false
---@type fun()[] what waits for them
local waiting = {}

--- Runs fn once Castro's fd and ripgrep are on the PATH, installing them first if they are not.
---@param fn fun()
function M.with_tools(fn)
  if ready then return fn() end
  table.insert(waiting, fn)
  if #waiting > 1 then return end
  local pending = vim.tbl_count(PROGRAMS)
  local failed = false
  for name, program in pairs(PROGRAMS) do
    tools.ensure(name, function(folder)
      if folder then
        -- A search after one that failed for the other tool finds this one's folder on the PATH already.
        local bin = vim.fs.dirname(tools.command(name, program)[1])
        if not vim.tbl_contains(vim.split(vim.env.PATH, ":", { plain = true }), bin) then
          vim.env.PATH = bin .. ":" .. vim.env.PATH
        end
      else
        -- castro.tools said why; the next search tries again.
        failed = true
      end
      pending = pending - 1
      if pending > 0 then return end
      local callbacks = waiting
      waiting = {}
      ready = not failed
      if ready then
        for _, callback in ipairs(callbacks) do
          callback()
        end
      end
    end)
  end
end

return M
