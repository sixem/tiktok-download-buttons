// Chromium download executor.
//
// Both page blobs and fetched videos go through the downloads API so
// Chromium can create the configured subfolder and report completion.

import { TTDB } from '@/content/core/state';
import { readVideoBlob, sendRuntimeMessage } from '@/content/utils';
import { registerPendingDownloadSession } from '@/content/download/state/session-store';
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
	toastId,
	sourceTag,
	attemptLabel,
	isRetry = false,
	toastPresenter,
	logDownload
}: {
	url: string;
	filename: string;
	subFolder: string;
	toastId: string;
	sourceTag: DownloadTag;
	attemptLabel: string;
	isRetry?: boolean;
	toastPresenter: DownloadToastPresenter;
	logDownload: any;
}) => {
	try {
		// TikTok owns existing blob URLs. Never revoke those or fetch them
		// a second time. Track only object URLs created by the extension.
		let objectUrl: string | null = null;
		if (!url.startsWith('blob:')) {
			const probeResponse = await fetch(url, TTDB.headers);
			const responseBlob = await readVideoBlob(probeResponse, toastPresenter.showDownloading);
			if (!responseBlob) {
				logDownload.warn(
					`Attempt ${attemptLabel}: probe failed (${probeResponse.headers.get('Content-Type') || ''} - ${probeResponse.status})`
				);
				logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
				toastPresenter.showBlockedNoTabFallback();
				return;
			}

			logDownload.info(`Attempt ${attemptLabel}: probe valid`, probeResponse);

			objectUrl = URL.createObjectURL(responseBlob);
		}

		let response: any = null;
		try {
			response = await sendRuntimeMessage({
				task: 'fileDownload',
				url: objectUrl ?? url,
				filename,
				subFolder
			});
		} catch (error) {
			logDownload.warn(`Attempt ${attemptLabel}: download request failed`, error);
			revokeObjectUrl(objectUrl);
			logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
			toastPresenter.showBlockedNoTabFallback();
			return;
		}

		if (response?.success && typeof response.itemId === 'number') {
			registerPendingDownloadSession({
				itemId: response.itemId,
				session: {
					objectUrl,
					// A fetched video already reached the save step. Don't restart its bar at zero.
					onProgress: objectUrl ? undefined : toastPresenter.showDownloading,
					toastId,
					filename,
					sourceTag,
					originalUrl: url,
					retry: objectUrl && !isRetry ? { method: 'chromium', subFolder } : null
				},
				safetyTimeoutMs: CHROMIUM_SAFETY_REVOKE_MS
			});

			logDownload.info(`Attempt ${attemptLabel}: download started`, {
				url,
				itemId: response.itemId
			});

			return;
		}

		logDownload.warn(`Attempt ${attemptLabel}: download failed`, response);
		revokeObjectUrl(objectUrl);
		logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
		toastPresenter.showBlockedNoTabFallback();
	} catch (error) {
		logDownload.error(`Attempt ${attemptLabel}: fetch error`, error);
		logDownload.warn(`Attempt ${attemptLabel}: download blocked (no tab fallback)`);
		toastPresenter.showBlockedNoTabFallback();
	}
};
