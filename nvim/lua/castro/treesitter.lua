-- Tree-sitter parsers, compiled by nvim-treesitter into the plugin folder they belong to (ADR-0018). nvim-treesitter
-- downloads each parser's source unchecked, so Castro downloads it instead, checks it against the tool lockfile and
-- hands nvim-treesitter the folder; nvim-treesitter then only compiles it and adds its queries.
local M = {}

-- The parsers castro update compiles, following LazyVim's, with those of the languages Castro configures; any other
-- is compiled the first time a file of its type opens.
M.configured = {
  "bash",
  "c",
  "c_sharp",
  "css",
  "diff",
  "dockerfile",
  "html",
  "javascript",
  "jsdoc",
  "json",
  "lua",
  "luadoc",
  "luap",
  "markdown",
  "markdown_inline",
  "printf",
  "python",
  "query",
  "regex",
  "sql",
  "toml",
  "tsx",
  "typescript",
  "vim",
  "vimdoc",
  "xml",
  "yaml",
}

local function install_dir(plugins) return vim.fs.joinpath(plugins, "nvim", "site") end

---@type table<string, integer[]|false> the buffers waiting for a parser being compiled, or false if it failed
local compiling = {}

--- Highlights a buffer with its parser, and indents with it where nvim-treesitter has indent queries.
local function start(buffer, language)
  if not vim.api.nvim_buf_is_valid(buffer) or not pcall(vim.treesitter.start, buffer, language) then return end
  if vim.treesitter.query.get(language, "indents") then
    vim.bo[buffer].indentexpr = "v:lua.require'nvim-treesitter'.indentexpr()"
  end
end

--- Compiles a language's parser the first time a file of its type opens, in castro, then starts it in the buffers
--- of that type that waited.
local function compile(buffer, language)
  if compiling[language] == false then return end
  if compiling[language] then return table.insert(compiling[language], buffer) end
  compiling[language] = { buffer }
  vim.notify("Compiling the Tree-sitter parser for " .. language, vim.log.levels.INFO)
  require("castro.tools").run_castro({ "compile-parsers", language }, function(_, err)
    local buffers = compiling[language]
    if err then
      compiling[language] = false
      return vim.notify("Could not compile the Tree-sitter parser for " .. language .. ": " .. err, vim.log.levels.ERROR)
    end
    compiling[language] = nil
    if not vim.treesitter.language.add(language) then return end
    for _, waiting in ipairs(buffers) do
      start(waiting, language)
    end
  end)
end

--- Makes the parsers compiled into the plugin folder, and their queries, available.
---@param plugins string
function M.setup(plugins) require("nvim-treesitter").setup({ install_dir = install_dir(plugins) }) end

--- Highlights every file whose language has a parser, compiling the parser on first use when Castro pins its source.
function M.highlight()
  local pinned = require("castro.tools").parsers()
  vim.api.nvim_create_autocmd("FileType", {
    group = vim.api.nvim_create_augroup("castro.treesitter", {}),
    callback = function(event)
      local language = vim.treesitter.language.get_lang(event.match)
      if not language then return end
      if vim.treesitter.language.add(language) then return start(event.buf, language) end
      if pinned[language] then compile(event.buf, language) end
    end,
  })
end

--- The parsers to compile for these languages: they and every one they require, among those with a source.
---@param languages string[]
---@return string[]
function M.closure(languages)
  local parsers = require("nvim-treesitter.parsers")
  local seen, compiled = {}, {}
  local function visit(language)
    if seen[language] then return end
    seen[language] = true
    local parser = parsers[language]
    if not parser then error("nvim-treesitter knows no parser for " .. language) end
    for _, required in ipairs(parser.requires or {}) do
      visit(required)
    end
    if parser.install_info then table.insert(compiled, language) end
  end
  for _, language in ipairs(languages) do
    visit(language)
  end
  table.sort(compiled)
  return compiled
end

--- Compiles parsers from the sources castro checked, into the plugin folder, and says which failed.
---@param plugins string
---@param sources table<string, string> each parser's checked source folder
---@return string[] failed
function M.compile(plugins, sources)
  M.setup(plugins)
  -- nvim-treesitter reloads its parser table before installing, then lets this event change it.
  vim.api.nvim_create_autocmd("User", {
    pattern = "TSUpdate",
    callback = function()
      local parsers = require("nvim-treesitter.parsers")
      for language, source in pairs(sources) do
        local info = parsers[language].install_info
        info.path, info.url, info.branch = source, nil, nil
      end
    end,
  })
  local languages = vim.tbl_keys(sources)
  require("nvim-treesitter").install(languages, { force = true }):wait(30 * 60 * 1000)
  return vim.tbl_filter(function(language)
    return not vim.uv.fs_stat(vim.fs.joinpath(install_dir(plugins), "parser", language .. ".so"))
  end, languages)
end

return M
