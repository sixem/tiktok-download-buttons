import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImageResolver } from './refresh-image';

describe('slideshow link refresh', () => {
	afterEach(() => vi.unstubAllGlobals());

	const response = (id: string, urls: string[]) => Response.json({
		itemInfo: { itemStruct: { id, imagePost: { images: urls.map(url => ({ imageURL: { urlList: [url] } })) } } }
	});

	it('refreshes only matching slides of the selected post and shares one metadata request', async () => {
		const first = 'https://p16.tiktokcdn.com/path/1.jpg?x-expires=4102444800';
		const second = 'https://p16.tiktokcdn.com/path/2.jpg?x-expires=4102444800';
		vi.stubGlobal('fetch', vi.fn(async () => response('123', [second, first])));
		const resolve = createImageResolver('123');
		expect(await resolve(first)).toBe(first);
		expect(fetch).not.toHaveBeenCalled();
		expect(await resolve('https://p19.tiktokcdn.com/path/1.jpg?x-expires=1')).toBe(first);
		expect(await resolve('https://p16.tiktokcdn.com/path/2.jpg?old', true)).toBe(second);
		expect(await resolve('https://p16.tiktokcdn.com/path/3.jpg?expire=1')).toBeNull();
		expect(fetch).toHaveBeenCalledOnce();
	});

	it('refuses ambiguous or expired replacements', async () => {
		const original = 'https://p16.tiktokcdn.com/path/1.jpg?expire=1';
		vi.stubGlobal('fetch', vi.fn(async () => response('456', [original.split('?')[0]])));
		expect(await createImageResolver()(original)).toBeNull();
		expect(await createImageResolver('123')(original)).toBeNull();
		expect(await createImageResolver('123')(`${original}&item_id=456`)).toBeNull();
		expect(fetch).toHaveBeenCalledOnce();
	});
});
