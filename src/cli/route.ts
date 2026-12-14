/** What an editor server runs Castro with to have it do something for it; not meant for people. */
export const EDITOR_STEP_COMMAND = "__editor";

/** What the herdr plugin runs Castro with for its actions, link handler and hooks; not meant for people. */
export const HERDR_STEP_COMMAND = "__herdr";

/** What a run's herdr pane runs: the run wrapper, which runs the run's command in it (src/runs/wrapper.ts). */
export const RUN_STEP_COMMAND = "__run";

/** What a MAUI app's run on a phone runs: it builds, installs, starts and follows the app (src/phone/phone-run.ts). */
export const PHONE_RUN_STEP_COMMAND = "__phone-run";

/** What castro update and castro rollback run the version that becomes current with, to write what changes with it. */
export const CURRENT_STEP_COMMAND = "__current";

/** What installers of versions from before CURRENT_STEP_COMMAND run it as, with `installed`, to write keys alone. */
export const KEYS_STEP_COMMAND = "__keys";

/** Who handles a command line: Castro itself, without loading pi unless it needs to, or pi's own command line. */
export type Route =
	| "version"
	| "update"
	| "rollback"
	| "import"
	| "editor"
	| "doctor"
	| "keys"
	| "sessions"
	| "history"
	| "idea"
	| "editor-step"
	| "herdr-step"
	| "run-step"
	| "phone-run-step"
	| "current-step"
	| "pi";

export function routeCommand(args: readonly string[]): Route {
	if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) return "version";
	if (args[0] === "update") return "update";
	if (args[0] === "rollback") return "rollback";
	if (args[0] === "import") return "import";
	if (args[0] === "editor") return "editor";
	if (args[0] === "doctor") return "doctor";
	if (args[0] === "keys") return "keys";
	if (args[0] === "sessions") return "sessions";
	if (args[0] === "history") return "history";
	if (args[0] === "idea") return "idea";
	if (args[0] === EDITOR_STEP_COMMAND) return "editor-step";
	if (args[0] === HERDR_STEP_COMMAND) return "herdr-step";
	if (args[0] === RUN_STEP_COMMAND) return "run-step";
	if (args[0] === PHONE_RUN_STEP_COMMAND) return "phone-run-step";
	if (args[0] === CURRENT_STEP_COMMAND) return "current-step";
	if (args[0] === KEYS_STEP_COMMAND) return "current-step";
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

// Including the resume command herdr runs after a restart, which must not wait on a question.
const EARLIER_SESSION_FLAGS = new Set(["--session", "--session-id", "--resume", "-r", "--continue", "-c", "--fork"]);

/**
 * Whether a command line pi handles starts a new interactive session, before which Castro may offer an import; going
 * back to an earlier session is no project's first.
 */
export function startsNewInteractiveSession(args: readonly string[]): boolean {
	if (args[0] !== undefined && PI_COMMANDS.has(args[0])) return false;
	return !args.some((arg) => NOT_INTERACTIVE_FLAGS.has(arg) || EARLIER_SESSION_FLAGS.has(arg));
}
