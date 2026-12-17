// A stand-in for GitHub's web as castro update reads Castro's releases from it (src/setup/releases.ts): the redirect
// from releases/latest to the newest release's tag, and each release's files, which GitHub serves through a redirect
// to its storage too.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface ReleasesServer {
	/** The URL to give castro as CASTRO_RELEASES_URL. */
	url: string;
	/** The path of every request, in order. */
	requests: string[];
	close(): Promise<void>;
}

export async function startReleasesServer(options: {
	repository: string;
	/** The newest release's tag; none means the repository has no release. */
	latestTag?: string;
	/** Each release file, by its tag and name, such as v0.2.0/castro-0.2.0.tar.gz. */
	files?: Record<string, Buffer | string>;
	/** How many requests, from the first, fail as a busy server's do, with 503. */
	failing?: number;
	/** How many downloads of a file, by its tag and name, from the first, lose their connection halfway. */
	dropping?: Record<string, number>;
}): Promise<ReleasesServer> {
	const requests: string[] = [];
	const releases = `/${options.repository}/releases`;
	let failing = options.failing ?? 0;
	const dropping = { ...options.dropping };
	const server = createServer((request, response) => {
		const path = new URL(request.url ?? "/", "http://localhost").pathname;
		requests.push(path);
		if (failing > 0) {
			failing--;
			response.writeHead(503).end("Service Unavailable");
			return;
		}
		if (path === `${releases}/latest`) {
			const location = options.latestTag ? `${releases}/tag/${options.latestTag}` : releases;
			response.writeHead(302, { location: `http://${request.headers.host}${location}` }).end();
			return;
		}
		if (path.startsWith(`${releases}/download/`)) {
			response.writeHead(302, { location: `/storage/${path.slice(`${releases}/download/`.length)}` }).end();
			return;
		}
		const name = decodeURIComponent(path.slice("/storage/".length));
		const file = path.startsWith("/storage/") ? options.files?.[name] : undefined;
		if (file === undefined) {
			response.writeHead(404).end("Not Found");
			return;
		}
		const body = Buffer.from(file);
		response.writeHead(200, { "content-type": "application/octet-stream", "content-length": body.length });
		if ((dropping[name] ?? 0) > 0) {
			dropping[name] = (dropping[name] ?? 0) - 1;
			response.write(body.subarray(0, Math.floor(body.length / 2)), () => response.socket?.destroy());
			return;
		}
		response.end(body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}
