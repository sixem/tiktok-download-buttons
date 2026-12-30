import { afterEach, expect, it, vi } from 'vitest';
import { seedPreviewUrlFromLookback } from './preview-url-cache';

const base = 'https://v16-webapp-prime.tiktok.com/movie.mp4';
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('does not assign the latest nearby preload to a different post', () => {
	const expected = `${base}?item_id=111`;
	const urls = [
		expected, base, `${base}?aweme_id=222`, `${expected}&expire=100`,
		'https://tiktok.com.example.com/movie.mp4?item_id=111'
	];
	vi.spyOn(performance, 'getEntriesByType').mockReturnValue(
		urls.map((name, responseEnd) => ({ name, responseEnd } as PerformanceResourceTiming))
	);
	expect(seedPreviewUrlFromLookback('111', { referencePerfMs: 100 })).toBe(expected);
	expect(seedPreviewUrlFromLookback('333', { referencePerfMs: 100 })).toBeNull();
});

it('drops untagged requests when hover windows overlap and uses exact IDs when present', async () => {
	let emit = (_name: string) => {};
	vi.stubGlobal('PerformanceObserver', class {
		constructor(callback) {
			emit = (name) => callback({ getEntries: () => [{ name, startTime: performance.now() }] });
		}
		observe() {}
	});
	// Start a fresh cache to install the test observer.
	vi.resetModules();
	const cache = await import('./preview-url-cache');
	cache.armPreviewCapture('444', 'hover');
	cache.armPreviewCapture('555', 'hover');
	emit(base);
	expect(cache.getCachedPreviewUrl('444')).toBeNull();
	expect(cache.getCachedPreviewUrl('555')).toBeNull();
	emit(`${base}?itemId=444`);
	expect(cache.getCachedPreviewUrl('444')).toBe(`${base}?itemId=444`);
	expect(cache.getCachedPreviewUrl('555')).toBeNull();

	// An older association by timing must yield to an exact post ID,
	// even if the untagged link has a later expiry.
	vi.spyOn(performance, 'now').mockReturnValue(10000);
	cache.armPreviewCapture('666', 'hover');
	emit(`${base}?expire=4102444800`);
	expect(cache.getCachedPreviewUrl('666')).toBe(`${base}?expire=4102444800`);
	emit(`${base}?itemId=666`);
	emit(`${base}?expire=4102444801`);
	expect(cache.getCachedPreviewUrl('666')).toBe(`${base}?itemId=666`);
});
