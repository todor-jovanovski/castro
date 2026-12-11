import { describe, expect, it } from "vitest";
import { routeCommand, startsNewInteractiveSession } from "./route.ts";

describe("routeCommand", () => {
	it("answers --version and -v itself", () => {
		expect(routeCommand(["--version"])).toBe("version");
		expect(routeCommand(["-v"])).toBe("version");
	});

	it("hands everything else to pi", () => {
		expect(routeCommand([])).toBe("pi");
		expect(routeCommand(["install", "npm:pi-web-access"])).toBe("pi");
		expect(routeCommand(["--model", "faux/echo", "-p", "--version"])).toBe("pi");
	});

	it("routes Castro's own commands to Castro", () => {
		expect(routeCommand(["update", "--from", "dist/castro"])).toBe("update");
		expect(routeCommand(["rollback"])).toBe("rollback");
		expect(routeCommand(["import", "--list"])).toBe("import");
		expect(routeCommand(["editor"])).toBe("editor");
		expect(routeCommand(["editor", "src/main.ts:12"])).toBe("editor");
		expect(routeCommand(["doctor"])).toBe("doctor");
		expect(routeCommand(["keys", "--list"])).toBe("keys");
		expect(routeCommand(["sessions"])).toBe("sessions");
		expect(routeCommand(["history", "--all", "connection reset"])).toBe("history");
		expect(routeCommand(["idea", "--general", "A dark mode"])).toBe("idea");
		expect(routeCommand(["__current"])).toBe("current-step");
		expect(routeCommand(["__keys", "installed"])).toBe("current-step");
		expect(routeCommand(["__editor", "ensure-tools", "ruff"])).toBe("editor-step");
		expect(routeCommand(["__herdr", "tidy"])).toBe("herdr-step");
		expect(routeCommand(["__run"])).toBe("run-step");
	});
});

describe("startsNewInteractiveSession", () => {
	it("is true for castro alone, a model or a first message", () => {
		expect(startsNewInteractiveSession([])).toBe(true);
		expect(startsNewInteractiveSession(["--model", "anthropic/claude", "Fix the build"])).toBe(true);
	});

	it("is false for pi's commands, runs without the interactive mode, and earlier sessions", () => {
		const others = [
			["install", "npm:x"],
			["-p", "hi"],
			["--mode", "json"],
			["--help"],
			["--session", "/s.jsonl"],
			["-c"],
		];
		for (const args of others) expect(startsNewInteractiveSession(args), args.join(" ")).toBe(false);
	});
});
