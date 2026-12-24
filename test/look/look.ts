// Takes pictures of Castro's terminal UI, to look at it while it is designed: npm run look -- [scene...] [--theme name]
// [--list]. Each scene (scenes.ts) runs the castro in dist with a model that answers from a script, so what the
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
				for (const path of await play(name, scene, theme, painter)) console.log(relative(repoDir, path));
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
