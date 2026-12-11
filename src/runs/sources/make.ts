// Makefile targets: the explicit rules of a project's Makefiles, as make would run them from the Makefile's folder.
// Special targets such as .PHONY, pattern rules and targets made of variables are left out.
import { basename, dirname } from "node:path";
import { shellLine } from "../../shell-quote.ts";
import { type Found, found, type RunConfiguration, shown, sourceName } from "../configuration.ts";

/** The names make looks for in a folder, in its order. */
const DEFAULT_NAMES = ["GNUmakefile", "makefile", "Makefile"];

/** The run configurations of one Makefile. */
export function makeConfigurations(root: string, file: string, text: string): Found {
	const configurations: RunConfiguration[] = [];
	const seen = new Set<string>();
	const named = DEFAULT_NAMES.includes(basename(file)) ? [] : ["-f", basename(file)];
	for (const target of makeTargets(text)) {
		if (seen.has(target)) continue;
		seen.add(target);
		configurations.push({
			name: sourceName("make", root, file, target),
			source: shown(root, file),
			command: shellLine(["make", ...named, target]),
			cwd: dirname(file),
			env: {},
			after: [],
		});
	}
	return found({ configurations });
}

/** The explicit targets of a Makefile's rules, in the order they appear. */
export function makeTargets(text: string): string[] {
	const targets: string[] = [];
	let inDefine = false;
	let continued = false;
	for (const raw of text.split("\n")) {
		const line = raw.replace(/\r$/, "");
		const wasContinued = continued;
		continued = /\\$/.test(line);
		if (wasContinued) continue;
		if (/^\s*define\b/.test(line)) inDefine = true;
		if (inDefine) {
			if (/^\s*endef\b/.test(line)) inDefine = false;
			continue;
		}
		if (/^[\t ]/.test(line) || line.startsWith("#")) continue;
		const rule = /^([^#=:]+?)\s*::?(?!=)/.exec(line);
		if (!rule?.[1] || /^\s*(export|override|unexport|private)\b/.test(rule[1])) continue;
		for (const target of rule[1].trim().split(/\s+/)) {
			if (target.startsWith(".") || target.includes("%") || target.includes("$")) continue;
			targets.push(target);
		}
	}
	return targets;
}
