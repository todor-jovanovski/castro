import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";

/**
 * The environment castro was started with, before Castro or pi changed any of it, taken as this module loads, which
 * the entry point's first import does.
 */
const startedWith: NodeJS.ProcessEnv = { ...process.env };

/** A copy of the environment castro was started with, which a restart starts it again with. */
export function startingEnvironment(): NodeJS.ProcessEnv {
	return { ...startedWith };
}

/** What each variable Castro sets for this process alone was when castro started, or undefined if it was unset. */
const callersValues = new Map<string, string | undefined>();

/**
 * Sets a variable for Castro and the packages it loads, but not for the commands you and the agent run, which get the
 * value castro was started with back through callersEnvironment.
 */
export function setForThisProcess(name: string, value: string | undefined): void {
	if (!callersValues.has(name)) callersValues.set(name, process.env[name]);
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

/** A copy of env with the values castro was started with for the variables it set for this process alone. */
export function callersEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const restored = { ...env };
	for (const [name, value] of callersValues) {
		if (value === undefined) delete restored[name];
		else restored[name] = value;
	}
	return restored;
}

/**
 * Prepares the process for pi, which reads some of this while its modules load, so it runs before pi is imported.
 */
export function prepareForPi(): void {
	// pi loads its files lazily from here on, so an update must not remove this version, even while an offer to import
	// waits on you.
	recordRunningVersion();
	// What pi's own command line sets before it starts (pi's setupCli, which its package does not export); pi passes the
	// two variables on to commands, so they know an agent runs them.
	process.title = PROCESS_TITLE;
	process.env.PI_CODING_AGENT = "true";
	process.env.AI_AGENT = "pi";
	process.emitWarning = () => {};

	// Castro pins pi, so pi's notice of a newer pi would only mislead.
	setForThisProcess("PI_SKIP_VERSION_CHECK", "1");

	// A castro started from pi, by its bash tool for example, inherits these, and they point at pi's own installation.
	setForThisProcess("PI_PACKAGE_DIR", undefined);
	setForThisProcess("PI_MANAGED_INSTALL_ROOT", undefined);
}
