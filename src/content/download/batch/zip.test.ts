import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPLASH } from '@/content/core/state';
import { createImageZip } from './zip';
import { downloadSlideshowZip } from './zip-download';
import { fetchZipImage } from './zip-image';

const url = 'https://p16.tiktokcdn.com/path/a.jpg';
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 3, 254, 255);
const webp = new TextEncoder().encode('RIFF1234WEBPoriginal');

describe('slideshow ZIP', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('stores numbered slides, matching their real formats and preserving every byte', async () => {
		const zip = createImageZip(2);
		await zip.add(new Blob([png]));
		expect(zip.finish).toThrow('IMAGE_UNAVAILABLE');
		await zip.add(new Blob([webp]));
		const buffer = await zip.finish().arrayBuffer();
		const view = new DataView(buffer);
		let offset = 0;
		for (const [name, bytes] of [['01.png', png], ['02.webp', webp]] as const) {
			expect(view.getUint32(offset, true)).toBe(0x04034b50);
			expect(view.getUint16(offset + 8, true)).toBe(0);
			expect(view.getUint32(offset + 18, true)).toBe(bytes.length);
			offset += 30;
			expect(new TextDecoder().decode(buffer.slice(offset, offset + name.length))).toBe(name);
			offset += name.length;
			expect(new Uint8Array(buffer, offset, bytes.length)).toEqual(bytes);
			offset += bytes.length;
		}
		expect(view.getUint32(offset, true)).toBe(0x02014b50);
		expect(view.getUint32(buffer.byteLength - 22, true)).toBe(0x06054b50);
		expect(view.getUint32(buffer.byteLength - 6, true)).toBe(offset);
	});

	it('rejects error pages and truncated responses instead of adding broken images', async () => {
		const zip = createImageZip(1);
		await expect(zip.add(new Blob(['<html>denied</html>']))).rejects.toThrow('INVALID_IMAGE');
		vi.stubGlobal('fetch', vi.fn(async () => new Response(png, { headers: { 'content-length': '1200' } })));
		await expect(fetchZipImage(url, new AbortController().signal, vi.fn())).rejects.toThrow('INVALID_IMAGE');
	});

	it('aborts an idle slide and releases all timers', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('fetch', vi.fn((_, { signal }) => new Promise((_, reject) => {
			signal.addEventListener('abort', () => reject(signal.reason));
		})));
		const outcome = expect(fetchZipImage(url, new AbortController().signal, vi.fn())).rejects.toThrow('NETWORK_TIMEOUT');
		await vi.advanceTimersByTimeAsync(60_000);
		await outcome;
		expect(vi.getTimerCount()).toBe(0);
	});

	it('reassembles CDN fallback chunks and closes the worker port', async () => {
		let receive: (message: { chunk?: string; done?: boolean }) => void;
		const disconnect = vi.fn();
		const port = {
			disconnect, onDisconnect: { addListener: vi.fn() },
			onMessage: { addListener: fn => { receive = fn; } },
			postMessage: () => {
				for (const piece of [png.slice(0, 5), png.slice(5)]) receive({ chunk: btoa(String.fromCharCode(...piece)) });
				receive({ done: true });
			}
		};
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('CORS')));
		vi.stubGlobal('chrome', { runtime: { connect: () => port } });
		const result = await fetchZipImage(url, new AbortController().signal, vi.fn());
		expect(new Uint8Array(await result.arrayBuffer())).toEqual(png);
		expect(disconnect).toHaveBeenCalledOnce();
	});

	it('refreshes a rejected slide once, saves in the selected folder, then revokes on completion', async () => {
		const fresh = `${url}?x-expires=4102444800`;
		vi.stubGlobal('fetch', vi.fn()
			.mockResolvedValueOnce(new Response(null, { status: 403 }))
			.mockResolvedValueOnce(Response.json({ itemInfo: { itemStruct: {
				id: '123', imagePost: { images: [{ imageURL: { urlList: [fresh] } }] }
			} } }))
			.mockResolvedValueOnce(new Response(png)));
		let onStatus: (message: unknown) => void;
		const sendMessage = vi.fn((data, reply) => reply(data.task === 'runtimeInfo'
			? { success: true, isChromium: true } : { success: true, itemId: 108 }));
		vi.stubGlobal('chrome', { runtime: { onMessage: { addListener: fn => { onStatus = fn; } }, sendMessage } });
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		SPLASH.message = vi.fn();
		await downloadSlideshowZip({ assets: [{ url }], subFolder: 'photos/2026', postId: '123' });
		expect(fetch).toHaveBeenLastCalledWith(fresh, expect.any(Object));
		const save = sendMessage.mock.calls.at(-1)[0];
		expect(save).toMatchObject({ task: 'fileDownload', subFolder: 'photos/2026', filename: 'slideshow-123.zip' });
		expect(save.url).toMatch(/^blob:/);
		expect(revoke).not.toHaveBeenCalled();
		onStatus({ task: 'downloadStatus', itemId: 108, state: 'complete' });
		expect(revoke).toHaveBeenCalledExactlyOnceWith(save.url);
		expect(SPLASH.message).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Download complete' }),
			expect.objectContaining({ revealId: 108 }));
	});
});
