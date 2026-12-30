import { TTDB } from '@/content/core/state';
import { createButton, setDownloadButtonIconVariant } from '@/content/ui/buttons';
import { itemData } from '@/content/items/data-registry';
import { downloadHook } from '@/content/download/flow/download-hook';
import { findVideoUrls } from '@/content/extractors/share';
import { collectSlideshowImageUrls } from '@/content/slideshow/collect-image-urls';
import { bindCardButton } from '@/content/modes/shared/card-binding';
import { attachSlideshowLauncher } from '@/content/modes/shared/slideshow-launcher';

const FEED_MEDIA_PREVIEW_SELECTORS = {
	app: ':scope > div:first-child',
	__next: 'div[class*="video-card"] > span[class$="mask"]'
};

export const findFeedActionBar = (root: Element) => {
	const legacy = root.querySelector('section[class*="-SectionActionBarContainer"]');
	if (legacy) return legacy;

	// TikTok also ships hashed classes. Match the controls inside this post,
	// never a surrounding section or the media player itself.
	const rail = root.querySelector('[data-e2e="like-icon"]')?.closest('section');
	if (!rail || !root.contains(rail) || rail.matches('[data-e2e="feed-video"]')) return null;
	return rail.querySelector('[data-e2e="share-icon"], [data-e2e="comment-icon"]') ? rail : null;
};

const getFeedActionBar = (item, data) => {
	return data.env === TTDB.ENV.APP
		? findFeedActionBar(item)
		: item.querySelector('div[class*="-action-bar"].vertical');
};

export const extractFeedVideoId = (element) => {
	const shareData = findVideoUrls(element) || null;
	const player = element.querySelector('div[id^="xgwrapper-"]');
	const playerId = /^xgwrapper-\d+-(\d+)$/.exec(player?.id || '')?.[1];
	if (shareData && playerId && shareData.videoId !== playerId) return false;
	return playerId || shareData?.videoId || false;
};

const attachFeedSlideshowPickerLauncher = (button, item) => {
	setDownloadButtonIconVariant(button, 'list');

	attachSlideshowLauncher({
		button,
		root: item,
		collectUrls: collectSlideshowImageUrls,
		pickerPrefix: 'feed-image',
		logNs: 'FEED'
	});
};

export const createFeedMode = () => (item, data) => {
	const mediaPreview = item.querySelector(data.env === TTDB.ENV.APP ?
		FEED_MEDIA_PREVIEW_SELECTORS.app :
		FEED_MEDIA_PREVIEW_SELECTORS.__next
	);

	if (!mediaPreview) return false;
	const rail = getFeedActionBar(item, data);
	if (!rail) return false;
	const id = extractFeedVideoId(item);
	if (!id && !collectSlideshowImageUrls(item).length) return false;

	const button = createButton.FEED();
	rail.prepend(button);
	bindCardButton(item, button, () =>
		button.parentElement === rail && getFeedActionBar(item, data) === rail
		&& extractFeedVideoId(item) === id
		&& (!!id || collectSlideshowImageUrls(item).length > 0));
	if (id) {
		const videoData = itemData.get(item, data);
		videoData.id = id;
		videoData.videoApiId = id;
		void downloadHook(button, videoData);
	} else {
		attachFeedSlideshowPickerLauncher(button, item);
	}
	return true;
};
