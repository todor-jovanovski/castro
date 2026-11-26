-- Editor server for Castro experiment 3: Roslyn through roslyn.nvim, queried by the agent over RPC.

-- A hit-enter prompt in an attached editor would hold every RPC request until dismissed (experiment 2).
vim.o.messagesopt = "wait:0,history:500"

vim.opt.rtp:prepend(vim.env.CASTRO_EXP3_ROSLYN_NVIM)

local solution = vim.env.CASTRO_EXP3_SOLUTION
require("roslyn").setup({
  choose_target = function(targets)
    return vim.iter(targets):find(function(target) return target == solution end)
  end,
  lock_target = true,
})
-- roslyn.nvim records the chosen solution when a buffer enters a window, which files the agent loads in the
-- background never do: without this, each of them picks the solution nearest to it and starts another server.
require("roslyn.store").set_selected_target(solution)

-- Milliseconds since this editor server started, for the milestones the benchmark reads.
local started = vim.uv.hrtime()
_G.castro = { events = {} }
local function mark(name)
  castro.events[name] = castro.events[name] or (vim.uv.hrtime() - started) / 1e6
end

local project_initialization_complete = require("roslyn.lsp.handlers")["workspace/projectInitializationComplete"]
vim.lsp.config("roslyn", {
  handlers = {
    ["workspace/projectInitializationComplete"] = function(...)
      mark("project_initialization_complete")
      return project_initialization_complete(...)
    end,
  },
})

vim.api.nvim_create_autocmd("LspAttach", {
  callback = function(args)
    local client = vim.lsp.get_clients({ id = args.data.client_id })[1]
    if client and client.name == "roslyn" then mark("attached") end
  end,
})

local function params_for(method, bufnr, line, column)
  local params = { textDocument = { uri = vim.uri_from_bufnr(bufnr) } }
  if method ~= "textDocument/documentSymbol" then
    params.position = { line = line - 1, character = column - 1 }
    params.context = { includeDeclaration = false }
  end
  return params
end

--- Sends an LSP request for a file, without showing it in any window, and returns the result to the caller's
--- channel as a "castro_lsp_result" notification, so neither the caller nor an attached editor waits on it.
--- Positions are 1-based; the column counts UTF-16 code units, as LSP does.
function castro.request(channel, id, method, path, line, column)
  mark("first_request")
  local bufnr = vim.fn.bufadd(path)
  -- Another Neovim with the file open leaves a swap file, and loading would stop at its E325 warning.
  if not vim.api.nvim_buf_is_loaded(bufnr) then vim.bo[bufnr].swapfile = false end
  vim.fn.bufload(bufnr)
  if vim.bo[bufnr].filetype == "" then
    vim.api.nvim_buf_call(bufnr, function() vim.cmd("filetype detect") end)
  end

  local function send()
    local client = vim.lsp.get_clients({ bufnr = bufnr, name = "roslyn" })[1]
    if not client then return false end
    local sent = vim.uv.hrtime()
    client:request(method, params_for(method, bufnr, line, column), function(err, result)
      vim.rpcnotify(channel, "castro_lsp_result", id, {
        error = err and err.message or vim.NIL,
        result = result or vim.NIL,
        ms = (vim.uv.hrtime() - sent) / 1e6,
      })
    end, bufnr)
    return true
  end

  if not send() then
    vim.api.nvim_create_autocmd("LspAttach", { buffer = bufnr, once = true, callback = function() send() end })
  end
end
