// Download coordinator (content script).
//
// This module is intentionally small:
// - dispatcher for browser runtime branches
// - shared setup/teardown (toast ID, listener wiring, button state)

import { TTDB, UTIL } from '@/content/core/state';
import {
	clearButtonLoading,
	getRuntimeInfo,
	getStoredSetting,
	hashString
} from '@/content/utils';
import { executeChromiumDownload } from '@/content/download/execute/execute-chromium';
import { executeFirefoxDownload } from '@/content/download/execute/execute-firefox';
import {
	executeInPageFetchBlobFallback,
	formatChainedDownloadTag
} from '@/content/download/execute/in-page-fetch-fallback';
import {
	ensureDownloadStatusListener,
	prunePendingDownloadSessions
} from '@/content/download/state/session-store';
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
	buttonElement?: HTMLElement | null;
	attemptId?: string | number | null;
	context?: DownloadContext | null;
	sourceTag: DownloadTag;
};

const createToastId = ({
	videoKey,
	attemptId
}: {
	videoKey: string;
	attemptId: string | number | null;
}) => {
	const keyHash = hashString(videoKey) || Date.now();
	return `download-${keyHash}${attemptId ? `-${attemptId}` : ''}`;
};

const resolveSubFolder = async () => {
	const value = await getStoredSetting('download-subfolder-path');
	if (!(typeof value === 'string' || value instanceof String)) {
		return '';
	}
	return String(value).trim();
};

const ensureCoordinatorDownloadStatusListener = () => {
	ensureDownloadStatusListener({
		onRetryRequested: ({ session }) => {
			const retryPresenter = createDownloadToastPresenter({
				toastId: String(session.toastId),
				filename: String(session.filename),
				sourceTag: session.sourceTag || null
			});

			// A page anchor cannot request a relative path. Retry Chromium
			// through the downloads API with the folder captured at click time.
			if (session.retry?.method === 'chromium') {
				retryPresenter.showRetryingInPageFetch();
				void executeChromiumDownload({
					url: session.originalUrl,
					filename: session.filename,
					subFolder: session.retry.subFolder,
					toastId: session.toastId,
					sourceTag: session.sourceTag,
					attemptLabel: 'retry',
					isRetry: true,
					toastPresenter: retryPresenter,
					logDownload: TTDB.LOG.ns('download')
				});
				return;
			}

			const chainedTag = formatChainedDownloadTag(session.sourceTag || null, 'BLOB');
			void executeInPageFetchBlobFallback({
				url: String(session.originalUrl || ''),
				filename: String(session.filename || 'video.mp4'),
				toastPresenter: retryPresenter,
				toastTag: chainedTag,
				sourceTag: session.sourceTag || null,
				probeMode: 'video-content-type',
				logDownload: TTDB.LOG?.ns?.('download')
			}).then((started) => {
				if (!started) {
					retryPresenter.showInPageFetchResult({
						started: false,
						tag: chainedTag
					});
				}
			});
		},
		onTerminalStatus: ({ itemId, state, error, session }) => {
			const presenter = createDownloadToastPresenter({
				toastId: String(session.toastId),
				filename: String(session.filename),
				sourceTag: session.sourceTag || null
			});

			presenter.showTerminalStatus({
				isComplete: state === 'complete',
				error,
				tag: session.sourceTag || null
			});

			TTDB.LOG?.ns?.('download')?.info?.('Download status', {
				itemId,
				state,
				error: error || null
			});
		}
	});
};

export const startDownload = async ({
	url,
	filename,
	buttonElement = null,
	attemptId = null,
	context = null,
	sourceTag
}: CoordinatorArgs) => {
	const logDownload = TTDB.LOG.ns('download');
	const attemptLabel = attemptId ? `#${attemptId}` : 'unknown';
	const videoKey = context?.videoKey ? String(context.videoKey) : '';
	const toastId = createToastId({
		videoKey,
		attemptId
	});
	const runtimeInfo = await getRuntimeInfo();
	const isBlobUrl = typeof url === 'string' && url.startsWith('blob:');

	const normalizedFilename = UTIL.sanitizeFilename(filename);

	const toastPresenter = createDownloadToastPresenter({
		toastId,
		filename: normalizedFilename,
		sourceTag
	});

	ensureCoordinatorDownloadStatusListener();
	prunePendingDownloadSessions('download:start');

	logDownload.info(`Attempt ${attemptLabel}: download begin`, {
		url,
		filename: normalizedFilename,
		isBlobUrl,
		context,
		sourceTag
	});

	toastPresenter.showDownloading();

	try {
		const subFolder = await resolveSubFolder();

		if (runtimeInfo.isChromium) {
			await executeChromiumDownload({
				url,
				filename: normalizedFilename,
				subFolder,
				toastId,
				sourceTag,
				attemptLabel,
				toastPresenter,
				logDownload
			});
			return;
		}

		await executeFirefoxDownload({
			url,
			filename: normalizedFilename,
			subFolder,
			pageUrl: context?.pageUrl || null,
			toastId,
			sourceTag,
			attemptLabel,
			toastPresenter,
			logDownload
		});
	} finally {
		clearButtonLoading(buttonElement);
	}
};
