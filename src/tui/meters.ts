// Figures as Castro's terminal UI writes them: when a limit window begins anew, counts of tokens, and how long ago
// something was.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When something resets, as briefly as is clear: in 42m, in 3h 48m, or on a day and time within the week. */
export function resetText(resetsAt: number, now: number): string {
	const left = resetsAt - now;
	if (left < MINUTE) return "now";
	if (left < HOUR) return `${Math.floor(left / MINUTE)}m`;
	if (left < DAY) {
		const minutes = Math.floor((left % HOUR) / MINUTE);
		return `${Math.floor(left / HOUR)}h${minutes ? ` ${String(minutes).padStart(2, "0")}m` : ""}`;
	}
	const date = new Date(resetsAt);
	const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	if (left < 6 * DAY) return `${date.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
	return `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${time}`;
}

/** A count of tokens, as pi's footer writes them: 950, 1.2k, 34k, 1.2M. */
export function tokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
}

/** How long ago a time was, briefly: 12s, 4m, 2h, 3d. */
export function ago(time: number, now: number): string {
	const elapsed = Math.max(0, now - time);
	if (elapsed < MINUTE) return `${Math.floor(elapsed / 1000)}s`;
	if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
	if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
	return `${Math.floor(elapsed / DAY)}d`;
}
