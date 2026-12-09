// The switches of a session that its continued session keeps, as ask before editing and unfocused are: a handoff goes
// on with the same work, so it goes on asking, or keeping the location line out, as you had it. Each part of the agent
// with such a switch says which entry keeps it, and the handoff writes those entries into the continued session before
// it starts, which then reads them as a resumed session does.

/** Each switch's entry, by its custom type: what to write, or nothing while the switch is off. */
const switches = new Map<string, () => unknown>();

/** Has a switch carried into continued sessions, by the entry that keeps it; the latest runtime's takes the place. */
export function carrySwitch(customType: string, data: () => unknown): void {
	switches.set(customType, data);
}

/** The entries a continued session starts with, of the switches that are on. */
export function carriedSwitches(): { customType: string; data: unknown }[] {
	return [...switches].flatMap(([customType, data]) => {
		const value = data();
		return value === undefined ? [] : [{ customType, data: value }];
	});
}
