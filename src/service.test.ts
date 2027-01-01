import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('background download messages', () => {
	let listener: (data: unknown, sender: unknown, response: (value?: unknown) => void) => boolean;
	let download: ReturnType<typeof vi.fn>;
	let showFolder: ReturnType<typeof vi.fn>;

	beforeEach(async () => {
		vi.resetModules();
		download = vi.fn((_options, callback) => callback(42));
		showFolder = vi.fn();
		vi.stubGlobal('chrome', {
			runtime: { onMessage: { addListener: (handler) => { listener = handler; } } },
			downloads: { download, showDefaultFolder: showFolder, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
			tabs: { sendMessage: vi.fn() }
		});
		delete (globalThis as any).downloadSessions;
		delete (globalThis as any).__ttdbDownloadChangeListener;
		delete (globalThis as any).__ttdbDownloadChangeListenerInstalled;
		await import('@/service');
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('reports changed percentages to the originating tab and stops checking on completion', () => {
		vi.useFakeTimers();
		const item = { id: 42, state: 'in_progress', bytesReceived: 32, totalBytes: -1 };
		const search = vi.fn((_query, callback) => callback([item]));
		chrome.downloads.search = search;
		listener({ task: 'fileDownload', url: 'https://example.com/video', filename: 'clip.mp4' }, { tab: { id: 3 } }, vi.fn());
		vi.advanceTimersByTime(400);
		expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
		item.totalBytes = 128;
		vi.advanceTimersByTime(800);
		expect(search).toHaveBeenCalledWith({ id: 42 }, expect.any(Function));
		expect(chrome.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(3, {
			task: 'downloadProgress', itemId: 42, percent: 25
		}, expect.any(Function));
		item.bytesReceived = 128;
		vi.advanceTimersByTime(400);
		expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(3, {
			task: 'downloadProgress', itemId: 42, percent: 99
		}, expect.any(Function));
		item.state = 'complete';
		vi.advanceTimersByTime(20_000);
		expect(search).toHaveBeenCalledTimes(5);
		expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(3, {
			task: 'downloadStatus', itemId: 42, state: 'complete'
		}, expect.any(Function));
		expect(chrome.downloads.onChanged.removeListener).toHaveBeenCalledOnce();
	});

	it('discards an in-flight lookup when cancellation wins the race', () => {
		vi.useFakeTimers();
		chrome.downloads.search = vi.fn();
		listener({ task: 'fileDownload', url: 'https://example.com/video', filename: 'clip.mp4' }, { tab: { id: 3 } }, vi.fn());
		vi.advanceTimersByTime(400);
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, error: { current: 'USER_CANCELED' } });
		chrome.downloads.search.mock.calls[0][1]([{ id: 42, bytesReceived: 3, totalBytes: 5 }]);
		vi.advanceTimersByTime(10_000);
		expect(chrome.downloads.search).toHaveBeenCalledOnce();
		expect(chrome.tabs.sendMessage).toHaveBeenCalledOnce();
	});

	it('finds a late Firefox anchor download by its exact blob URL and catches immediate completion', () => {
		vi.useFakeTimers();
		const url = 'blob:https://www.tiktok.com/00aa1122-bbcc-4455-8899-000011112222';
		const item = { id: 18, url, state: 'complete' };
		const search = vi.fn((_query, reply) => reply([item])).mockImplementationOnce((_, reply) => reply([]));
		chrome.downloads.search = search;
		const respond = vi.fn();
		const sender = { tab: { id: 3 }, url: 'https://www.tiktok.com/explore' };
		listener({ task: 'watchBlobDownload', url }, sender, respond);
		expect(search).toHaveBeenCalledWith({ url, limit: 1 }, expect.any(Function));
		vi.advanceTimersByTime(1000);
		expect(respond).toHaveBeenCalledExactlyOnceWith({ success: true, itemId: 18 });
		expect(chrome.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(3, {
			task: 'downloadStatus', itemId: 18, state: 'complete'
		}, expect.any(Function));
		expect(download).not.toHaveBeenCalled();
	});

	it('rejects unrelated URL lookups', () => {
		chrome.downloads.search = vi.fn();
		const respond = vi.fn();
		for (const url of ['https://www.tiktok.com/video', 'blob:https://tiktok.com/00aa1122-bbcc-4455-8899-000011112222']) {
			listener({ task: 'watchBlobDownload', url }, { tab: { id: 3 }, url: 'https://www.tiktok.com/' }, respond);
			expect(respond).toHaveBeenCalledWith({ success: false });
		}
		expect(chrome.downloads.search).not.toHaveBeenCalled();
	});

	it('keeps unknown messages and inherited object methods out of task routing', () => {
		const respond = vi.fn();
		expect(listener({ task: 'toString' }, {}, respond)).toBe(false);
		expect(listener({ task: 'downloadStatus' }, {}, respond)).toBe(false);
		expect(respond).not.toHaveBeenCalled();
	});

	it('starts valid downloads with sanitized names and one-character subfolders', () => {
		const respond = vi.fn();
		expect(listener({ task: 'fileDownload', url: 'https://example.com/video', filename: 'a:b/c?.mp4', subFolder: 'x' }, { tab: { id: 3 } }, respond)).toBe(true);
		expect(download).toHaveBeenCalledWith(expect.objectContaining({ filename: 'x/a-b-c-.mp4', url: 'https://example.com/video' }), expect.any(Function));
		expect(respond).toHaveBeenCalledWith({ success: true, itemId: 42 });
	});

	it('keeps relative folders inside Downloads and allows blob downloads', () => {
		listener({ task: 'fileDownload', url: 'blob:https://www.tiktok.com/abc', filename: 'CON.mp4', subFolder: '../folder\\nested' }, {}, vi.fn());
		expect(download).toHaveBeenCalledWith(expect.objectContaining({ filename: '_/folder/nested/_CON.mp4' }), expect.any(Function));
	});

	it('rejects invalid download requests without invoking the downloads API', () => {
		for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'not a URL', null]) {
			const respond = vi.fn();
			listener({ task: 'fileDownload', url, filename: 'video.mp4' }, {}, respond);
			expect(respond).toHaveBeenCalledWith({ success: false, error: 'Invalid download filename or URL.' });
		}
		expect(download).not.toHaveBeenCalled();
	});

	it.each([
		[{ state: { current: 'interrupted' }, error: { current: 'SERVER_FORBIDDEN' }, endTime: { current: 'now' } }, 'SERVER_FORBIDDEN'],
		[{ state: { current: 'interrupted' } }, 'interrupted'],
		[{ error: { current: 'USER_CANCELED' } }, 'USER_CANCELED']
	])('reports an interrupted download exactly once for %j', (delta, error) => {
		listener({ task: 'fileDownload', url: 'https://example.com/video', filename: 'clip.mp4' }, { tab: { id: 3 } }, vi.fn());
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, ...delta });
		changed({ id: 42, state: { current: 'complete' } });
		expect(chrome.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(3, {
			task: 'downloadStatus', itemId: 42, state: 'error', error
		}, expect.any(Function));
		expect(chrome.downloads.onChanged.removeListener).toHaveBeenCalledWith(changed);
	});

	it('waits for explicit completion and ignores unrelated, progress and cleared error events', () => {
		listener({ task: 'fileDownload', url: 'https://example.com/video', filename: 'clip.mp4' }, { tab: { id: 3 } }, vi.fn());
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 55, state: { current: 'complete' } });
		changed({ id: 42, endTime: { current: 'now' } });
		changed({ id: 42, error: { previous: 'NETWORK_FAILED' }, state: { current: 'in_progress' } });
		expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
		changed({ id: 42, state: { current: 'complete' } });
		expect(chrome.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(3, {
			task: 'downloadStatus', itemId: 42, state: 'complete'
		}, expect.any(Function));
	});

	it('opens the download folder without leaving a response channel open', () => {
		expect(listener({ task: 'fileShow' }, {}, vi.fn())).toBe(false);
		expect(showFolder).toHaveBeenCalledOnce();
	});
});
