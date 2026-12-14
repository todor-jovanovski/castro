// Castro's build of two assemblies of .NET Meteor 6.2.8's debugger (docs/phase-4-plan.md's step 5), which debugs MAUI
// apps on Mono. Castro's tool lockfile pins Meteor's release, the meteor tool, and installing it lays these over it
// (src/editor/tools/install.ts):
//   DotNet.Meteor.Debugger.dll  with an attach request, which connects to an app's debugger agent that runs already or
//                               waits for an app to connect, and a disconnect that leaves an app it attached to running
//                               (meteor/meteor-attach.patch)
//   Mono.Debugging.Soft.dll     which takes an agent's start event without its main thread, as an agent attached to
//                               later sends it (meteor/mono-debugging-vm-start.patch)
// Both build from Meteor's sources at its 6.2.8 tag and its Mono.Debugger fork at the commit that tag pins, each
// archive checked against its SHA-256 in meteor/sources.json, with NuGet's packages restored from nuget.org alone, in
// locked mode against meteor/locks, so each package is checked by its content hash. Meteor's profiling code compiles
// against its release's own assemblies, since the fork of Microsoft's diagnostics tools they come from builds only with
// Microsoft's own build kit and feeds.
//
// node build/meteor-debugger.ts --lock writes meteor/locks again, after a change to the sources or the patches.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { type PinnedFile, readToolLockfile } from "../src/editor/tools/lockfile.ts";
import { downloadVerified } from "../src/setup/runtimes.ts";
import type { NoticedPackage } from "./notices.ts";
import { repoDir, workDir } from "./paths.ts";

const MANIFEST_DIR = join(repoDir, "build", "meteor");
const WORK = join(workDir, "meteor");
/** The assemblies Castro builds, which go over the release's. */
export const METEOR_ASSEMBLIES = ["DotNet.Meteor.Debugger.dll", "Mono.Debugging.Soft.dll"];
const DEBUGGER_PROJECT = join("src", "DotNet.Meteor.Debugger", "DotNet.Meteor.Debugger.csproj");
const TRACE_REFERENCE =
	'<ProjectReference Include="..\\DotNet.Diagnostics\\src\\Tools\\dotnet-trace\\dotnet-trace.csproj" />';
/** The release's assemblies Meteor's profiling code compiles against, in place of the fork it builds them from. */
const RELEASE_REFERENCES = /^(dotnet-trace|System\.CommandLine.*|Microsoft\.Diagnostics\..*)\.dll$/;
const NUGET_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <packageSourceMapping>
    <clear />
  </packageSourceMapping>
  <disabledPackageSources>
    <clear />
  </disabledPackageSources>
