/** What castro update and castro rollback run the version that becomes current with, to set up what changes with it. */
export const CURRENT_STEP_COMMAND = "__current";

/** Who handles a command line: Castro itself, without loading pi unless it needs to, or pi's own command line. */
export type Route =
	"version" | "update" | "rollback" | "import" | "doctor" | "sessions" | "history" | "idea" | "current-step" | "pi";

/** Castro's own commands, each routed by its name. */
const COMMANDS = ["update", "rollback", "import", "doctor", "sessions", "history", "idea"] as const;

export function routeCommand(args: readonly string[]): Route {
	const [first] = args;
	if (args.length === 1 && (first === "--version" || first === "-v")) return "version";
	if (first === CURRENT_STEP_COMMAND) return "current-step";
	return COMMANDS.find((command) => command === first) ?? "pi";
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

// Including the resume command Casterm runs after a restart, which must not wait on a question.
const EARLIER_SESSION_FLAGS = new Set(["--session", "--session-id", "--resume", "-r", "--continue", "-c", "--fork"]);

/**
 * Whether a command line pi handles starts a new interactive session, before which Castro may offer an import; going
 * back to an earlier session is no project's first.
 */
export function startsNewInteractiveSession(args: readonly string[]): boolean {
	if (args[0] !== undefined && PI_COMMANDS.has(args[0])) return false;
	return !args.some((arg) => NOT_INTERACTIVE_FLAGS.has(arg) || EARLIER_SESSION_FLAGS.has(arg));
}
