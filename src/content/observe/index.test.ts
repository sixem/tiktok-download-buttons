// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { TTDB } from '@/content/core/state';
import { setupExpressions } from '@/content/extractors/expressions';
import { observeApp, watchApp } from '@/content/observe';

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
	vi.restoreAllMocks();
});

const controls = '<section class="css-hash"><div><div data-e2e="like-icon"></div></div><div data-e2e="share-icon"></div></section>';

it('attaches one arrow per feed video and grid card even when controls arrive later', async () => {
	vi.spyOn(console, 'info').mockImplementation(() => {});
	setupExpressions();
	document.body.innerHTML = `
		<div id="app">
			<article data-e2e="recommend-list-item-container">
				<div><section data-e2e="feed-video"><div mode="0" id="xgwrapper-0-111"></div></section>${controls}</div>
			</article>
			<article id="one-column-item-1">
				<div><section data-e2e="feed-video"><div mode="0" id="xgwrapper-0-222"></div></section></div>
			</article>
			<div id="user-liked-item-list" mode="compact">
				<div id="grid-item-container-0"><div data-e2e="user-liked-item">
					<a href="https://www.tiktok.com/@creator/video/333"><div mode="1"></div></a>
				</div></div>
				<div id="grid-item-container-1"></div>
			</div>
			<section id="unrelated"><div data-e2e="like-icon"></div><div data-e2e="share-icon"></div></section>
		</div>`;
	observeApp(document.querySelector('#app'));
	const ids = (selector: string) => Array.from(document.querySelectorAll(selector), button => button.getAttribute('video-id'));
	await vi.waitFor(() => {
		expect(ids('.ttdb__button_feed')).toEqual(['111']);
		expect(ids('.ttdb__button_grid')).toEqual(['333']);
	});

	document.querySelector('#one-column-item-1 > div')?.insertAdjacentHTML('beforeend', controls);
	document.querySelector('#grid-item-container-1')?.insertAdjacentHTML('beforeend',
		'<div data-e2e="user-post-item"><a href="https://www.tiktok.com/@creator/video/444"><div mode="1"></div></a></div>');
	await vi.waitFor(() => {
		expect(ids('.ttdb__button_feed')).toEqual(['111', '222']);
		expect(ids('.ttdb__button_grid')).toEqual(['333', '444']);
	});
	expect(document.querySelector('#unrelated a, [data-e2e="feed-video"] a, a a.ttdb__button_grid')).toBeNull();
});

it('rejects same-turn stale clicks and repairs reused cells and replaced rails', async () => {
	vi.spyOn(console, 'info').mockImplementation(() => {});
	setupExpressions();
	document.body.innerHTML = `<div id="app">
		<article id="one-column-item-0"><div><section data-e2e="feed-video"><div mode="0" id="xgwrapper-0-111"></div></section>${controls}</div></article>
		<div id="grid-item-container-1"><a href="/@user/video/222"><div mode="1"></div></a></div>
	</div>`;
	const app = document.querySelector('#app');
	if (!app) throw Error('Missing app');
	const grid = app.querySelector('#grid-item-container-1');
	const feed = app.querySelector('article');
	const content = feed?.querySelector('div');
	if (!feed || !content || !grid) throw Error('Missing cards');
	observeApp(app);
	const ids = () => Array.from(app.querySelectorAll('[video-id]'), el => el.getAttribute('video-id'));
	await vi.waitFor(() => expect(ids()).toEqual(['111', '222']));
	const oldButtons = app.querySelectorAll<HTMLElement>('[video-id]');
	grid.querySelector('a[href]')?.setAttribute('href', '/@other/video/333');
	feed.querySelector('[mode]')?.setAttribute('id', 'xgwrapper-1-444');
	for (const button of oldButtons) button.click();
	expect(download).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(ids()).toEqual(['444', '333']));
	content.innerHTML = `<section data-e2e="feed-video"><div id="xgwrapper-2-555"></div></section>${controls}`;
	grid.querySelector('[video-id]')?.remove();
	await vi.waitFor(() => expect(ids()).toEqual(['555', '333']));
	expect(grid.querySelector('svg.ttdb__button_grid-icon')).toBeTruthy();
	grid.querySelector<HTMLElement>('[video-id]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
	expect(download).toHaveBeenCalledExactlyOnceWith('333');
	grid.insertAdjacentHTML('beforeend', '<a href="/@user/video/777"></a>');
	feed.querySelector('[id^="xgwrapper"]')?.setAttribute('id', 'xgwrapper-invalid');
	await vi.waitFor(() => expect(ids()).toEqual([]));
	grid.querySelector('a[href]')?.remove();
	await vi.waitFor(() => expect(ids()).toEqual(['777']));
	grid.remove();
	await new Promise(resolve => setTimeout(resolve, 10));
	grid.querySelector('a[href]')?.setAttribute('href', '/@user/video/888');
	app.appendChild(grid);
	await vi.waitFor(() => expect(ids()).toEqual(['888']));
});

it('handles a delayed app mount and a full root replacement without polling', async () => {
	vi.spyOn(console, 'info').mockImplementation(() => {});
	const interval = vi.spyOn(window, 'setInterval');
	setupExpressions();
	const stop = watchApp();
	const markup = (id: string) => `<div id="app"><div id="grid-item-container-0"><a href="/@creator/video/${id}"></a></div></div>`;
	try {
		document.body.innerHTML = markup('111');
		await vi.waitFor(() => expect(document.querySelector('[video-id="111"]')).toBeTruthy());
		const previous = document.querySelector('#app');
		document.body.innerHTML = markup('222');
		await vi.waitFor(() => expect(document.querySelector('[video-id="222"]')).toBeTruthy());
		expect(previous?.isConnected).toBe(false);
		expect(interval).not.toHaveBeenCalled();
	} finally {
		stop();
	}
});

it('wires standalone player controls even when the video source arrives late', async () => {
	download.mockClear();
	setupExpressions();
	window.history.replaceState({}, '', '/@creator/video/123');
	try {
		document.body.innerHTML = `<div id="app"><div class="css-DivLeftContainer host">
			<div class="css-DivVideoContainer player"><div class="css-DivContainer media">
				<div class="tiktok-web-player"></div>
			</div></div>
		</div></div>`;
		observeApp(document.querySelector('#app'));
		const button = () => document.querySelector<HTMLElement>('.ttdb__button_basic-player');
		await new Promise(resolve => setTimeout(resolve, 300));
		expect(button()).toBeNull();
		document.querySelector('.tiktok-web-player')?.append(document.createElement('video'));
		await vi.waitFor(() => expect(button()?.getAttribute('video-id')).toBe('123'));
		document.querySelector('video')?.setAttribute('src', 'blob:late');
		button()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(download).toHaveBeenCalledExactlyOnceWith('123');
	} finally {
		window.history.replaceState({}, '', '/');
	}
});
