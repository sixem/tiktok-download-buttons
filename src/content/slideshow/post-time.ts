import { getMediaPostId } from '@/content/extractors/media-identity';
import { extractWebappDetail, parseRehydrationData } from '@/content/extractors/rehydration';
import type { DownloadableImageAsset } from '@/types';

export const readPostTime = (value: unknown) => {
	if (typeof value !== 'number' && typeof value !== 'string') return;
	const raw = String(value).trim();
	if (!/^\d{10}(\d{3})?$/.test(raw)) return;
	const ms = Number(raw) * (raw.length === 10 ? 1000 : 1);
	if (ms >= Date.UTC(2016, 0, 1) && ms <= Date.now()) return new Date(ms);
};

export const slideshowPostId = (postId: string | undefined, slides: DownloadableImageAsset[]) => {
	const ids = new Set(slides.map(slide => getMediaPostId(slide.url)).filter(Boolean));
	if (postId) ids.add(postId);
	if (ids.size !== 1) return;
	const [id] = ids;
	return /^\d+$/.test(id) ? id : undefined;
};

export const slideshowPostTime = (id?: string) => {
	if (!id) return;
	// A viewer can move to another post while the picker is open. Only use
	// metadata matching the original selection, never the current location.
	if (typeof document !== 'undefined') {
		try {
			const { webappDetail } = extractWebappDetail(parseRehydrationData(), id);
			const date = readPostTime(webappDetail?.createTime ?? webappDetail?.create_time);
			if (date) return date;
		} catch {
			// Optional page data must never block an otherwise usable download.
		}
	}

	// TikTok's 64-bit post IDs carry creation seconds in their upper 32 bits.
	// Keep the ID exact and reject implausible timestamps or other ID formats.
	if (/^\d{19}$/.test(id)) return readPostTime(Number(BigInt(id) >> 32n));
};
