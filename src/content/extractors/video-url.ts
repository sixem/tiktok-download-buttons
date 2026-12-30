import { EXPLORE_HERO, getExplorePost } from '@/content/item-data/explore';
import { isUsableVideoUrl } from '@/content/extractors/media-identity';
import { getFirefoxPost } from '@/content/extractors/firefox-post-url';

// TikTok can leave the previous currentSrc in place while publishing fresh
// source elements. Validate each candidate before choosing a fallback.
export const getVideoUrlFromElement = (videoElement, id: string | null = null) => {
	if (!videoElement) return null;

	const candidates = [
		videoElement.currentSrc,
		videoElement.src,
		videoElement.getAttribute('src'),
		videoElement.getAttribute('data-src'),
		videoElement.getAttribute('data-video-src'),
		videoElement.getAttribute('data-video-url')
	];

	const sources = videoElement.querySelectorAll('source');
	for (const source of sources) {
		candidates.push(source.src, source.getAttribute('src'));
	}

	let blob: string | null = null;
	for (const candidate of new Set(candidates)) {
		if (typeof candidate !== 'string') continue;
		const value = candidate.trim();
		const url = value.startsWith('//') ? `https:${value}` : value;
		if (url.startsWith('blob:')) blob ??= url;
		else if (isUsableVideoUrl(url, id)) return url;
	}
	return blob;
};

export const getButtonMedia = (buttonElement) => {
	if (!buttonElement) return { url: null };

	const isArticleScopedButton = buttonElement.classList.contains('ttdb__button_feed')
		|| buttonElement.classList.contains('ttdb__button_browser');

	// Only resolve videos from this button's own item.
	// If the local owner is unclear, fail instead of guessing.
	const container = buttonElement.ttdbItem
		|| buttonElement.closest('[is-downloadable]')
		|| (isArticleScopedButton ? buttonElement.closest('article') : null);

	if (!container || typeof container.querySelectorAll !== 'function') {
		return { url: null };
	}

	const videos = container.querySelectorAll('video');
	const id = buttonElement.getAttribute?.('video-id') || null;
	const hero = container.matches?.(EXPLORE_HERO) ? getExplorePost(container, true) : null;
	if (hero && hero.videoApiId !== id) return { url: null };
	if (hero?.url) return hero;
	const post = getFirefoxPost(container, id);
	if (hero?.description && !post.description) post.description = hero.description;
	let blobUrl = null;
	for (const video of videos) {
		const wrapper = video.closest?.('[id^="xgwrapper-"]');
		const playerId = /^xgwrapper-\d+-(\d+)$/.exec(wrapper?.id || '')?.[1];
		// A second, unlabelled video may be a preload or a recommendation.
		if (id && (wrapper || videos.length > 1) && id !== playerId) continue;
		const url = getVideoUrlFromElement(video, id);
		if (!url) continue;
		if (!url.startsWith('blob:')) return { ...post, url };
		blobUrl ??= url;
	}

	// A MediaSource blob is a playback handle, not the underlying file.
	// Snapshot the matching signed URL before async settings or API requests.
	return { ...post, url: post.url || blobUrl };
};
