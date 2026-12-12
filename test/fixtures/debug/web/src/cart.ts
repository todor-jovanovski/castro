// A front end's TypeScript, which the test bundles with a source map, as a dev server serves it, and probes in the
// browser through that map.
interface Line {
	name: string;
	price: number;
	quantity: number;
}

function total(lines: Line[]): number {
	const sum = lines.reduce((all, line) => all + line.price * line.quantity, 0);
	return Math.round(sum * 100) / 100;
}

let order = 0;
setInterval(() => {
	order += 1;
	const lines: Line[] = [
		{ name: "tea", price: 2.5, quantity: order },
		{ name: "cake", price: 10, quantity: 1 },
	];
	const shown = document.getElementById("total");
	if (shown) shown.textContent = `order ${order} total ${total(lines)}`;
}, 100);
