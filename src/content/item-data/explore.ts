import { getSignedVideoUrl } from '@/content/extractors/media-identity';
import type { ItemVideoData } from '@/types';

export const EXPLORE_HERO = '[data-e2e^="explore-hero-card-"]';
export const EXPLORE_ITEM = '[data-e2e="explore-item"]';

// Use a synchronous, card-local reply. Only request media on click, and treat
// the page's response as untrusted. Never store a signed URL in the markup.
export const getExplorePost = (card: Element, media = false): ItemVideoData | null => {
	const cover = card.querySelector('[data-hero-cover]');
	if (!cover) return null;
	const player = cover.querySelector('[id^="xgwrapper-"]');
	const playerId = /^xgwrapper-\d+-(\d+)$/.exec(player?.id || '')?.[1];
	let reply: unknown;
	const receive = (event: Event) => { reply = (event as CustomEvent).detail; };
	card.addEventListener('ttdb:explore-post', receive, { once: true });
	try {
		card.dispatchEvent(new CustomEvent('ttdb:explore-request', {
			bubbles: true, detail: media ? 'media' : 'identity'
		}));
		if (typeof reply !== 'string') {
			// A mounted player still works if the page's internal layout changes.
			return playerId ? { id: playerId, videoApiId: playerId, user: null, url: null } : null;
		}
		if (reply.length > 65536) return null;
		const { id, user, url, description } = JSON.parse(reply);
		if (typeof id !== 'string' || !/^\d{1,24}$/.test(id) || (player && playerId !== id)) return null;
		if (typeof user !== 'string' || !/^[\w.]{1,64}$/.test(user)) return null;
		return {
			id, user, videoApiId: id, pageUrl: `https://www.tiktok.com/@${user}/video/${id}`,
			description: typeof description === 'string' ? description : null,
			url: media ? getSignedVideoUrl(url, id) : null
		};
	} catch {
		return null;
	} finally {
		card.removeEventListener('ttdb:explore-post', receive);
	}
};
