// npm ci for CI's jobs, run once more when the network fails it: npm retries a request until its response begins, but
// not a download that stalls after that, as one did on the npm registry's idle timeout, which fails the whole install.
// node build/npm-ci.ts [npm ci's options]
// It runs before npm ci, so it uses Node's built-ins alone.
import { spawn } from "node:child_process";

/** npm's error codes for a network that failed it, which another attempt may find working. */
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
]);

/** Whether npm failed on the network, or on an error of the registry's own, rather than on what it installs. */
export function failedOnNetwork(stderr: string): boolean {
	const code = /^npm error code (\S+)$/m.exec(stderr)?.[1];
	return code !== undefined && (NETWORK_ERRORS.has(code) || /^E5\d\d$/.test(code));
}

/** Runs npm ci, passing its output on, and resolves with its exit code and what it wrote to stderr. */
function npmCi(options: string[]): Promise<{ code: number; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn("npm", ["ci", ...options], { stdio: ["ignore", "inherit", "pipe"] });
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
			process.stderr.write(data);
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
	});
}

if (import.meta.main) {
	const options = process.argv.slice(2);
	let result = await npmCi(options);
	if (result.code !== 0 && failedOnNetwork(result.stderr)) {
		console.log("::warning::npm ci failed on the network, so it runs once more");
		result = await npmCi(options);
	}
	process.exitCode = result.code;
}
