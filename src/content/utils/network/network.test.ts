import { afterEach, describe, expect, it, vi } from 'vitest';
import { UTIL } from '@/content/core/state';
import { DIRECT_VIDEO_BYTES, fetchVideo, readVideoBlob, setupNetworkUtils, VIDEO_IDLE_MS } from '@/content/utils/network/network';

describe('video response validation', () => {
	it('accepts a successful video stream without a Content-Length header', () => {
		setupNetworkUtils();
		expect(UTIL.validateVideoRequest(new Response('body', { headers: { 'Content-Type': 'video/mp4' } }))).toBe(true);
	});

	it('still rejects failed, non-video and explicitly tiny responses', () => {
		setupNetworkUtils();
		expect(UTIL.validateVideoRequest(new Response('', { status: 403, headers: { 'Content-Type': 'video/mp4' } }))).toBe(false);
		expect(UTIL.validateVideoRequest(new Response('', { headers: { 'Content-Type': 'text/html' } }))).toBe(false);
		expect(UTIL.validateVideoRequest(new Response('', { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '100' } }))).toBe(false);
	});
});

describe('fetched video payloads', () => {
	it('reports distinct byte percentages without changing the blob or claiming completion', async () => {
		const onProgress = vi.fn();
		const stream = new ReadableStream({
			start(controller) {
				for (const size of [1024, 1, 1023]) controller.enqueue(new Uint8Array(size).fill(42));
				controller.close();
			}
		});
		const response = new Response(stream, {
			headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-2047/2048' }
		});
		const blob = await readVideoBlob(response, onProgress);
		expect(onProgress.mock.calls.flat()).toEqual([0, 50, 99]);
		expect(blob.type).toBe('video/mp4');
		expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(2048).fill(42));
	});

	it('leaves missing or compressed lengths indeterminate and rejects truncated streams', async () => {
		const onProgress = vi.fn();
		for (const extra of [{}, { 'Content-Encoding': 'gzip', 'Content-Length': '500' }]) {
			const headers = { 'Content-Type': 'video/mp4', ...extra };
			expect((await readVideoBlob(new Response(new Uint8Array(2048), { headers }), onProgress)).size).toBe(2048);
		}
		expect(onProgress).not.toHaveBeenCalled();
		const headers = { 'Content-Type': 'video/mp4', 'Content-Length': '4096' };
		expect(await readVideoBlob(new Response(new Uint8Array(2048), { headers }), onProgress)).toBeNull();
		expect(onProgress).toHaveBeenLastCalledWith(50);
	});

	it.each([
		{ length: '6144', range: null },
		{ length: null, range: 'bytes 0-6143/6144' },
		{ length: '3072', range: 'bytes 0-6143/6144' },
		{ length: '2048', range: null }
	])('rejects 3072 bytes with mismatched length $length or range $range', async ({ length, range }) => {
		const headers = new Headers({ 'Content-Type': 'video/mp4' });
		if (length) headers.set('Content-Length', length);
		if (range) headers.set('Content-Range', range);
		const response = new Response(new Uint8Array(3072), { status: range ? 206 : 200, headers });
		expect(await readVideoBlob(response)).toBeNull();
	});

	it('checks the decoded size separately from compressed transfer length', async () => {
		const headers = { 'Content-Type': 'video/mp4', 'Content-Encoding': 'gzip', 'Content-Length': '800' };
		const response = new Response(new Uint8Array(3072), { headers });
		expect((await readVideoBlob(response))?.size).toBe(3072);
	});

	it.each([0, 4, 1000])('rejects %i bytes even with no Content-Length', async (size) => {
		const response = new Response(new Uint8Array(size), { headers: { 'Content-Type': 'video/mp4' } });
		expect(await readVideoBlob(response)).toBeNull();
	});

	it.each([null, 'bytes 0-2047/2048', 'bytes 0-2047/4096', 'bytes 2048-4095/4096'])('checks video range %s', async (range) => {
		const headers = new Headers({ 'Content-Type': 'application/octet-stream' });
		if (range) headers.set('Content-Range', range);
		const response = new Response(new Uint8Array(2048), { status: range ? 206 : 200, headers });
		const blob = await readVideoBlob(response);
		expect(blob?.size ?? 0).toBe(!range || range === 'bytes 0-2047/2048' ? 2048 : 0);
	});
});

describe('video transfers', () => {
	const url = 'https://v.tiktokcdn.com/video.mp4';
	const headers = { 'Content-Type': 'video/mp4' };

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('stops before reading the body when Chromium can save a large video directly', async () => {
		const pull = vi.fn();
		const cancel = vi.fn();
		const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
		const expectedSize = 512 * 1024 * 1024;
		const response = new Response(body, { headers: { ...headers, 'Content-Length': String(expectedSize) } });
		vi.stubGlobal('fetch', vi.fn(async () => response));
		expect(await fetchVideo(url, vi.fn(), true)).toEqual({ kind: 'direct', expectedSize });
		expect(cancel).toHaveBeenCalledOnce();
		expect(pull).not.toHaveBeenCalled();
	});

	it.each([
		[url, false, DIRECT_VIDEO_BYTES],
		[url, true, DIRECT_VIDEO_BYTES - 1],
		['https://v.tiktokcdn.com.example.org/file.mp4', true, DIRECT_VIDEO_BYTES]
	] as const)('keeps checked reads for %s (direct enabled %s, size %s)', async (src, allow, length) => {
		const response = new Response(new Uint8Array(2048), { headers: { ...headers, 'Content-Length': String(length) } });
		vi.stubGlobal('fetch', vi.fn(async () => response));
		expect(await fetchVideo(src, vi.fn(), allow)).toEqual({ kind: 'invalid' });
	});

	it('aborts a hung request before headers and releases the timer', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('fetch', vi.fn((_, { signal }) =>
			new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))));
		const result = fetchVideo(url, vi.fn());
		await vi.advanceTimersByTimeAsync(VIDEO_IDLE_MS);
		expect(await result).toEqual({ kind: 'stalled' });
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([null, '10000000'])('counts real bytes even when the displayed percent does not move (length %s)', async length => {
		vi.useFakeTimers();
		let body: ReadableStreamDefaultController<Uint8Array>;
		const cancel = vi.fn();
		const response = new Response(new ReadableStream({ start(controller) { body = controller; }, cancel }), {
			headers: { ...headers, ...(length && { 'Content-Length': length }) }
		});
		vi.stubGlobal('fetch', vi.fn(async () => response));
		const result = fetchVideo(url, vi.fn());
		for (let i = 0; i < 3; i++) {
			await vi.advanceTimersByTimeAsync(VIDEO_IDLE_MS - 1000);
			expect(cancel).not.toHaveBeenCalled();
			body.enqueue(new Uint8Array(1));
		}
		await vi.advanceTimersByTimeAsync(VIDEO_IDLE_MS + 1);
		expect(await result).toEqual({ kind: 'stalled' });
		expect(cancel).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});
});
