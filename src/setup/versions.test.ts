import { describe, expect, it } from "vitest";
import { bumpVersion, compareVersions, parseVersion } from "./versions.ts";

describe("Castro's versions", () => {
	it("are read from a release, a tag or a local build", () => {
		expect(parseVersion("0.2.0")).toEqual([0, 2, 0]);
		expect(parseVersion("v1.10.3")).toEqual([1, 10, 3]);
		expect(parseVersion("0.2.0+3c87861.dirty.20261201T104512")).toEqual([0, 2, 0]);
		expect(parseVersion("0.2")).toBeUndefined();
		expect(parseVersion("0.2.0-beta.1")).toBeUndefined();
	});

	it("order by number, and a local build counts as its version", () => {
		expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
		expect(compareVersions("0.2.0", "1.0.0")).toBeLessThan(0);
		expect(compareVersions("0.2.0+3c87861", "0.2.0")).toBe(0);
		expect(() => compareVersions("0.2.0", "latest")).toThrow("Cannot compare");
	});

	it("bump one part, resetting those after it", () => {
		expect(bumpVersion("0.2.3", "patch")).toBe("0.2.4");
		expect(bumpVersion("0.2.3", "minor")).toBe("0.3.0");
		expect(bumpVersion("0.2.3", "major")).toBe("1.0.0");
	});
});
