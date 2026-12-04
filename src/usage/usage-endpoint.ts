// Anthropic's usage endpoint, which Claude Code's /usage reads a subscription's limit windows from: agents ask it when
// what all of them learned is a few minutes old, one at a time, by recording that they asked, and leave it alone for a
// while after it refused or failed.
import { log } from "../log.ts";
import {
	type ProviderLimits,
	readProviderLimits,
	windowsFromUsageEndpoint,
	writeProviderLimits,
} from "./limit-windows.ts";

export const USAGE_ENDPOINT = "https://api.anthropic.com/api/oauth/usage";
/** How old the shared numbers may grow before an agent asks the usage endpoint again. */
export const STALE_MS = 5 * 60 * 1000;
const ENDPOINT_TIMEOUT_MS = 10_000;
/** How long no agent asks again after the endpoint refused, or failed. */
const QUIET_AFTER_REFUSAL_MS = 30 * 60 * 1000;
const QUIET_AFTER_FAILURE_MS = 10 * 60 * 1000;

export interface AskOptions {
	home: string;
	/** The subscription login's access token, which pi refreshes as it needs to. */
	token: () => Promise<string | undefined>;
	userAgent: string;
	fetch?: typeof fetch;
	now?: () => number;
}

/** Whether the shared numbers are stale enough, and the endpoint not asked lately, for an agent to ask it. */
export function isDue(known: ProviderLimits | undefined, now: number): boolean {
	if (known && now - known.updated < STALE_MS) return false;
	if (known?.checked && now - known.checked < STALE_MS) return false;
	return !(known?.quietUntil && now < known.quietUntil);
}

/** Asks the endpoint if it is due, and shares what it answers; says whether it learned new numbers. */
export async function askUsageEndpoint(options: AskOptions): Promise<boolean> {
	const { home, token, userAgent } = options;
	const now = options.now ?? Date.now;
	const known = readProviderLimits("anthropic", home);
	if (!isDue(known, now())) return false;
	// Claimed first, so the other agents leave it to this one.
	const claimed: ProviderLimits = {
		provider: "anthropic",
		windows: known?.windows ?? [],
		updated: known?.updated ?? 0,
		source: known?.source ?? "usage endpoint",
		checked: now(),
	};
	writeProviderLimits(claimed, home);
	try {
		const accessToken = await token();
		if (!accessToken) return false;
		const response = await (options.fetch ?? fetch)(USAGE_ENDPOINT, {
			headers: {
				authorization: `Bearer ${accessToken}`,
				"anthropic-beta": "oauth-2025-04-20",
				"user-agent": userAgent,
			},
			signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS),
		});
		if (!response.ok) {
			const quiet = response.status === 429 ? QUIET_AFTER_REFUSAL_MS : QUIET_AFTER_FAILURE_MS;
			writeProviderLimits({ ...claimed, quietUntil: now() + quiet }, home);
			log(
				"usage",
				`Anthropic's usage endpoint answered ${response.status}; asking again in ${quiet / 60_000} min`,
				home,
			);
			return false;
		}
		const windows = windowsFromUsageEndpoint(await response.json());
		if (windows.length === 0) return false;
		writeProviderLimits({ ...claimed, windows, updated: now(), source: "usage endpoint" }, home);
		return true;
	} catch (error) {
		writeProviderLimits({ ...claimed, quietUntil: now() + QUIET_AFTER_FAILURE_MS }, home);
		log("usage", `asking Anthropic's usage endpoint failed: ${(error as Error).message}`, home);
		return false;
	}
}
