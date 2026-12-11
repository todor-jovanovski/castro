// Runs and run configurations in words, as the agent's runs tool and its messages tell of them.
import { duration } from "../background/describe.ts";
import type { Readiness, RunConfiguration, RunGroup } from "./configuration.ts";
import type { RunRecord } from "./records.ts";

/** How a run stands, briefly: ready after 12s, for 3m 05s; exited with code 1 after 2m 01s. */
export function runState(record: RunRecord, now: number): string {
	switch (record.state) {
		case "starting":
			return `starting, for ${duration(now - record.started)}`;
		case "running":
			return `running for ${duration(now - record.started)}, not ready yet`;
		case "ready":
			return `ready after ${duration((record.readyAt ?? now) - record.started)}, running for ${duration(now - record.started)}`;
		case "exited":
			return `exited with code ${record.exitCode} after ${duration((record.ended ?? now) - record.started)}`;
		case "stopped":
			return `stopped ${record.stoppedBy === "you" ? "by the user" : "by an agent"} after ${duration((record.ended ?? now) - record.started)}`;
	}
}

/** One line about a run for the agent. */
export function describeRun(record: RunRecord, now: number): string {
	const pane = record.pane ? ` (pane ${record.pane})` : "";
	return `${record.name}: ${runState(record, now)}${pane}`;
}

export function readinessText(ready: Readiness | undefined): string {
	if (!ready) return "a line common servers print once they serve, such as ASP.NET's Now listening on";
	if ("log" in ready) return `a line matching /${ready.log}/`;
	if ("port" in ready) return `port ${ready.port} answering`;
	return `${ready.url} answering`;
}

/** A run configuration in full, for the agent asking about one. */
export function describeConfiguration(configuration: RunConfiguration): string {
	const env = Object.keys(configuration.env);
	return [
		`${configuration.name}, from ${configuration.source}`,
		`  $ ${configuration.command}`,
		`  in ${configuration.cwd}`,
		...(env.length > 0 ? [`  with ${env.join(", ")} set`] : []),
		`  ready on ${readinessText(configuration.ready)}`,
		...(configuration.after.length > 0 ? [`  after ${configuration.after.join(", ")}`] : []),
	].join("\n");
}

/** Run configurations by where they come from, one line per file, names only. */
export function configurationsBySource(configurations: readonly RunConfiguration[]): string[] {
	const bySource = new Map<string, string[]>();
	for (const configuration of configurations) {
		const names = bySource.get(configuration.source) ?? [];
		names.push(configuration.name);
		bySource.set(configuration.source, names);
	}
	return [...bySource].map(([source, names]) => `  ${source}: ${names.join(", ")}`);
}

export function describeGroup(group: RunGroup): string {
	return `  ${group.name}, from ${group.source}: ${group.runs.join(", ")}`;
}
