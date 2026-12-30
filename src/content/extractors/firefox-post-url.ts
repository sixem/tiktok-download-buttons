import { PREVIEW_CACHE } from '@/content/download/constants';

// Firefox exposes page objects through Xray wrappers. Read only own data
// properties from the clicked card. Never call page functions or copy objects
// into extension messages. TikTok may change or remove these fields at any time.
const field = (object: unknown, key: string): unknown => {
	if (!object || typeof object !== 'object') return undefined;
	return Object.getOwnPropertyDescriptor(object, key)?.value;
};

const mediaUrl = (value: unknown) => {
	if (typeof value !== 'string') return null;
	try {
		const url = new URL(value);
		if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
		if (!/(^|\.)(tiktok|tiktokcdn|tiktokv)\.com$/i.test(url.hostname)) return null;
		if (url.searchParams.get('mime_type') !== 'video_mp4' && !/\.mp4$/i.test(url.pathname)) return null;
		const expire = url.searchParams.get('expire');
		if (expire !== null && !(Number(expire) * 1000 > Date.now() + PREVIEW_CACHE.expirySafetyBufferMs)) return null;
		return url.href;
	} catch {
		return null;
	}
};

const readVideo = (video: unknown, id: string) => {
	const videoId = field(video, 'id');
	if (videoId != null && videoId !== id) return null;
	return mediaUrl(field(video, 'playAddr')) || mediaUrl(field(video, 'downloadAddr'));
};

type LocalPost = {
	url: string | null;
	user?: string;
	description?: string;
};

const readPost = (post: unknown, id: string, result: LocalPost) => {
	if (field(post, 'id') !== id) return;
	const video = field(post, 'video');
	const videoId = field(video, 'id');
	if (videoId != null && videoId !== id) return;
	result.url ??= readVideo(video, id);

	const author = field(post, 'author');
	const handle = typeof author === 'string' ? author : field(author, 'uniqueId');
	const desc = field(post, 'desc');
	if (typeof handle === 'string' && handle.trim()) result.user ??= handle.trim();
	if (typeof desc === 'string') result.description ??= desc.trim();
};

const readLocalSource = (node: Element, id: string, result: LocalPost) => {
	const pageNode = (node as Element & { wrappedJSObject?: object }).wrappedJSObject;
	if (!pageNode) return;
	const key = Object.keys(pageNode).find(name => name.startsWith('__reactFiber$'));
	if (!key) return;

	// Bound both walks, including malformed/cyclic page state. Only examine
	// the player's parents, never siblings, recommendations or the whole store.
	let fiber = field(pageNode, key);
	for (let depth = 0; fiber && depth < 32; depth++, fiber = field(fiber, 'return')) {
		const props = field(fiber, 'memoizedProps');
		const source = field(props, 'videoSource');
		if (field(source, 'id') === id) {
			result.url ??= readVideo(source, id);
		}
		readPost(field(props, 'item'), id, result);
		if (result.url && result.description !== undefined && result.user) return;

		// Before hover, Likes cards hold the selected item in a React ref.
		if (field(props, 'id') !== id) continue;
		let hook = field(fiber, 'memoizedState');
		for (let index = 0; hook && index < 16; index++, hook = field(hook, 'next')) {
			const ref = field(field(hook, 'memoizedState'), 'current');
			readPost(field(ref, 'slice'), id, result);
			if (result.url && result.description !== undefined && result.user) return;
		}
	}
};

// Read the media and filename fields together, even if the player already
// supplied a URL before we reached the owning post.
export const getFirefoxPost = (container: Element, id: string | null): LocalPost => {
	const result: LocalPost = { url: null };
	if (!id || !/^\d+$/.test(id)) return result;
	try {
		const player = container.querySelector('[id^="xgwrapper-"]');
		if (player) readLocalSource(player, id, result);
		if (!result.url || result.description === undefined || !result.user) readLocalSource(container, id, result);
	} catch {
		// Restricted wrappers and page updates must leave the API path intact.
	}
	return result;
};
