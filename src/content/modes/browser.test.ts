// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ click: vi.fn() }));
vi.mock('@/content/download/flow/download-hook', () => ({
	downloadHook: (button: HTMLElement, data: { videoApiId: string }) => {
		button.setAttribute('video-id', data.videoApiId);
		if (!button.hasListener) {
			button.addEventListener('click', mocks.click);
			button.hasListener = true;
		}
	}
}));
vi.mock('@/content/items/data-registry', () => ({
	itemData: { get: (item: Element) => ({ id: '123', user: null, url: null, videoApiId: item.querySelector('[id^="xgwrapper-"]')?.id.split('-').pop() || '123' }) }
}));

import { TTDB } from '@/content/core/state';
import { createBrowserMode } from '@/content/modes/browser';

afterEach(() => {
	TTDB.observers.browserObserver?.disconnect();
	clearTimeout(TTDB.timers.browserObserver);
	window.history.replaceState({}, '', '/');
	mocks.click.mockReset();
	document.body.replaceChildren();
});

describe('video viewer action button', () => {
	it('injects when a delayed controls panel appears beside the viewer', async () => {
		document.body.innerHTML = `
			<div id="viewer">
				<div class="css-DivBrowserModeContainer"><div id="player"><video src="blob:video"></video></div></div>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		const viewer = document.querySelector('#viewer') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		expect(document.querySelector('.ttdb__button_browser')).toBeNull();

		viewer.insertAdjacentHTML('beforeend', '<aside><div data-e2e="browse-copy"></div></aside>');
		await vi.waitFor(() => {
			const slot = viewer.querySelector('[data-e2e="browse-copy"]');
			expect(slot?.previousElementSibling?.classList.contains('ttdb__button_browser')).toBe(true);
		});
		expect(document.querySelectorAll('.ttdb__button_browser')).toHaveLength(1);
	});

	it('keeps Download on its own row above the URL and Copy link across replacements', async () => {
		const row = '<div class="copy-row"><p data-e2e="browse-video-link">URL</p><button data-e2e="browse-copy">Copy link</button></div>';
		document.body.innerHTML = `
			<div role="dialog">
				<div id="player"><video src="blob:video"></video></div>
				<aside><section></section>${row}</aside>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		const button = document.querySelector('.ttdb__button_browser');
		const verify = () => {
			const copyRow = document.querySelector('.copy-row');
			expect(button?.classList.contains('ttdb__button_browser--copy-row')).toBe(true);
			expect(copyRow?.previousElementSibling).toBe(button);
			expect(copyRow?.children).toHaveLength(2);
			expect(document.querySelectorAll('.ttdb__button_browser')).toHaveLength(1);
		};
		verify();
		const old = document.querySelector('.copy-row') as HTMLElement;
		old.outerHTML = `<section></section>${row}`;
		await vi.waitFor(verify);
	});

	it('restores the download button when the information panel is replaced', async () => {
		document.body.innerHTML = `
			<div role="dialog">
				<div id="player"><video src="blob:video"></video></div>
				<aside id="panel"><div class="css-DivCopyLinkContainer"></div></aside>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		const panel = document.querySelector('#panel') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		const button = document.querySelector('.ttdb__button_browser');
		expect(button?.nextElementSibling?.className).toBe('css-DivCopyLinkContainer');

		// Navigating to a post with different comment controls can replace the
		// entire panel rather than just the current copy-link element.
		panel.outerHTML = '<aside id="new-panel"><div data-e2e="browse-copy"></div></aside>';
		await vi.waitFor(() => {
			const replacement = document.querySelector('#new-panel [data-e2e="browse-copy"]');
			expect(replacement?.previousElementSibling).toBe(button);
		});
	});

	it('moves a still-connected button to a replacement slot', async () => {
		document.body.innerHTML = `
			<div role="dialog">
				<div id="player"><video src="blob:video"></video></div>
				<aside><div class="css-DivCopyLinkContainer"></div></aside>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		const button = document.querySelector('.ttdb__button_browser') as HTMLElement;
		const oldSlot = document.querySelector('.css-DivCopyLinkContainer') as HTMLElement;
		oldSlot.className = 'old-slot';
		oldSlot.insertAdjacentHTML('afterend', '<div data-e2e="browse-copy"></div>');

		await vi.waitFor(() => {
			const replacement = document.querySelector('[data-e2e="browse-copy"]');
			expect(replacement?.previousElementSibling).toBe(button);
		});
		expect(document.querySelectorAll('.ttdb__button_browser')).toHaveLength(1);
	});

	it('blocks stale clicks while the viewer changes videos', async () => {
		window.history.replaceState({}, '', '/@creator/video/111');
		document.body.innerHTML = `
			<div role="dialog">
				<div id="player"><div id="xgwrapper-0-111"><video src="blob:first"></video></div></div>
				<aside><div data-e2e="browse-copy"></div></aside>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		const button = document.querySelector('.ttdb__button_browser') as HTMLElement;
		expect(button.getAttribute('video-id')).toBe('111');

		window.history.replaceState({}, '', '/@creator/video/222');
		player.innerHTML = '<div id="xgwrapper-0-222"><video src="blob:second"></video></div>';
		button.click();
		expect(mocks.click).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(button.getAttribute('video-id')).toBe('222'));
		button.click();
		expect(mocks.click).toHaveBeenCalledOnce();
	});

	it('clears video state across empty and slideshow views and restores keyboard activation', async () => {
		document.body.innerHTML = `
			<div role="dialog">
				<div id="player"><div id="xgwrapper-0-111"><video src="blob:first"></video></div></div>
				<aside><div data-e2e="browse-copy"></div></aside>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		const button = document.querySelector('.ttdb__button_browser') as HTMLElement;
		button.setAttribute('filename', 'first.mp4');
		button.setAttribute('data-video-page-url', '/@user/video/111');
		button.ttdbVideoData = { id: '111', user: 'user', url: null };
		player.innerHTML = '<div class="swiper-wrapper"><div class="swiper-slide"><img src="https://example.com/1.jpg"></div></div>';
		button.click();
		expect(mocks.click).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(button.getAttribute('aria-label')).toBe('Choose images to download'));
		expect(button.ttdbVideoData).toBeUndefined();
		for (const attr of ['video-id', 'filename', 'data-video-page-url']) expect(button.hasAttribute(attr)).toBe(false);

		player.replaceChildren();
		await vi.waitFor(() => expect(button.hidden).toBe(true));
		player.innerHTML = '<div id="xgwrapper-0-222"><video src="blob:second"></video></div>';
		await vi.waitFor(() => expect(button.getAttribute('video-id')).toBe('222'));
		expect(button.hidden).toBe(false);
		expect(button.getAttribute('aria-label')).toBe('Download video');
		expect(button.tabIndex).toBe(0);
		const pageKey = vi.fn();
		button.parentElement?.addEventListener('keydown', pageKey);
		for (const repeat of [false, true]) {
			button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, repeat }));
		}
		expect(mocks.click).toHaveBeenCalledOnce();
		expect(pageKey).not.toHaveBeenCalled();
	});

	it('rebinds on an ID-only change and releases the old button when the player leaves', async () => {
		document.body.innerHTML = `
			<div role="dialog">
				<div id="player"><div id="xgwrapper-0-111"><video src="blob:first"></video></div></div>
				<aside><div data-e2e="browse-copy"></div></aside>
			</div>`;
		const player = document.querySelector('#player') as HTMLElement;
		createBrowserMode()(player, { env: TTDB.ENV.APP, mode: TTDB.MODE.BROWSER, container: player });
		const button = document.querySelector('.ttdb__button_browser') as HTMLElement;
		player.firstElementChild?.setAttribute('id', 'xgwrapper-0-222');
		button.click();
		expect(mocks.click).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(button.getAttribute('video-id')).toBe('222'));
		player.remove();
		await vi.waitFor(() => expect(button.isConnected).toBe(false));
		button.click();
		expect(mocks.click).not.toHaveBeenCalled();
	});
});
