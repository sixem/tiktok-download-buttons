// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TTDB } from '@/content/core/state';
import { getFileNameTemplate } from '@/content/download/filename';
import { getGridCaption } from '@/content/item-data/grid';
import { extractBrowserData } from '@/content/item-data/browser';
import { extractFeedData } from '@/content/item-data/feed';

vi.mock('@/content/extractors/share', () => ({ findVideoUrls: () => false }));

describe('caption metadata for naming', () => {
	beforeEach(() => {
		document.body.innerHTML = '';
		window.history.replaceState({}, '', '/');
		TTDB.LOG = { info: vi.fn() };
	});

	it('uses the current feed caption when API metadata is unavailable', () => {
		document.body.innerHTML = '<article><a href="/@creator">Creator</a><div data-e2e="video-desc">A lovely <span>clip</span></div></article>';
		const article = document.querySelector('article') as HTMLElement;
		const data = extractFeedData({ container: article, env: TTDB.ENV.APP });
		expect(getFileNameTemplate(data, {}, '{uploader} - {desc}')).toBe('creator - A lovely clip.mp4');
	});

	it('uses the profile username instead of the display name for filenames', () => {
		document.body.innerHTML = '<article><a href="/@creator/video/123"><span class="test-AuthorTitle name">Display Name</span></a></article>';
		const article = document.querySelector('article') as HTMLElement;
		const data = extractFeedData({ container: article, env: TTDB.ENV.APP });
		expect(data.user).toBe('creator');
	});

	it('does not replace the profile username with the display name in the viewer', () => {
		document.body.innerHTML = '<div id="viewer"><div class="x-DivInfoContainer "><a href="/@creator">Creator</a></div><div id="xgwrapper-0-123"></div><span class="x-SpanUniqueId">Display Name</span></div>';
		const viewer = document.querySelector('#viewer') as HTMLElement;
		const data = extractBrowserData({ container: viewer, env: TTDB.ENV.APP });
		expect(data.user).toBe('creator');
	});

	it('uses the current post URL when viewer metadata omits the creator', () => {
		window.history.replaceState({}, '', '/@creator/video/123');
		document.body.innerHTML = '<div id="viewer"><div id="xgwrapper-0-123"></div></div>';
		const viewer = document.querySelector('#viewer') as HTMLElement;
		const data = extractBrowserData({ container: viewer, env: TTDB.ENV.APP });
		expect(data).toMatchObject({ user: 'creator', videoApiId: '123', pageUrl: 'https://www.tiktok.com/@creator/video/123' });
	});

	it('does not use the URL of a different post while the viewer is changing', () => {
		window.history.replaceState({}, '', '/@other/video/222');
		document.body.innerHTML = '<div id="viewer"><div id="xgwrapper-0-123"></div></div>';
		const viewer = document.querySelector('#viewer') as HTMLElement;
		const data = extractBrowserData({ container: viewer, env: TTDB.ENV.APP });
		expect(data.videoApiId).toBe('123');
		expect(data.pageUrl).toBeUndefined();
		expect(data.user).toBeUndefined();
	});

	it('keeps the viewer caption scoped to its own post', () => {
		document.body.innerHTML = '<div id="other"><div data-e2e="browse-video-desc">Wrong post</div></div><div id="viewer"><div id="xgwrapper-0-123"></div><div data-e2e="browse-video-desc">Right post</div></div>';
		const viewer = document.querySelector('#viewer') as HTMLElement;
		const data = extractBrowserData({ container: viewer, env: TTDB.ENV.APP });
		expect(data.description).toBe('Right post');
		expect(data.videoApiId).toBe('123');
	});

	it('does not borrow a caption from another item', () => {
		document.body.innerHTML = '<div data-e2e="video-desc">Other caption</div><article></article>';
		const article = document.querySelector('article') as HTMLElement;
		expect(extractFeedData({ container: article, env: TTDB.ENV.APP }).description).toBeUndefined();
	});

	it('uses the creator avatar instead of a mentioned username', () => {
		document.body.innerHTML = '<article><div data-e2e="video-desc"><a href="/@guest">@guest</a></div><a data-e2e="video-author-avatar" href="/@creator"></a></article>';
		const container = document.querySelector('article');
		expect(extractFeedData({ container, env: TTDB.ENV.APP }).user).toBe('creator');
	});

	it('uses only the selected cover caption and strips appended music credits', () => {
		document.body.innerHTML = `<a href="/@other/video/111"><img alt="Other video"></a>
			<a href="/@creator/video/222"><img alt="Made with love #tag created by Creator with original sound"></a>
			<a href="/@creator/video/333"><img alt="created by Creator with music"></a>`;
		expect(getGridCaption(document.body, '222')).toBe('Made with love #tag');
		expect(getGridCaption(document.body, '333')).toBeNull();
		expect(getGridCaption(document.body, '444')).toBeNull();
	});

	it('ignores a background player when the viewer has no wrapper ID', () => {
		window.history.replaceState({}, '', '/@creator/video/222');
		document.body.innerHTML = '<article><div id="xgwrapper-0-111"></div></article><div id="viewer"><video></video></div>';
		const container = document.querySelector('#viewer');
		expect(extractBrowserData({ container, env: TTDB.ENV.APP })).toMatchObject({ videoApiId: '222', user: 'creator' });
	});
});
