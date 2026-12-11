-- Editor options, modelled on LazyVim's (Apache-2.0, https://github.com/LazyVim/LazyVim), as ADR-0012 takes it.
local opt = vim.opt

vim.g.mapleader = " "
vim.g.maplocalleader = "\\"

-- Neovim would read a changed file without changes again itself, keeping each cursor on its line number rather than its
-- text; Castro watches the files and reads them again (castro.disk_watch).
opt.autoread = false
opt.autowrite = true
-- Saves, which autosave makes every second you pause (castro.autosave), overwrite the file in place after Neovim's
-- backup of it, rather than rename it away and write a new one, so programs watching the file itself, such as a dev
-- server, keep it, and none finds it missing for a moment.
opt.backupcopy = "yes"
opt.clipboard = "unnamedplus"
opt.completeopt = "menu,menuone,noselect"
opt.conceallevel = 2
opt.confirm = true
opt.cursorline = true
opt.expandtab = true
opt.fillchars = { foldopen = "▾", foldclose = "▸", fold = " ", foldsep = " ", diff = "╱", eob = " " }
opt.foldlevel = 99
opt.foldmethod = "expr"
opt.foldexpr = "v:lua.vim.treesitter.foldexpr()"
opt.foldtext = ""
opt.formatoptions = "jcroqlnt"
opt.grepformat = "%f:%l:%c:%m"
opt.grepprg = "rg --vimgrep"
opt.ignorecase = true
opt.inccommand = "nosplit"
opt.jumpoptions = "view"
opt.laststatus = 3
opt.linebreak = true
opt.list = true
opt.mouse = "a"
opt.number = true
opt.pumblend = 10
opt.pumheight = 10
opt.relativenumber = true
opt.ruler = false
opt.scrolloff = 4
opt.sessionoptions = { "buffers", "curdir", "tabpages", "winsize", "help", "globals", "skiprtp", "folds" }
opt.shiftround = true
opt.shiftwidth = 2
opt.shortmess:append({ W = true, I = true, c = true, C = true })
-- A swap file's ATTENTION prompt would hold every request to the editor server until someone answers it, as when a
-- file is loaded for the agent while a crashed session's swap file is around, so files open without asking.
opt.shortmess:append({ A = true })
opt.showmode = false
opt.sidescrolloff = 8
opt.signcolumn = "yes"
opt.smartcase = true
opt.smartindent = true
opt.smoothscroll = true
opt.spelllang = { "en" }
opt.splitbelow = true
opt.splitkeep = "screen"
opt.splitright = true
opt.tabstop = 2
opt.termguicolors = true
opt.timeoutlen = 300
opt.undofile = true
opt.undolevels = 10000
opt.updatetime = 200
opt.virtualedit = "block"
opt.wildmode = "longest:full,full"
opt.winminwidth = 5
opt.wrap = false
