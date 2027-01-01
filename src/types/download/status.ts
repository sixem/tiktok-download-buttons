// Download status messages emitted by the service worker.

export type DownloadStatusState = 'complete' | 'error';

export type DownloadStatusMessage = {
	task: 'downloadStatus';
	itemId: number;
	state: DownloadStatusState;
	error?: unknown;
	bytesReceived?: number;
};

export type DownloadProgressMessage = {
	task: 'downloadProgress';
	itemId: number;
	percent: number | null;
	stalled?: boolean;
	paused?: boolean;
	saving?: boolean;
	bytesReceived?: number;
	totalBytes?: number;
};

export type DownloadStartResponse = {
	success?: boolean;
	itemId?: number;
	error?: unknown;
};
