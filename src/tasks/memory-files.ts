// What the Markdown files of ideas and lessons share: a file name made from the title, which no other file in the
// folder has, and the title read back from the file's first heading.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** A title as a file name: lowercase words joined by dashes, cut at a word to a length, or the fallback when empty. */
export function slugOf(title: string, fallback: string, max = 40): string {
	const whole = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	const cut = whole.length > max && whole[max] !== "-" ? whole.slice(0, max).replace(/-[^-]*$/, "") : whole;
	return cut.slice(0, max).replace(/-+$/, "") || fallback;
}

/** A file name for a new file in a folder, from its title, that no file there has. */
export function freeName(dir: string, title: string, fallback: string, max?: number): string {
	const slug = slugOf(title, fallback, max);
	for (let n = 1; ; n++) {
		const name = n === 1 ? slug : `${slug}-${n}`;
		if (!existsSync(join(dir, `${name}.md`))) return name;
	}
}

/** A file's body split into the title of its first line, a `# ` heading or plain text, and the lines below it. */
export function titleAndRest(body: string): { title: string; rest: string[] } {
	const lines = body.trim().split("\n");
	const heading = /^#(?:\s+(.*))?$/.exec(lines[0] ?? "");
	const title = (heading ? (heading[1] ?? "") : (lines[0] ?? "")).trim();
	return { title, rest: lines.slice(1) };
}
