// The reproduction check (ADR-0014): built without Castro, pi's patched build script must reproduce the bundle in
// pi's npm package. pi builds that bundle in its monorepo, whose dependency tree differs a little from its installer
// lockfile (the monorepo has supports-color, which debug then bundles), so names and counts must match exactly,
// the self-contained workers byte for byte, and sizes only closely.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { withBuildLock } from "./lock.ts";
import { workDir } from "./paths.ts";
import { preparePiBuild, runPiBuildScript } from "./pi-build.ts";

const TOTAL_SIZE_TOLERANCE = 0.0025;
const FILE_SIZE_TOLERANCE = 0.01;
const FILE_SIZE_SLACK_BYTES = 4096;

const { piVersion, npm, reproduced } = await withBuildLock(() => {
	const piBuild = preparePiBuild();
	const npmBundle = join(piBuild.installDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle");
	const reproducedBundle = join(workDir, `pi-${piBuild.version}`, "reproduction", "bundle");
	rmSync(reproducedBundle, { recursive: true, force: true });
	runPiBuildScript(piBuild, reproducedBundle, { withCastro: false });
	return { piVersion: piBuild.version, npm: bundleFiles(npmBundle), reproduced: bundleFiles(reproducedBundle) };
});
const problems: string[] = [];

for (const name of new Set([...npm.keys(), ...reproduced.keys()])) {
	const npmFiles = npm.get(name) ?? [];
	const reproducedFiles = reproduced.get(name) ?? [];
	if (npmFiles.length !== reproducedFiles.length) {
		problems.push(`${name}: ${npmFiles.length} in pi's npm bundle, ${reproducedFiles.length} reproduced`);
		continue;
	}
	const [npmFile] = npmFiles;
	const [reproducedFile] = reproducedFiles;
	if (npmFiles.length !== 1 || !npmFile || !reproducedFile) continue;
	if (name.endsWith("-worker.js")) {
		if (!npmFile.content.equals(reproducedFile.content)) {
			problems.push(`${name}: the self-contained worker differs from pi's`);
		}
		continue;
	}
	const difference = Math.abs(reproducedFile.size - npmFile.size);
	if (difference > FILE_SIZE_SLACK_BYTES && difference / npmFile.size > FILE_SIZE_TOLERANCE) {
		problems.push(`${name}: ${reproducedFile.size} bytes reproduced, ${npmFile.size} in pi's npm bundle`);
	}
}

const npmTotal = totalSize(npm);
const reproducedTotal = totalSize(reproduced);
const totalDifference = (reproducedTotal - npmTotal) / npmTotal;
if (Math.abs(totalDifference) > TOTAL_SIZE_TOLERANCE) {
	problems.push(`total size: ${reproducedTotal} bytes reproduced, ${npmTotal} in pi's npm bundle`);
}

const fileCount = [...npm.values()].flat().length;
if (problems.length > 0) {
	console.error(`pi ${piVersion}'s patched build script does not reproduce pi's npm bundle:`);
	for (const problem of problems) console.error(`  ${problem}`);
	process.exitCode = 1;
} else {
	console.log(
		`pi ${piVersion}'s patched build script reproduces pi's npm bundle: ${fileCount} files, total size ${(totalDifference * 100).toFixed(3)}% off`,
	);
}

interface BundleFile {
	content: Buffer;
	size: number;
}

/** A bundle's files by name, without esbuild's content hash, which one changed chunk changes in every chunk importing it. */
function bundleFiles(bundle: string): Map<string, BundleFile[]> {
	const files = new Map<string, BundleFile[]>();
	for (const entry of readdirSync(bundle, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		const name = relative(bundle, path).replace(/-[A-Z0-9]{8}\.js$/, ".js");
		const content = readFileSync(path);
		files.set(name, [...(files.get(name) ?? []), { content, size: content.length }]);
	}
	return files;
}

function totalSize(files: Map<string, BundleFile[]>): number {
	return [...files.values()].flat().reduce((total, file) => total + file.size, 0);
}
