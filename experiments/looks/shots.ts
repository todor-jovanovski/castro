// Pictures of the looks at the same moments: node experiments/looks/shots.ts [look...] [--theme name] [--size 110x44]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ScreenPainter, THEMES } from "../../test/look/terminal-image.ts";
import { TerminalSession } from "../../test/support/terminal.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
	const at = args.indexOf(name);
	return at === -1 ? fallback : (args.splice(at, 2)[1] ?? fallback);
};
const themeName = option("--theme", "dusk");
const theme = THEMES.find((each) => each.name === themeName);
const [cols = 110, rows = 44] = option("--size", "110x44").split("x").map(Number);
const only = option("--only", "").split(",").filter(Boolean);
const looks = args.length > 0 ? args : ["lamplight", "first"];
const out = fileURLToPath(new URL("../../.build/look/looks", import.meta.url));
mkdirSync(out, { recursive: true });
if (!theme) throw new Error("no such theme");

const painter = new ScreenPainter();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Every picture asked for is taken, so the rest of the session need not play. */
class Enough extends Error {}
for (const look of looks) {
	const wanted = new Set(only);
	const terminal = TerminalSession.start(
		process.execPath,
		[fileURLToPath(new URL("./main.ts", import.meta.url)), look],
		{
			cwd: process.cwd(),
			cols,
			rows,
			colors: theme,
			env: { ...process.env, COLORTERM: "truecolor", TERM_PROGRAM: "casterm" } as Record<string, string>,
		},
	);
	const shot = async (name: string) => {
		if (only.length > 0 && !wanted.delete(name)) return;
		const at = cols === 110 && rows === 44 ? "" : `${cols}x${rows}-`;
		const path = join(out, `${look}-${theme.name === "dusk" ? "" : `${theme.name}-`}${at}${name}.png`);
		await painter.write(terminal.xterm, theme, path);
		console.log(path);
		if (only.length > 0 && wanted.size === 0) throw new Enough();
	};
	const until = (text: string | RegExp) => terminal.waitForScreen(text, 25_000);
	const key = async (data: string) => {
		terminal.write(data);
		await wait(120);
	};
	try {
		await wait(3000);
		await shot("1-home");
		await key("\r");
		await wait(3600);
		await shot("2-thinking");
		await key("\x14");
		await wait(1600);
		await shot("2-thinking-open");
		await key("\x14");
		await wait(3300);
		await key("\x0e");
		await wait(500);
		await shot("3-steps");
		await until(/Where should the times/);
		await wait(500);
		await shot("4-question");
		await key("\x1b[B");
		await key("\t");
		await key("only for the first server");
		await wait(300);
		await shot("5-note");
		await key("\r");
		await key("\x1b[A");
		await key("\r");
		await wait(300);
		await key("1");
		await key("2");
		await wait(300);
		await shot("6-several");
		await key("\r");
		await wait(300);
		await shot("7-review");
		await key("\r");
		await until(/npm test/);
		await wait(1500);
		await shot("8-running");
		await until(/All 5 tests pass/);
		await wait(1300);
		await shot("9-done");
		await key("\x14");
		await wait(300);
		await key("\x1b[5~");
		await key("\x1b[5~");
		await shot("10-open");
		await key("\x1b[6~");
		await key("\x1b[6~");
		await key("\x14");
		await key("/mo");
		await wait(200);
		await shot("11-menu");
		await key("\r");
		await wait(400);
		await shot("12-model");
		await key("\x1b");
		await key("\r");
		await until(/May I make this edit/);
		await wait(500);
		await shot("13-edit");
		await key("\r");
		await until(/Which version is this/);
		await wait(700);
		await shot("14-version");
		await key("\r");
		await until(/git push origin/);
		await wait(900);
		await shot("15-shipped");
		await key("?");
		await wait(400);
		await shot("16-sheet");
	} catch (error) {
		if (error instanceof Enough) continue;
		console.error(`${look}: ${(error as Error).message}`);
		await shot("failed");
	} finally {
		terminal.dispose();
	}
}
await painter.close();
process.exit(0);
