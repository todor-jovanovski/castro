/** Who handles a command line: Castro itself, without loading pi, or pi's own command line. */
export type Route = "version" | "pi";

export function routeCommand(args: readonly string[]): Route {
	if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) return "version";
	return "pi";
}
