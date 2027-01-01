import { UTIL } from '@/content/core/state';

const MIN_VIDEO_BYTES = 1001;

const getVideoMetadata = (response: Response) => {
	const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
	if (!response.ok || !(type?.startsWith('video/') || type === 'application/octet-stream')) return null;

	const length = response.headers.get('Content-Length');
	const encoding = response.headers.get('Content-Encoding')?.toLowerCase();
	// Fetch decodes compressed bodies. Their wire size is not the blob size.
	let expectedSize = length === null ? null : Number(length);

	// A CDN may answer with only a preview range even on a successful request.
	const range = response.headers.get('Content-Range');
	if (range) {
		const bytes = /^bytes 0-(\d+)\/(\d+)$/i.exec(range);
		if (!bytes || Number(bytes[1]) + 1 !== Number(bytes[2])) return null;
		const total = Number(bytes[2]);
		if (expectedSize !== null && expectedSize !== total) return null;
		expectedSize = total;
	}
	if (encoding && encoding !== 'identity') expectedSize = null;
	if (expectedSize !== null && (!Number.isSafeInteger(expectedSize) || expectedSize < MIN_VIDEO_BYTES)) return null;
	return { expectedSize };
};

// Some responses omit Content-Length. Apply the same minimum to the bytes
// we actually received before creating an object URL or reporting success.
export const readVideoBlob = async (response: Response, onProgress?: (percent: number) => void) => {
	const metadata = getVideoMetadata(response);
	if (!response.body || !metadata) return null;
	const { expectedSize } = metadata;
	let source = response;
	if (expectedSize !== null && onProgress && typeof TransformStream !== 'undefined') {
		// Count bytes on the way to the same blob. Reserve 100% for the browser's save confirmation.
		let received = 0;
		let lastPercent = 0;
		let lastUpdate = -Infinity;
		onProgress(0);
		const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				received += chunk.byteLength;
				const percent = Math.min(99, Math.floor(received * 100 / expectedSize));
				if (percent > lastPercent && (percent === 99 || performance.now() - lastUpdate >= 100)) {
					onProgress(percent);
					lastPercent = percent;
					lastUpdate = performance.now();
				}
				controller.enqueue(chunk);
			}
		}));
		source = new Response(stream, { headers: { 'Content-Type': response.headers.get('Content-Type') } });
	}
	const blob = await source.blob();
	if (expectedSize !== null && blob.size !== expectedSize) return null;
	return blob.size >= MIN_VIDEO_BYTES ? blob : null;
};

export const setupNetworkUtils = () => {
	UTIL.validateVideoRequest = response => getVideoMetadata(response) !== null;
};
