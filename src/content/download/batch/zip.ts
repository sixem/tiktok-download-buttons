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

export const createImageZip = (count: number) => {
	const files: BlobPart[] = [];
	const directory: BlobPart[] = [];
	let offset = 0;
	let directorySize = 0;
	let added = 0;

	const add = async (image: Blob) => {
		const bytes = new Uint8Array(await image.arrayBuffer());
		const number = String(added + 1).padStart(Math.max(2, String(count).length), '0');
		const name = new TextEncoder().encode(`${number}.${imageExtension(bytes)}`);
		let crc = 0xffffffff;
		for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];

		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true); // ZIP 2.0, method 0 (stored)
		local.setUint16(12, 33, true); // 1980-01-01, minimum DOS date
		local.setUint32(14, ~crc, true);
		local.setUint32(18, image.size, true);
		local.setUint32(22, image.size, true);
		local.setUint16(26, name.length, true);

		const entry = new DataView(new ArrayBuffer(46));
		entry.setUint32(0, 0x02014b50, true);
		entry.setUint16(4, 20, true);
		new Uint8Array(entry.buffer).set(new Uint8Array(local.buffer, 4), 6);
		entry.setUint32(42, offset, true);
		offset += local.byteLength + name.length + image.size;
		directorySize += entry.byteLength + name.length;
		if (++added >= 65535 || offset + directorySize + 22 >= 0xffffffff) throw new Error('ZIP_TOO_LARGE');
		files.push(local, name, image);
		directory.push(entry, name);
	};

	const finish = () => {
		if (!added || added !== count) throw new Error('IMAGE_UNAVAILABLE');
		const end = new DataView(new ArrayBuffer(22));
		end.setUint32(0, 0x06054b50, true);
		end.setUint16(8, added, true);
		end.setUint16(10, added, true);
		end.setUint32(12, directorySize, true);
		end.setUint32(16, offset, true);
		return new Blob([...files, ...directory, end], { type: 'application/zip' });
	};

	return { add, finish };
};
