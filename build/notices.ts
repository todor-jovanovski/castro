// The license notices of every package whose code Castro's package carries: those pi's installer lockfile installs,
// which pi's build script bundles from and the package's node_modules copies from, and Castro's own production
// dependencies. Each license asks that its notice ship with copies of the code, and a package bundled into one file
// keeps no license file of its own, so they are collected into THIRD-PARTY-NOTICES.md.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface LockfileEntry {
	version?: string;
	license?: string;
	dev?: boolean;
	link?: boolean;
}

export interface NoticedPackage {
	name: string;
	version: string;
	license: string;
	/** The texts of its license and notice files, by file name. */
	texts: [string, string][];
}

/** License, notice and copying files, whatever their case and extension. */
const NOTICE_FILE = /^(licen[cs]e|copying|notice)([-._].*)?$/i;

/** Every non-development package an npm install holds, as its lockfile lists them. */
function installedPackages(installDir: string): NoticedPackage[] {
	const lockfile = JSON.parse(readFileSync(join(installDir, "package-lock.json"), "utf8")) as {
		packages: Record<string, LockfileEntry>;
	};
	const found: NoticedPackage[] = [];
	for (const [lockPath, entry] of Object.entries(lockfile.packages)) {
		if (lockPath === "" || entry.dev || entry.link) continue;
		const dir = join(installDir, lockPath);
		// Optional packages for other platforms are listed but not installed, so the bundle cannot hold them.
		if (!existsSync(join(dir, "package.json"))) continue;
		const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
			name?: string;
			version?: string;
			license?: unknown;
			licenses?: unknown;
		};
		const name = manifest.name ?? lockPath.slice(lockPath.lastIndexOf("node_modules/") + "node_modules/".length);
		const license = licenseOf(manifest) ?? entry.license;
		if (!license) throw new Error(`${name}, which Castro's package carries, names no license`);
		const texts = readdirSync(dir)
			.filter((file) => NOTICE_FILE.test(file))
			.sort()
			.map((file): [string, string] => [file, readFileSync(join(dir, file), "utf8").trim()]);
		found.push({ name, version: manifest.version ?? entry.version ?? "", license, texts });
	}
	return found;
}

function licenseOf(manifest: { license?: unknown; licenses?: unknown }): string | undefined {
	if (typeof manifest.license === "string") return manifest.license;
	if (typeof manifest.license === "object" && manifest.license !== null) {
		const { type } = manifest.license as { type?: unknown };
		if (typeof type === "string") return type;
	}
	if (Array.isArray(manifest.licenses)) {
		const types = manifest.licenses
			.map((entry) => (entry as { type?: unknown }).type)
			.filter((type): type is string => typeof type === "string");
		if (types.length > 0) return types.join(" OR ");
	}
	return undefined;
}

/**
 * THIRD-PARTY-NOTICES.md for the packages of these npm installs, each package once. pi's packages ship no license file,
 * so pi's own, from its repository at the pinned tag, stands for theirs.
 */
export function thirdPartyNotices(
	installDirs: readonly string[],
	piLicense: string,
	others: readonly NoticedPackage[] = [],
): string {
	const packages = new Map<string, NoticedPackage>(others.map((other) => [`${other.name}@${other.version}`, other]));
	for (const dir of installDirs) {
		for (const found of installedPackages(dir)) {
			if (found.name.startsWith("@earendil-works/") && found.texts.length === 0) {
				found.texts.push(["LICENSE, from pi's repository", piLicense.trim()]);
			}
			packages.set(`${found.name}@${found.version}`, found);
		}
	}
	const sections = [...packages.values()]
		.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
		.map(({ name, version, license, texts }) => {
			const body =
				texts.length > 0
					? texts.map(([file, text]) => `${file}:\n\n\`\`\`\`text\n${text}\n\`\`\`\``).join("\n\n")
					: `It ships no license file; its package names ${license}.`;
			return `## ${name} ${version}\n\nLicense: ${license}\n\n${body}\n`;
		});
	return `# Third-party notices

Castro's package carries code from the packages below, each under its own license, whose files follow its name.
Castro itself is under the MIT license in LICENSE.
Node, Neovim, the Neovim plugins and the tools Castro configures are not part of the package: installing Castro downloads each from its own project, under its own license.

${sections.join("\n")}`;
}
