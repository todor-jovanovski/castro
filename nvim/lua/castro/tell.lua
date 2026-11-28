-- Says something in the editor, once one is attached if none is yet, as when the editor server has just started or
-- works for an agent alone.
---@param message string
---@param level integer
return function(message, level)
  if #vim.api.nvim_list_uis() > 0 then return vim.notify(message, level) end
  vim.api.nvim_create_autocmd("UIEnter", {
    group = vim.api.nvim_create_augroup("castro.tell", { clear = false }),
    once = true,
    callback = function() vim.schedule(function() vim.notify(message, level) end) end,
  })
end
