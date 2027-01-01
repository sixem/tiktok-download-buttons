import { TTDB } from '@/content/core/state';

// Metadata is optional when the player has a usable video. Bound the entire
// lookup, including the response body, without limiting the video transfer.
export const fetchMetadata = async (url: string, label: string, fresh = false) => {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 5000);
	try {
		const response = await fetch(url, { ...TTDB.headers, ...(fresh && { cache: 'no-store' as const }), signal: controller.signal });
		if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
		return { response, body: await response.text() };
	} finally {
		clearTimeout(timeout);
	}
};
