import { describe, expect, it } from 'vitest';
import { UTIL } from '@/content/core/state';
import { readVideoBlob, setupNetworkUtils } from '@/content/utils/network/network';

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
