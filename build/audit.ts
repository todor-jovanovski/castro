// npm run audit: checks the npm packages Castro ships against known vulnerabilities, as the daily audit workflow does:
// Castro's own production dependencies, and pi's, as the installer lockfile its bundle is built from pins them. An
// advisory fails it unless audit-exceptions.json records why it does not reach Castro and until when; an exception
// whose advisory no longer appears is named, so it can go.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { repoDir } from "./paths.ts";

interface Advisory {
	id: string;
	package: string;
	severity: string;
	title: string;
	where: string;
}

interface AuditReport {
	vulnerabilities?: Record<string, { via: (string | { url?: string; title?: string; severity?: string })[] }>;
}

const exceptions = JSON.parse(readFileSync(join(repoDir, "build", "audit-exceptions.json"), "utf8")) as Record<
	string,
	{ package: string; reason: string; until: string }
>;

const places = [
	{ dir: repoDir, args: [] as string[] },
	...readdirSync(join(repoDir, "build", "pi")).map((version) => ({
		dir: join(repoDir, "build", "pi", version, "install-lock"),
		args: ["--package-lock-only"],
	})),
];

const found: Advisory[] = [];
for (const { dir, args } of places) {
	const audit = spawnSync("npm", ["audit", "--omit=dev", "--json", ...args], { cwd: dir, encoding: "utf8" });
	const report = JSON.parse(audit.stdout || "{}") as AuditReport;
	if (!report.vulnerabilities && audit.status !== 0) throw new Error(`npm audit failed in ${dir}:\n${audit.stderr}`);
	for (const [name, vulnerability] of Object.entries(report.vulnerabilities ?? {})) {
		for (const via of vulnerability.via) {
			const id = typeof via === "object" ? /\/(GHSA-[\w-]+)$/.exec(via.url ?? "")?.[1] : undefined;
			if (typeof via !== "object" || !id) continue;
			const where = relative(repoDir, dir) || "Castro's own dependencies";
			found.push({ id, package: name, severity: via.severity ?? "unknown", title: via.title ?? "", where });
		}
	}
}

const unreviewed = found.filter((advisory) => exceptions[advisory.id]?.package !== advisory.package);
const ids = new Set(found.map((advisory) => advisory.id));
const stale = Object.keys(exceptions).filter((id) => !ids.has(id));
for (const advisory of found) {
	const exception = exceptions[advisory.id];
	const state = exception?.package === advisory.package ? `reviewed, until ${exception.until}` : "NOT REVIEWED";
	console.log(
		`${advisory.id} ${advisory.severity} ${advisory.package} in ${advisory.where}: ${advisory.title} (${state})`,
	);
}
for (const id of stale) console.log(`${id} no longer appears, so build/audit-exceptions.json can drop it.`);
if (unreviewed.length > 0) {
	console.error(
		`${unreviewed.length} advisories are not reviewed; fix them, or record in build/audit-exceptions.json why they do not reach Castro.`,
	);
	process.exitCode = 1;
} else {
	console.log(`${found.length} advisories, each reviewed.`);
}
