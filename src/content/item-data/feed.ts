// Feed-mode extraction for scrolling timeline items.
import { findVideoUrls } from '@/content/extractors/share';
import { extractDescriptionId, extractDescriptionText, getTextContent, getUserFromProfileLink, selectFirst } from '@/content/item-data/extraction-helpers';

const FEED_USER_SELECTORS = {
	app: 'a > [class*="AuthorTitle "]',
	__next: 'h3.author-uniqueId'
};

export const getFeedAuthor = (container: Element) => {
	const avatar = container.querySelector('a[data-e2e="video-author-avatar"][href]');
	if (avatar) return getUserFromProfileLink(avatar);
	for (const link of container.querySelectorAll('a[href^="/@"]')) {
		if (link.closest('[data-e2e="video-desc"], [data-e2e="browse-video-desc"]')) continue;
		return getUserFromProfileLink(link);
	}
	return null;
};

export const extractFeedData = (data) => {
	const videoData: any = {};
	const description = extractDescriptionText(data.container, data.env);
	if (description) videoData.description = description;

	const itemUser = selectFirst(data.container, FEED_USER_SELECTORS);

	videoData.user = getFeedAuthor(data.container) || getTextContent(itemUser);

	// Grab the canonical video ID when a link is available inside the feed item.
	const shareData = findVideoUrls(data.container);
	if (shareData) {
		videoData.user = shareData.username;
		videoData.videoApiId = shareData.videoId;
		videoData.pageUrl = `https://www.tiktok.com/@${shareData.username}/video/${shareData.videoId}`;
	}

	const descriptionIdentifier = extractDescriptionId(data.container, data.env);
	if (descriptionIdentifier) {
		videoData.id = descriptionIdentifier;
	} else if (videoData.videoApiId) {
		videoData.id = videoData.videoApiId;
	} else {
		videoData.id = Date.now();
	}

	// If we have a video ID but still no page URL (e.g., missing username), build a generic permalink.
	if (!videoData.pageUrl && videoData.videoApiId) {
		if (videoData.user) {
			videoData.pageUrl = `https://www.tiktok.com/@${videoData.user}/video/${videoData.videoApiId}`;
		} else {
			videoData.pageUrl = `https://www.tiktok.com/video/${videoData.videoApiId}`;
		}
	}

	return videoData;
};
