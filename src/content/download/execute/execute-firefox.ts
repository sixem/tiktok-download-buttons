// Firefox download executor.
//
// Firefox starts downloads directly from the service worker and uses an in-page
// fetch->blob retry when the browser reports SERVER_FORBIDDEN.

import { sendRuntimeMessage } from '@/content/utils';
import { registerPendingDownloadSession, type VideoRetry } from '@/content/download/state/session-store';
import type { DownloadToastPresenter } from '@/content/download/ui/toast-presenter';
import type { DownloadTag } from '@/types';

export const executeFirefoxDownload = async ({
	url,
	filename,
	subFolder,
	pageUrl,
	sourceTag,
	attemptLabel,
	toastPresenter,
	retry,
	logDownload
}: {
	url: string;
	filename: string;
	subFolder: string;
	pageUrl: string | null;
	sourceTag: DownloadTag;
	attemptLabel: string;
	toastPresenter: DownloadToastPresenter;
	retry: VideoRetry;
	logDownload: any;
}) => {
	toastPresenter.setPending();
	let response: any = null;
	try {
		response = await sendRuntimeMessage({
			task: 'fileDownload',
			url,
			filename,
			subFolder,
			...(toastPresenter.showSpeed && { trackBytes: true }),
			referer: pageUrl
		});
	} catch (error) {
		logDownload.warn(`Attempt ${attemptLabel}: download request failed`, error);
		toastPresenter.showBlockedNoTabFallback('START_FAILED');
		return;
	}

	if (response?.success && typeof response.itemId === 'number') {
		registerPendingDownloadSession({
			itemId: response.itemId,
			session: { objectUrl: null, presenter: toastPresenter, terminalTag: sourceTag, retry }
		});

		logDownload.info(`Attempt ${attemptLabel}: download started`, {
			url,
			itemId: response.itemId
		});

		return;
	}

	logDownload.warn(`Attempt ${attemptLabel}: download failed`, response);

	if (toastPresenter.signal.aborted) toastPresenter.showTerminalStatus({ isComplete: false, error: 'USER_CANCELED' });
	else return retry('blocked');
};
