-- The plugins Castro's configuration uses, pinned by vim.pack's lockfile, nvim-pack-lock.json (ADR-0012, ADR-0018).
-- castro update installs them once per lockfile, into a folder that every version with that lockfile shares, so an
-- editor server only loads them and never installs, updates or rewrites the lockfile.
local M = {}

local function github(repository) return "https://github.com/" .. repository end

-- Phase 1's plugins; the rest of the starting set comes with the phase that uses it (docs/phase-1-plan.md).
---@type vim.pack.Spec[]
M.specs = {
  { src = github("neovim/nvim-lspconfig"), version = vim.version.range("2") },
  { src = github("seblyng/roslyn.nvim") },
  { src = github("mason-org/mason.nvim"), version = vim.version.range("2") },
  { src = github("saghen/blink.cmp"), version = vim.version.range("1") },
  { src = github("nvim-treesitter/nvim-treesitter"), version = "main" },
  { src = github("folke/snacks.nvim"), version = vim.version.range("2") },
  { src = github("lewis6991/gitsigns.nvim"), version = vim.version.range("2") },
  -- The maintained fork of sindrets/diffview.nvim, which has had no change since June 2024; its module is diffview.
  -- Its tags, such as v0.39, are not versions vim.pack reads, so the lockfile pins its main branch.
  { src = github("dlyongemallo/diffview-plus.nvim"), version = "main" },
  { src = github("stevearc/conform.nvim"), version = vim.version.range("9") },
  { src = github("folke/which-key.nvim"), version = vim.version.range("3") },
  { src = github("rose-pine/neovim"), name = "rose-pine", version = vim.version.range("3") },
  -- Phase 4's debugger (nvim/lua/castro/debug.lua). nvim-dap's last tag, 0.10.0, is from March 2025, and its master
  -- branch is what it supports, so the lockfile pins master.
  { src = github("mfussenegger/nvim-dap"), version = "master" },
  { src = github("igorlfs/nvim-dap-view"), version = vim.version.range("1") },
}

local function name_of(spec) return spec.name or spec.src:match("[^/]+$"):gsub("%.git$", "") end

--- Loads every plugin from the plugin folder castro installed.
---@param plugins string
function M.load(plugins)
  -- vim.pack would take the configuration's lockfile for its own, so :checkhealth would call every plugin missing and
  -- :packupdate would rewrite it; only castro update installs from it, so here vim.pack keeps a lockfile of its own.
  vim.go.packlockfile = vim.fs.joinpath(vim.fn.stdpath("state"), "nvim-pack-lock.json")
  vim.opt.packpath:prepend(vim.fs.joinpath(plugins, "nvim", "site"))
  for _, spec in ipairs(M.specs) do
    vim.cmd.packadd(name_of(spec))
  end
end

local function missing_plugins()
  local installed = {}
  for _, plugin in ipairs(vim.pack.get(nil, { info = false })) do
    if vim.uv.fs_stat(plugin.path) then installed[plugin.spec.name] = true end
  end
  return vim.iter(M.specs):map(name_of):filter(function(name) return not installed[name] end):totable()
end

--- Registers every plugin castro update downloaded at the revision the lockfile pins (src/editor/plugins.ts), with
--- their help tags, failing if any is missing.
function M.install()
  vim.pack.add(M.specs, { confirm = false, load = false })
  local missing = missing_plugins()
  if #missing > 0 then error("Could not install " .. table.concat(missing, ", ")) end
  for _, plugin in ipairs(vim.pack.get(nil, { info = false })) do
    local doc = vim.fs.joinpath(plugin.path, "doc")
    if vim.uv.fs_stat(doc) then pcall(vim.cmd.helptags, { doc, magic = { file = false } }) end
  end
end

--- Brings the lockfile in line with the specs, optionally moving every plugin to its newest allowed version. Used by
--- npm run lock-plugins, on the repository's own configuration.
---@param update boolean?
function M.lock(update)
  vim.pack.add(M.specs, { confirm = false, load = false })
  local wanted = {}
  for _, spec in ipairs(M.specs) do
    wanted[name_of(spec)] = true
  end
  local unwanted = vim
    .iter(vim.pack.get(nil, { info = false }))
    :map(function(plugin) return plugin.spec.name end)
    :filter(function(name) return not wanted[name] end)
    :totable()
  if #unwanted > 0 then vim.pack.del(unwanted, { force = true }) end
  if update then vim.pack.update(nil, { force = true }) end
  local missing = missing_plugins()
  if #missing > 0 then error("Could not install " .. table.concat(missing, ", ")) end
end

return M
