import type { ItemVideoData } from '@/types';
import { getTikTokPostDetails } from '@/content/download/filename';

// Recycled cells can briefly contain both permalinks. Wait until there's
// a single post rather than combining one post's URL with another's ID.
export const extractGridData = ({ container }: { container: ParentNode }): Partial<ItemVideoData> => {
	let post: ReturnType<typeof getTikTokPostDetails> = null;
	for (const link of container.querySelectorAll('a[href*="/@"][href*="/video/"]')) {
		const candidate = getTikTokPostDetails(link.getAttribute('href'));
		if (!candidate) continue;
		if (post && post.pageUrl !== candidate.pageUrl) return {};
		post = candidate;
	}
	return post ? { ...post, videoApiId: post.id } : {};
};
