/** Who handles a command line: Castro itself, without loading pi unless it needs to, or pi's own command line. */
export type Route = "version" | "update" | "rollback" | "pi";

export function routeCommand(args: readonly string[]): Route {
	if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) return "version";
	if (args[0] === "update") return "update";
	if (args[0] === "rollback") return "rollback";
	return "pi";
}
