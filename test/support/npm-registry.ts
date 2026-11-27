import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export interface RegistryPackage {
	name: string;
	version: string;
	scripts?: Record<string, string>;
}

export interface NpmRegistry {
	/** For npm_config_registry. */
	url: string;
	close(): void;
}

/** An npm registry on localhost serving the given packages, each with just a package.json, from dir. */
export async function startNpmRegistry(dir: string, packages: RegistryPackage[]): Promise<NpmRegistry> {
	const tarballs = new Map<string, string>();
	for (const pkg of packages) {
		const packageDir = join(dir, `${pkg.name}-${pkg.version}`, "package");
		mkdirSync(packageDir, { recursive: true });
		writeFileSync(join(packageDir, "package.json"), JSON.stringify(pkg));
		const tarball = join(dir, `${pkg.name}-${pkg.version}.tgz`);
		const tar = spawnSync("/usr/bin/tar", ["-czf", tarball, "-C", join(dir, `${pkg.name}-${pkg.version}`), "package"]);
		if (tar.status !== 0) throw new Error(`Could not pack ${pkg.name}: ${tar.stderr}`);
		tarballs.set(`/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`, tarball);
	}
	const server: Server = createServer((request, response) => {
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		const tarball = tarballs.get(request.url ?? "");
		if (tarball) {
			response.end(readFileSync(tarball));
			return;
		}
		const versions = packages.filter((pkg) => `/${pkg.name}` === request.url);
		if (versions.length === 0) {
			response.statusCode = 404;
			response.end();
			return;
		}
		const name = versions[0]?.name ?? "";
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({
				name,
				"dist-tags": { latest: versions.at(-1)?.version },
				versions: Object.fromEntries(
					versions.map((pkg) => [
						pkg.version,
						{ ...pkg, dist: { tarball: `${base}/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz` } },
					]),
				),
			}),
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() };
}
