import { afterEach, expect, it, vi } from 'vitest';
import { fetchMetadata } from './fetch-metadata';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each(['headers', 'body'])('aborts a stalled metadata request while reading %s', async (phase) => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', vi.fn((_url, { signal }) => {
		const stalled = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
		return phase === 'headers' ? stalled : { ok: true, text: () => stalled };
	}));
	const result = expect(fetchMetadata('/post', 'Video page')).rejects.toMatchObject({ name: 'AbortError' });
	await vi.advanceTimersByTimeAsync(5000);
	await result;
	expect(vi.getTimerCount()).toBe(0);
});

it('cleans up the timeout as soon as the metadata arrives', async () => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', vi.fn(async () => new Response('details')));
	expect((await fetchMetadata('/post', 'Video page')).body).toBe('details');
	expect(vi.getTimerCount()).toBe(0);
});
