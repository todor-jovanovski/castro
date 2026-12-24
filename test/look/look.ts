// Takes pictures of Castro's terminal UI, to look at it while it is designed: npm run look -- [scene...] [--theme name]
// [--size 80x24] [--list]. Each scene (scenes.ts) runs the castro in dist with a model that answers from a script, so what the
// pictures show is Castro itself. They go to .build/look.
import { relative } from "node:path";
import { repoDir } from "../../build/paths.ts";
import { SCENES } from "./scenes.ts";
import { play } from "./stage.ts";
import { ScreenPainter, THEMES } from "./terminal-image.ts";

const args = process.argv.slice(2);
if (args.includes("--list")) {
	console.log(Object.keys(SCENES).join("\n"));
	process.exit(0);
}
const themeAt = args.indexOf("--theme");
const wanted = themeAt === -1 ? ["dusk"] : args.splice(themeAt, 2)[1]?.split(",");
const sizeAt = args.indexOf("--size");
const given = sizeAt === -1 ? undefined : args.splice(sizeAt, 2)[1]?.split("x").map(Number);
const size = given && ([given[0] ?? 110, given[1] ?? 38] satisfies [number, number]);
const themes = wanted?.[0] === "all" ? THEMES : THEMES.filter((theme) => wanted?.includes(theme.name));
const names = args.length > 0 ? args : Object.keys(SCENES);
const unknown = names.filter((name) => !SCENES[name]);
if (unknown.length > 0 || themes.length === 0) {
	console.error(
		`Unknown ${unknown.length > 0 ? `scene ${unknown.join(", ")}` : `theme ${wanted}`}. Scenes: ${Object.keys(SCENES).join(", ")}. Themes: all, ${THEMES.map((theme) => theme.name).join(", ")}.`,
	);
	process.exit(1);
}

const painter = new ScreenPainter();
let failed = false;
try {
	for (const theme of themes) {
		for (const name of names) {
			const scene = SCENES[name];
			if (!scene) continue;
			try {
				for (const path of await play(name, scene, theme, painter, size)) console.log(relative(repoDir, path));
			} catch (error) {
				failed = true;
				console.error(`${name}: ${(error as Error).message}`);
			}
		}
	}
} finally {
	await painter.close();
}
process.exit(failed ? 1 : 0);
