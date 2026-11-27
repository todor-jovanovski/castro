import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";

/**
 * Prepares the process for pi, which reads some of this while its modules load, so it runs before pi is imported.
 */
export function prepareForPi(): void {
	// pi loads its files lazily from here on, so an update must not remove this version, even while an offer to import
	// waits on you.
	recordRunningVersion();
	const env = process.env;
	// What pi's own command line sets before it starts (pi's setupCli, which its package does not export).
	process.title = PROCESS_TITLE;
	env.PI_CODING_AGENT = "true";
	env.AI_AGENT = "pi";
	process.emitWarning = () => {};

	// Castro pins pi, so pi's notice of a newer pi would only mislead.
	env.PI_SKIP_VERSION_CHECK = "1";

	// A castro started from pi, by its bash tool for example, inherits these, and they point at pi's own installation.
	delete env.PI_PACKAGE_DIR;
	delete env.PI_MANAGED_INSTALL_ROOT;
}
