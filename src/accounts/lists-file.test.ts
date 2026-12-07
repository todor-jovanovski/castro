import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { parseSettings, settingsTemplate } from "../settings.ts";
import { withAccountLists } from "./lists-file.ts";

describe("writing the account lists into config.toml", () => {
	it("adds the [accounts] table at the end of a file without one", () => {
		const text = withAccountLists("[handoff]\nthreshold = 200_000\n", {
			default: ["anthropic", "ANTHROPIC_API_KEY"],
			folders: [{ folder: "~/projects/work", accounts: ["work-claude"] }],
		});
		expect(text.startsWith("[handoff]\nthreshold = 200_000\n\n[accounts]\n# The accounts each folder may use")).toBe(
			true,
		);
		expect(text.endsWith('default = ["anthropic", "ANTHROPIC_API_KEY"]\n"~/projects/work" = ["work-claude"]\n')).toBe(
			true,
		);
		expect(parseSettings(text)).toEqual({
			settings: expect.objectContaining({
				accounts: {
					default: ["anthropic", "ANTHROPIC_API_KEY"],
					folders: [{ folder: "~/projects/work", accounts: ["work-claude"] }],
				},
			}),
			problems: [],
		});
	});

	it("writes the lists under the template's comments, which stay", () => {
		const template = settingsTemplate();
		const text = withAccountLists(template, { default: ["anthropic"], folders: [] });
		expect(text).toBe(
			template.replace(
				'# "~/projects/work" = ["work-claude"]\n',
				'# "~/projects/work" = ["work-claude"]\ndefault = ["anthropic"]\n',
			),
		);
	});

	it("changes only the lists' lines, keeping your comments and other tables", () => {
		const before = [
			"[accounts]",
			"# mine",
			'default = ["anthropic"] # the personal one',
			'"~/projects/work" = [',
			'  "work-claude", # first',
			'  "work-openai",',
			"]",
			'"~/old" = ["gone"]',
			"",
			"[history]",
			"index-months = 6",
			"",
		].join("\n");
		const text = withAccountLists(before, {
			default: ["anthropic", "personal-max"],
			folders: [
				{ folder: "~/projects/work", accounts: ["work-openai"] },
				{ folder: "~/projects/client-x", accounts: ["client"] },
			],
		});
		expect(text).toBe(
			[
				"[accounts]",
				"# mine",
				'default = ["anthropic", "personal-max"]',
				'"~/projects/work" = ["work-openai"]',
				'"~/projects/client-x" = ["client"]',
				"",
				"[history]",
				"index-months = 6",
				"",
			].join("\n"),
		);
		expect(parse(text)).toEqual({
			accounts: {
				default: ["anthropic", "personal-max"],
				"~/projects/work": ["work-openai"],
				"~/projects/client-x": ["client"],
			},
			history: { "index-months": 6 },
		});
	});

	it("keeps names with quotes and brackets whole", () => {
		const text = withAccountLists("[accounts]\n", { default: ['models.json: "proxy" [eu]'], folders: [] });
		expect(parse(text)).toEqual({ accounts: { default: ['models.json: "proxy" [eu]'] } });
		const again = withAccountLists(text, { default: ["anthropic"], folders: [] });
		expect(parse(again)).toEqual({ accounts: { default: ["anthropic"] } });
	});
});
