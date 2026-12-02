// The components the upgrade job moves (ADR-0021), shared by build/upgrade.ts, which prepares each one's upgrade, and
// build/propose-upgrade.ts, which proposes it. It imports nothing, since the job that proposes runs no package's code.

export const COMPONENTS = [
	"pi",
	"node",
	"node-major",
	"neovim",
	"neovim-minor",
	"plugins",
	"tools",
	"herdr",
	"dotnet",
	"dotnet-major",
] as const;

export type Component = (typeof COMPONENTS)[number];

/** The components whose upgrades wait for you rather than merge once CI passes. */
export const WAITING: ReadonlySet<Component> = new Set(["node-major", "neovim-minor", "dotnet-major"]);

export function isComponent(name: string): name is Component {
	return (COMPONENTS as readonly string[]).includes(name);
}
