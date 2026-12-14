// Loaded first into js-debug's server (nvim/lua/castro/debug.lua), it ends the server once the editor server that
// started it is gone, as when it crashed or was killed: nvim-dap starts the server in a session of its own and stops it
// only as its debug session closes, and the server reads nothing from its parent that would end with it.
const parent = process.ppid;
setInterval(() => {
	if (process.ppid !== parent) process.exit(0);
}, 1000).unref();
