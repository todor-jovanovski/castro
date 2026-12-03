/** Whether pi runs offline: PI_OFFLINE as pi reads it, which pi also sets for --offline as it starts. */
export function piRunsOffline(env: NodeJS.ProcessEnv = process.env): boolean {
	return /^(1|true|yes)$/i.test(env.PI_OFFLINE ?? "");
}
