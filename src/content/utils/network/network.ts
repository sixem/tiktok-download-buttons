import { TTDB, UTIL } from '@/content/core/state';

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
export const readVideoBlob = async (
	response: Response, onProgress?: (percent: number) => void,
	activity?: { signal: AbortSignal; onBytes: (bytes: number, total: number | null) => void }
) => {
	const metadata = getVideoMetadata(response);
	if (!response.body || !metadata) return null;
	const { expectedSize } = metadata;
	let source = response;
	if ((activity || (expectedSize !== null && onProgress)) && typeof TransformStream !== 'undefined') {
		// Count bytes on the way to the same blob. Reserve 100% for the browser's save confirmation.
		let received = 0;
		let lastPercent = 0;
		let lastUpdate = -Infinity;
		if (expectedSize !== null) onProgress?.(0);
		const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				controller.enqueue(chunk);
				if (!chunk.byteLength) return;
				received += chunk.byteLength;
				activity?.onBytes(received, expectedSize);
				if (!onProgress || expectedSize === null) return;
				const percent = Math.min(99, Math.floor(received * 100 / expectedSize));
				if (percent > lastPercent && (percent === 99 || performance.now() - lastUpdate >= 100)) {
					onProgress(percent);
					lastPercent = percent;
					lastUpdate = performance.now();
				}
			}
		}), { signal: activity?.signal });
		source = new Response(stream, { headers: { 'Content-Type': response.headers.get('Content-Type') } });
	}
	const blob = await source.blob();
	if (expectedSize !== null && blob.size !== expectedSize) return null;
	return blob.size >= MIN_VIDEO_BYTES ? blob : null;
};

export const VIDEO_IDLE_MS = 60_000;
export const DIRECT_VIDEO_BYTES = 32 * 1024 * 1024;

type VideoTransfer =
	| { kind: 'blob'; blob: Blob }
	| { kind: 'direct'; expectedSize: number }
	| { kind: 'expired' | 'stalled' | 'invalid' | 'cancelled' };

// Track actual bytes, including for responses without a length header. The
// timer wakes once per idle window rather than being recreated for every chunk.
export const fetchVideo = async (
	url: string, onProgress: (percent: number) => void, allowDirect = false,
	control?: { signal: AbortSignal; onBytes: (bytes: number, total: number | null) => void }
): Promise<VideoTransfer> => {
	const controller = new AbortController();
	const cancel = () => controller.abort();
	if (control?.signal.aborted) return { kind: 'cancelled' };
	control?.signal.addEventListener('abort', cancel, { once: true });
	let lastByte = Date.now();
	const checkIdle = () => {
		const remaining = VIDEO_IDLE_MS - (Date.now() - lastByte);
		if (remaining <= 0) controller.abort();
		else timer = setTimeout(checkIdle, remaining);
	};
	let timer = setTimeout(checkIdle, VIDEO_IDLE_MS);
	try {
		const response = await fetch(url, { ...TTDB.headers, signal: controller.signal });
		const metadata = getVideoMetadata(response);
		if (!response.body || !metadata) {
			void response.body?.cancel().catch(() => {});
			return { kind: [401, 403, 410].includes(response.status) ? 'expired' : 'invalid' };
		}

		// Stop at the headers for large, verifiable TikTok videos. The native
		// download gets its own request and must match this length on completion.
		if (allowDirect && metadata.expectedSize >= DIRECT_VIDEO_BYTES && response.status === 200
			&& /^https:\/\/(?:[\w-]+\.)*(?:tiktok|tiktokcdn(?:-eu|-us)?|tiktokv|ibytedtos)\.(?:com|eu)\//i.test(url)) {
			void response.body.cancel().catch(() => {});
			return { kind: 'direct', expectedSize: metadata.expectedSize };
		}

		const blob = await readVideoBlob(response, onProgress, {
			signal: controller.signal, onBytes: (bytes, total) => {
				lastByte = Date.now();
				control?.onBytes(bytes, total);
			}
		});
		return blob ? { kind: 'blob', blob } : { kind: 'invalid' };
	} catch (error) {
		if (control?.signal.aborted) return { kind: 'cancelled' };
		if (controller.signal.aborted) return { kind: 'stalled' };
		throw error;
	} finally {
		control?.signal.removeEventListener('abort', cancel);
		clearTimeout(timer);
	}
};

export const setupNetworkUtils = () => {
	UTIL.validateVideoRequest = response => getVideoMetadata(response) !== null;
};
