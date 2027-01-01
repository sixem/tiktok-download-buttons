import { getItemDetailApiData } from '@/content/api/item-detail';
import { getMediaPostId, matchesPostId, readMediaIdentity } from '@/content/extractors/media-identity';

// A picker can contain a subset of the slides. Match the CDN asset path, never
// the position in the selection or the currently visible slide.
export const createImageResolver = (postId?: string, onPostTime?: (time: unknown) => void) => {
	const lookups = new Map<string, Promise<string[]>>();
	return async (original: string, rejected = false) => {
		const source = new URL(original, 'https://www.tiktok.com');
		const embeddedId = getMediaPostId(original);
		if (embeddedId && postId && embeddedId !== postId) return null;
		const id = postId || embeddedId;
		if (!rejected && readMediaIdentity(source)) return original;
		if (!id || !/^\d+$/.test(id) || source.pathname === '/') return null;
		if (!lookups.has(id)) {
			lookups.set(id, getItemDetailApiData(id, true).then(item => {
				const images = item?.imagePost?.images;
				if (!matchesPostId(item, id) || !Array.isArray(images)) return [];
				onPostTime?.(item.createTime ?? item.create_time);
				return images.flatMap(image => image?.imageURL?.urlList || []);
			}).catch(() => []));
		}
		const urls = await lookups.get(id);
		return urls.find(candidate => {
			if (typeof candidate !== 'string' || candidate === original) return false;
			try {
				const url = new URL(candidate);
				const media = readMediaIdentity(url);
				return url.protocol === 'https:' && !url.username && !url.password && url.pathname === source.pathname
					&& media && (!media.id || media.id === id);
			} catch { return false; }
		}) || null;
	};
};
