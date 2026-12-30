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