</configuration>
`;

interface Sources {
	meteor: PinnedFile;
	monoDebugger: PinnedFile;
}

export interface MeteorBuild {
	/** The folder holding the built assemblies. */
	dir: string;
	notices: NoticedPackage[];
}

/** The two assemblies, built unless a build of the same sources, patches, locks and SDK is kept. */
export async function buildMeteorAssemblies(options: { lock?: boolean } = {}): Promise<MeteorBuild> {
	const sources = JSON.parse(readFileSync(join(MANIFEST_DIR, "sources.json"), "utf8")) as Sources;
	const release = await meteorRelease();
	const sdk = dotnet(["--version"], repoDir).trim();
	const key = createHash("sha256")
		.update(JSON.stringify({ sources, release: release.sha256, sdk }))
		.update(
			manifestFiles()
				.map((file) => `${file}\0${readFileSync(join(MANIFEST_DIR, file), "utf8")}`)
				.join("\0"),
		)
		.digest("hex")
		.slice(0, 16);
	const out = join(WORK, `out-${key}`);
	if (!options.lock && METEOR_ASSEMBLIES.every((name) => existsSync(join(out, name)))) {
		return { dir: out, notices: readNotices(out) };
	}

	const tree = join(WORK, `src-${key}`);
	rmSync(tree, { recursive: true, force: true });
	mkdirSync(tree, { recursive: true });
	const meteor = join(tree, "meteor");
	const monoDebugger = join(meteor, "src", "Mono.Debugger");
	await extract(sources.meteor, meteor);
	rmSync(monoDebugger, { recursive: true, force: true });
	await extract(sources.monoDebugger, monoDebugger);
	applyPatch(meteor, "meteor-attach.patch");
	applyPatch(monoDebugger, "mono-debugging-vm-start.patch");
	writeFileSync(join(meteor, "src", "NuGet.config"), NUGET_CONFIG);
	referenceRelease(join(meteor, DEBUGGER_PROJECT), release.dir);

	const locks = join(MANIFEST_DIR, "locks");
	if (!options.lock) {
		for (const lock of readdirSync(locks)) {
			copyFileSync(
				join(locks, lock),
				join(meteor, lock.replace(/\.packages\.lock\.json$/, "").replaceAll("__", "/"), "packages.lock.json"),
			);
		}
	}
	const built = join(tree, "out");
	dotnet(
		[
			"build",
			join(meteor, DEBUGGER_PROJECT),
			"--configuration",
			"Release",
			"--output",
			built,
			"-p:RestorePackagesWithLockFile=true",
			`-p:RestoreLockedMode=${options.lock ? "false" : "true"}`,
			"-nologo",
		],
		meteor,
	);
	if (options.lock) writeLocks(meteor, locks);

	const staging = `${out}.staging`;
	rmSync(staging, { recursive: true, force: true });
	mkdirSync(staging, { recursive: true });
	for (const name of METEOR_ASSEMBLIES) copyFileSync(join(built, name), join(staging, name));
	writeFileSync(
		join(staging, "notices.json"),
		JSON.stringify([
			notice("DotNet.Meteor", "6.2.8", join(meteor, "LICENSE")),
			notice(
				"Mono.Debugger",
				sources.monoDebugger.url.split("/").at(-1)?.slice(0, 12) ?? "",
				join(monoDebugger, "LICENSE"),
			),
		]),
	);
	rmSync(out, { recursive: true, force: true });
	renameSync(staging, out);
	rmSync(tree, { recursive: true, force: true });
	return { dir: out, notices: readNotices(out) };
}

/** The files of meteor/ the build depends on, in a stable order. */
function manifestFiles(): string[] {
	return readdirSync(MANIFEST_DIR, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(MANIFEST_DIR, join(entry.parentPath, entry.name)))
		.sort();
}

/** Meteor's release, as the tool lockfile pins it, unpacked: its debugger's folder, which the build compiles against. */
async function meteorRelease(): Promise<{ dir: string; sha256: string }> {
	const tool = readToolLockfile(repoDir).tools.meteor;
	if (tool?.source !== "archive") throw new Error("Castro's tool lockfile pins no meteor release");
	// Its assemblies are .NET's own, the same in every Mac's release.
	const file = tool.files["darwin-arm64"];
	const dir = join(WORK, `release-${file.sha256.slice(0, 16)}`);
	if (!existsSync(dir)) {
		mkdirSync(WORK, { recursive: true });
		const archive = `${dir}.zip`;
		await downloadVerified(file.url, archive, file.sha256);
		const staging = `${dir}.staging`;
		rmSync(staging, { recursive: true, force: true });
		mkdirSync(staging);
		run("/usr/bin/unzip", ["-q", archive, "-d", staging], WORK);
		renameSync(staging, dir);
		rmSync(archive, { force: true });
	}
	return { dir: join(dir, file.root), sha256: file.sha256 };
}

/** Downloads a pinned source archive, checks it, and unpacks it into a folder, without its top folder. */
async function extract(source: PinnedFile, to: string): Promise<void> {
	mkdirSync(WORK, { recursive: true });
	const archive = join(WORK, `source-${source.sha256.slice(0, 16)}.tar.gz`);
	if (!existsSync(archive)) {
		await downloadVerified(source.url, `${archive}.download`, source.sha256);
		renameSync(`${archive}.download`, archive);
	}
	mkdirSync(to, { recursive: true });
	run("/usr/bin/tar", ["-xzf", archive, "-C", to, "--strip-components", "1"], WORK);
}

function applyPatch(dir: string, patch: string): void {
	run("/usr/bin/patch", ["-p1", "--forward", "--silent", "--input", join(MANIFEST_DIR, patch)], dir);
}

/** Has the debugger compile against the release's profiling assemblies rather than build them from the fork. */
function referenceRelease(project: string, releaseDir: string): void {
	const text = readFileSync(project, "utf8");
	if (!text.includes(TRACE_REFERENCE))
		throw new Error(`${DEBUGGER_PROJECT} no longer references dotnet-trace's project`);
	const references = readdirSync(releaseDir)
		.filter((name) => RELEASE_REFERENCES.test(name))
		.sort()
		.map(
			(name) =>
				`<Reference Include="${name.slice(0, -".dll".length)}"><HintPath>${join(releaseDir, name)}</HintPath><Private>false</Private></Reference>`,
		);
	writeFileSync(project, text.replace(TRACE_REFERENCE, references.join("\n\t\t")));
}

/** Keeps the lock files a restore wrote, one per project, named by the project's folder. */
function writeLocks(meteor: string, locks: string): void {
	rmSync(locks, { recursive: true, force: true });
	mkdirSync(locks, { recursive: true });
	for (const entry of readdirSync(meteor, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || entry.name !== "packages.lock.json") continue;
		const folder = relative(meteor, entry.parentPath);
		copyFileSync(join(entry.parentPath, entry.name), join(locks, `${folder.replaceAll("/", "__")}.packages.lock.json`));
	}
}

function notice(name: string, version: string, licenseFile: string): NoticedPackage {
	return { name, version, license: "MIT", texts: [["LICENSE", readFileSync(licenseFile, "utf8").trim()]] };
}

function readNotices(out: string): NoticedPackage[] {
	return JSON.parse(readFileSync(join(out, "notices.json"), "utf8")) as NoticedPackage[];
}

function dotnet(args: string[], cwd: string): string {
	const result = spawnSync("dotnet", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			DOTNET_CLI_TELEMETRY_OPTOUT: "1",
			DOTNET_NOLOGO: "1",
			DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
		},
		maxBuffer: 1 << 26,
	});
	if (result.error) {
		throw new Error(`Building Castro needs the .NET SDK, for MAUI's debugger: ${result.error.message}`);
	}
	if (result.status !== 0) {
		const errors = `${result.stdout}\n${result.stderr}`
			.split("\n")
			.filter((line) => / error /.test(line))
			.slice(0, 10);
		throw new Error(
			`dotnet ${args[0]} failed for MAUI's debugger:\n${(errors.length > 0 ? errors : [result.stderr]).join("\n")}`,
		);
	}
	return result.stdout;
}

function run(program: string, args: string[], cwd: string): void {
	const result = spawnSync(program, args, { cwd, encoding: "utf8" });
	if (result.status !== 0)
		throw new Error(`${program} ${args.join(" ")} failed: ${result.stderr || result.error?.message}`);
}

if (import.meta.main) {
	const lock = process.argv.includes("--lock");
	const built = await buildMeteorAssemblies({ lock });
	console.log(`Built ${METEOR_ASSEMBLIES.join(" and ")} into ${relative(repoDir, built.dir)}`);
	if (lock) console.log(`Wrote ${relative(repoDir, join(MANIFEST_DIR, "locks"))}`);
}
