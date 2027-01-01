import { getRuntimeInfo, getStoredSetting, normalizeAssetList, sendRuntimeMessage } from '@/content/utils';
import { readPostTime, slideshowPostId, slideshowPostTime } from '@/content/slideshow/post-time';
import { ensureDownloadStatusListener, registerPendingDownloadSession } from '@/content/download/state/session-store';
import { createDownloadToastPresenter } from '@/content/download/ui/toast-presenter';
import type { DownloadImageBatchArgs, DownloadStartResponse } from '@/types';
import { createImageResolver } from './refresh-image';
import { resolveSubFolder } from './runner';
import { showNoImagesSelectedToast } from './toast-presenter';
import { createImageZip } from './zip';
import { fetchZipImage } from './zip-image';

export const downloadSlideshowZip = async ({ assets, postId, subFolder }: DownloadImageBatchArgs) => {
	const slides = normalizeAssetList(assets, { allowDataUrls: false });
	if (!slides.length) return showNoImagesSelectedToast();

	const [{ isFirefox }, folder, showSpeed] = await Promise.all([
		getRuntimeInfo(), resolveSubFolder(subFolder), getStoredSetting('download-show-speed').catch(() => false)
	]);
	const filename = postId && /^\d+$/.test(postId) ? `slideshow-${postId}.zip` : 'slideshow.zip';
	const presenter = createDownloadToastPresenter({
		toastId: `zip-${crypto.randomUUID()}`, filename, sourceTag: 'ZIP', showSpeed: showSpeed === true
	});
	const { signal } = presenter;
	ensureDownloadStatusListener();

	const id = slideshowPostId(postId, slides);
	let modified = slideshowPostTime(id);
	const build = async () => {
		const resolve = createImageResolver(postId, time => {
			if (id) modified = readPostTime(time) ?? modified;
		});
		const zip = createImageZip(slides.length);
		let bytes = 0;
		presenter.showArchive(0, slides.length, 0);
		for (const [index, slide] of slides.entries()) {
			signal.throwIfAborted();
			const url = await resolve(slide.url);
			if (!url) throw new Error('IMAGE_UNAVAILABLE');
			const update = (received: number) => {
				if (presenter.showSpeed) presenter.showArchive(index, slides.length, bytes + received);
			};
			let image: Blob;
			try {
				image = await fetchZipImage(url, signal, update);
			} catch (error) {
				if (signal.aborted || error.message !== 'EXPIRED' || url !== slide.url) throw error;
				const fresh = await resolve(url, true);
				if (!fresh) throw new Error('IMAGE_UNAVAILABLE');
				image = await fetchZipImage(fresh, signal, update);
			}
			signal.throwIfAborted();
			await zip.add(image);
			bytes += image.size;
			presenter.showArchive(index + 1, slides.length, bytes);
		}
		return zip.finish(modified);
	};

	const run = async (): Promise<void> => {
		let objectUrl: string | null = null;
		let saving = false;
		try {
			const archive = await build();
			if (signal.aborted) return;
			saving = true;
			presenter.showSaving();
			if (!isFirefox) objectUrl = URL.createObjectURL(archive);
			const response = await sendRuntimeMessage({
				task: 'fileDownload', filename, subFolder: folder,
				...(isFirefox ? { archive } : { url: objectUrl })
			}) as DownloadStartResponse;
			if (!response?.success || typeof response.itemId !== 'number') throw new Error('START_FAILED');
			registerPendingDownloadSession({
				itemId: response.itemId,
				session: {
					objectUrl, presenter, terminalTag: 'ZIP',
					retry: async reason => {
						if (reason !== 'manual') {
							presenter.showTerminalStatus({ isComplete: false, error: 'START_FAILED' });
							return;
						}
						presenter.showRetryingInPageFetch();
						await run();
					}
				}
			});
		} catch (error) {
			if (objectUrl) URL.revokeObjectURL(objectUrl);
			if (signal.aborted && !saving) return;
			if (error.message === 'NETWORK_TIMEOUT') {
				presenter.showStalled(run);
				return;
			}
			presenter.showTerminalStatus({
				isComplete: false, error: signal.aborted ? 'USER_CANCELED' : saving ? 'START_FAILED' : error.message
			});
		}
	};
	await run();
};
