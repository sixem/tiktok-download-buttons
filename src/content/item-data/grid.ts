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

// The cover can arrive after the arrow. Read it only on click, scoped to
// the exact permalink. TikTok appends creator and music credits to its alt.
export const getGridCaption = (container: Element, id: string) => {
	for (const link of container.querySelectorAll('a[href*="/video/"]')) {
		if (getTikTokPostDetails(link.getAttribute('href'))?.id !== id) continue;
		const alt = link.querySelector('img[alt]')?.getAttribute('alt')?.trim();
		if (!alt) continue;
		const credits = alt.toLowerCase().lastIndexOf(' created by ');
		if (/^created by .+ with /i.test(alt) && credits === -1) return null;
		if (credits >= 0 && / with /i.test(alt.slice(credits))) return alt.slice(0, credits).trim();
		return alt;
	}
	return null;
};
