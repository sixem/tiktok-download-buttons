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

	it('dismisses one active toast silently through completion and collapses the stack', () => {
		const first = createDownloadToastPresenter({ toastId: 'silent', filename: 'one.mp4', sourceTag: null });
		const second = createDownloadToastPresenter({ toastId: 'visible', filename: 'two.mp4', sourceTag: null });
		first.showDownloading(1);
		second.showDownloading();
		expect(SPLASH.wrapper.classList.contains('is-stacked')).toBe(true);
		SPLASH.toasts.get('silent').querySelector<HTMLButtonElement>('.toast__close').click();
		first.showDownloading(20);
		vi.advanceTimersByTime(300);
		expect(first.signal.aborted).toBe(false);
		expect(SPLASH.wrapper.classList.contains('is-stacked')).toBe(false);
		first.showSaving();
		first.showTerminalStatus({ isComplete: true, itemId: 5 });
		expect([...SPLASH.toasts.keys()]).toEqual(['visible']);
		SPLASH.toasts.get('visible').querySelector<HTMLButtonElement>('.toast__cancel').click();
		expect(second.signal.aborted).toBe(true);
		expect(SPLASH.toasts.get('visible').textContent).toContain('Download cancelled');
	});

	it('cancels a late native ID and never reveals a file on close', () => {
		const sendMessage = vi.fn((_data, done) => done?.({ success: true }));
		vi.stubGlobal('chrome', { runtime: { sendMessage } });
		const video = createDownloadToastPresenter({ toastId: 'save', filename: 'one.mp4', sourceTag: null });
		video.showSaving();
		const toast = SPLASH.toasts.get('save');
		toast.querySelector<HTMLButtonElement>('.toast__cancel').click();
		expect(sendMessage).not.toHaveBeenCalled();
		video.bind(314);
		expect(sendMessage).toHaveBeenCalledWith({ task: 'cancelDownload', itemId: 314 }, expect.any(Function));
		video.showTerminalStatus({ isComplete: true, itemId: 314 });
		expect(toast.querySelector('.toast__cancel')).toBeNull();
		toast.click();
		expect(sendMessage.mock.calls[1][0]).toEqual({ task: 'fileShow', itemId: 314 });
		toast.querySelector<HTMLButtonElement>('.toast__close').click();
		expect(sendMessage).toHaveBeenCalledTimes(2);
	});

	it('shows speed and ETA only when enabled and replaces them on pause, stall and save', () => {
		const settings = { filename: 'one.mp4', sourceTag: null };
		const video = createDownloadToastPresenter({ ...settings, toastId: 'speed', showSpeed: true });
		const plain = createDownloadToastPresenter({ ...settings, toastId: 'plain' });
		const update = { task: 'downloadProgress' as const, itemId: 12, percent: 20, bytesReceived: 1048576, totalBytes: 5242880 };
		vi.advanceTimersByTime(1000);
		video.onNativeUpdate(update, false);
		plain.onNativeUpdate(update, false);
		const toast = SPLASH.toasts.get('speed');
		expect(toast.textContent).toContain('1.0 MB/s · 4s left');
		expect(SPLASH.toasts.get('plain').textContent).not.toContain('MB/s');
		video.onNativeUpdate({ ...update, paused: true }, false);
		expect(toast.textContent).toContain('Paused');
		expect(toast.textContent).not.toContain('MB/s');
		video.onNativeUpdate({ ...update, stalled: true }, false);
		expect(toast.textContent).toContain('Download stalled');
		expect(toast.querySelector('.toast__retry')).not.toBeNull();
		video.onNativeUpdate({ ...update, saving: true }, false);
		expect(toast.textContent).toContain('Saving');
		expect(toast.querySelector('.toast__retry')).toBeNull();
		video.showTerminalStatus({ isComplete: false, error: 'FILE_NO_SPACE' });
		expect(toast.textContent).toContain('Not enough disk space');
	});

	it('cancels active and late image IDs while leaving the queue and saved files alone', async () => {
		let finishStart: (response: unknown) => void;
		let started = 0;
		const cancelled: number[] = [];
		const sendMessage = vi.fn((request, reply) => {
			if (request.task === 'cancelDownload') {
				cancelled.push(request.itemId);
				return reply({ success: true });
			}
			if (++started === 2) finishStart = reply;
			else reply({ success: true, itemId: started });
		});
		vi.stubGlobal('__ttdbImageDownloadStatusListenerInstalled', false);
		vi.stubGlobal('chrome', { runtime: { onMessage: { addListener: vi.fn() }, sendMessage } });
		const assets = [1, 2, 3, 4].map(i => ({ url: `https://example.com/${i}.jpg` }));
		const launched = downloadImageBatch({ assets, subFolder: '' });
		await vi.advanceTimersByTimeAsync(1);
		const toast = SPLASH.wrapper.querySelector('.ttdb_splash-content');
		toast.querySelector<HTMLButtonElement>('.toast__cancel').click();
		finishStart({ success: true, itemId: 2 });
		await launched;
		expect(cancelled).toEqual([1, 2]);
		expect(started).toBe(2);
		expect(toast.textContent).toContain('Image downloads cancelled');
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

	it('keeps the filename and metadata in the same row through completion', () => {
		const video = createDownloadToastPresenter({ toastId: 'layout', filename: 'one.mp4', sourceTag: 'API', showSpeed: true });
		video.showDownloading(0);
		const toast = SPLASH.toasts.get('layout');
		const row = toast.querySelector('.toast__summary');
		const detail = row.querySelector('.toast__detail');
		const meta = row.querySelector('.toast__meta');
		expect(detail.textContent).toBe('one.mp4');
		expect(meta.textContent).toBe('');
		vi.advanceTimersByTime(1000);
		video.onBytes(1048576, 2097152);
		expect(meta.textContent).toContain('MB/s');
		video.showSaving();
		expect(meta.textContent).toBe('');
		video.showTerminalStatus({ isComplete: true, itemId: 1 });
		expect(toast.querySelector('.toast__summary')).toBe(row);
		expect(row.querySelector('.toast__detail')).toBe(detail);
		expect(meta.textContent).toBe('Show in folder');
		expect(toast.querySelector('.toast__body').childElementCount).toBe(2);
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

	it('retries only the stalled slide without opening the download folder or advancing the batch', async () => {
		let status: (data: unknown) => void;
		let id = 0;
		const requests = [];
		const sendMessage = vi.fn((request, reply) => {
			requests.push(request);
			if (request.task === 'retryStalled') reply({ success: true });
			else reply({ success: true, itemId: ++id });
		});
		vi.stubGlobal('__ttdbImageDownloadStatusListenerInstalled', false);
		vi.stubGlobal('chrome', { runtime: { onMessage: { addListener: (fn) => { status = fn; } }, sendMessage } });
		const assets = [1, 2].map(i => ({ url: `https://example.com/${i}.jpg` }));
		await downloadImageBatch({ assets, subFolder: 'Images' });
		status({ task: 'downloadStatus', itemId: 1, state: 'complete' });
		status({ task: 'downloadProgress', itemId: 2, percent: null, stalled: true });
		const toast = SPLASH.wrapper.querySelector('.ttdb_splash-content');
		const retry = toast.querySelector<HTMLButtonElement>('.toast__retry');
		retry.click();
		retry.click();
		expect(requests).toHaveLength(3);
		expect(requests[2]).toEqual({ task: 'retryStalled', itemId: 2 });
		status({ task: 'downloadStatus', itemId: 2, state: 'error', error: 'RETRY_STALLED' });
		await vi.advanceTimersByTimeAsync(10);
		expect(requests[3]).toEqual(requests[1]);
		expect(toast.textContent).toContain('1/2 completed');
		expect(toast.querySelector('.toast__retry')).toBeNull();
		status({ task: 'downloadStatus', itemId: 3, state: 'complete' });
		expect(toast.textContent).toContain('2/2 completed');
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
		status({ task: 'downloadProgress', itemId: 3, percent: null, paused: true });
		expect(toast.textContent).toContain('Paused');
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
