// Runner for slideshow/image batch downloads.
//
// This coordinates asset normalization, subfolder resolution, rolling queue launch,
// and timeout setup. State mutation and status handling stay in `session-store.ts`.

import { TTDB } from '@/content/core/state';
import { cancelBrowserDownload } from '@/content/download/state/messages';
import { createTransferMeter } from '@/content/download/ui/transfer';
import { IMAGE_BATCH } from '@/content/download/constants';
import {
	getStoredSetting,
	normalizeAssetList,
	sendRuntimeMessage
} from '@/content/utils';
import { createImageResolver } from '@/content/download/batch/refresh-image';
import { imageBatchFilenameHelpers } from '@/content/download/batch/filename';
import {
	cancelBatch,
	createBatchSession,
	ensureImageBatchStatusListener,
	finalizeBatchIfReady,
	handleBatchTimeout,
	imageBatchStore,
	waitForBatchSlot
} from '@/content/download/batch/session-store';
import {
	renderCancelledToast,
	renderFinalToast,
	renderTimeoutToast,
	renderProgressToast,
	showNoImagesSelectedToast
} from '@/content/download/batch/toast-presenter';
import type { BatchSession } from '@/content/download/batch/types';
import type {
	DownloadableImageAsset,
	DownloadImageBatchArgs,
	DownloadLogger,
	DownloadStartResponse
} from '@/types';

const getLogger = (): DownloadLogger => {
	const loggerFactory = TTDB?.LOG?.ns;
	if (typeof loggerFactory === 'function') {
		return loggerFactory('image-download');
	}

	return {
		info: (...args) => console.info('[image-download]', ...args),
		warn: (...args) => console.warn('[image-download]', ...args),
		error: (...args) => console.error('[image-download]', ...args)
	};
};

const normalizeAssets = (assets: DownloadableImageAsset[]) => {
	return normalizeAssetList(assets, {
		allowDataUrls: false
	});
};

export const resolveSubFolder = async (provided?: string | null) => {
	if (typeof provided === 'string') {
		return provided.trim();
	}

	const stored = await getStoredSetting('download-subfolder-path');
	return typeof stored === 'string' ? stored.trim() : '';
};

const startSingleImageDownload = async (args: {
	batchId: string;
	batch: BatchSession;
	total: number;
	index: number;
	asset: DownloadableImageAsset;
	subFolder: string;
	logDownload: DownloadLogger;
	resolveImage: ReturnType<typeof createImageResolver>;
	rejected?: boolean;
}) => {
	const {
		batchId,
		batch,
		total,
		index,
		asset,
		subFolder,
		logDownload
	} = args;

	const filename = imageBatchFilenameHelpers.buildFilename(index, total, asset.url);

	try {
		const url = await args.resolveImage(asset.url, args.rejected);
		if (!imageBatchStore.activeBatches.has(batchId)) return;
		if (!url) {
			batch.lastError = 'IMAGE_UNAVAILABLE';
			batch.failed += 1;
			return;
		}
		const rawResponse = await sendRuntimeMessage({
			task: 'fileDownload',
			image: true,
			...(batch.stats && { trackBytes: true }),
			url,
			filename,
			subFolder
		});
		const response = (rawResponse || null) as DownloadStartResponse | null;
		if (!imageBatchStore.activeBatches.has(batchId)) {
			if (batch.cancelled && response?.success && typeof response.itemId === 'number') {
				await cancelBrowserDownload(response.itemId);
			}
			return;
		}

		if (response?.success && typeof response.itemId === 'number') {
			imageBatchStore.itemToBatch.set(response.itemId, batchId);
			batch.pendingItemIds.add(response.itemId);
			batch.retryItems.set(response.itemId, {
				refreshed: !!args.rejected || url !== asset.url,
				retry: (rejected) => startSingleImageDownload({ ...args, asset: { ...asset, url }, rejected })
			});
			logDownload.info('image download started', {
				itemId: response.itemId,
				filename,
				url
			});
			return;
		}

		batch.lastError = 'START_FAILED';
		batch.failed += 1;
		logDownload.warn('image download failed to start', {
			index,
			response
		});
	} catch (error) {
		if (!imageBatchStore.activeBatches.has(batchId)) return;
		batch.lastError = 'START_FAILED';
		batch.failed += 1;
		logDownload.warn('image download request error', {
			index,
			error
		});
	}
};

const createBatchId = () => `img-batch-${crypto.randomUUID()}`;

export const downloadImageBatch = async ({
	assets,
	postId,
	subFolder = null
}: DownloadImageBatchArgs) => {
	ensureImageBatchStatusListener(imageBatchStore, {
		onProgress: renderProgressToast,
		onFinal: renderFinalToast
	});

	const logDownload = getLogger();
	const normalizedAssets = normalizeAssets(assets);

	if (!normalizedAssets.length) {
		showNoImagesSelectedToast();
		return;
	}

	const [resolvedSubFolder, showSpeed] = await Promise.all([
		resolveSubFolder(subFolder), getStoredSetting('download-show-speed').catch(() => false)
	]);
	const batchId = createBatchId();
	const resolveImage = createImageResolver(postId);
	const batch = createBatchSession(batchId, normalizedAssets.length);

	if (showSpeed === true) batch.stats = { meter: createTransferMeter(), byId: new Map(), bytes: 0 };
	batch.onCancel = async () => {
		if (!imageBatchStore.activeBatches.has(batchId)) return;
		// Detach first so interrupted statuses cannot launch replacements.
		const ids = cancelBatch(imageBatchStore, batch);
		const results = await Promise.all(ids.map(cancelBrowserDownload));
		renderCancelledToast(batch, results.every(Boolean));
	};
	imageBatchStore.activeBatches.set(batchId, batch);
	const checkIdle = () => {
		if (!imageBatchStore.activeBatches.has(batchId)) return;
		const remaining = IMAGE_BATCH.maxWaitMs - (Date.now() - batch.lastUpdate);
		if (remaining > 0) {
			batch.timeoutId = setTimeout(checkIdle, remaining);
			return;
		}
		handleBatchTimeout(imageBatchStore, batchId, { onFinal: renderTimeoutToast });
	};
	batch.timeoutId = setTimeout(checkIdle, IMAGE_BATCH.maxWaitMs);
	renderProgressToast(batch);

	// Rolling queue launcher:
	// start new requests only when active in-browser downloads drop below limit.
	for (let nextIndex = 0; nextIndex < normalizedAssets.length; nextIndex += 1) {
		await waitForBatchSlot(imageBatchStore, batchId, batch, IMAGE_BATCH.maxActiveDownloads);
		if (!imageBatchStore.activeBatches.has(batchId)) return;

		const entry = normalizedAssets[nextIndex];
		const previousFailures = batch.failed;
		await startSingleImageDownload({
			batchId,
			batch,
			total: normalizedAssets.length,
			index: nextIndex,
			asset: entry,
			resolveImage,
			subFolder: resolvedSubFolder,
			logDownload
		});

		if (!imageBatchStore.activeBatches.has(batchId)) return;
		batch.lastUpdate = Date.now();
		if (batch.failed !== previousFailures) renderProgressToast(batch);
	}
	batch.launchComplete = true;

	finalizeBatchIfReady(imageBatchStore, batchId, renderFinalToast);
};
