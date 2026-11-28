import { describe, expect, it } from "vitest";
import { linkTarget } from "./links.ts";

describe("linkTarget", () => {
	it("takes Castro's own links, percent-encoding included, with their line", () => {
		expect(linkTarget("castro:///tmp/with%20space/na%C3%AFve.md#L12")).toEqual({
			path: "/tmp/with space/naïve.md",
			line: 12,
		});
		expect(linkTarget("castro:///src/main.ts")).toEqual({ path: "/src/main.ts" });
	});

	it("takes file:// links, with a line and column in the ways tools write them", () => {
		expect(linkTarget("file:///src/a.ts#L3C4")).toEqual({ path: "/src/a.ts", line: 3, column: 4 });
		expect(linkTarget("file:///src/a.ts#L3:4")).toEqual({ path: "/src/a.ts", line: 3, column: 4 });
		expect(linkTarget("file:///src/a.ts#7")).toEqual({ path: "/src/a.ts", line: 7 });
		expect(linkTarget("file:///src/a.ts#L10-L20")).toEqual({ path: "/src/a.ts", line: 10 });
		expect(linkTarget("file:///src/a.ts#section")).toEqual({ path: "/src/a.ts" });
		expect(linkTarget("file:///src/a.ts#L0")).toEqual({ path: "/src/a.ts" });
	});

	it("takes a file:// link that names this Mac, as ls --hyperlink writes them, and none that names another", () => {
		expect(linkTarget("file://Your-Mac.local/tmp/a", "Your-Mac.local")).toEqual({ path: "/tmp/a" });
		expect(linkTarget("file://your-mac/tmp/a", "Your-Mac.local")).toEqual({ path: "/tmp/a" });
		expect(linkTarget("file://localhost/tmp/a", "Your-Mac.local")).toEqual({ path: "/tmp/a" });
		expect(linkTarget("file://buildbox/tmp/a", "Your-Mac.local")).toBeUndefined();
	});

	it("takes no other link", () => {
		expect(linkTarget("https://example.com/a.ts")).toBeUndefined();
		expect(linkTarget("not a link")).toBeUndefined();
	});
});
