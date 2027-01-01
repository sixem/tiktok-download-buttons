// Download coordinator (content script).
//
// This module is intentionally small:
// - dispatcher for browser runtime branches
// - shared setup/teardown (toast ID, listener wiring, button state)

import { TTDB, UTIL } from '@/content/core/state';
import {
	getRuntimeInfo,
	getStoredSetting
} from '@/content/utils';
import { executeChromiumDownload } from '@/content/download/execute/execute-chromium';
import { executeFirefoxDownload } from '@/content/download/execute/execute-firefox';
import {
	executeInPageFetchBlobFallback,
	formatChainedDownloadTag
} from '@/content/download/execute/in-page-fetch-fallback';
import { ensureDownloadStatusListener, type VideoRetry } from '@/content/download/state/session-store';
import { refreshVideoUrl } from '@/content/download/flow/resolve-download-attempt';
import { getMediaPostId, isUsableVideoUrl } from '@/content/extractors/media-identity';
import { createDownloadToastPresenter } from '@/content/download/ui/toast-presenter';
import type { DownloadTag } from '@/types';

export type DownloadContext = {
	videoKey?: string;
	source?: string;
	videoId?: string;
	user?: string | null;
	pageUrl?: string | null;
};

type CoordinatorArgs = {
	url: string;
	filename: string;
	attemptId?: string | number | null;
	toastId?: string;
	preparationSignal?: AbortSignal;
	context?: DownloadContext | null;
	sourceTag: DownloadTag;
};

const resolveSubFolder = async () => {
	const value = await getStoredSetting('download-subfolder-path');
	if (!(typeof value === 'string' || value instanceof String)) {
		return '';
	}
	return String(value).trim();
};

export const startDownload = async ({
	url,
	filename,
	attemptId = null,
	toastId = `download-${crypto.randomUUID()}`,
	preparationSignal,
	context = null,
	sourceTag
}: CoordinatorArgs) => {
	const logDownload = TTDB.LOG.ns('download');
	const attemptLabel = attemptId ? `#${attemptId}` : 'unknown';
	const [runtimeInfo, subFolder, showSpeed] = await Promise.all([
		getRuntimeInfo(), resolveSubFolder(), getStoredSetting('download-show-speed').catch(() => false)
	]);
	if (preparationSignal?.aborted) return;
	const isBlobUrl = typeof url === 'string' && url.startsWith('blob:');

	const normalizedFilename = UTIL.sanitizeFilename(filename);

	const toastPresenter = createDownloadToastPresenter({
		toastId,
		filename: normalizedFilename,
		sourceTag,
		showSpeed: showSpeed === true
	});

	ensureDownloadStatusListener();

	logDownload.info(`Attempt ${attemptLabel}: download begin`, {
		url,
		filename: normalizedFilename,
		isBlobUrl,
		context,
		sourceTag
	});

	toastPresenter.showDownloading();

	// Retries retain the clicked post, path and toast across SPA navigation.
	const videoId = context?.videoId || getMediaPostId(url) || undefined;
	type Attempt = 'initial' | 'refreshed' | 'fallback';
	const run = async (currentUrl: string, attempt: Attempt = 'initial'): Promise<void> => {
		if (toastPresenter.signal.aborted) return;
		const blob = currentUrl.startsWith('blob:');
		const usable = () => blob || isUsableVideoUrl(currentUrl, videoId);
		const retry: VideoRetry = async (reason) => {
			if (toastPresenter.signal.aborted) return;
			const manual = reason === 'manual';
			if (!manual && (attempt !== 'initial' || blob)) {
				if (attempt === 'refreshed' && reason === 'blocked' && runtimeInfo.isFirefox && usable()) {
					return run(currentUrl, 'fallback');
				}
				if (reason === 'expired') toastPresenter.showExpired();
				else toastPresenter.showTerminalStatus({ isComplete: false, error: 'SERVER_FORBIDDEN' });
				return;
			}

			toastPresenter.showRetryingInPageFetch();
			const fresh = blob ? null : await refreshVideoUrl({ ...context, videoId }, currentUrl);
			if (toastPresenter.signal.aborted) return;
			// Never replay a known-expired link. An otherwise usable URL can still
			// work on a different transport (e.g. Firefox's page fetch).
			if (!fresh && (!usable() || reason === 'expired')) {
				toastPresenter.showExpired();
				return;
			}
			if (manual) return run(fresh || currentUrl);
			// If the native Chromium request was blocked, use the checked page fetch
			// for the replacement, including when it has a new signed URL.
			if (runtimeInfo.isChromium && reason === 'blocked') return run(fresh || currentUrl, 'fallback');
			return fresh ? run(fresh, 'refreshed') : run(currentUrl, 'fallback');
		};

		if (!usable()) return retry('expired');
		const request = {
			url: currentUrl,
			filename: normalizedFilename,
			subFolder,
			sourceTag,
			attemptLabel,
			toastPresenter,
			logDownload,
			retry
		};
		if (runtimeInfo.isChromium) {
			return executeChromiumDownload({ ...request, allowDirect: attempt !== 'fallback' });
		}
		if (attempt === 'fallback') {
			const tag = formatChainedDownloadTag(sourceTag, 'BLOB');
			const handled = await executeInPageFetchBlobFallback({ ...request, toastTag: tag });
			if (!handled && !toastPresenter.signal.aborted) toastPresenter.showTerminalStatus({ isComplete: false, error: 'START_FAILED', tag });
			return;
		}
		return executeFirefoxDownload({ ...request, pageUrl: context?.pageUrl || null });
	};
	return run(url);
};
