import { matchesPostId } from '@/content/extractors/media-identity';
import { UTIL } from '@/content/core/state';
import { pipe } from '@/content/core/logging';

type TikTokVideoStruct = {
	id?: string | number;
	aweme_id?: string | number;
	video?: {
		id?: string | number;
	};
	[key: string]: unknown;
};

export const parseRehydrationData = (rootDocument = document) => {
	const script = rootDocument.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__')
		|| rootDocument.querySelector('script#SIGI_STATE')
		|| rootDocument.querySelector('script#__NEXT_DATA__');
	if (!script) return null;

	const raw = (script.textContent || '').trim();
	if (!raw) return null;

	let jsonText = raw;
	const start = raw.indexOf('{');
	const end = raw.lastIndexOf('}');
	if (start > 0 && end > start) {
		jsonText = raw.slice(start, end + 1);
	}

	try {
		return JSON.parse(jsonText);
	} catch (error) {
		pipe('Error parsing rehydration data', error);
		return null;
	}
};

export const extractMetaVideoInfo = (rootDocument = document) => {
	if (!rootDocument) return null;

	const readMeta = (selector) => {
		const el = rootDocument.querySelector(selector);
		if (!el) return null;
		const value = (el.getAttribute('content') || '').trim();
		return value.length > 0 ? value : null;
	};

	const url = readMeta('meta[property="og:video"]')
		|| readMeta('meta[property="og:video:secure_url"]')
		|| readMeta('meta[property="og:video:url"]')
		|| readMeta('meta[name="twitter:player:stream"]');

	if (!url || !/^https?:/i.test(url)) return null;

	return {
		url,
		title: readMeta('meta[property="og:title"]'),
		description: readMeta('meta[property="og:description"]') || readMeta('meta[name="description"]')
	};
};

const findVideoStructById = (root, videoId, seen = new Set()) => {
	if (!root || typeof root !== 'object') return null;
	if (seen.has(root)) return null;
	seen.add(root);

	if ((root.video || root.imagePost) && matchesPostId(root, videoId)) return root;
	if (root.itemStruct && matchesPostId(root.itemStruct, videoId)) return root.itemStruct;

	const values = Array.isArray(root) ? root : Object.values(root);
	for (const value of values) {
		const found = findVideoStructById(value, videoId, seen);
		if (found) return found;
	}

	return null;
};

export const extractWebappDetail = (UD, videoId = null) => {
	if (!UD) return { status: null, webappDetail: null };

	const scope = UD.__DEFAULT_SCOPE__ || UD;
	// Use the known page structure first. Searching separately for each leaf
	// used to walk the entire hydration payload repeatedly on feed pages.
	const modules = scope.itemModule || scope.ItemModule || UD.itemModule || UD.ItemModule;
	const detail = scope['webapp.video-detail'] || UD['webapp.video-detail']
		|| (!modules && UTIL.traverseObj(UD, ['webapp.video-detail']));
	let status = detail?.statusCode || 0;
	let webappDetail: TikTokVideoStruct | null = detail?.itemInfo?.itemStruct || null;
	if (webappDetail && videoId && !matchesPostId(webappDetail, videoId)) {
		webappDetail = null;
		status = 0;
	}

	if (!webappDetail) {
		const itemModule = detail?.itemModule || modules;
		if (itemModule && typeof itemModule === 'object') {
			if (!videoId) webappDetail = Object.values<TikTokVideoStruct>(itemModule)[0] || null;
			else if (matchesPostId(itemModule[videoId], videoId)) webappDetail = itemModule[videoId];
			else webappDetail = Object.values<TikTokVideoStruct>(itemModule).find(post => matchesPostId(post, videoId)) || null;
		}
	}

	if (!webappDetail && videoId) webappDetail = findVideoStructById(UD, videoId);
	return { status, webappDetail };
};
