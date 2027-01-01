// Store-only ZIP32. TikTok images are already compressed. Keep each payload
// as a Blob so building the archive never needs a second contiguous copy.
const crcTable = new Uint32Array(256);
for (let i = 0; i < crcTable.length; i++) {
	let bits = i;
	for (let n = 0; n < 8; n++) bits = (bits >>> 1) ^ (bits & 1 ? 0xedb88320 : 0);
	crcTable[i] = bits;
}

const imageExtension = (bytes: Uint8Array) => {
	const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
	if (bytes.length < 12) throw new Error('INVALID_IMAGE');
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
	if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
	if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
	if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'gif';
	if (ascii(4, 8) === 'ftyp' && /^(avif|avis|heic|heif|mif1)$/.test(ascii(8, 12))) {
		return ascii(8, 10) === 'av' ? 'avif' : 'heif';
	}
	throw new Error('INVALID_IMAGE');
};

const fitsZipDate = (date?: Date) => date?.getFullYear() >= 1980 && date.getFullYear() <= 2107;

// ZIP readers expect local wall time in the DOS fields. Include UTC seconds
// as well so readers that support them retain odd seconds and time zones.
const zipTimestamp = (posted?: Date) => {
	const modified = fitsZipDate(posted) ? posted : new Date();
	if (!fitsZipDate(modified)) {
		return { date: 33, time: 0, extra: new Uint8Array(0) }; // 1980-01-01
	}

	const date = ((modified.getFullYear() - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();
	const time = (modified.getHours() << 11) | (modified.getMinutes() << 5) | (modified.getSeconds() >> 1);
	const seconds = Math.floor(modified.getTime() / 1000);
	if (seconds > 0x7fffffff) return { date, time, extra: new Uint8Array(0) };

	const extra = new DataView(new ArrayBuffer(9));
	extra.setUint16(0, 0x5455, true); // Info-ZIP extended timestamp
	extra.setUint16(2, 5, true);
	extra.setUint8(4, 1); // modification time only
	extra.setUint32(5, seconds, true);
	return { date, time, extra };
};

export const createImageZip = (count: number) => {
	let payloadSize = 0;
	const entries: { name: Uint8Array<ArrayBuffer>; image: Blob; crc: number }[] = [];

	const add = async (image: Blob) => {
		payloadSize += image.size;
		if (entries.length >= 65534 || payloadSize >= 0xffffffff) throw new Error('ZIP_TOO_LARGE');
		const bytes = new Uint8Array(await image.arrayBuffer());
		const number = String(entries.length + 1).padStart(Math.max(2, String(count).length), '0');
		const name = new TextEncoder().encode(`${number}.${imageExtension(bytes)}`);
		let crc = 0xffffffff;
		for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
		entries.push({ name, image, crc: ~crc });
	};

	// A signed-link refresh can supply the post time after earlier slides
	// have downloaded. Write every header together, without rereading images.
	const finish = (modified?: Date) => {
		if (!entries.length || entries.length !== count) throw new Error('IMAGE_UNAVAILABLE');
		const { date, time, extra } = zipTimestamp(modified);
		const files: BlobPart[] = [];
		const directory: BlobPart[] = [];
		let offset = 0;
		let directorySize = 0;
		for (const { name, image, crc } of entries) {
			const local = new DataView(new ArrayBuffer(30));
			local.setUint32(0, 0x04034b50, true);
			local.setUint16(4, 20, true); // ZIP 2.0, method 0 (stored)
			local.setUint16(10, time, true);
			local.setUint16(12, date, true);
			local.setUint32(14, crc, true);
			local.setUint32(18, image.size, true);
			local.setUint32(22, image.size, true);
			local.setUint16(26, name.length, true);
			local.setUint16(28, extra.byteLength, true);

			const entry = new DataView(new ArrayBuffer(46));
			entry.setUint32(0, 0x02014b50, true);
			entry.setUint16(4, 20, true);
			new Uint8Array(entry.buffer).set(new Uint8Array(local.buffer, 4), 6);
			entry.setUint32(42, offset, true);
			offset += local.byteLength + name.length + extra.byteLength + image.size;
			directorySize += entry.byteLength + name.length + extra.byteLength;
			if (offset + directorySize + 22 >= 0xffffffff) throw new Error('ZIP_TOO_LARGE');
			files.push(local, name, extra, image);
			directory.push(entry, name, extra);
		}

		const end = new DataView(new ArrayBuffer(22));
		end.setUint32(0, 0x06054b50, true);
		end.setUint16(8, count, true);
		end.setUint16(10, count, true);
		end.setUint32(12, directorySize, true);
		end.setUint32(16, offset, true);
		return new Blob([...files, ...directory, end], { type: 'application/zip' });
	};

	return { add, finish };
};
