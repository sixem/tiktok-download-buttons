import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPLASH, TTDB } from '@/content/core/state';
import { startDownload } from '@/content/download/flow/download-coordinator';
import { setupStringUtils } from '@/content/utils/data/strings';
import { attemptBlobAnchorDownload } from './blob-anchor';

vi.mock('./blob-anchor', () => ({ attemptBlobAnchorDownload: vi.fn(() => true) }));

describe('Firefox video progress', () => {
	const request = { url: 'https://www.tiktok.com/video.mp4', filename: 'video.mp4', sourceTag: 'DOM' } as const;
	let status: (message: unknown) => void;
	let found: boolean;
	const downloads = vi.fn();
	const toast = () => vi.mocked(SPLASH.message).mock.lastCall;

	beforeEach(() => {
		setupStringUtils();
		found = true;
		downloads.mockClear();
		SPLASH.message = vi.fn();
		TTDB.LOG = { ns: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() }) };
		vi.stubGlobal('__ttdbDownloadStatusListenerInstalled', false);
		vi.stubGlobal('chrome', {
			runtime: {
				onMessage: { addListener: (fn) => { status = fn; } },
				sendMessage: (message, reply) => {
					if (message.task === 'runtimeInfo') return reply({ isFirefox: true });
					downloads(message);
					reply({ success: found, itemId: downloads.mock.calls.length });
				}
			},
			storage: { local: { get: (_, reply) => reply({}) } }
		});
		vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(2048), {
			headers: { 'Content-Type': 'video/mp4', 'Content-Length': '2048' }
		})));
		vi.spyOn(URL, 'revokeObjectURL');
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.mocked(attemptBlobAnchorDownload).mockClear();
		vi.unstubAllGlobals();
	});

	it('reuses the native toast for the in-page retry and waits for its own browser completion', async () => {
		await startDownload(request);
		const { id } = toast()[1];
		status({ task: 'downloadProgress', itemId: 1, percent: 23 });
		expect(toast()[1]).toMatchObject({ id, sticky: true, progress: 23 });
		status({ task: 'downloadStatus', itemId: 1, state: 'error', error: 'SERVER_FORBIDDEN' });
		expect(toast()[1]).toMatchObject({ id, sticky: true, spinner: true });
		await vi.waitFor(() => expect(attemptBlobAnchorDownload).toHaveBeenCalledOnce());
		status({ task: 'downloadStatus', itemId: 1, state: 'complete' });
		expect(toast()[1]).toMatchObject({ id, sticky: true, progress: 99 });
		expect(URL.revokeObjectURL).not.toHaveBeenCalled();
		status({ task: 'downloadStatus', itemId: 2, state: 'complete' });
		expect(toast()[1]).toMatchObject({ id, state: 1, progress: 100, tag: 'DOM->BLOB' });
		expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
	});

	it('tries a new native link before falling back to the page for a second rejection', async () => {
		const fresh = 'https://v.tiktokcdn.com/fresh.mp4?item_id=123';
		const item = { id: '123', video: { playAddr: fresh } };
		vi.mocked(fetch).mockResolvedValueOnce(Response.json({ itemInfo: { itemStruct: item } }));
		await startDownload({ ...request, context: { videoId: '123' } });
		status({ task: 'downloadStatus', itemId: 1, state: 'error', error: 'SERVER_FORBIDDEN' });
		await vi.waitFor(() => expect(downloads).toHaveBeenCalledTimes(2));
		expect(downloads).toHaveBeenLastCalledWith(expect.objectContaining({ url: fresh, filename: request.filename }));
		status({ task: 'downloadStatus', itemId: 2, state: 'error', error: 'SERVER_FORBIDDEN' });
		await vi.waitFor(() => expect(attemptBlobAnchorDownload).toHaveBeenCalledOnce());
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch).toHaveBeenLastCalledWith(fresh, expect.anything());
		status({ task: 'downloadStatus', itemId: 3, state: 'complete' });
		expect(toast()[1]).toMatchObject({ progress: 100 });
	});

	it('never claims success if the browser cannot confirm the anchor download', async () => {
		vi.useFakeTimers();
		found = false;
		await startDownload(request);
		expect(toast()[0]).toMatchObject({ title: 'Check Downloads' });
		expect(toast()[1].progress).toBeUndefined();
		vi.advanceTimersByTime(60_000);
		expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
	});
});
