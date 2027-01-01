// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPLASH } from '@/content/core/state';
import { IMAGE_BATCH } from '@/content/download/constants';
import { downloadImageBatch } from '@/content/download/batch/runner';
import { createDownloadToastPresenter } from '@/content/download/ui/toast-presenter';
import { setupSplash } from './splash';

describe('download toast lifecycle', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setupSplash().create();
	});

	afterEach(() => {
		SPLASH.wrapper.remove();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('keeps concurrent toasts separate, clearing stale progress on retry and failure', () => {
		const video = createDownloadToastPresenter({ toastId: 'video', filename: 'one.mp4', sourceTag: 'API' });
		const other = createDownloadToastPresenter({ toastId: 'other', filename: 'two.mp4', sourceTag: 'DOM' });
		video.showDownloading();
		other.showDownloading();
		const toast = SPLASH.toasts.get('video');
		const bar = () => toast.querySelector<HTMLElement>('[role="progressbar"]');
		expect(toast.classList.contains('has-spinner')).toBe(true);
		video.showDownloading(30);
		const firstBar = bar();
		video.showDownloading(67);
		expect(bar()).toBe(firstBar);
		expect(bar().getAttribute('aria-valuenow')).toBe('67');
		expect(bar().style.getPropertyValue('--ttdb-progress')).toBe('0.67');
		expect(toast.textContent).toContain('67%');
		expect(toast.classList.contains('has-spinner')).toBe(false);
		vi.advanceTimersByTime(60_000);
		expect(SPLASH.toasts.size).toBe(2);
		video.showRetryingInPageFetch();
		expect(bar()).toBeNull();
		expect(toast.classList.contains('has-spinner')).toBe(true);
		video.showDownloading(84);
		video.showTerminalStatus({ isComplete: true });
		expect(bar().getAttribute('aria-valuenow')).toBe('100');
		expect(bar().style.getPropertyValue('--ttdb-progress')).toBe('1');
		expect(toast.textContent).toContain('API');
		vi.advanceTimersByTime(4000);
		expect(SPLASH.toasts.has('video')).toBe(false);
		expect(SPLASH.toasts.has('other')).toBe(true);
		other.showTerminalStatus({ isComplete: false });
		expect(SPLASH.toasts.get('other').querySelector('[role="progressbar"]')).toBeNull();
		vi.advanceTimersByTime(7000);
		expect(SPLASH.toasts.size).toBe(0);
	});

	it('smooths rapid and sparse updates independently without advancing a stalled transfer', () => {
		const video = createDownloadToastPresenter({ toastId: 'paced', filename: 'one.mp4', sourceTag: 'API' });
		video.showDownloading(0);
		const toast = SPLASH.toasts.get('paced');
		const bar = toast.querySelector<HTMLElement>('[role="progressbar"]');
		const title = toast.querySelector('.toast__titleText').firstChild;
		vi.advanceTimersByTime(100);
		video.showDownloading(10);
		expect(bar.style.getPropertyValue('--ttdb-duration')).toBe('140ms');
		vi.advanceTimersByTime(400);
		video.showDownloading(42);
		expect(bar.style.getPropertyValue('--ttdb-duration')).toBe('400ms');
		expect(toast.querySelector('.toast__titleText').firstChild).toBe(title);
		vi.advanceTimersByTime(60_000);
		expect(bar.style.getPropertyValue('--ttdb-progress')).toBe('0.42');
		video.showDownloading(90);
		expect(bar.style.getPropertyValue('--ttdb-duration')).toBe('420ms');
		video.showTerminalStatus({ isComplete: true });
		expect(bar.style.getPropertyValue('--ttdb-duration')).toBe('180ms');
	});

	it('counts settled images only and stays visible while the last image is paused', async () => {
		let status: (data: unknown) => void;
		let itemId = 0;
		vi.stubGlobal('__ttdbImageDownloadStatusListenerInstalled', false);
		vi.stubGlobal('chrome', { runtime: {
			onMessage: { addListener: (fn) => { status = fn; } },
			sendMessage: (_, reply) => reply({ success: true, itemId: ++itemId })
		} });
		const assets = [1, 2, 3].map(id => ({ url: `https://example.com/${id}.jpg` }));
		const launched = downloadImageBatch({ assets, subFolder: '' });
		await vi.advanceTimersByTimeAsync(1);
		const toast = SPLASH.wrapper.querySelector('.ttdb_splash-content');
		const bar = () => toast.querySelector<HTMLElement>('[role="progressbar"]');
		expect(itemId).toBe(2);
		status({ task: 'downloadProgress', itemId: 1, percent: 75 });
		status({ task: 'downloadStatus', itemId: 1, state: 'in_progress' });
		expect(bar().getAttribute('aria-valuenow')).toBe('0');
		status({ task: 'downloadStatus', itemId: 2, state: 'complete' });
		await launched;
		expect(itemId).toBe(3);
		expect(bar().style.getPropertyValue('--ttdb-progress')).toBe('0.33');
		expect(bar().getAttribute('aria-valuenow')).toBe('33');
		status({ task: 'downloadStatus', itemId: 1, state: 'error' });
		expect(bar().getAttribute('aria-valuenow')).toBe('66');
		expect(toast.textContent).toContain('Failed: 1');
		vi.advanceTimersByTime(IMAGE_BATCH.maxWaitMs - 1000);
		status({ task: 'downloadProgress', itemId: 3, percent: null });
		vi.advanceTimersByTime(2000);
		expect(SPLASH.toasts.size).toBe(1);
		status({ task: 'downloadStatus', itemId: 3, state: 'complete' });
		expect(toast.textContent).toContain('2/3 completed');
		expect(toast.textContent).toContain('1 failed');
		expect(bar()).toBeNull();
		vi.advanceTimersByTime(7000);
		expect(SPLASH.toasts.size).toBe(0);
	});
});
