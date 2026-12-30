import { PREVIEW_CACHE } from '@/content/download/constants';

// Check every explicit post identifier. Some item-detail responses contain
// only a URL, while data found by searching the document needs a positive ID.
export const matchesPostId = (post, expected: string, allowMissing = false) => {
	if (!post || !expected) return false;
	const ids = [post.id, post.aweme_id, post.video?.id].filter(value => value != null && value !== '');
	return ids.length ? ids.every(value => String(value) === String(expected)) : allowMissing;
};

// Signed media URLs sometimes omit the post ID. If present, every explicit
// ID must agree. Compare as strings because TikTok IDs exceed 53 bits.
export const readMediaIdentity = (url: URL) => {
	const ids = ['item_id', 'itemId', 'aweme_id'].flatMap(key => url.searchParams.getAll(key));
	if (ids.some(value => !/^\d+$/.test(value) || value !== ids[0])) return null;

	const expires = url.searchParams.getAll('expire');
	if (expires.length > 1) return null;
	const expireMs = expires.length ? Number(expires[0]) * 1000 : null;
	if (expireMs !== null && (!Number.isSafeInteger(expireMs) || expireMs <= Date.now() + PREVIEW_CACHE.expirySafetyBufferMs)) {
		return null;
	}
	return { id: ids[0] ?? null, expireMs };
};

export const isUsableVideoUrl = (value: unknown, id: string | null): value is string => {
	if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
	try {
		const url = new URL(value);
		if (url.username || url.password) return false;
		const media = readMediaIdentity(url);
		return !!media && (!id || !media.id || media.id === id);
	} catch {
		return false;
	}
};

export const getSignedVideoUrl = (value: unknown, id: string) => {
	if (typeof value !== 'string') return null;
	try {
		const url = new URL(value);
		if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
		if (!/(^|\.)(tiktok|tiktokcdn|tiktokv)\.com$/i.test(url.hostname)) return null;
		if (url.searchParams.get('mime_type') !== 'video_mp4' && !/\.mp4$/i.test(url.pathname)) return null;
		const media = readMediaIdentity(url);
		if (!media || (media.id && media.id !== id)) return null;
		return url.href;
	} catch {
		return null;
	}
};
