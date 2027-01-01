// Shared in-page fetch->blob fallback.
//
// This keeps retry behavior in one place so Firefox retry paths and future
// fallback call-sites do not drift in probe logic or toast semantics.

import { fetchVideo, sendRuntimeMessage } from '@/content/utils';
import { registerPendingDownloadSession, type VideoRetry } from '@/content/download/state/session-store';
import type { DownloadStartResponse, DownloadTag } from '@/types';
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
	retry,
	toastTag,
	sourceTag = null,
	logDownload
}: {
	url: string;
	filename: string;
	toastPresenter: DownloadToastPresenter;
	toastTag?: string | null;
	sourceTag?: DownloadTag | null;
	retry: VideoRetry;
	logDownload: any;
}) => {
	const resolvedToastTag = typeof toastTag === 'string' ? toastTag : sourceTag;

	if (!url || typeof url !== 'string' || !/^https?:/i.test(url)) {
		return false;
	}

	try {
		toastPresenter.showRetryingInPageFetch();

		const result = await fetchVideo(url, toastPresenter.showDownloading, false, toastPresenter);
		if (toastPresenter.signal.aborted) return true;
		if (result.kind === 'stalled') {
			toastPresenter.showStalled(() => retry('manual'));
			return true;
		}
		if (result.kind === 'expired') {
			await retry('expired');
			return true;
		}
		if (result.kind !== 'blob') {
			toastPresenter.showBlockedNoTabFallback('INVALID_VIDEO');
			return true;
		}

		const blobUrl = URL.createObjectURL(result.blob);
		toastPresenter.showSaving();
		const started = attemptBlobAnchorDownload(blobUrl, filename);

		if (!started) {
			URL.revokeObjectURL(blobUrl);
			return false;
		}

		const tracked = await sendRuntimeMessage({ task: 'watchBlobDownload', url: blobUrl })
			.catch(() => null) as DownloadStartResponse | null;
		if (tracked?.success && typeof tracked.itemId === 'number') {
			registerPendingDownloadSession({
				itemId: tracked.itemId,
				session: {
					objectUrl: blobUrl,
					presenter: toastPresenter,
					terminalTag: resolvedToastTag,
					retry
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
		if (!toastPresenter.signal.aborted) toastPresenter.showBlockedNoTabFallback('NETWORK_FAILED');
		return true;
	}
};
