// Toast rendering for image batch progress/final states.

import { SPLASH } from '@/content/core/state';
import { IMAGE_BATCH } from '@/content/download/constants';
import type { BatchSession } from '@/content/download/batch/types';
import { requestStalledRetry } from '@/content/download/state/messages';
import { downloadError } from '@/content/download/ui/transfer';
import { getDoneCount } from '@/content/download/batch/session-store';

export const renderProgressToast = (batch: BatchSession) => {
	if (!SPLASH || typeof SPLASH.message !== 'function') return;

	const stalled = [...batch.stalledItemIds];
	const done = getDoneCount(batch);
	const idle = batch.phases.size > 0 && batch.phases.size === batch.pendingItemIds.size;
	const paused = idle && [...batch.phases.values()].every(phase => phase === 'paused');
	const title = paused ? 'Paused' : idle && batch.launchComplete ? 'Saving' : 'Downloading images';
	const stats = batch.stats;
	const meta = !stalled.length && !idle && stats
		? stats.meter.update(stats.bytes, undefined, done, batch.total) : '';
	SPLASH.message({
		title: stalled.length ? 'Image download stalled' : title,
		detail: `${batch.completed}/${batch.total} completed`,
		meta: meta || (batch.failed ? `Failed: ${batch.failed}` : null)
	}, {
		id: batch.toastId,
		state: stalled.length ? 2 : 0,
		onRetry: stalled.length ? async () => {
			await Promise.all(stalled.map(requestStalledRetry));
		} : undefined,
		sticky: true,
		onCancel: batch.onCancel,
		progress: Math.min(99, Math.floor(done * 100 / batch.total)),
		hideMeta: false,
		tag: null
	});
};

export const renderCancelledToast = (batch: BatchSession, confirmed: boolean) => {
	SPLASH.message?.({
		title: confirmed ? 'Image downloads cancelled' : 'Check Downloads',
		detail: confirmed ? `${batch.completed}/${batch.total} saved` : 'Some files may still be downloading.'
	}, { id: batch.toastId, state: 2, duration: 4500, revealId: batch.lastCompletedId });
};

export const renderTimeoutToast = (batch: BatchSession) => {
	SPLASH.message?.({
		title: 'Image batch timed out',
		detail: `${batch.completed}/${batch.total} confirmed. Check Downloads before retrying.`
	}, {
		id: batch.toastId,
		state: 2,
		duration: 6500,
		sticky: false,
		spinner: false,
		hideMeta: true,
		tag: IMAGE_BATCH.toastTag
	});
};

export const renderFinalToast = (batch: BatchSession) => {
	if (!SPLASH || typeof SPLASH.message !== 'function') return;

	if (batch.failed === 0) {
		SPLASH.message({
			title: 'Images downloaded',
			detail: `${batch.completed}/${batch.total} completed`
		}, {
			id: batch.toastId,
			state: 1,
			progress: 100,
			revealId: batch.lastCompletedId,
			sticky: false,
			spinner: false,
			duration: 5000,
			hideMeta: false,
			tag: IMAGE_BATCH.toastTag
		});
		return;
	}

	if (batch.completed > 0) {
		SPLASH.message({
			title: 'Image batch finished',
			detail: `${batch.completed}/${batch.total} completed`,
			meta: `${batch.failed} failed · ${downloadError(batch.lastError)}`
		}, {
			id: batch.toastId,
			state: 2,
			sticky: false,
			spinner: false,
			duration: 6000,
			revealId: batch.lastCompletedId,
			hideMeta: false,
			tag: IMAGE_BATCH.toastTag
		});
		return;
	}

	SPLASH.message({
		title: 'Image download failed',
		detail: downloadError(batch.lastError)
	}, {
		id: batch.toastId,
		state: 3,
		sticky: false,
		spinner: false,
		duration: 6500,
		hideMeta: true,
		tag: IMAGE_BATCH.toastTag
	});
};

export const showNoImagesSelectedToast = () => {
	SPLASH?.message?.({
		title: 'No images selected',
		detail: 'Choose at least one image to download.'
	}, {
		state: 2,
		duration: 3600,
		hideMeta: true,
		tag: IMAGE_BATCH.toastTag
	});
};
