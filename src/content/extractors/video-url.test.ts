// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { getButtonMedia, getVideoUrlFromElement } from './video-url';

it('skips stale current sources and uses a matching source on the same player', () => {
	const card = document.createElement('article');
	card.innerHTML = `<video src="https://cdn.example.com/old.mp4?item_id=456" data-src="https://cdn.example.com/expired.mp4?expire=1">
		<source src="https://cdn.example.com/current.mp4?item_id=123">
	</video>`;
	const button = document.createElement('a');
	button.ttdbItem = card;
	button.setAttribute('video-id', '123');
	expect(getButtonMedia(button).url).toBe('https://cdn.example.com/current.mp4?item_id=123');
});

it('prefers a usable alternate over a blob and keeps the blob when every alternate expires', () => {
	const video = document.createElement('video');
	video.src = 'blob:playback';
	video.setAttribute('data-src', '//cdn.example.com/current.mp4');
	expect(getVideoUrlFromElement(video, '123')).toBe('https://cdn.example.com/current.mp4');
	video.setAttribute('data-src', '//cdn.example.com/current.mp4?expire=1');
	expect(getVideoUrlFromElement(video, '123')).toBe('blob:playback');
});
