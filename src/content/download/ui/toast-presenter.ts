// Download toast presentation helpers.
//
// Keeps toast wording and state transitions centralized so download executors
// can focus on control flow.

import { SPLASH } from '@/content/core/state';
import type { DownloadTag } from '@/types';

type ToastTag = DownloadTag | string | null;

type TerminalToastArgs = {
	isComplete: boolean;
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
	sourceTag
}: {
	toastId: string;
	filename: string;
	sourceTag: ToastTag;
}) => {
	const displayName = getDisplayName(filename);

	const showDownloading = (progress?: number) => SPLASH.message({
		title: 'Downloading',
		detail: displayName
	}, {
		id: toastId,
		sticky: true,
		spinner: progress === undefined,
		hideMeta: true,
		progress
	});

	return {
		toastId,
		showDownloading,
		showBlockedNoTabFallback: () => SPLASH.message({
			title: 'Download blocked',
			detail: 'TikTok blocked this download attempt. Try again in a moment.'
		}, {
			id: toastId,
			duration: 6500,
			state: 3,
			hideMeta: true,
			tag: sourceTag
		}),
		showRetryingInPageFetch: () => SPLASH.message({
			title: 'Retrying download',
			detail: displayName
		}, {
			id: toastId,
			sticky: true,
			spinner: true,
			hideMeta: true
		}),
		showUnconfirmed: (tag: ToastTag) => SPLASH.message({
			title: 'Check Downloads',
			detail: displayName,
			meta: 'Save could not be confirmed.'
		}, {
			id: toastId,
			duration: 6500,
			state: 2,
			tag
		}),
		showTerminalStatus: ({ isComplete, error, tag }: TerminalToastArgs) => {
			const cancelled = error === 'USER_CANCELED';
			return SPLASH.message({
				title: isComplete ? 'Download complete' : cancelled ? 'Download cancelled' : 'Download failed',
				detail: displayName
			}, {
				id: toastId,
				state: isComplete ? 1 : cancelled ? 2 : 3,
				progress: isComplete ? 100 : undefined,
				duration: isComplete ? 3500 : 6500,
				hideMeta: !isComplete,
				tag: tag ?? sourceTag
			});
		}
	};
};
