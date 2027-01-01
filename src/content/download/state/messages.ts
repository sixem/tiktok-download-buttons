import { sendRuntimeMessage } from '@/content/utils/browser/extension';
import type { DownloadProgressMessage, DownloadStatusMessage } from '@/types';

export const isDownloadUpdate = (data: unknown): data is DownloadStatusMessage | DownloadProgressMessage => {
	if (!data || typeof data !== 'object') return false;
	const message = data as Record<string, unknown>;
	if (!Number.isSafeInteger(message.itemId)) return false;
	if (message.bytesReceived !== undefined && !Number.isFinite(message.bytesReceived)) return false;
	if (message.task === 'downloadProgress') {
		if (['paused', 'stalled', 'saving'].some(key => message[key] !== undefined && typeof message[key] !== 'boolean')) return false;
		if (message.totalBytes !== undefined && !Number.isFinite(message.totalBytes)) return false;
		const percent = message.percent;
		return percent === null || (typeof percent === 'number' && percent >= 0 && percent < 100);
	}
	return message.task === 'downloadStatus' && (message.state === 'complete' || message.state === 'error');
};

export const isRejectedLink = (error: unknown) =>
	['SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'FORBIDDEN'].includes(String(error).toUpperCase());

export const cancelBrowserDownload = async (itemId: number) => {
	const response = await sendRuntimeMessage({ task: 'cancelDownload', itemId }).catch(() => null);
	return (response as { success?: boolean } | null)?.success === true;
};

export const requestStalledRetry = async (itemId: number) => {
	const response = await sendRuntimeMessage({ task: 'retryStalled', itemId }).catch(() => null);
	return (response as { success?: boolean } | null)?.success === true;
};
