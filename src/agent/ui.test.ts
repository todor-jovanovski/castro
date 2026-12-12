import { describe, expect, test } from "vitest";
import { withScheme } from "./ui.ts";

describe("an address the ui tool opens", () => {
	test.each([
		["localhost:5173", "http://localhost:5173"],
		["localhost:5173/login", "http://localhost:5173/login"],
		["127.0.0.1:8080", "http://127.0.0.1:8080"],
		["app.test:3000", "http://app.test:3000"],
		["example.com", "http://example.com"],
		["https://example.com/a", "https://example.com/a"],
		["about:blank", "about:blank"],
		["file:///tmp/a.html", "file:///tmp/a.html"],
	])("%s opens as %s", (given, opened) => {
		expect(withScheme(given)).toBe(opened);
	});
});
