// Films of what moves, as frames beside each other: node experiments/looks/film.ts [name...] [--theme name]
// [--size 110x44]. They go to .build/look/looks/film-<name>.png.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ScreenPainter, screenOf, THEMES } from "../../test/look/terminal-image.ts";
import { TerminalSession } from "../../test/support/terminal.ts";

/** What happens, one after the other: a wait in ms, keys, or a frame that is kept. */
const FRAME = Symbol("frame");
type Film = (number | string | symbol)[];
const every = (ms: number, frames: number): Film => Array.from({ length: frames }, () => [ms, FRAME]).flat();
const pointer = (column: number, line: number) => `\x1b[<35;${column};${line}M`;

const FILMS: Record<string, Film> = {
	open: every(240, 12),
	write: [2600, "Let the", ...every(110, 6)],
	send: [2600, "\r", ...every(110, 6), 500, FRAME, 700, FRAME],
	tasks: [2600, "\x1b[B", ...every(130, 3), "\x1b[B", ...every(130, 2), 400, FRAME],
	pointer: [
		2600,
		...[20, 40, 60, 80, 100].flatMap((column): Film => [pointer(column, 8 + column / 10), 260, FRAME]),
		3200,
		FRAME,
	],
};

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
	const at = args.indexOf(name);
	return at === -1 ? fallback : (args.splice(at, 2)[1] ?? fallback);
};
const themeName = option("--theme", "dusk");
const theme = THEMES.find((each) => each.name === themeName);
const [cols = 110, rows = 44] = option("--size", "110x44").split("x").map(Number);
if (!theme) throw new Error("no such theme");
const out = fileURLToPath(new URL("../../.build/look/looks", import.meta.url));
mkdirSync(out, { recursive: true });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const painter = new ScreenPainter();

for (const name of args.length > 0 ? args : Object.keys(FILMS)) {
	const terminal = TerminalSession.start(process.execPath, [fileURLToPath(new URL("./main.ts", import.meta.url))], {
		cwd: process.cwd(),
		cols,
		rows,
		colors: theme,
		env: { ...process.env, COLORTERM: "truecolor", TERM_PROGRAM: "casterm" } as Record<string, string>,
	});
	await terminal.waitForScreen(/Lamplight/, 10_000);
	const screens = [];
	for (const part of FILMS[name] ?? []) {
		if (typeof part === "number") await wait(part);
		else if (typeof part === "string") terminal.write(part);
		else screens.push(screenOf(terminal.xterm, theme));
	}
	terminal.dispose();
	const frames = screens.map((_, index) => join(out, `film-frame-${index}.png`));
	for (const [index, screen] of screens.entries()) await painter.paint(screen, frames[index] as string);
	const across = frames.length > 8 ? 4 : 3;
	const path = join(out, `film-${name}.png`);
	const inputs = frames.flatMap((frame) => ["-i", frame]);
	const scaled = frames.map(
		(_, index) => `[${index}]scale=${across === 4 ? 500 : 660}:-1,pad=iw+6:ih+6:3:3:black[f${index}]`,
	);
	const places = frames.map((_, index) => {
		const [column, line] = [index % across, Math.floor(index / across)];
		return `${column ? Array(column).fill("w0").join("+") : 0}_${line ? Array(line).fill("h0").join("+") : 0}`;
	});
	const joined = `${frames.map((_, index) => `[f${index}]`).join("")}xstack=inputs=${frames.length}:layout=${places.join("|")}:fill=black`;
	spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...inputs, "-filter_complex", [...scaled, joined].join(";"), path], {
		stdio: "inherit",
	});
	for (const frame of frames) rmSync(frame);
	console.log(path);
}
await painter.close();
process.exit(0);
