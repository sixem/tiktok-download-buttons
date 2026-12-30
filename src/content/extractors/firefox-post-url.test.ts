// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { getFirefoxPost } from './firefox-post-url';
import { getButtonMedia } from './video-url';

const id = '7399999999999999999';
const signed = 'https://v16-webapp-prime.tiktok.com/video/tos/?mime_type=video_mp4&expire=4102444800';
const attach = (element: Element, fiber: object) => {
	Object.defineProperty(element, 'wrappedJSObject', { value: { __reactFiber$hash: fiber } });
};

describe('Firefox post media', () => {
	it('recovers a signed URL from the matching player behind a MediaSource blob', () => {
		const card = document.createElement('article');
		const player = document.createElement('div');
		player.id = `xgwrapper-0-${id}`;
		player.innerHTML = '<video src="blob:stream"></video>';
		const button = document.createElement('a');
		button.ttdbItem = card;
		button.setAttribute('video-id', id);
		card.append(player, button);
		attach(player, { return: { memoizedProps: { videoSource: { id, playAddr: signed } } } });
		expect(getButtonMedia(button).url).toBe(signed);
		button.setAttribute('video-id', '123');
		expect(getButtonMedia(button).url).toBeNull();
	});

	it('resolves the matching Likes card before hover without relying on a fixed hook index', () => {
		const card = document.createElement('div');
		const slice = { id, author: 'creator', desc: 'Full caption', video: { id, playAddr: signed } };
		attach(card, { memoizedProps: { id }, memoizedState: { next: { memoizedState: { current: { slice } } } } });
		expect(getFirefoxPost(card, id)).toEqual({ url: signed, user: 'creator', description: 'Full caption' });
		slice.video.id = '111';
		expect(getFirefoxPost(card, id)).toEqual({ url: null });
	});

	it('prefers the matching player over an unlabelled preload', () => {
		const card = document.createElement('article');
		card.innerHTML = `<video src="https://example.com/preload.mp4"></video>
			<div id="xgwrapper-1-${id}"><video src="https://example.com/selected.mp4"></video></div>`;
		const button = document.createElement('a');
		button.ttdbItem = card;
		button.setAttribute('video-id', id);
		expect(getButtonMedia(button).url).toBe('https://example.com/selected.mp4');
	});

	it.each([
		`${signed}&item_id=222`, `${signed}&itemId=${id}&aweme_id=222`,
		`${signed}&expire=100`, 'https://v.tiktokv.com/movie.mp4?expire=Infinity',
		'https://fake-tiktok.com/sample.mp4', 'https://tiktok.com.example.com/movie.mp4',
		'https://user@tiktok.com/video.mp4', 'http://v.tiktokcdn.com/video.mp4',
		'https://www.tiktok.com/login', 'https://v.tiktokv.com/movie.mp4?expire=1234',
		'https://v.tiktokv.com/movie.mp4?expire=invalid', 'blob:stream'
	])('rejects %s', (playAddr) => {
		const card = document.createElement('div');
		attach(card, { memoizedProps: { item: { id, video: { playAddr } } } });
		expect(getFirefoxPost(card, id).url).toBeNull();
	});

	it('ignores getters, unrelated posts, cycles and missing Firefox wrappers', () => {
		const card = document.createElement('div');
		expect(getFirefoxPost(card, id).url).toBeNull();
		const getter = vi.fn(() => signed);
		const video = Object.defineProperty({}, 'playAddr', { get: getter });
		const fiber = { memoizedProps: { item: { id, video }, videoSource: { id: '111', playAddr: signed } } };
		Object.assign(fiber, { return: fiber });
		attach(card, fiber);
		expect(getFirefoxPost(card, id).url).toBeNull();
		expect(getter).not.toHaveBeenCalled();
	});
});
