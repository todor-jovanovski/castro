// The notice of a newer release (ADR-0021), as pi's own notice of a newer pi, which Castro turns off: an agent starting
// in your terminal checks GitHub at most once a day, in the background so the start never waits, and says when a
// release newer than the current version is out, logging what each check found. PI_SKIP_VERSION_CHECK, pi's switch for
// its notice, turns it off, and pi's offline mode keeps it to what the last check found.
import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { writeFileAtomically } from "../atomic-write.ts";
import { log } from "../log.ts";
import { piRunsOffline } from "../offline.ts";
import { readCastroPackage, thisPackageDir } from "../setup/castro-package.ts";
import { installLayout, readCurrent } from "../setup/install-layout.ts";
import { latestRelease } from "../setup/releases.ts";
import { compareVersions } from "../setup/versions.ts";
import { callersEnvironment } from "./environment.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the last check found: the newest release's version, or null when there was none. */
interface ReleaseCheck {
	checkedAt: string;
	latest: string | null;
}

let started = false;

export function releaseNotice(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (started || ctx.mode !== "tui") return;
		started = true;
		const notify = noticeOnce((message) => ctx.ui.notify(message, "info"));
		checkForRelease(notify).catch((error: Error) =>
			log("update", `checking for a newer release failed: ${error.message}`),
		);
	});
}

/** Says each newer release once. */
function noticeOnce(show: (message: string) => void): (latest: string, current: string) => void {
	let shown: string | undefined;
	return (latest, current) => {
		if (latest === shown || compareVersions(latest, current) <= 0) return;
		shown = latest;
		show(`Castro ${latest} is out; castro update installs it.`);
	};
}

async function checkForRelease(notify: (latest: string, current: string) => void): Promise<void> {
	if (callersEnvironment(process.env).PI_SKIP_VERSION_CHECK) return;
	const layout = installLayout();
	const running = readCastroPackage(thisPackageDir());
	const current = readCurrent(layout);
	// A build run from where it is has nothing to update, and an agent of a version that is no longer current leaves
	// the notice to agents of the current one.
	if (!running.releases || current !== running.build) return;
	const kept = readReleaseCheck(layout.releaseCheck);
	if (kept?.latest) notify(kept.latest, current);
	if (kept && Date.now() - Date.parse(kept.checkedAt) < DAY_MS) return;
	if (piRunsOffline()) return;
	const latest = await latestRelease(running.releases, { signal: AbortSignal.timeout(15_000) });
	const check: ReleaseCheck = { checkedAt: new Date().toISOString(), latest: latest?.version ?? null };
	writeFileAtomically(layout.releaseCheck, `${JSON.stringify(check)}\n`);
	log("update", `an agent checked the releases: ${releaseFound(check.latest, current)}`);
	if (check.latest) notify(check.latest, current);
}

function releaseFound(latest: string | null, current: string): string {
	if (!latest) return "there are none yet";
	return compareVersions(latest, current) > 0
		? `Castro ${latest} is out, newer than ${current}`
		: `the newest, ${latest}, is no newer than ${current}`;
}

function readReleaseCheck(path: string): ReleaseCheck | undefined {
	try {
		const check = JSON.parse(readFileSync(path, "utf8")) as Partial<ReleaseCheck>;
		if (typeof check.checkedAt !== "string" || Number.isNaN(Date.parse(check.checkedAt))) return undefined;
		return { checkedAt: check.checkedAt, latest: typeof check.latest === "string" ? check.latest : null };
	} catch {
		return undefined;
	}
}
