// A folder's files served over HTTP on a free local port, as a front end's dev server serves them, for the tests of
// the project's browser; addresses under /api/ answer 500, as a broken API would.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve, sep } from "node:path";

export interface StaticServer {
	url: string;
	close(): void;
}

const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", map: "application/json" };

export async function serveFolder(dir: string): Promise<StaticServer> {
	const root = resolve(dir);
	const server = createServer((request, response) => {
		const address = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
		if (address.startsWith("/api/")) return response.writeHead(500).end("boom");
		const path = resolve(root, `.${address === "/" ? "/index.html" : address}`);
		// Only the folder's own files.
		if (!path.startsWith(`${root}${sep}`)) return response.writeHead(404).end();
		try {
			const body = readFileSync(path);
			const type = TYPES[path.slice(path.lastIndexOf(".") + 1)] ?? "text/plain";
			response.writeHead(200, { "content-type": type }).end(body);
		} catch {
			response.writeHead(404).end();
		}
	});
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
	return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() };
}
