import { describe, expect, it } from "vitest";
import { withInspectorPort } from "./wrapper.ts";

describe("a run's environment", () => {
	it("opens Node's inspector on a free port, beside the options NODE_OPTIONS has", () => {
		expect(withInspectorPort({}, "node server.js").NODE_OPTIONS).toBe("--inspect-port=0");
		expect(withInspectorPort({ NODE_OPTIONS: "--max-old-space-size=4096" }, "npm run dev").NODE_OPTIONS).toBe(
			"--max-old-space-size=4096 --inspect-port=0",
		);
	});

	it("keeps the inspector a run chooses itself", () => {
		expect(withInspectorPort({ NODE_OPTIONS: "--inspect=9230" }, "node server.js").NODE_OPTIONS).toBe("--inspect=9230");
		expect(withInspectorPort({}, "node --inspect server.js").NODE_OPTIONS).toBeUndefined();
	});
});
