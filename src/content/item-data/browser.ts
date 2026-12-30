// Browser-mode extraction for single video pages.
import { TTDB } from '@/content/core/state';
import { pipe } from '@/content/core/logging';
import { findVideoUrls } from '@/content/extractors/share';
import { getTikTokPostDetails } from '@/content/download/filename';
import {
	extractDescriptionId,
	extractDescriptionText,
	getTextContent,
	getUserFromProfileLink
} from './extraction-helpers';

const APP_SELECTORS = {
	userLink: 'div[class*="-DivInfoContainer "] a[href*="/@"]',
	xgWrapper: 'div[id*="xgwrapper-"]',
	spanUniqueId: 'span[class*="-SpanUniqueId"]',
	legacyCopyLink: 'p[class*="-PCopyLinkText"]'
};

const NEXT_SELECTORS = {
	userName: 'div.user-info a > h2.user-username'
};

export const extractBrowserData = (data) => {
	const videoData: any = {};
	const description = extractDescriptionText(data.container, data.env);
	if (description) videoData.description = description;

	if (data.env === TTDB.ENV.APP) {
		const userLink = data.container.querySelector(APP_SELECTORS.userLink);
		const userFromLink = getUserFromProfileLink(userLink);

		if (userFromLink) {
			videoData.user = userFromLink;
		}

		const xgWrapper = data.container.querySelector(APP_SELECTORS.xgWrapper);
		const playerId = /^xgwrapper-\d+-(\d+)$/.exec(xgWrapper?.id || '')?.[1];
		if (playerId) {
			videoData.videoApiId = playerId;
			const spanUniqueId = data.container.querySelector(APP_SELECTORS.spanUniqueId);
			if (!videoData.user && spanUniqueId) videoData.user = getTextContent(spanUniqueId);
		} else {
			const copyLink = data.container.querySelector(APP_SELECTORS.legacyCopyLink);
			const post = getTikTokPostDetails(window.location.pathname) || getTikTokPostDetails(copyLink?.textContent);
			if (post) {
				videoData.videoApiId = post.id;
				videoData.user = post.user;
				videoData.pageUrl = post.pageUrl;
			}
		}

		if (!videoData.videoApiId) {
			const shareData = findVideoUrls(data.container);

			if (shareData) {
				videoData.user = shareData.username;
				videoData.videoApiId = shareData.videoId;

				pipe('[BROWSER] Extracted from share URLs:', videoData);
			}
		}
	} else if (data.env === TTDB.ENV.__NEXT) {
		const itemUser = data.container.querySelector(NEXT_SELECTORS.userName);

		if (itemUser) {
			videoData.user = getTextContent(itemUser);
		}
	}

	const currentPost = getTikTokPostDetails(window.location.pathname);
	if (currentPost && (!videoData.videoApiId || videoData.videoApiId === currentPost.id)) {
		videoData.user = currentPost.user;
		videoData.videoApiId = currentPost.id;
		videoData.pageUrl = currentPost.pageUrl;
	}

	const descriptionIdentifier = extractDescriptionId(data.container, data.env);

	if (descriptionIdentifier) {
		videoData.id = descriptionIdentifier;
	}

	return videoData;
};
