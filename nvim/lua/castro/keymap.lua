-- The keymap's editor section (ADR-0010): castro keys writes it from Castro's keymap, in Neovim's notation, into a
-- key file (src/keymap/neovim.ts) that this maps in every mode, as an editor server starts and whenever castro keys
-- reloads it over RPC, each key with its action's description for which-key. For castro keys it also lists the keys
-- Neovim and Castro's plugins use in any mode, which a shortcut may take only on purpose.
local log = require("castro.log")

local M = {}

local MODES = { "n", "x", "s", "o", "i", "c", "t" }

---@class castro.KeymapAction
---@field name string
---@field description string
---@field keys string[] in Neovim's notation
---@field shortcuts string[] as the keymap writes them

---@type string?
local file
---@type castro.KeymapAction[]
local actions = {}
---@type string[] the keys the last load mapped
local mapped = {}

--- The key file's actions, as the last load read them.
---@return castro.KeymapAction[]
function M.actions() return actions end

---@return castro.KeymapAction[]
local function read()
  if not file or not vim.uv.fs_stat(file) then return {} end
  local ok, decoded = pcall(function() return vim.json.decode(table.concat(vim.fn.readfile(file), "\n")) end)
  if not ok or type(decoded) ~= "table" or type(decoded.actions) ~= "table" then
    log.write("the key file " .. file .. " could not be read; castro keys writes it again")
    return {}
  end
  return decoded.actions
end

