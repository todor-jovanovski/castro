import { parseColor } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { textOf } from "./ink.ts";
import { shellLine } from "./shell.ts";

const [program, rest, between] = ["#0000ff", "#888888", "#444444"].map(parseColor) as [
	ReturnType<typeof parseColor>,
	ReturnType<typeof parseColor>,
	ReturnType<typeof parseColor>,
];
const inks = { program, rest, between };

/** The programs a command is told to run, in its own order. */
const programs = (command: string) =>
	shellLine(command, inks)
		.filter((one) => one.fg === program)
		.map((one) => one.t.trim());

describe("a shell command", () => {
	it("tells the programs it runs apart, on every side of what stands between them", () => {
		expect(programs("npm test | tail -3; git status && make || npx vitest run & wait")).toEqual([
			"npm",
			"tail",
			"git",
			"make",
			"npx",
		]);
		expect(programs('for f in a b; do cat "$f"; done; if grep -q x y; then rm y; fi')).toEqual(["cat", "grep", "rm"]);
		expect(programs("(cd shop && ls) > out.txt; diff <(sort a) <(sort b)")).toEqual(["ls", "diff", "sort", "sort"]);
		expect(programs("size=$(du -sh .)")).toEqual(["du"]);
	});

	it("takes what is quoted, assigned or listed for no program, and finds the one behind sudo or env", () => {
		expect(programs(`grep -E "a; b|c" 'd && e' src 2>&1`)).toEqual(["grep"]);
		expect(programs("CI=1 NAME='a b' npm test")).toEqual(["npm"]);
		expect(programs("names=(one two); at=$((at + (1 * 2))); sort x")).toEqual(["sort"]);
		expect(programs("sudo -n env A=1 launchctl list")).toEqual(["sudo", "env", "launchctl"]);
		expect(programs("ls # and; not; this")).toEqual(["ls"]);
	});

	it("leaves out what only says or prepares something", () => {
		expect(programs('cd shop && echo "--- tests"; set -e; npm test')).toEqual(["npm"]);
	});

	it("loses no letter, whatever it is given", () => {
		for (const command of [
			`echo "it's $(date)" 'open`,
			'printf "%s\\n" "open',
			"a\\ b \\",
			"$ $$ $( `date` ) }{ <<< && || |& ;; & ;",
			"cat <<'EOF' >x 2>&1 &>y",
			"  two  spaces  ",
			"",
		])
			expect(textOf(shellLine(command, inks))).toBe(command);
	});
});
