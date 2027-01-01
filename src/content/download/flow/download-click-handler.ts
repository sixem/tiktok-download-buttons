// Download click handler.
//
// This module owns the click-time orchestration: stop TikTok's bubbling handlers,
// resolve the best URL, show feedback, and start the browser download.
// Button setup and hover-preview wiring live in `download-hook.ts` and
// `preview-button-interactivity.ts`.

import { TTDB, SPLASH } from '@/content/core/state';
import {
	clearButtonLoading,
	getRuntimeInfo,
	getStoredSetting,
	startButtonLoading
} from '@/content/utils';
import { DOWNLOAD_HOOK } from '@/content/download/constants';
import { DEFAULT_NAMING_TEMPLATE } from '@/content/download/filename';
import { startDownload } from '@/content/download/flow/download-coordinator';
import { isCurrentCardButton } from '@/content/modes/shared/card-binding';
import { getGridCaption } from '@/content/item-data/grid';
import { getFeedAuthor } from '@/content/item-data/feed';
import { extractDescriptionText } from '@/content/item-data/extraction-helpers';
import { getButtonMedia } from '@/content/extractors/video-url';
import {
	armPreviewCapture,
	getCachedPreviewUrl,
	waitForPreviewUrl
} from '@/content/download/state/preview-url-cache';
import {
	resolveDownloadAttempt,
	type DownloadAttemptAttrs,
	type DownloadAttemptSource
} from '@/content/download/flow/resolve-download-attempt';
import { nextAttemptIdForKey } from '@/content/download/flow/attempt-counter';
import type { DownloadTag, ItemVideoData } from '@/types';

const getNameTemplate = async () => {
	const nameTemplate = await getStoredSetting('download-naming-template');

	if (!(typeof nameTemplate === 'string' || nameTemplate instanceof String)) return DEFAULT_NAMING_TEMPLATE;
	return nameTemplate.trim() || DEFAULT_NAMING_TEMPLATE;
};

const readButtonDownloadAttrs = (button: HTMLElement, videoData: ItemVideoData): DownloadAttemptAttrs => {
	const filename = button.getAttribute('filename') || null;
	const apiId = button.getAttribute('video-id') || null;
	const url = button.getAttribute('href') || null;
	const attrPageUrl = button.getAttribute('data-video-page-url') || null;

	return {
		filename,
		apiId,
		url,
		pageUrl: attrPageUrl || videoData.pageUrl || null
	};
};

const waitForPreviewUrlFromClick = async ({
	attemptKey,
	toastId,
	preparation,
	apiId,
	logDownload,
	attemptLabel
}: {
	attemptKey: string;
	toastId: string;
	preparation: AbortController;
	apiId: string;
	logDownload: any;
	attemptLabel: string;
}) => {
	logDownload.info(`Attempt ${attemptLabel}: preview URL cache miss`, {
		videoKey: attemptKey,
		videoId: apiId,
		waitMs: DOWNLOAD_HOOK.previewWaitMs
	});

	// Arm a short capture window and wait. This only works if TikTok actually requests
	// the preview URL (often on hover). We keep messaging explicit so it doesn't feel "stuck".
	armPreviewCapture(apiId, 'click', DOWNLOAD_HOOK.previewCaptureWindowMs);

	SPLASH.message({
		title: 'Preparing download',
		detail: 'Hover the video to load its preview.'
	}, {
		id: toastId,
		onCancel: async () => {
			preparation.abort();
			SPLASH.message('Download cancelled', { id: toastId, state: 2 });
		},
		state: 0,
		sticky: true,
		spinner: true,
		hideMeta: true
	});

	const waited = await waitForPreviewUrl(apiId, DOWNLOAD_HOOK.previewWaitMs);
	if (preparation.signal.aborted) return null;

	if (waited) {
		logDownload.info(`Attempt ${attemptLabel}: preview URL captured`, {
			videoKey: attemptKey,
			videoId: apiId,
			url: waited
		});
	} else {
		logDownload.info(`Attempt ${attemptLabel}: preview URL not found in time`, {
			videoKey: attemptKey,
			videoId: apiId
		});
	}

	return waited;
};

const sourceTags: Record<NonNullable<DownloadAttemptSource>, DownloadTag> = {
	'web-api': 'API',
	'item-detail-api': 'API',
	'preview-cache': 'INTERCEPT',
	'dom-blob': 'BLOB',
	dom: 'DOM'
};

// Firefox API downloads are started from the extension context, so some signed
// TikTok video URLs need a page-like referer to be accepted reliably.
const getRefererCandidate = (pageUrl: string | null) => {
	if (pageUrl && /^https?:/i.test(pageUrl)) {
		return pageUrl;
	}

	const currentUrl = window.location.href;
	return /^https?:/i.test(currentUrl) ? currentUrl : null;
};

