// Where a scene of Castro's terminal UI plays: the built castro in a pseudo-terminal of a size and theme, in a small
// project of its own, with a model that answers from the scene's script, and a painter that takes its pictures.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonObject } from "@earendil-works/pi-ai";
import { packageDir, workDir } from "../../build/paths.ts";
import { AGENT_READY, CastroSandbox, STARTUP_MS } from "../support/sandbox.ts";
import { TerminalSession } from "../support/terminal.ts";
import type { ScreenPainter, TerminalTheme } from "./terminal-image.ts";

/** One reply of a scene's model. */
export interface LookReply {
	/** How long the model takes before it answers. */
	waitMs?: number;
	thinking?: string;
	text?: string;
	calls?: [name: string, args: JsonObject][];
	error?: string;
}

export interface Scene {
	/** The terminal's columns and rows. */
	size?: [number, number];
	replies: LookReply[];
	/** Tokens a second the model writes. */
	speed?: number;
	/** Files of the project besides the usual ones. */
	files?: Record<string, string>;
	/** Files written to Castro's folder before it starts, relative to ~/.castro. */
	settings?: Record<string, string>;
	play: (stage: Stage) => Promise<void>;
}

export const lookDir = join(workDir, "look");

const LOOK_EXTENSION = fileURLToPath(new URL("./look-extension.ts", import.meta.url));

/** The keys a scene presses by name. */
const KEYS = {
	enter: "\r",
	escape: "\x1b",
	up: "\x1b[A",
	down: "\x1b[B",
	right: "\x1b[C",
	left: "\x1b[D",
	tab: "\t",
	space: " ",
	backspace: "\x7f",
	"shift+tab": "\x1b[Z",
	"ctrl+o": "\x0f",
	"ctrl+t": "\x14",
	"ctrl+l": "\x0c",
	"ctrl+g": "\x07",
	"ctrl+c": "\x03",
	"page-down": "\x1b[6~",
	"page-up": "\x1b[5~",
} as const;

const PROJECT: Record<string, string> = {
	"package.json": `${JSON.stringify({ name: "harbor", version: "1.4.0", scripts: { test: "node test.js", dev: "node src/server.ts" } }, null, 2)}\n`,
	"README.md": "# Harbor\n\nServes the keys of a small harbor.\n",
	"src/limit.ts": `export interface Limit {
	calls: number;
	seen: number[];
}

/** Whether a key may call now. */
export function allows(limit: Limit, now: number): boolean {
	const minute = Math.floor(now / 60_000);
	limit.seen = limit.seen.filter((call) => Math.floor(call / 60_000) === minute);
	if (limit.seen.length >= limit.calls) return false;
	limit.seen.push(now);
	return true;
}
`,
	"src/server.ts": `import { allows, type Limit } from "./limit.ts";

const limits = new Map<string, Limit>();

export function handle(key: string, now = Date.now()): number {
	const limit = limits.get(key) ?? { calls: 120, seen: [] };
	limits.set(key, limit);
	return allows(limit, now) ? 200 : 429;
}
`,
	"test.js": `const names = ["allows the first call", "refuses the call over the limit", "slides with the minute", "forgets old calls"];
let at = 0;
console.log("> harbor@1.4.0 test\\n");
const timer = setInterval(() => {
  if (at === names.length) { clearInterval(timer); console.log("\\n4 passing (1.2s)"); return; }
  console.log("  \\u001b[32m✓\\u001b[0m " + names[at++]);
}, Number(process.env.STEP ?? 250));
`,
};

export class Stage {
	readonly #terminal: TerminalSession;
	readonly #painter: ScreenPainter;
	readonly #theme: TerminalTheme;
	readonly #name: string;
	#shots = 0;
	readonly written: string[] = [];

	constructor(terminal: TerminalSession, painter: ScreenPainter, theme: TerminalTheme, name: string) {
		this.#terminal = terminal;
		this.#painter = painter;
		this.#theme = theme;
		this.#name = name;
	}

	type(text: string): void {
		this.#terminal.write(text);
	}

	async press(...keys: (keyof typeof KEYS)[]): Promise<void> {
		for (const key of keys) {
			this.#terminal.write(KEYS[key]);
			await this.wait(60);
		}
	}

