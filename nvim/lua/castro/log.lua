-- Castro's log (src/log.ts): what an editor server did that you cannot see, such as stopping or setting aside unsaved
-- changes, without file contents.
local M = {}

---@type string?
local file

---@param settings castro.Neovim
function M.setup(settings) file = settings.logFile end

--- Appends one line, as src/log.ts writes it, to the millisecond; it never fails.
---@param message string
function M.write(message)
  if not file then return end
  pcall(vim.fn.mkdir, vim.fs.dirname(file), "p")
  local handle = io.open(file, "a")
  if not handle then return end
  local seconds, microseconds = vim.uv.gettimeofday()
  local time = os.date("!%Y-%m-%dT%H:%M:%S", seconds) .. string.format(".%03dZ", math.floor(microseconds / 1000))
  handle:write(time, " ", vim.fn.getpid(), " editor: ", (message:gsub("\n", " ")), "\n")
  handle:close()
end

return M
