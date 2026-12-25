import { crc32, deflateSync } from "node:zlib";

/** A PNG of one color, for what goes by a picture's form alone. */
export function plainPng(width: number, height: number): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const named = Buffer.concat([Buffer.from(type), data]);
		const [length, check] = [data.length, crc32(named)].map((value) => {
			const bytes = Buffer.alloc(4);
			bytes.writeUInt32BE(value);
			return bytes;
		}) as [Buffer, Buffer];
		return Buffer.concat([length, named, check]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	// Eight bits for each of red, green and blue.
	header.set([8, 2], 8);
	return Buffer.concat([
		Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
		chunk("IHDR", header),
		// Each line begins with the filter it uses, which is none.
		chunk("IDAT", deflateSync(Buffer.alloc(height * (1 + 3 * width)))),
		chunk("IEND", Buffer.alloc(0)),
	]);
}
