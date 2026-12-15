-- What a stopped app shows the agent (docs/phase-4-plan.md's step 2): the top of its stack, the locals of a frame or
-- the values of expressions there, each value cut short, strings at 200 characters, collections at 10 items and
-- objects at two levels deep, with a budget of requests, so a probe's hit costs the app milliseconds.
local M = {}

M.STRING_CHARS = 200
M.ITEMS = 10
M.DEPTH = 2
--- How many variables requests one gathering makes at most; values left are shown as the adapter sums them up.
M.REQUESTS = 40
M.FRAMES = 5

---@class castro.Value
---@field name string
---@field value string
---@field type string?
---@field ref integer? its variablesReference, for reading deeper while the app stays stopped
---@field children castro.Value[]?
---@field more integer? how many of its children were left out
---@field error string? why an expression has no value

---@class castro.Frame
---@field name string
---@field path string?
---@field line integer?
---@field id integer

---@alias castro.Request fun(command: string, arguments: table, callback: fun(err: table?, response: table?))

--- Names that only repeat what every value has: the type a C# record keeps of itself, and JavaScript's prototype.
local NOISE = { ["__proto__"] = true, ["EqualityContract"] = true }

---@param text string?
---@return string
function M.cut(text)
  text = text or ""
  if vim.fn.strchars(text) <= M.STRING_CHARS then return text end
  return vim.fn.strcharpart(text, 0, M.STRING_CHARS) .. "…"
end

--- Whether a variable is worth showing.
---@param variable table
local function shown(variable)
  if NOISE[variable.name] then return false end
  -- JavaScript's internal slots, such as [[Prototype]] and a function's [[Scopes]].
  if (variable.name or ""):match("^%[%[") then return false end
  -- Functions, which say nothing of what the code did.
  if variable.type == "function" or variable.type == "Function" then return false end
  -- JavaScript's this outside a method, as in a plain function: Node's global object, or the browser's window.
  if variable.name == "this" and (variable.type == "global" or variable.value == "undefined" or variable.value == "Window") then
    return false
  end
  return true
end

---@param variable table
---@return castro.Value
local function value_of(variable, name)
  local ref = variable.variablesReference
  return {
    name = name or variable.name,
    value = M.cut(variable.value or variable.result),
    type = variable.type ~= "" and variable.type or nil,
    ref = ref and ref > 0 and ref or nil,
  }
end

--- Expands values breadth first, to depth levels below them, within the budget of requests.
---@param request castro.Request
---@param values castro.Value[]
---@param callback fun()
function M.expand(request, values, callback)
  local budget = M.REQUESTS
  local function level(nodes, depth)
    if depth > M.DEPTH or #nodes == 0 then return callback() end
    local pending, next_nodes = 0, {}
    local function settle()
      pending = pending - 1
      if pending == 0 then level(next_nodes, depth + 1) end
    end
    for _, node in ipairs(nodes) do
      if node.ref and budget > 0 then
        budget = budget - 1
        pending = pending + 1
        request("variables", { variablesReference = node.ref }, function(err, response)
          if not err and response then
            local children = vim.tbl_filter(shown, response.variables or {})
            node.children = {}
            for index, child in ipairs(children) do
              if index > M.ITEMS then
                node.more = #children - M.ITEMS
                break
              end
              local value = value_of(child)
              table.insert(node.children, value)
              table.insert(next_nodes, value)
            end
          end
          settle()
        end)
      end
    end
    if pending == 0 then callback() end
  end
  level(values, 1)
end

--- The top frames of a stopped thread.
---@param request castro.Request
---@param thread integer
---@param callback fun(frames: castro.Frame[]?, err: string?)
function M.frames(request, thread, callback)
  request("stackTrace", { threadId = thread, startFrame = 0, levels = 20 }, function(err, response)
    if err or not response then return callback(nil, err and err.message or "no stack") end
    local frames = {}
    for _, frame in ipairs(response.stackFrames or {}) do
      local source = frame.source or {}
      table.insert(frames, {
        id = frame.id,
        name = frame.name,
        path = source.path or source.name,
        line = frame.line and frame.line > 0 and frame.line or nil,
      })
    end
    callback(frames)
  end)
end

--- Whether a scope holds what a frame's code sees of its own, rather than every global.
---@param scope table
local function local_scope(scope)
  if scope.expensive then return false end
  local name = scope.name or ""
  return not (name:match("^Global") or name:match("^Script") or name:match("^Module"))
end

--- The locals of a frame, expanded.
---@param request castro.Request
---@param frame integer
---@param callback fun(values: castro.Value[])
function M.locals(request, frame, callback)
  request("scopes", { frameId = frame }, function(err, response)
    if err or not response then return callback({}) end
    local scopes = vim.tbl_filter(local_scope, response.scopes or {})
    local values, pending = {}, #scopes
    if pending == 0 then return callback({}) end
    local per_scope = {}
    for index, scope in ipairs(scopes) do
      request("variables", { variablesReference = scope.variablesReference }, function(err2, variables)
        per_scope[index] = {}
        if not err2 and variables then
          for _, variable in ipairs(vim.tbl_filter(shown, variables.variables or {})) do
            table.insert(per_scope[index], value_of(variable))
          end
        end
        pending = pending - 1
        if pending > 0 then return end
        for _, list in ipairs(per_scope) do
          vim.list_extend(values, list)
        end
        M.expand(request, values, function() callback(values) end)
      end)
    end
  end)
end

--- The values of expressions in a frame, expanded; one that fails says why.
---@param request castro.Request
---@param frame integer
---@param expressions string[]
---@param callback fun(values: castro.Value[])
function M.evaluate(request, frame, expressions, callback)
  local values, pending = {}, #expressions
  if pending == 0 then return callback({}) end
  for index, expression in ipairs(expressions) do
    request("evaluate", { expression = expression, frameId = frame, context = "watch" }, function(err, response)
      if err or not response then
        values[index] = { name = expression, value = "", error = M.cut(err and err.message or "no value") }
      else
        values[index] = value_of(response, expression)
      end
      pending = pending - 1
      if pending > 0 then return end
      M.expand(request, values, function() callback(values) end)
    end)
  end
end

--- How a language's condition is asked, so it evaluates to a boolean: JavaScript's and Python's by their truthiness.
local AS_BOOLEAN = {
  javascript = function(condition) return "!!(" .. condition .. ")" end,
  python = function(condition) return "bool(" .. condition .. ")" end,
}

--- Whether a condition holds in a frame, as the language's debugger evaluates it.
---@param request castro.Request
---@param frame integer
---@param condition string
---@param language string? the adapter's language, where Castro knows it
---@param callback fun(holds: boolean, err: string?)
function M.holds(request, frame, condition, language, callback)
  local as_boolean = AS_BOOLEAN[language or ""]
  local expression = as_boolean and as_boolean(condition) or condition
  request("evaluate", { expression = expression, frameId = frame, context = "watch" }, function(err, response)
    if err or not response then return callback(false, err and err.message or "no value") end
    -- Python's True.
    callback(vim.trim(response.result or ""):lower() == "true")
  end)
end

return M
