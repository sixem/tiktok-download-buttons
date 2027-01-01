// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { setupObjectUtils } from '@/content/utils/data/object';
import { readPostTime, slideshowPostId, slideshowPostTime } from './post-time';

const id = '7497750843606287584';
const slide = (id: string) => ({ url: `https://p16.tiktokcdn.com/a.jpg?item_id=${id}` });

describe('slideshow post time', () => {
	beforeEach(() => {
		setupObjectUtils();
		document.body.replaceChildren();
	});

	it('prefers the selected photo post over other dates and the time encoded in the ID', () => {
		const script = document.createElement('script');
		script.id = '__UNIVERSAL_DATA_FOR_REHYDRATION__';
		script.type = 'application/json';
		script.textContent = JSON.stringify({ posts: [
			{ id: '456', createTime: 1700000000, imagePost: {} },
			{ id, createTime: '1745706191', imagePost: {} }
		] });
		document.body.append(script);
		expect(slideshowPostTime(id)).toEqual(new Date(1745706191000));
		expect(slideshowPostTime('789')).toBeUndefined();
	});

	it('reads a timestamp from a consistent 64-bit post ID without rounding the ID', () => {
		const selected = slideshowPostId(undefined, [slide(id), slide(id)]);
		expect(slideshowPostTime(selected)).toEqual(new Date(1745706154000));
		expect(slideshowPostTime(String((1745706155n << 32n) - 1n))).toEqual(new Date(1745706154000));
		expect(readPostTime('1745706154000')).toEqual(new Date(1745706154000));
	});

	it('leaves conflicting IDs, bad dates and future timestamps unset', () => {
		expect(slideshowPostId(id, [slide('456')])).toBeUndefined();
		expect(slideshowPostId(undefined, [slide(id), slide('456')])).toBeUndefined();
		expect(slideshowPostTime('9999999999999999999')).toBeUndefined();
		expect(slideshowPostTime('123')).toBeUndefined();
		expect(slideshowPostTime()).toBeUndefined();
		for (const invalid of [null, undefined, 0, '1745706154x', '1000000000', Date.now() + 60000]) {
			expect(readPostTime(invalid)).toBeUndefined();
		}
	});
});
