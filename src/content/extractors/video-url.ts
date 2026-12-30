import { EXPLORE_HERO, getExplorePost } from '@/content/item-data/explore';
import { isUsableVideoUrl } from '@/content/extractors/media-identity';
import { getFirefoxPost } from '@/content/extractors/firefox-post-url';

// Prefer direct HTTP(s) sources over blob URLs when possible.
// Blob sources are often MediaSource-backed streams and are not reliably downloadable.
const pickBestVideoUrl = (candidates) => {
	const normalize = (value) => {
		if (!value) return null;
		const trimmed = String(value).trim();
		return trimmed.length > 0 ? trimmed : null;
	};

	const cleaned = candidates.map(normalize).filter(Boolean);
	if (!cleaned.length) return null;

	const httpUrl = cleaned.find((url) => /^https?:/i.test(url));
	if (httpUrl) return httpUrl;

	const protocolRelative = cleaned.find((url) => url.startsWith('//'));
	if (protocolRelative) return `https:${protocolRelative}`;

	const blobUrl = cleaned.find((url) => /^blob:/i.test(url));
	if (blobUrl) return blobUrl;

	return cleaned[0];
};

export const getVideoUrlFromElement = (videoElement) => {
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

	return pickBestVideoUrl(candidates);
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
		const url = getVideoUrlFromElement(video);
		if (isUsableVideoUrl(url, id)) return { ...post, url };
		if (url && /^blob:/i.test(url)) blobUrl ??= url;
	}

	// A MediaSource blob is a playback handle, not the underlying file.
	// Snapshot the matching signed URL before async settings or API requests.
	return { ...post, url: post.url || blobUrl };
};
