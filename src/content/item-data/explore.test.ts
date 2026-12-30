// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import '@/explore';
import { TTDB } from '@/content/core/state';
import { getButtonMedia } from '@/content/extractors/video-url';
import { observeApp } from '@/content/observe';
import { getExplorePost } from './explore';

const download = vi.fn();
vi.mock('@/content/download/flow/download-hook', () => ({
	downloadHook: (button: HTMLElement, data: { videoApiId: string }) => {
		button.setAttribute('video-id', data.videoApiId);
		button.addEventListener('click', () => download(data.videoApiId));
	}
}));

afterEach(() => {
	TTDB.observers.main?.disconnect();
	document.body.replaceChildren();
	download.mockClear();
});

const item = (id: string) => ({
	id, author: { uniqueId: 'creator' }, desc: 'Caption',
	video: { id, playAddr: `https://www.tiktok.com/post.mp4?item_id=${id}` }
});

const featured = (id: string) => {
	const card = document.createElement('div');
	card.dataset.e2e = 'explore-hero-card-0';
	card.innerHTML = '<div data-hero-cover role="button"><img></div>';
	const props = { children: [] };
	const fiber = { memoizedProps: props, return: { memoizedProps: { item: item(id) } } };
	Object.assign(card, { __reactFiber$test: fiber, __reactProps$test: props });
	document.body.append(card);
	return { card, fiber };
};

it('handles unplayed featured cards, hover playback and a recycled slot without stale clicks', async () => {
	const { card, fiber } = featured('111');
	const { card: other } = featured('222');
	observeApp(document.body);
	const arrow = () => card.querySelector<HTMLElement>('.ttdb__button_grid');
	await vi.waitFor(() => expect(arrow()?.getAttribute('video-id')).toBe('111'));
	expect(other.querySelector('[video-id]')?.getAttribute('video-id')).toBe('222');
	const original = arrow();
	expect(original?.parentElement).toBe(card);
	expect(getButtonMedia(original)).toMatchObject({ url: item('111').video.playAddr, description: 'Caption' });
	expect(card.innerHTML).not.toContain('post.mp4');
	const cover = card.querySelector('[data-hero-cover]');
	if (!cover) throw Error('Missing cover');
	cover.innerHTML = '<div mode="0" id="xgwrapper-0-111"><video></video></div>';
	await new Promise(resolve => setTimeout(resolve, 15));
	expect(arrow()).toBe(original);
	const next = { ...fiber, memoizedProps: { children: [] }, return: { memoizedProps: { item: item('333') } } };
	Object.assign(fiber, { alternate: next });
	Object.assign(card, { __reactProps$test: next.memoizedProps });
	original?.click();
	expect(download).not.toHaveBeenCalled();
	expect(getExplorePost(card)).toBeNull();
	cover.replaceChildren();
	await vi.waitFor(() => expect(arrow()?.getAttribute('video-id')).toBe('333'));
	expect(card.querySelectorAll('[video-id]')).toHaveLength(1);
	arrow()?.click();
	expect(download).toHaveBeenCalledExactlyOnceWith('333');
});

it('rejects mismatched or untrusted sources and skips photo posts', () => {
	const { card, fiber } = featured('111');
	const post = fiber.return.memoizedProps.item;
	post.video.playAddr = item('222').video.playAddr;
	expect(getExplorePost(card, true)?.url).toBeNull();
	post.video.playAddr = 'https://example.org/file.mp4';
	expect(getExplorePost(card, true)?.url).toBeNull();
	post.video.id = '222';
	expect(getExplorePost(card)).toBeNull();
	post.video.id = '111';
	Object.assign(post, { imagePost: {} });
	expect(getExplorePost(card)).toBeNull();
});

it('uses a mounted player when page data is missing and handles wrapped and standalone grid items once', async () => {
	document.body.innerHTML = `
		<div data-e2e="explore-hero-card-0"><div data-hero-cover><div id="xgwrapper-0-111"></div></div></div>
		<div id="grid-item-container-0"><div data-e2e="explore-item"><a href="/@user/video/222"></a></div></div>
		<div data-e2e="explore-item"><a href="/@user/video/333"></a></div>
		<div data-e2e="explore-item"><a href="/@user/photo/444"></a></div>`;
	observeApp(document.body);
	await vi.waitFor(() => {
		expect(Array.from(document.querySelectorAll('[video-id]'), el => el.getAttribute('video-id')))
			.toEqual(['111', '222', '333']);
	});
});