export const createDownloadClickHandler = (button: HTMLElement, boundData: ItemVideoData) => async (e: MouseEvent) => {
	// Browser mode can reuse a single button across mode switches.
	// If this button is currently acting as slideshow launcher, let that handler run.
	if (button.getAttribute('data-ttdb-content-type') === 'slideshow') {
		return true;
	}

	// TikTok attaches various click handlers high up in the tree (and sometimes on the cards
	// themselves). If our overlay button bubbles up, it can toggle playback or trigger navigation.
	// We treat the TTDB button as a self-contained control.
	e.preventDefault();
	e.stopPropagation();
	e.stopImmediatePropagation?.();

	if (button.classList.contains('loading')) {
		return false;
	}

	startButtonLoading(button);

	// The viewer can reuse both the element and its data while settings load.
	const videoData = { ...boundData };
	const attrs = readButtonDownloadAttrs(button, videoData);
	const logDownload = TTDB.LOG.ns('download');
	const attemptKey = String(attrs.apiId || videoData.videoApiId || videoData.id || attrs.url || 'unknown');
	const attemptId = nextAttemptIdForKey(attemptKey);
	const attemptLabel = `#${attemptId}`;
	const toastId = `download-${crypto.randomUUID()}`;
	const preparation = new AbortController();

	logDownload.info(`Attempt ${attemptLabel}: start`, {
		videoKey: attemptKey,
		filename: attrs.filename,
		videoId: attrs.apiId,
		url: attrs.url
	});

	try {
		// Capture late-rendered credits and media together before the first await.
		const media = getButtonMedia(button);
		const domVideoUrl = media.url;
		const card = button.ttdbItem;
		if (card && attrs.apiId) {
			const grid = button.classList.contains('ttdb__button_grid');
			const feed = button.classList.contains('ttdb__button_feed');
			const author = feed ? getFeedAuthor(card) : null;
			videoData.user = media.user || author || videoData.user;
			videoData.description = media.description
				?? (grid ? getGridCaption(card, attrs.apiId) : extractDescriptionText(card))
				?? videoData.description;
		}
		const [nameTemplate, runtimeInfo] = await Promise.all([getNameTemplate(), getRuntimeInfo()]);

		if (domVideoUrl) {
			logDownload.info(`Attempt ${attemptLabel}: DOM URL found`, {
				videoKey: attemptKey,
				url: domVideoUrl,
				source: domVideoUrl.startsWith('blob:') ? 'dom-blob' : 'dom'
			});
		}

		const previewCachedUrl = attrs.apiId ? getCachedPreviewUrl(attrs.apiId) : null;
		if (previewCachedUrl && attrs.apiId) {
			logDownload.info(`Attempt ${attemptLabel}: preview URL cache hit`, {
				videoKey: attemptKey,
				videoId: attrs.apiId,
				url: previewCachedUrl
			});
		}

		let resolution = await resolveDownloadAttempt({
			videoData,
			attrs,
			env: {
				chromium: runtimeInfo.isChromium
			},
			nameTemplate,
			candidates: {
				domVideoUrl,
				previewCachedUrl,
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		if (resolution.needsPreviewWait && attrs.apiId) {
			const waitedPreviewUrl = await waitForPreviewUrlFromClick({
				attemptKey,
				toastId,
				preparation,
				apiId: attrs.apiId,
				logDownload,
				attemptLabel
			});

			if (preparation.signal.aborted) return;

			// Firefox may mount a player on hover without exposing resource
			// timing. Only re-read a card still bound to the original post.
			const lateMedia = card && isCurrentCardButton(card, button)
				&& button.getAttribute('video-id') === attrs.apiId ? getButtonMedia(button) : null;
			if (lateMedia) {
				videoData.user ||= lateMedia.user;
				videoData.description ??= lateMedia.description;
			}

			resolution = await resolveDownloadAttempt({
				previousMetadata: resolution.apiData,
				videoData,
				attrs,
				env: {
					chromium: runtimeInfo.isChromium
				},
				nameTemplate,
				candidates: {
					domVideoUrl: lateMedia?.url || domVideoUrl,
					previewCachedUrl: getCachedPreviewUrl(attrs.apiId),
					previewWaitedUrl: waitedPreviewUrl,
					previewWaitAttempted: true
				}
			});
		}

		if (preparation.signal.aborted) return;
		if (resolution.blockedReason === 'firefox-blob') {
			logDownload.warn(`Attempt ${attemptLabel}: blob URL blocked on Firefox`);
			SPLASH.message({
				title: 'Download blocked on Firefox',
				detail: 'This video only exposed a blob URL. Hover the card to load a preview, then try again.'
			}, {
				id: toastId,
				duration: 6500,
				state: 3,
				hideMeta: true
			});
			return;
		}

		if (!resolution.videoUrl) {
			logDownload.warn(`Attempt ${attemptLabel}: no video URL resolved`);
			SPLASH.message({
				title: 'No downloadable video URL',
				detail: 'Try again, or try another post.'
			}, {
				id: toastId,
				duration: 6000,
				state: 3,
				hideMeta: true
			});
			return;
		}

		const resolvedFilename = resolution.filename || attrs.filename;
		if (!resolvedFilename) {
			logDownload.warn(`Attempt ${attemptLabel}: missing filename after resolution`);
			SPLASH.message('Missing download filename', { id: toastId, state: 3 });
			return;
		}

		logDownload.info(`Attempt ${attemptLabel}: download start`, {
			videoKey: attemptKey,
			url: resolution.videoUrl,
			filename: resolvedFilename,
			source: resolution.source
		});

		const downloadContext = {
			videoKey: attemptKey,
			source: resolution.source,
			videoId: attrs.apiId || videoData.videoApiId || videoData.videoId || null,
			user: videoData.user || null,
			pageUrl: getRefererCandidate(attrs.pageUrl || null)
		};

		// Keep the button busy until the browser accepts or rejects the request.
		// Chromium may still be fetching the file after URL resolution finishes.
		await startDownload({
			url: resolution.videoUrl,
			filename: resolvedFilename,
			attemptId,
			toastId,
			preparationSignal: preparation.signal,
			context: downloadContext,
			sourceTag: sourceTags[resolution.source ?? 'dom']
		});
	} catch (error) {
		if (preparation.signal.aborted) return;
		logDownload.error('Could not prepare the download', error);
		SPLASH.message({
			title: 'Could not start download',
			detail: 'Try again. If the extension was updated, refresh this tab.'
		}, { id: toastId, duration: 6000, state: 3, hideMeta: true });
	} finally {
		clearButtonLoading(button);
	}
};
