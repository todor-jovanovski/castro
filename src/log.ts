// Castro's log, ~/.castro/logs/castro.log: what Castro did that you cannot see, such as its reports to herdr and what
// an update or an import changed, so a problem can be traced afterwards. It never holds credentials or file contents.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_BYTES = 1024 * 1024;

export function logFile(home: string = homedir()): string {
	return join(home, ".castro", "logs", "castro.log");
}

/**
 * Appends one line, keeping the previous megabyte in castro.log.1; it never throws, so logging cannot break Castro.
 * The home folder is yours unless the caller works for another, as tests do.
 */
export function log(component: string, message: string, home: string = homedir()): void {
	const file = logFile(home);
	try {
		mkdirSync(join(file, ".."), { recursive: true });
		if (sizeOf(file) > MAX_BYTES) renameSync(file, `${file}.1`);
		// Synchronous, so lines written while the process exits are not lost.
		appendFileSync(file, `${new Date().toISOString()} ${process.pid} ${component}: ${message.replaceAll("\n", " ")}\n`);
	} catch {}
}

function sizeOf(file: string): number {
	try {
		return statSync(file).size;
	} catch {
		return 0;
	}
}
