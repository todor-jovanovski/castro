import { describe, expect, it } from "vitest";
import { parseUpdateArgs, piUpdateArgs } from "./update-args.ts";

describe("parseUpdateArgs", () => {
	it("updates Castro alone by default, noting that packages were skipped", () => {
		const update = parseUpdateArgs([]);
		expect(update).toMatchObject({ target: { type: "self" }, defaulted: true, error: undefined });
		expect(piUpdateArgs(update)).toBeUndefined();
	});

	it("reads self and --self as Castro, without the note", () => {
		expect(parseUpdateArgs(["self"])).toMatchObject({ target: { type: "self" }, defaulted: false });
		expect(parseUpdateArgs(["--self"])).toMatchObject({ target: { type: "self" }, defaulted: false });
	});

	it("installs a local build with --from, alone or with packages", () => {
		expect(parseUpdateArgs(["--from", "dist/castro"])).toMatchObject({ target: { type: "self" }, from: "dist/castro" });
		const all = parseUpdateArgs(["--all", "--from", "dist/castro", "--approve"]);
		expect(all).toMatchObject({ target: { type: "all" }, from: "dist/castro" });
		expect(piUpdateArgs(all)).toEqual(["update", "--extensions", "--approve"]);
	});

	it("hands packages and model catalogs to pi", () => {
		expect(piUpdateArgs(parseUpdateArgs(["--extensions", "-na"]))).toEqual(["update", "--extensions", "-na"]);
		expect(piUpdateArgs(parseUpdateArgs(["npm:pi-web-access"]))).toEqual([
			"update",
			"--extension",
			"npm:pi-web-access",
		]);
		expect(piUpdateArgs(parseUpdateArgs(["--extension", "git:example.com/x"]))).toEqual([
			"update",
			"--extension",
			"git:example.com/x",
		]);
		expect(piUpdateArgs(parseUpdateArgs(["--models"]))).toEqual(["update", "--models"]);
	});

	it("reads --self with --extensions as everything, as pi does", () => {
		expect(parseUpdateArgs(["--self", "--extensions"]).target).toEqual({ type: "all" });
		expect(parseUpdateArgs(["self", "--extensions"]).target).toEqual({ type: "all" });
	});

	it("takes pi as a request to explain where pi comes from", () => {
		expect(parseUpdateArgs(["pi"]).target).toEqual({ type: "pi" });
	});

	it("rejects what cannot go together", () => {
		const invalid = [
			["--models", "--all"],
			["--models", "--from", "x"],
			["--extension", "a", "b"],
			["npm:a", "--from", "x"],
			["--extensions", "--from", "x"],
			["--all", "--self"],
			["--force", "--models"],
			["--from"],
			["--from", "a", "--from", "b"],
			["--unknown"],
			["a", "b"],
		];
		for (const args of invalid) expect(parseUpdateArgs(args).error, args.join(" ")).toBeDefined();
	});

	it("notices a request for help", () => {
		expect(parseUpdateArgs(["--help"]).help).toBe(true);
		expect(parseUpdateArgs(["-h"]).help).toBe(true);
	});
});