	async send(text: string): Promise<void> {
		this.type(text);
		await this.wait(80);
		await this.press("enter");
	}

	wait(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	until(expected: string | RegExp, timeoutMs = 20_000): Promise<string> {
		return this.#terminal.waitForScreen(expected, timeoutMs);
	}

	screen(): string {
		return this.#terminal.screen();
	}

	/** Takes a picture of the screen, named after the scene, with a name of its own or the next number. */
	async shot(name = String(++this.#shots)): Promise<void> {
		const path = join(lookDir, `${this.#name}-${name}.png`);
		await this.#painter.write(this.#terminal.xterm, this.#theme, path);
		this.written.push(path);
	}

	/** Takes pictures over a while, for a motion, and joins them to a GIF where ffmpeg is installed. */
	async film(name: string, ms: number, framesPerSecond = 15): Promise<void> {
		const folder = join(lookDir, `${this.#name}-${name}`);
		rmSync(folder, { recursive: true, force: true });
		mkdirSync(folder, { recursive: true });
		const start = Date.now();
		const every = 1000 / framesPerSecond;
		for (let frame = 0; frame * every < ms; frame++) {
			const early = start + frame * every - Date.now();
			if (early > 0) await this.wait(early);
			await this.#painter.write(
				this.#terminal.xterm,
				this.#theme,
				join(folder, `${String(frame).padStart(4, "0")}.png`),
			);
		}
		const gif = `${folder}.gif`;
		const made = spawnSync("ffmpeg", [
			...["-y", "-loglevel", "error", "-framerate", String(framesPerSecond), "-i", join(folder, "%04d.png")],
			...["-vf", "split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none", gif],
		]);
		this.written.push(made.status === 0 ? gif : folder);
	}
}

/** Plays a scene, and says what pictures it took. */
export async function play(
	name: string,
	scene: Scene,
	theme: TerminalTheme,
	painter: ScreenPainter,
	size?: [number, number],
): Promise<string[]> {
	mkdirSync(lookDir, { recursive: true });
	const sandbox = new CastroSandbox(packageDir);
	const cwd = join(sandbox.home, "projects", "harbor");
	const write = (root: string, files: Record<string, string>) => {
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		}
	};
	write(cwd, { ...PROJECT, ...scene.files });
	const git = (...args: string[]) => execFileSync("git", args, { cwd, env: { ...sandbox.env }, stdio: "ignore" });
	git("init", "-q", "-b", "sliding-limit");
	git("-c", "user.name=look", "-c", "user.email=look@example.com", "add", "-A");
	git("-c", "user.name=look", "-c", "user.email=look@example.com", "commit", "-q", "-m", "Harbor");
	write(join(sandbox.home, ".castro"), {
		"agent/auth.json": JSON.stringify({ "anthropic-look": { type: "api_key", key: "look" } }),
		...scene.settings,
	});
	const script = join(sandbox.root, "look.json");
	writeFileSync(script, JSON.stringify(scene.replies));
	const [cols, rows] = size ?? scene.size ?? [110, 38];
	const terminal = TerminalSession.start(
		process.execPath,
		[
			join(packageDir, "bin", "castro.js"),
			...["-e", LOOK_EXTENSION, "--model", "anthropic-look/claude-opus-5-6", "--thinking", "high"],
		],
		{
			cwd,
			cols,
			rows,
			colors: theme,
			env: {
				...sandbox.env,
				COLORTERM: "truecolor",
				TERM_PROGRAM: "casterm",
				CASTRO_LOOK_SCRIPT: script,
				CASTRO_LOOK_SPEED: String(scene.speed ?? 220),
			},
		},
	);
	const named = [name, ...(theme.name === "dusk" ? [] : [theme.name]), ...(size ? [cols] : [])];
	const stage = new Stage(terminal, painter, theme, named.join("-"));
	try {
		// In a pane too narrow for how full the context is, the commands stand there.
		await terminal.waitForScreen(new RegExp(`${AGENT_READY}|/ commands`), STARTUP_MS);
		await scene.play(stage);
	} catch (error) {
		await stage.shot("failed");
		throw error;
	} finally {
		terminal.dispose();
		await sandbox.dispose();
	}
	return stage.written;
}
