import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { answers, readyLine } from "./readiness.ts";

const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
	for (const socket of sockets.splice(0)) socket.destroy();
	for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

function listening(): Promise<number> {
	const server = createServer((socket) => {
		// The checks hang up as soon as they have their answer.
		socket.on("error", () => {});
		sockets.push(socket);
		socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
	});
	servers.push(server);
	return new Promise((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
	);
}

describe("readyLine", () => {
	it("knows the lines common servers print once they serve", () => {
		for (const line of [
			"      Now listening on: http://localhost:5000",
			"  ➜  Local:   http://localhost:5173/",
			" ✓ Ready in 1204ms",
			"<i> [webpack-dev-server] Project is running at:",
			"Server listening on port 3000",
			"INFO:     Uvicorn running on http://127.0.0.1:8000",
			" * Running on http://127.0.0.1:5000",
			"o.s.b.w.embedded.tomcat.TomcatWebServer  : Tomcat started on port 8080 (http) with context path '/'",
			"com.example.DemoApplication              : Started DemoApplication in 1.87 seconds (process running for 2.1)",
			"Waiting on http://localhost:8081",
		]) {
			expect(readyLine(line, undefined), line).toBe(true);
		}
		expect(readyLine("Building...", undefined)).toBe(false);
	});

	it("takes a run's own pattern instead, and a port or an address tells it nothing", () => {
		expect(readyLine("db-ready", { log: "^db-ready$" })).toBe(true);
		expect(readyLine("Now listening on: http://localhost:5000", { log: "^db-ready$" })).toBe(false);
		expect(readyLine("Now listening on: http://localhost:5000", { port: 5000 })).toBe(false);
	});
});

describe("answers", () => {
	it("says whether a port or an address answers, whatever the answer's status", async () => {
		const port = await listening();
		expect(await answers({ port })).toBe(true);
		expect(await answers({ url: `http://localhost:${port}/health` })).toBe(true);
		const closed = await listening();
		const server = servers.pop();
		await new Promise((resolve) => server?.close(resolve));
		expect(await answers({ port: closed })).toBe(false);
		expect(await answers({ url: `http://127.0.0.1:${closed}/` })).toBe(false);
	});

	it("counts a server whose certificate it does not trust, as a development server's own, as answering", async () => {
		const dir = mkdtempSync(join(tmpdir(), "castro-readiness-"));
		try {
			const made = spawnSync(
				"/usr/bin/openssl",
				["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "1"].concat([
					"-keyout",
					join(dir, "key.pem"),
					"-out",
					join(dir, "cert.pem"),
				]),
				{ encoding: "utf8" },
			);
			expect(made.status, made.stderr).toBe(0);
			const server = createHttpsServer(
				{ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
				(_request, response) => response.end("ok"),
			);
			servers.push(server);
			const port = await new Promise<number>((resolve) =>
				server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
			);
			expect(await answers({ url: `https://localhost:${port}/` })).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
