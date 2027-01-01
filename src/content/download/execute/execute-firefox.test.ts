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
	const toast = () => vi.mocked(SPLASH.message).mock.lastCall;

	beforeEach(() => {
		setupStringUtils();
		found = true;
		SPLASH.message = vi.fn();
		TTDB.LOG = { ns: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() }) };
		vi.stubGlobal('__ttdbDownloadStatusListenerInstalled', false);
		vi.stubGlobal('chrome', {
			runtime: {
				onMessage: { addListener: (fn) => { status = fn; } },
				sendMessage: ({ task }, reply) => {
					if (task === 'runtimeInfo') reply({ isFirefox: true });
					if (task === 'fileDownload') reply({ success: found, itemId: 1 });
					if (task === 'watchBlobDownload') reply({ success: found, itemId: 2 });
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
