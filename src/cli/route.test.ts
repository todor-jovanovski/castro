import { describe, expect, it } from "vitest";
import { routeCommand } from "./route.ts";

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
});
