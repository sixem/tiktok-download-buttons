import type { DownloadProgressMessage, DownloadStatusMessage } from '@/types';

export const isDownloadUpdate = (data: unknown): data is DownloadStatusMessage | DownloadProgressMessage => {
	if (!data || typeof data !== 'object') return false;
	const message = data as Record<string, unknown>;
	if (typeof message.itemId !== 'number') return false;
	if (message.task === 'downloadProgress') {
		const percent = message.percent;
		return percent === null || (typeof percent === 'number' && percent >= 0 && percent < 100);
	}
	return message.task === 'downloadStatus' && (message.state === 'complete' || message.state === 'error');
};
