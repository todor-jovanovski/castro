import { describe, expect, it } from "vitest";
import { withDebuggerHooks } from "./wrapper.ts";

const python = { hook: "/castro/debugger/python", meeting: "/tmp/castro-501/debug" };

describe("a run's environment", () => {
	it("opens Node's inspector on a free port, beside the options NODE_OPTIONS has", () => {
		expect(withDebuggerHooks({}, "node server.js", python).NODE_OPTIONS).toBe("--inspect-port=0");
		expect(withDebuggerHooks({ NODE_OPTIONS: "--max-old-space-size=4096" }, "npm run dev", python).NODE_OPTIONS).toBe(
			"--max-old-space-size=4096 --inspect-port=0",
		);
	});

	it("keeps the inspector a run chooses itself", () => {
		expect(withDebuggerHooks({ NODE_OPTIONS: "--inspect=9230" }, "node server.js", python).NODE_OPTIONS).toBe(
			"--inspect=9230",
		);
		expect(withDebuggerHooks({}, "node --inspect server.js", python).NODE_OPTIONS).toBeUndefined();
	});

	it("puts Castro's Python hook first on PYTHONPATH, with the folder where it meets the debugger", () => {
		expect(withDebuggerHooks({}, "python app.py", python)).toMatchObject({
			PYTHONPATH: "/castro/debugger/python",
			CASTRO_DEBUG_DIR: "/tmp/castro-501/debug",
		});
		expect(withDebuggerHooks({ PYTHONPATH: "src:lib" }, "python app.py", python).PYTHONPATH).toBe(
			"/castro/debugger/python:src:lib",
		);
	});
});
