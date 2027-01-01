import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPLASH, TTDB } from '@/content/core/state';
import { setupStringUtils } from '@/content/utils/data/strings';
import { setupNetworkUtils } from '@/content/utils/network';
import { startDownload } from './download-coordinator';

describe('Chromium download destinations', () => {
	const download = vi.fn();
	const filename = 'creator - A lovely clip.mp4';
	const pageBlob = 'blob:https://www.tiktok.com/source';
	let folder: string;
	let status: (message: unknown) => void;
	const finish = (itemId: number, error?: string) => {
		status({ task: 'downloadStatus', itemId, state: error ? 'error' : 'complete', error });
	};

	beforeEach(() => {
		setupStringUtils();
		setupNetworkUtils();
		SPLASH.message = vi.fn();
		TTDB.LOG = { ns: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() }) };
		folder = 'TikTok/Clips';
		download.mockReset();
		vi.stubGlobal('__ttdbDownloadStatusListenerInstalled', false);
		vi.stubGlobal('chrome', {
			runtime: {
				onMessage: { addListener: (listener) => { status = listener; } },
				sendMessage: (request, reply) => {
					if (request.task === 'runtimeInfo') return reply({ isChromium: true });
					download(request);
					reply({ success: true, itemId: download.mock.calls.length });
				}
			},
			storage: { local: { get: (key, reply) => reply({ [key]: folder }) } }
		});
		vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(2048), {
			headers: { 'Content-Type': 'video/mp4' }
		})));
		vi.spyOn(URL, 'revokeObjectURL');
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each(['TikTok/Clips', 'x', ''])('routes a page blob through the browser with folder "%s"', async (path) => {
		folder = path;
		await startDownload({ url: pageBlob, filename, sourceTag: 'BLOB' });
		expect(download).toHaveBeenCalledExactlyOnceWith({ task: 'fileDownload', url: pageBlob, filename, subFolder: path });
		finish(1);
		expect(fetch).not.toHaveBeenCalled();
		expect(URL.revokeObjectURL).not.toHaveBeenCalled();
	});

	it('aborts a page transfer on Cancel without requesting a browser save', async () => {
		let signal: AbortSignal;
		vi.mocked(fetch).mockImplementationOnce(async (_, init) => {
			signal = init.signal;
			return new Promise((_, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason));
			});
		});
		const pending = startDownload({ url: 'https://www.tiktok.com/test.mp4', filename, sourceTag: 'DOM' });
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
		await vi.mocked(SPLASH.message).mock.lastCall[1].onCancel();
		await pending;
		expect(signal.aborted).toBe(true);
		expect(download).not.toHaveBeenCalled();
		expect(vi.mocked(SPLASH.message).mock.lastCall[0]).toMatchObject({ title: 'Download cancelled' });
	});

	it('keeps a single sticky toast while saving, ignoring late updates and unrelated items', async () => {
		await startDownload({ url: pageBlob, filename, sourceTag: 'BLOB' });
		const options = () => vi.mocked(SPLASH.message).mock.lastCall[1];
		const id = options().id;
		expect(options()).toMatchObject({ sticky: true, spinner: true });
		status({ task: 'downloadProgress', itemId: 1, percent: 34 });
		expect(options()).toMatchObject({ id, sticky: true, progress: 34 });
		status({ task: 'downloadStatus', itemId: 1, state: 'in_progress' });
		status({ task: 'downloadProgress', itemId: 5, percent: 87 });
		expect(options().progress).toBe(34);
		finish(1);
		status({ task: 'downloadProgress', itemId: 1, percent: 98 });
		expect(options()).toMatchObject({ id, progress: 100, state: 1, duration: 3500 });
	});

	it('does not restart the progress bar when Chromium saves a fetched blob', async () => {
		const headers = { 'Content-Type': 'video/mp4', 'Content-Length': '2048' };
		vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(2048), { headers }));
		await startDownload({ url: 'https://www.tiktok.com/example.mp4', filename, sourceTag: 'DOM' });
		status({ task: 'downloadProgress', itemId: 1, percent: 1 });
		expect(vi.mocked(SPLASH.message).mock.lastCall[1]).toMatchObject({ sticky: true, progress: 99 });
		finish(1, 'USER_CANCELED');
		expect(SPLASH.message).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Download cancelled' }),
			expect.objectContaining({ state: 2, progress: undefined }));
		expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
	});

	it('refreshes a rejected signed URL once using the original post ID and no cached metadata', async () => {
		const videoId = '7329999888777666555';
		const url = `https://v.tiktokcdn.com/old.mp4?item_id=${videoId}`;
		const fresh = `https://v.tiktokcdn.com/fresh.mp4?item_id=${videoId}`;
		const item = { id: videoId, video: { playAddr: [url, fresh] } };
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }))
			.mockResolvedValueOnce(Response.json({ itemInfo: { itemStruct: item } }));
		await startDownload({ url, filename, sourceTag: 'API', context: { videoId } });
		expect(vi.mocked(fetch).mock.calls.map(([src]) => src)).toEqual([
			url, `https://www.tiktok.com/api/item/detail/?aid=1988&itemId=${videoId}`, fresh
		]);
		expect(vi.mocked(fetch).mock.calls[1][1]).toMatchObject({ cache: 'no-store' });
		expect(download).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filename, subFolder: folder }));
		finish(1, 'SERVER_FORBIDDEN');
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('skips an already expired URL and never falls back to a different post', async () => {
		const url = 'https://v.tiktokcdn.com/old.mp4?expire=1';
		const wrong = { id: '456', video: { playAddr: 'https://v.tiktokcdn.com/wrong.mp4' } };
		vi.mocked(fetch).mockResolvedValueOnce(Response.json({ itemInfo: { itemStruct: wrong } }));
		await startDownload({ url, filename, sourceTag: 'DOM', context: { videoId: '123' } });
		expect(vi.mocked(fetch).mock.calls.some(([src]) => String(src).endsWith('.mp4') || src === url)).toBe(false);
		expect(download).not.toHaveBeenCalled();
		expect(vi.mocked(SPLASH.message).mock.lastCall[0]).toMatchObject({ title: 'Download link expired' });
	});

	it('offers a manual retry after a frozen in-page transfer, reusing the same path and toast', async () => {
		vi.useFakeTimers();
		vi.mocked(fetch).mockImplementationOnce((_, { signal }) =>
			new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
		const pending = startDownload({ url: 'https://www.tiktok.com/clip.mp4', filename, sourceTag: 'DOM' });
		await vi.advanceTimersByTimeAsync(61_000);
		await pending;
		const [message, options] = vi.mocked(SPLASH.message).mock.lastCall;
		expect(message).toMatchObject({ title: 'Download stalled' });
		expect(download).not.toHaveBeenCalled();
		folder = 'Changed';
		await options.onRetry();
		expect(download).toHaveBeenCalledWith(expect.objectContaining({ subFolder: 'TikTok/Clips', filename }));
		finish(1);
		expect(vi.mocked(SPLASH.message).mock.lastCall[1]).toMatchObject({ id: options.id, progress: 100 });
	});

	it('uses the native path for large videos and waits for the cancelled item before retrying', async () => {
		const url = 'https://v.tiktokcdn.com/video.mp4';
		const expectedSize = 128 * 1024 * 1024;
		vi.mocked(fetch).mockImplementation(async () => new Response(new ReadableStream(), {
			headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(expectedSize) }
		}));
		await startDownload({ url, filename, sourceTag: 'API' });
		expect(download).toHaveBeenCalledWith({ task: 'fileDownload', url, expectedSize, filename, subFolder: folder });
		status({ task: 'downloadProgress', itemId: 1, percent: 40, stalled: true });
		const [message, options] = vi.mocked(SPLASH.message).mock.lastCall;
		expect(message).toMatchObject({ title: 'Download stalled' });
		expect(options).toMatchObject({ sticky: true, progress: 40 });
		status({ task: 'downloadProgress', itemId: 1, percent: 40 });
		expect(vi.mocked(SPLASH.message).mock.lastCall[1].onRetry).toBeUndefined();
		status({ task: 'downloadProgress', itemId: 1, percent: 45, stalled: true });
		await vi.mocked(SPLASH.message).mock.lastCall[1].onRetry();
		expect(download).toHaveBeenLastCalledWith({ task: 'retryStalled', itemId: 1 });
		expect(fetch).toHaveBeenCalledOnce();
		finish(1, 'RETRY_STALLED');
		await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(3));
		finish(3);
		expect(vi.mocked(SPLASH.message).mock.lastCall[1]).toMatchObject({ id: options.id, state: 1 });
		expect(URL.revokeObjectURL).not.toHaveBeenCalled();
	});

	it('does not save a tiny response when the CDN omits Content-Length', async () => {
		vi.mocked(fetch).mockResolvedValueOnce(new Response('tiny', { headers: { 'Content-Type': 'video/mp4' } }));
		await startDownload({ url: 'https://www.tiktok.com/short.mp4', filename, sourceTag: 'DOM' });
		expect(download).not.toHaveBeenCalled();
		expect(SPLASH.message).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Download blocked' }), expect.anything());
	});

	it('does not retry or revoke a failed page blob', async () => {
		await startDownload({ url: pageBlob, filename, sourceTag: 'BLOB' });
		finish(1, 'SERVER_FORBIDDEN');
		expect(download).toHaveBeenCalledOnce();
		expect(fetch).not.toHaveBeenCalled();
		expect(URL.revokeObjectURL).not.toHaveBeenCalled();
	});

	it('keeps the original folder on one HTTP retry and releases both owned blobs', async () => {
		await startDownload({ url: 'https://www.tiktok.com/example.mp4', filename, sourceTag: 'API' });
		folder = 'Changed';
		finish(1, 'SERVER_FORBIDDEN');
		await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(2));
		finish(2, 'SERVER_FORBIDDEN');
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
		for (const [request] of download.mock.calls) {
			expect(request).toMatchObject({ filename, subFolder: 'TikTok/Clips' });
			expect(URL.revokeObjectURL).toHaveBeenCalledWith(request.url);
		}
	});
});
