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
			runtime: { onConnect: { addListener: vi.fn() }, onMessage: { addListener: (handler) => { listener = handler; } } },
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

	it('only streams public image data from permitted HTTPS hosts for the ZIP fallback', async () => {
		const connect = vi.mocked(chrome.runtime.onConnect.addListener).mock.calls[0][0];
		const port = {
			name: 'ttdb-zip-image', sender: { tab: { id: 2 } }, postMessage: vi.fn(),
			onDisconnect: { addListener: vi.fn() }, onMessage: { addListener: vi.fn(), removeListener: vi.fn() }
		};
		vi.stubGlobal('fetch', vi.fn(async () => new Response('image', { headers: { 'content-type': 'image/webp' } })));
		connect(port);
		await port.onMessage.addListener.mock.lastCall[0]('https://tiktokcdn.com.other.test/x.webp');
		expect(fetch).not.toHaveBeenCalled();
		connect(port);
		await port.onMessage.addListener.mock.lastCall[0]('https://p16.tiktokcdn.com/x.webp');
		expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(URL),
			expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
		expect(port.postMessage).toHaveBeenCalledWith({ chunk: btoa('image') });
		expect(port.postMessage).toHaveBeenLastCalledWith({ done: true });
	});

	it('does not relaunch a stalled item when Cancel follows Retry before interruption', () => {
		vi.useFakeTimers();
		const owner = { tab: { id: 12 } };
		chrome.downloads.search = vi.fn((_, reply) => reply([{ state: 'in_progress', bytesReceived: 3, totalBytes: 999 }]));
		chrome.downloads.cancel = vi.fn((_, done) => done());
		listener({ task: 'fileDownload', url: 'https://example.com/test', filename: 'test.mp4' }, owner, vi.fn());
		vi.advanceTimersByTime(62_000);
		listener({ task: 'retryStalled', itemId: 42 }, owner, vi.fn());
		listener({ task: 'cancelDownload', itemId: 42 }, owner, vi.fn());
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, state: { current: 'interrupted' } });
		expect(chrome.downloads.cancel).toHaveBeenCalledOnce();
		expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(12, expect.objectContaining({ error: 'USER_CANCELED' }),
			expect.any(Function));
	});

	it('scopes cancel and reveal to the originating tab and reveals the final nested file by ID', () => {
		const owner = { tab: { id: 5 } };
		const other = { tab: { id: 6 } };
		chrome.downloads.show = vi.fn();
		chrome.downloads.cancel = vi.fn((_, done) => done());
		listener({ task: 'fileDownload', filename: 'clip.mp4', subFolder: 'music/live', url: 'https://example.com/a' }, owner, vi.fn());
		expect(download.mock.calls[0][0].filename).toBe('music/live/clip.mp4');
		const cancel = { task: 'cancelDownload', itemId: 42 };
		const reveal = { task: 'fileShow', itemId: 42 };
		listener(cancel, other, vi.fn());
		listener(reveal, owner, vi.fn());
		expect(chrome.downloads.cancel).not.toHaveBeenCalled();
		expect(chrome.downloads.show).not.toHaveBeenCalled();
		listener(cancel, owner, vi.fn());
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, state: { current: 'complete' } });
		listener(cancel, owner, vi.fn());
		listener(reveal, other, vi.fn());
		expect(chrome.downloads.cancel).toHaveBeenCalledExactlyOnceWith(42, expect.any(Function));
		expect(chrome.downloads.show).not.toHaveBeenCalled();
		listener(reveal, owner, vi.fn());
		expect(chrome.downloads.show).toHaveBeenCalledExactlyOnceWith(42);
		expect(showFolder).not.toHaveBeenCalled();
	});

	it('creates Firefox ZIP URLs in the background and releases them on completion', () => {
		vi.stubGlobal('browser', { runtime: { getBrowserInfo: vi.fn() } });
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		const archive = new Blob(['zip'], { type: 'application/zip' });
		listener({ task: 'fileDownload', filename: 'images.zip', subFolder: 'slides', archive }, { tab: { id: 1 } }, vi.fn());
		const { filename, url } = download.mock.calls[0][0];
		expect(filename).toBe('slides/images.zip');
		expect(url).toMatch(/^blob:/);
		expect(revoke).not.toHaveBeenCalled();
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, state: { current: 'complete' } });
		expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
		revoke.mockRestore();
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
			task: 'downloadProgress', itemId: 42, percent: 99, saving: true
		}, expect.any(Function));
		item.state = 'complete';
		vi.advanceTimersByTime(20_000);
		expect(search).toHaveBeenCalledTimes(5);
		expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(3, {
			task: 'downloadStatus', itemId: 42, state: 'complete'
		}, expect.any(Function));
		expect(chrome.downloads.onChanged.removeListener).toHaveBeenCalledOnce();
	});

	it.each([true, false])('detects stalled bytes independently of heartbeats, then clears the warning (image %s)', (image) => {
		vi.useFakeTimers();
		const item = { id: 42, state: 'in_progress', bytesReceived: 5, totalBytes: -1, paused: true };
		chrome.downloads.search = vi.fn((_, reply) => reply([item]));
		listener({ task: 'fileDownload', image, url: 'https://example.com/file', filename: 'file' }, { tab: { id: 3 } }, vi.fn());
		const updates = () => vi.mocked(chrome.tabs.sendMessage).mock.calls.map(([, payload]) => payload);
		vi.advanceTimersByTime(120_000);
		expect(updates().at(-1)).toMatchObject({ itemId: 42, paused: true });
		item.paused = false;
		for (let i = 0; i < 3; i++) {
			vi.advanceTimersByTime(50_000);
			item.bytesReceived++;
		}
		expect(updates().some(msg => msg.stalled)).toBe(false);
		vi.advanceTimersByTime(70_000);
		expect(updates().at(-1)).toMatchObject({ itemId: 42, stalled: true });
		item.bytesReceived++;
		vi.advanceTimersByTime(5500);
		expect(updates().at(-1).stalled).toBeUndefined();
	});

	it('rechecks tab ownership, activity and cancellation before authorizing exactly one replacement', () => {
		vi.useFakeTimers();
		const item = { id: 42, state: 'in_progress', bytesReceived: 0, totalBytes: 100 };
		chrome.downloads.search = vi.fn((_, reply) => reply([item]));
		chrome.downloads.cancel = vi.fn((_, reply) => reply());
		const sender = { tab: { id: 3 } };
		const retry = { task: 'retryStalled', itemId: 42 };
		const reply = vi.fn();
		listener({ task: 'fileDownload', url: 'https://example.com/file', filename: 'file' }, sender, vi.fn());
		listener(retry, sender, reply);
		vi.advanceTimersByTime(61_000);
		listener(retry, { tab: { id: 9 } }, reply);
		item.bytesReceived = 1;
		listener(retry, sender, reply);
		expect(chrome.downloads.cancel).not.toHaveBeenCalled();
		vi.advanceTimersByTime(61_000);
		listener(retry, sender, reply);
		listener(retry, sender, reply);
		expect(chrome.downloads.cancel).toHaveBeenCalledExactlyOnceWith(42, expect.any(Function));
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
		expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(3, {
			task: 'downloadStatus', itemId: 42, state: 'error', error: 'RETRY_STALLED'
		}, expect.any(Function));
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		[4096, 'video/mp4', 'complete'],
		[4, 'video/mp4', 'error'],
		[4096, 'text/html', 'error']
	])('checks the final native video size and type (%s, %s)', (fileSize, mime, state) => {
		vi.useFakeTimers();
		const item = { id: 42, state: 'complete', fileSize, mime };
		chrome.downloads.search = vi.fn((_, reply) => reply([item]));
		listener({ task: 'fileDownload', url: 'https://example.com/video', filename: 'clip.mp4', expectedSize: 4096 },
			{ tab: { id: 3 } }, vi.fn());
		const changed = vi.mocked(chrome.downloads.onChanged.addListener).mock.calls[0][0];
		changed({ id: 42, state: { current: 'complete' } });
		expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
		vi.advanceTimersByTime(500);
		expect(chrome.tabs.sendMessage).toHaveBeenCalledExactlyOnceWith(3,
			expect.objectContaining({ task: 'downloadStatus', state }), expect.any(Function));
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
