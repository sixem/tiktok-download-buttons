// Chromium download executor.
//
// Both page blobs and fetched videos go through the downloads API so
// Chromium can create the configured subfolder and report completion.

import { fetchVideo, sendRuntimeMessage } from '@/content/utils';
import { registerPendingDownloadSession, type VideoRetry } from '@/content/download/state/session-store';
import type { DownloadToastPresenter } from '@/content/download/ui/toast-presenter';
import type { DownloadTag } from '@/types';

const CHROMIUM_SAFETY_REVOKE_MS = 2 * 60 * 60 * 1000;

const revokeObjectUrl = (objectUrl: string | null) => {
	if (!objectUrl) return;
	try {
		URL.revokeObjectURL(objectUrl);
	} catch (_) {
		// Best-effort cleanup.
	}
};

export const executeChromiumDownload = async ({
	url,
	filename,
	subFolder,
	sourceTag,
	attemptLabel,
	allowDirect,
	toastPresenter,
	retry,
	logDownload
}: {
	url: string;
	filename: string;
	subFolder: string;
	sourceTag: DownloadTag;
	attemptLabel: string;
	allowDirect: boolean;
	toastPresenter: DownloadToastPresenter;
	retry: VideoRetry;
	logDownload: any;
}) => {
	try {
		// TikTok owns existing blob URLs. Never revoke those or fetch them
		// a second time. Track only object URLs created by the extension.
		let objectUrl: string | null = null;
		let expectedSize: number | undefined;
		if (!url.startsWith('blob:')) {
			const result = await fetchVideo(url, toastPresenter.showDownloading, allowDirect, toastPresenter);
			if (toastPresenter.signal.aborted) return;
			if (result.kind === 'stalled') {
				toastPresenter.showStalled(() => retry('manual'));
				return;
			}
			if (result.kind === 'expired') return retry('expired');
			if (result.kind === 'direct') expectedSize = result.expectedSize;
			else if (result.kind === 'blob') objectUrl = URL.createObjectURL(result.blob);
			else {
				toastPresenter.showBlockedNoTabFallback();
				return;
			}
		}

		if (objectUrl) toastPresenter.showSaving();
		else toastPresenter.setPending();
		let response: any = null;
		try {
			response = await sendRuntimeMessage({
				task: 'fileDownload',
				url: objectUrl ?? url,
				...(expectedSize && { expectedSize }),
				filename,
				...(toastPresenter.showSpeed && !objectUrl && { trackBytes: true }),
				subFolder
			});
		} catch (error) {
			logDownload.warn(`Attempt ${attemptLabel}: download request failed`, error);
			revokeObjectUrl(objectUrl);
			logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
			toastPresenter.showBlockedNoTabFallback('START_FAILED');
			return;
		}

		if (response?.success && typeof response.itemId === 'number') {
			registerPendingDownloadSession({
				itemId: response.itemId,
				session: { objectUrl, presenter: toastPresenter, terminalTag: sourceTag, retry },
				safetyTimeoutMs: CHROMIUM_SAFETY_REVOKE_MS
			});

			logDownload.info(`Attempt ${attemptLabel}: download started`, {
				url,
				itemId: response.itemId
			});

			return;
		}

		if (expectedSize && response?.success === false && !toastPresenter.signal.aborted) return retry('blocked');
		logDownload.warn(`Attempt ${attemptLabel}: download failed`, response);
		revokeObjectUrl(objectUrl);
		logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
		toastPresenter.showBlockedNoTabFallback('START_FAILED');
	} catch (error) {
		logDownload.error(`Attempt ${attemptLabel}: fetch error`, error);
		logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
		toastPresenter.showBlockedNoTabFallback('NETWORK_FAILED');
	}
};
