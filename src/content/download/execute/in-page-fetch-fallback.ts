// Shared in-page fetch->blob fallback.
//
// This keeps retry behavior in one place so Firefox retry paths and future
// fallback call-sites do not drift in probe logic or toast semantics.

import { readVideoBlob, sendRuntimeMessage } from '@/content/utils';
import { registerPendingDownloadSession } from '@/content/download/state/session-store';
import type { DownloadStartResponse, DownloadTag } from '@/types';
import { TTDB } from '@/content/core/state';
import { IN_PAGE_FETCH } from '@/content/download/constants';
import { attemptBlobAnchorDownload } from '@/content/download/execute/blob-anchor';
import type { DownloadToastPresenter } from '@/content/download/ui/toast-presenter';

export const formatChainedDownloadTag = (fromTag: string | null | undefined, toTag: string) => {
	if (!toTag) return fromTag || null;
	if (!fromTag) return toTag;
	if (fromTag === toTag) return toTag;
	return `${fromTag}->${toTag}`;
};

export const executeInPageFetchBlobFallback = async ({
	url,
	filename,
	toastPresenter,
	toastTag,
	sourceTag = null,
	logDownload
}: {
	url: string;
	filename: string;
	toastPresenter: DownloadToastPresenter;
	toastTag?: string | null;
	sourceTag?: DownloadTag | null;
	logDownload: any;
}) => {
	const resolvedToastTag = typeof toastTag === 'string' ? toastTag : sourceTag;

	if (!url || typeof url !== 'string' || !/^https?:/i.test(url)) {
		return false;
	}

	try {
		toastPresenter.showRetryingInPageFetch();

		const response = await fetch(url, TTDB.headers);
		const blob = await readVideoBlob(response, toastPresenter.showDownloading);
		if (!blob) {
			logDownload?.warn?.('in-page fetch fallback probe failed', {
				status: response?.status,
				contentType: response.headers.get('Content-Type'),
				sourceTag: sourceTag || null
			});
			return false;
		}

		const blobUrl = URL.createObjectURL(blob);
		const started = attemptBlobAnchorDownload(blobUrl, filename);

		if (!started) {
			URL.revokeObjectURL(blobUrl);
			return false;
		}

		const result = await sendRuntimeMessage({ task: 'watchBlobDownload', url: blobUrl })
			.catch(() => null) as DownloadStartResponse | null;
		if (result?.success && typeof result.itemId === 'number') {
			registerPendingDownloadSession({
				itemId: result.itemId,
				session: {
					objectUrl: blobUrl,
					toastId: toastPresenter.toastId,
					filename,
					sourceTag,
					terminalTag: resolvedToastTag,
					originalUrl: url,
					retry: null
				}
			});
		} else {
			setTimeout(() => URL.revokeObjectURL(blobUrl), IN_PAGE_FETCH.blobRevokeDelayMs);
			toastPresenter.showUnconfirmed(resolvedToastTag);
		}

		logDownload?.info?.('in-page fetch fallback result', {
			started,
			sourceTag: sourceTag || null
		});
		return started;
	} catch (error) {
		logDownload?.warn?.('in-page fetch fallback error', {
			error,
			sourceTag: sourceTag || null
		});
		return false;
	}
};
