import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	ensureSettingsFile,
	parseSettings,
	readSettings,
	settingsFile,
	settingsTemplate,
} from "./settings.ts";

describe("Castro's settings", () => {
	it("are the defaults without a file", () => {
		const home = mkdtempSync(join(tmpdir(), "castro-settings-"));
		expect(readSettings(home)).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
	});

	it("take what you change, in kebab-case under [handoff]", () => {
		const read = parseSettings("[handoff]\nautomatic = false\nthreshold = 200_000\nidle-threshold = 80_000\n");
		expect(read).toEqual({
			settings: {
				handoff: { automatic: false, threshold: 200_000, idleThreshold: 80_000 },
				history: DEFAULT_SETTINGS.history,
			},
			problems: [],
		});
	});

	it("take how long the history keeps sessions, under [history]", () => {
		const read = parseSettings("[history]\nindex-months = 6\ndelete-sessions-after-months = 24\n");
		expect(read).toEqual({
			settings: { handoff: DEFAULT_SETTINGS.handoff, history: { indexMonths: 6, deleteSessionsAfterMonths: 24 } },
			problems: [],
		});
	});

	it("name what is wrong, and keep the default for it", () => {
		const read = parseSettings(
			'[handoff]\nautomatic = "yes"\nthreshold = 300\nidle_threshold = 90_000\n[history]\nmonths = 3\nindex-months = 0\n[usage]\n',
		);
		expect(read.settings).toEqual(DEFAULT_SETTINGS);
		expect(read.problems).toEqual([
			"handoff.automatic should be true or false; it keeps its default",
			"handoff.threshold = 300 is below the least, 10000 tokens; it keeps its default",
			"handoff.idle_threshold is not a setting Castro knows; it keeps its default",
			"history.months is not a setting Castro knows; it keeps its default",
			"history.index-months should be a whole number of months, 1 or more; it keeps its default",
			"usage is not a setting Castro knows; it keeps its default",
		]);
	});

	it("keep every default when the file is not TOML", () => {
		const read = parseSettings("[handoff\nthreshold = 1");
		expect(read.settings).toEqual(DEFAULT_SETTINGS);
		expect(read.problems).toHaveLength(1);
		expect(read.problems[0]).toMatch(/^line 1, column \d+: .*; Castro uses its defaults$/);
	});

	it("are written as comments alone when the file is missing, which change nothing", () => {
		const home = mkdtempSync(join(tmpdir(), "castro-settings-"));
		ensureSettingsFile(home);
		const text = readFileSync(settingsFile(home), "utf8");
		expect(text).toBe(settingsTemplate());
		expect(text).toContain("# threshold = 300_000");
		expect(text).toContain("# idle-threshold = 100_000");
		expect(text).toContain("# index-months = 12");
		expect(readSettings(home)).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
		// Uncommenting a setting changes it.
		writeFileSync(settingsFile(home), text.replace("# threshold = 300_000", "threshold = 150_000"));
		expect(readSettings(home).settings.handoff.threshold).toBe(150_000);
		// An existing file is yours, and never written again.
		ensureSettingsFile(home);
		expect(readSettings(home).settings.handoff.threshold).toBe(150_000);
	});
});
