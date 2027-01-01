import { matchesPostId } from '@/content/extractors/media-identity';
import { fetchMetadata } from '@/content/api/fetch-metadata';

export const getItemDetailApiData = async (videoId, fresh = false) => {
	if (!videoId) throw new Error('No video ID provided');
	const url = `https://www.tiktok.com/api/item/detail/?aid=1988&itemId=${videoId}`;
	const { response, body } = await fetchMetadata(url, 'Item detail API', fresh);
	let data = null;
	try {
		const cleaned = body
			.trim()
			.replace(/^for\s*\(;;\);\s*/i, '')
			.replace(/^\)\]\}',?\s*/, '');

		data = JSON.parse(cleaned);
	} catch (_error) {
		const contentType = response.headers.get('content-type') || '';
		throw new Error(`Item detail API JSON parse failed (${contentType})`);
	}

	const itemStruct = data?.itemInfo ? data.itemInfo.itemStruct : null;
	if (!itemStruct) {
		throw new Error('Item detail API returned no itemStruct');
	}
	// TikTok IDs exceed JavaScript's safe integer range. Compare their string
	// representations and never use a response for a different post.
	if (!matchesPostId(itemStruct, videoId, true)) {
		throw new Error('Item detail API returned a different video');
	}

	return itemStruct;
};

