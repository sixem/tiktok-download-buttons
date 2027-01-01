// Download status messages emitted by the service worker.

export type DownloadStatusState = 'complete' | 'error';

export type DownloadStatusMessage = {
	task: 'downloadStatus';
	itemId: number;
	state: DownloadStatusState;
	error?: unknown;
};

export type DownloadProgressMessage = {
	task: 'downloadProgress';
	itemId: number;
	percent: number | null;
};

export type DownloadStartResponse = {
	success?: boolean;
	itemId?: number;
	error?: unknown;
};
