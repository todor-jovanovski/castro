// A path as Castro shows it: inside the home folder, starting with ~.
import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";

export function homePath(path: string, home: string = homedir()): string {
	const inside = relative(home, path);
	if (inside === "") return "~";
	return inside && !inside.startsWith(`..${sep}`) && inside !== ".." && !isAbsolute(inside) ? `~/${inside}` : path;
}
