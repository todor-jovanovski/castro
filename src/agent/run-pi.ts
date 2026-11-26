import { main } from "@earendil-works/pi-coding-agent";

/** Runs pi's own command line, which calls itself castro through the piConfig in its package.json. */
export async function runPi(args: string[]): Promise<void> {
	await main(args);
}
