// An npm command for CI's jobs, run again when the network or the registry fails it: npm retries a request until its
// response begins, but not a download that stalls after that, as one did on the npm registry's idle timeout, which
// fails a whole install, nor a response the registry garbled, as one of its signature attestations was.
// node build/npm-retry.ts <npm's arguments>, such as ci --ignore-scripts
// It runs before npm ci, so it uses Node's built-ins alone.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

/** npm's error codes for a network or registry that failed it, which another attempt may find working. */
const NETWORK_ERRORS = new Set([
	"ECONNRESET",
	"ECONNREFUSED",
	"ETIMEDOUT",
	"ENOTFOUND",
	"EAI_AGAIN",
	"EAI_FAIL",
	"ENETUNREACH",
	"EHOSTUNREACH",
	"EPIPE",
	"ERR_SOCKET_TIMEOUT",
	"ECONNECTIONTIMEOUT",
	"EIDLETIMEOUT",
	"ERESPONSETIMEOUT",
	"ETRANSFERTIMEOUT",
	// A response npm could not read, such as one that is not the JSON it asked for.
	"FETCH_ERROR",
]);

/** How long to wait before each further attempt, since the registry garbled the same answer twice within a second. */
const RETRY_AFTER_MS = [15_000, 60_000];

interface NpmResult {
	code: number;
	stderr: string;
}

/** Whether npm failed on the network, or on an error of the registry's own, rather than on what it installs. */
export function failedOnNetwork(stderr: string): boolean {
	const code = /^npm error code (\S+)$/m.exec(stderr)?.[1];
	return code !== undefined && (NETWORK_ERRORS.has(code) || /^E5\d\d$/.test(code));
}

/** Runs npm, passing its output on, and resolves with its exit code and what it wrote to stderr. */
function npm(args: string[]): Promise<NpmResult> {
	return new Promise((resolve, reject) => {
		const child = spawn("npm", args, { stdio: ["ignore", "inherit", "pipe"] });
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
			process.stderr.write(data);
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
	});
}

/** Runs npm until it passes, fails on anything but the network, or has used its attempts, and gives its exit code. */
export async function runWithRetries(
	args: string[],
	run: (args: string[]) => Promise<NpmResult> = npm,
	retryAfterMs: number[] = RETRY_AFTER_MS,
): Promise<number> {
	let result = await run(args);
	for (const wait of retryAfterMs) {
		if (result.code === 0 || !failedOnNetwork(result.stderr)) break;
		console.log(`::warning::npm ${args.join(" ")} failed on the network, so it runs again in ${wait / 1000} s`);
		await sleep(wait);
		result = await run(args);
	}
	return result.code;
}

if (import.meta.main) process.exitCode = await runWithRetries(process.argv.slice(2));