-- The keys that have keys of their own, though a terminal without the Kitty keyboard protocol sends each as a Ctrl
-- chord: Esc as Ctrl+[, Tab as Ctrl+I and Enter as Ctrl+M.
local OWN_KEYS = { Esc = true, Tab = true, CR = true }

--- The other key a mapping of lhs takes too, if any. Neovim maps a Ctrl chord also by the control character it makes,
--- as such a terminal sends it, so <M-C-I> takes <M-Tab> as well, which is Option+Tab, and Esc then Tab typed quickly
--- there; <M-C-[> would take <M-Esc>, two Escs typed quickly.
---@param lhs string
---@return string?
local function also_taken(lhs)
  local other = vim.fn.keytrans(vim.keycode(lhs))
  if other == lhs then return nil end
  local name = other:match("^<.-(%a+)>$")
  return name and OWN_KEYS[name] and other or nil
end

--- The global mappings of key, in the modes the keymap maps, as vim.fn.mapset() takes them.
---@param key string
---@return table[]
local function mappings_of(key)
  local found = {}
  for _, mode in ipairs(MODES) do
    for _, map in ipairs(vim.api.nvim_get_keymap(mode)) do
      if map.lhs == key then table.insert(found, map) end
    end
  end
  return found
end

--- Maps lhs in every mode, and nothing else: mapping a Ctrl chord replaces the mappings of the other key it takes too,
--- and taking that key back removes them, so they are put back.
---@param lhs string
---@param fn fun()
---@param description string
local function map(lhs, fn, description)
  local other = also_taken(lhs)
  local others = other and mappings_of(other) or {}
  vim.keymap.set(MODES, lhs, fn, { desc = description })
  if not other then return end
  -- Only where Neovim made the second mapping: with Shift, as <M-C-S-I>, it makes none.
  for _, mode in ipairs(MODES) do
    pcall(vim.keymap.del, mode, other)
  end
  for _, kept in ipairs(others) do
    vim.fn.mapset(kept)
  end
end

--- Maps the key file's keys in every mode, replacing what the last load mapped; returns how many keys it mapped.
---@return integer
function M.load()
  for _, lhs in ipairs(mapped) do
    for _, mode in ipairs(MODES) do
      pcall(vim.keymap.del, mode, lhs)
    end
  end
  mapped = {}
  actions = read()
  local run = require("castro.actions")
  for _, action in ipairs(actions) do
    if run.has(action.name) then
      for _, lhs in ipairs(action.keys) do
        map(lhs, function() run.run(action.name) end, action.description)
        table.insert(mapped, lhs)
      end
    else
      log.write("the key file names an action this version of Castro does not have, " .. action.name)
    end
  end
  log.write(string.format("mapped %d keys of the keymap's editor section, from %s", #mapped, file or "nowhere"))
  return #mapped
end

---@param settings castro.Neovim
function M.setup(settings)
  file = settings.keysFile
  M.load()
end

-- Which tag prefix in Neovim's index.txt names which mode.
local INDEX_MODES = { i = "insert", v = "visual", c = "command-line", o = "operator-pending", t = "terminal" }

--- The first key of a key sequence as Neovim's documentation writes it, in Neovim's notation: CTRL-W h is <C-W>.
---@param keys string
---@return string?
local function first_documented_key(keys)
  local ctrl = keys:match("^CTRL%-(%S+)")
  if ctrl then
    -- CTRL-<Tab> names a special key, CTRL-\ and CTRL-I a character; written as such, rather than through keytrans(),
    -- which names CTRL-I <Tab>, as a terminal without the Kitty keyboard protocol sends it.
    local name = ctrl:match("^<(.+)>$") or ctrl
    return "<C-" .. (name == "\\" and "Bslash" or name) .. ">"
  end
  local special = keys:match("^(<[^>]+>)")
  if special then return vim.fn.keytrans(vim.keycode(special)) end
  return nil
end

--- Neovim's built-in keys, from the indexes of its documentation: those with a modifier or a special key, since the
--- keymap binds no other.
---@return { lhs: string, by: string }[]
local function builtin_keys()
  local index = vim.fs.joinpath(vim.env.VIMRUNTIME, "doc", "index.txt")
  local taken = {}
  local previous
  for _, line in ipairs(vim.fn.readfile(index)) do
    local tag, keys, description = line:match("^|([^|]+)|%s+(.-)\t+%s*(.*)$")
    if not tag then
      tag, keys = line:match("^|([^|]+)|%s+(%S+)%s*$")
      description = ""
    end
    if tag and keys and not description:match("^not used") then
      local mode = INDEX_MODES[tag:match("^(%a)_")] or "normal"
      local lhs = first_documented_key(keys)
      if lhs and lhs ~= previous then
        table.insert(taken, { lhs = lhs, by = string.format("Neovim's %s in %s mode", keys, mode) })
      end
      previous = lhs
    end
  end
  return taken
end

local MODE_NAMES = {
  n = "normal",
  x = "visual",
  s = "select",
  o = "operator-pending",
  i = "insert",
  c = "command-line",
  t = "terminal",
  l = "language",
}

--- The mappings Neovim's defaults and Castro's configuration and plugins made, in every mode.
---@return { lhs: string, by: string }[]
local function mapped_keys()
  local taken = {}
  for mode, name in pairs(MODE_NAMES) do
    for _, map in ipairs(vim.api.nvim_get_keymap(mode)) do
      local what = map.desc or (type(map.rhs) == "string" and map.rhs ~= "" and map.rhs) or "a mapping"
      table.insert(taken, { lhs = map.lhs, by = string.format("Neovim's %s in %s mode (%s)", map.lhs, name, what) })
    end
  end
  return taken
end

--- The keys Castro's plugins map only where they apply, such as in a picker's window or while completing.
---@return { lhs: string, by: string }[]
local function plugin_keys()
  local taken = {}
  local function add(plugin, where, keys)
    for lhs, value in pairs(keys or {}) do
      if value then
        local key = vim.fn.keytrans(vim.keycode(lhs))
        table.insert(taken, { lhs = key, by = string.format("%s's %s %s", plugin, key, where) })
      end
    end
  end
  local picker = require("snacks.picker.config")
  for _, source in ipairs({ "files", "explorer" }) do
    local config = picker.get({ source = source })
    for _, window in ipairs({ "input", "list", "preview" }) do
      add("snacks.nvim", "in its " .. (source == "explorer" and "explorer" or "picker"), config.win[window].keys)
    end
  end
  -- As blink.cmp's keymap.setup() works them out.
  local blink = require("blink.cmp.config")
  local keymap = require("blink.cmp.keymap")
  add("blink.cmp", "while completing", keymap.get_mappings(blink.keymap, "default"))
  for mode, where in pairs({ cmdline = "while completing a command", term = "while completing in a terminal" }) do
    local config = blink[mode]
    if config.enabled then
      local mode_keymap = vim.deepcopy(config.keymap)
      if config.keymap.preset == "inherit" then
        mode_keymap = vim.tbl_deep_extend("force", blink.keymap, config.keymap)
        mode_keymap.preset = blink.keymap.preset
      end
      add("blink.cmp", where, keymap.get_mappings(mode_keymap, mode))
    end
  end
  return taken
end

--- Every key Neovim or one of Castro's plugins uses in any mode, with what uses it.
---@return { lhs: string, by: string }[]
function M.taken()
  local taken = {}
  vim.list_extend(taken, builtin_keys())
  vim.list_extend(taken, mapped_keys())
  vim.list_extend(taken, plugin_keys())
  return taken
end

return M
