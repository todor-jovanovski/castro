// The panes runs show in, which the environment the agent works in provides: herdr's or Casterm's.
export interface RunPanes {
	/** Whether a run's pane is still open, by the id its record has. */
	isOpen(pane: string): Promise<boolean>;
	/** Opens a run's pane, unfocused, among the workspace's other runs. */
	start(run: { name: string; cwd: string; env: Record<string, string> }): Promise<void>;
}
