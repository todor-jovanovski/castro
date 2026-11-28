// The links the herdr plugin opens when Ctrl+clicked (the spec's "Agent and editor"): Castro's own castro: links, such
// as castro:///abs/path#L12, and the file:// links other programs print, such as `ls --hyperlink`'s, which name the
// machine they were printed on.
import { hostname as osHostname } from "node:os";
import { fileURLToPath } from "node:url";
import { location, type OpenTarget } from "../editor/open.ts";

/** A line, with a column if any, as a link's fragment gives them: #L12, #L12C3, #L12:3 or #12, maybe with a range. */
const FRAGMENT = /^#L?(\d+)(?:[C:](\d+))?(?:-.*)?$/i;

/** The file a link names, at its line and column, or undefined if it names none on this Mac. */
export function linkTarget(link: string, hostname: string = osHostname()): OpenTarget | undefined {
	let url: URL;
	try {
		url = new URL(link);
	} catch {
		return undefined;
	}
	if (url.protocol !== "castro:" && url.protocol !== "file:") return undefined;
	if (!isThisMac(url.hostname, hostname)) return undefined;
	let path: string;
	try {
		path = fileURLToPath(`file://${url.pathname}`);
	} catch {
		return undefined;
	}
	const fragment = FRAGMENT.exec(url.hash);
	return { path, ...location(fragment?.[1], fragment?.[2]) };
}

function isThisMac(host: string, hostname: string): boolean {
	if (host === "" || host === "localhost") return true;
	const names = [hostname, hostname.replace(/\.local$/i, ""), hostname.split(".")[0] ?? ""];
	return names.some((name) => name !== "" && name.toLowerCase() === host.toLowerCase());
}
