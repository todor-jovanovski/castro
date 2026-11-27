/** Who handles a command line: Castro itself, without loading pi unless it needs to, or pi's own command line. */
export type Route = "version" | "update" | "rollback" | "import" | "pi";

export function routeCommand(args: readonly string[]): Route {
	if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) return "version";
	if (args[0] === "update") return "update";
	if (args[0] === "rollback") return "rollback";
	if (args[0] === "import") return "import";
	return "pi";
}

const PI_COMMANDS = new Set(["install", "remove", "uninstall", "list", "config", "auth", "mcp"]);
const NOT_INTERACTIVE_FLAGS = new Set([
	"-p",
	"--print",
	"--mode",
	"--help",
	"-h",
	"--version",
	"-v",
	"--export",
	"--list-models",
]);

/** Whether a command line pi handles starts an interactive session, before which Castro may offer an import. */
export function startsInteractiveSession(args: readonly string[]): boolean {
	if (args[0] !== undefined && PI_COMMANDS.has(args[0])) return false;
	return !args.some((arg) => NOT_INTERACTIVE_FLAGS.has(arg));
}
