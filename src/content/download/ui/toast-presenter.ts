// Download toast presentation helpers.
//
// Keeps toast wording and state transitions centralized so download executors
// can focus on control flow.

import { SPLASH } from '@/content/core/state';
import type { DownloadProgressMessage } from '@/types';
import { cancelBrowserDownload, requestStalledRetry } from '@/content/download/state/messages';
import { createTransferMeter, downloadError } from './transfer';

type ToastTag = string | null;

type TerminalToastArgs = {
	isComplete: boolean;
	itemId?: number;
	error?: unknown;
	tag?: ToastTag;
};

const getDisplayName = (value: string) => {
	if (!value) return 'video';
	const trimmed = String(value).trim();
	if (trimmed.length <= 42) return trimmed;
	return `${trimmed.slice(0, 28)}...${trimmed.slice(-10)}`;
};

export type DownloadToastPresenter = ReturnType<typeof createDownloadToastPresenter>;

export const createDownloadToastPresenter = ({
	toastId,
	filename,
	sourceTag,
	showSpeed = false
}: {
	toastId: string;
	filename: string;
	sourceTag: ToastTag;
	showSpeed?: boolean;
}) => {
	const displayName = getDisplayName(filename);

	const meter = createTransferMeter();
	const controller = new AbortController();
	const { signal } = controller;
	let nativeId: number | undefined;
	let pendingSave = false;
	let lastPercent: number | undefined;
	let stats = '';

	const showTerminalStatus = ({ isComplete, error, tag, itemId }: TerminalToastArgs) => {
		const cancelled = error === 'USER_CANCELED';
		return SPLASH.message({
			title: isComplete ? 'Download complete' : cancelled ? 'Download cancelled' : downloadError(error),
			detail: displayName
		}, {
			id: toastId,
			state: isComplete ? 1 : cancelled ? 2 : 3,
			progress: isComplete ? 100 : undefined,
			duration: isComplete ? 3500 : 6500,
			hideMeta: !isComplete,
			revealId: isComplete ? itemId : undefined,
			tag: tag ?? sourceTag
		});
	};

	const cancelled = () => showTerminalStatus({ isComplete: false, error: 'USER_CANCELED' });
	const onCancel = async () => {
		if (nativeId !== undefined) {
			const id = nativeId;
			const accepted = await cancelBrowserDownload(id);
			if (!accepted && nativeId === id) {
				SPLASH.message({ title: 'Cancel in browser', detail: displayName },
					{ id: toastId, sticky: true, hideMeta: true, state: 2, onCancel });
			}
			return;
		}
		controller.abort();
		if (pendingSave) {
			SPLASH.message({ title: 'Cancelling', detail: displayName }, { id: toastId, sticky: true, hideMeta: true });
		} else cancelled();
	};

	const active = (title: string, progress?: number, meta?: string, detail = displayName) => {
		if (signal.aborted) return false;
		lastPercent = progress;
		return SPLASH.message({ title, detail, meta }, {
			id: toastId, sticky: true, onCancel, spinner: progress === undefined && title !== 'Paused',
			hideMeta: !meta, progress
		});
	};
	const showDownloading = (progress?: number) => active('Downloading', progress, stats);
	const showStalled = (onRetry: () => Promise<unknown>, progress?: number, running = false) => SPLASH.message({
		title: 'Download stalled',
		detail: displayName
	}, {
		id: toastId, state: 2, hideMeta: true, sticky: running, duration: 60_000,
		progress, onRetry, onCancel: running ? onCancel : undefined
	});

	const showSaving = () => {
		pendingSave = true;
		return active('Saving', 99);
	};
	const onNativeUpdate = (data: DownloadProgressMessage, localFile: boolean) => {
		if (signal.aborted) return;
		const percent = localFile ? 99 : data.percent ?? undefined;
		if (data.paused || data.stalled || data.saving || localFile) {
			meter.reset(data.bytesReceived);
			stats = '';
			if (data.paused) return active('Paused', percent);
			if (data.stalled) return showStalled(() => requestStalledRetry(data.itemId), percent, true);
			return active('Saving', 99);
		}
		if (showSpeed) stats = meter.update(data.bytesReceived, data.totalBytes);
		return showDownloading(percent);
	};
	return {
		toastId, signal, showSpeed, showDownloading, showStalled, showSaving, showTerminalStatus, onNativeUpdate,
		setPending: () => { pendingSave = true; },
		bind: (id: number) => {
			nativeId = id;
			pendingSave = false;
			if (signal.aborted) void onCancel();
		},
		unbind: () => { nativeId = undefined; },
		onBytes: (bytes: number, total: number | null) => {
			if (!showSpeed) return;
			const next = meter.update(bytes, total);
			if (next !== stats) {
				stats = next;
				showDownloading(lastPercent);
			}
		},
		showArchive: (done: number, count: number, bytes: number) => {
			const meta = showSpeed ? meter.update(bytes, undefined, done, count) : '';
			const percent = Math.min(99, Math.floor(done * 100 / count));
			if (percent === lastPercent && stats === meta) return;
			stats = meta;
			active('Creating ZIP', percent, meta, `${done}/${count} images`);
		},
		showBlockedNoTabFallback: (reason?: string) => signal.aborted ? cancelled() : SPLASH.message({
			title: 'Download blocked',
			detail: downloadError(reason || 'INVALID_VIDEO')
		}, { id: toastId, duration: 6500, state: 3, hideMeta: true, tag: sourceTag }),
		showRetryingInPageFetch: () => {
			meter.reset();
			stats = '';
			pendingSave = false;
			return active('Retrying download');
		},
		showExpired: () => SPLASH.message({
			title: 'Download link expired',
			detail: displayName
		}, { id: toastId, state: 3, duration: 6500, hideMeta: true }),
		showUnconfirmed: (tag: ToastTag) => SPLASH.message({
			title: 'Check Downloads',
			detail: displayName,
			meta: 'Save could not be confirmed.'
		}, { id: toastId, duration: 6500, state: 2, tag })
	};
};
