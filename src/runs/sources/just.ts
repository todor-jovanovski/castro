// just recipes, as just itself reads a justfile, which it does only where just is installed: a recipe that only just
// can run needs just anyway. Private recipes, and those with parameters that have no default, are left out.
import { dirname } from "node:path";
import { shellLine } from "../../shell-quote.ts";
import { type Found, firstLine, found, type RunConfiguration, shown, sourceName } from "../configuration.ts";
import type { Run } from "./run-command.ts";

interface DumpedRecipe {
	name?: string;
	private?: boolean;
	attributes?: unknown[];
	parameters?: { default?: unknown; kind?: string }[];
}

/** The run configurations of one justfile. */
export async function justConfigurations(root: string, file: string, run: Run): Promise<Found> {
	const dumped = await run("just", ["--justfile", file, "--dump", "--dump-format", "json"], dirname(file));
	if (dumped.missing) return found({ problems: [`${shown(root, file)} is left out: just is not installed`] });
	if (dumped.code !== 0) {
		return found({
			problems: [`${shown(root, file)} could not be read: ${firstLine(dumped.stderr) || "just failed"}`],
		});
	}
	let recipes: Record<string, DumpedRecipe>;
	try {
		recipes = (JSON.parse(dumped.stdout) as { recipes?: Record<string, DumpedRecipe> }).recipes ?? {};
	} catch (error) {
		return found({ problems: [`${shown(root, file)} could not be read: ${firstLine(error)}`] });
	}
	const configurations: RunConfiguration[] = [];
	for (const [name, recipe] of Object.entries(recipes)) {
		if (recipe.private || name.startsWith("_") || isPrivate(recipe.attributes)) continue;
		if (recipe.parameters?.some((parameter) => parameter.default == null && parameter.kind !== "star")) continue;
		configurations.push({
			name: sourceName("just", root, file, name),
			source: shown(root, file),
			command: shellLine(["just", "--justfile", file, name]),
			cwd: dirname(file),
			env: {},
			after: [],
		});
	}
	return found({ configurations });
}

function isPrivate(attributes: unknown[] | undefined): boolean {
	return (attributes ?? []).some((attribute) => attribute === "private");
}
