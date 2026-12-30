import { TTDB } from '@/content/core/state';
import { createButton, setDownloadButtonIconVariant } from '@/content/ui/buttons';
import { itemData } from '@/content/items/data-registry';
import { detachPreviewCapture } from '@/content/download/flow/preview-button-interactivity';
import { downloadHook } from '@/content/download/flow/download-hook';
import { collectSlideshowImageUrls } from '@/content/slideshow/collect-image-urls';
import { injectActionButton } from '@/content/modes/shared/action-button';
import { attachSlideshowLauncher } from '@/content/modes/shared/slideshow-launcher';

const BROWSER_ACTION_CONTAINER_SELECTORS = {
	appCopy: '[data-e2e="browse-video-link"], [data-e2e="browse-copy"]',
	appPrimary: 'div[class*="-DivCopyLinkContainer"], div[class*="-DivTabMenuContainer"]',
	appFallback: 'div[class*="-FooterBtnWrapper"], section[class*="-SectionActionBarContainer"]',
	__nextPrimary: 'div.video-infos-container > div.action-container',
	__nextFallback: 'section[class*="-SectionActionBarContainer"], div[class*="-action-bar"].vertical'
};

const setBrowserButtonInteractive = (button) => {
	button.style.cursor = 'pointer';
	button.style.pointerEvents = 'auto';
};

const hasBrowserVideoElement = (item) => {
	return !!item.querySelector(
		'div.tiktok-web-player > video, div[id^="xgwrapper-"] video, video[data-version], video[src]'
	);
};

const resolveBrowserContentKind = (item) => {
	if (hasBrowserVideoElement(item)) return 'video';
	return collectSlideshowImageUrls(item).length ? 'slideshow' : 'none';
};

const querySlotContainer = (item, selector) => {
	const local = item.querySelector(selector);
	if (local) return local;
	// Keep sibling controls in the same viewer. An underlying feed often
	// still has its own action rail while the dialog is open.
	const dialog = item.closest('[role="dialog"]');
	const overlay = item.closest('div[class*="-DivBrowserModeContainer"]');
	const panel = dialog || overlay?.parentElement || item.parentElement;
	return panel?.querySelector(selector) || null;
};

const resolveBrowserActionSlot = (item, data) => {
	if (data.env === TTDB.ENV.APP) {
		// Current viewers mark the URL and Copy link separately. Insert before
		// their shared row so the download control never splits the two.
		const copy = querySlotContainer(item, BROWSER_ACTION_CONTAINER_SELECTORS.appCopy);
		if (copy) {
			const row = copy.matches('[data-e2e="browse-video-link"], button, [role="button"]')
				|| copy.parentElement?.querySelector(':scope > [data-e2e="browse-video-link"]');
			if (row && copy.parentElement) {
				return { container: copy.parentElement, insert: 'before', fullWidth: true };
			}
			return { container: copy, insert: 'before' };
		}

		// Prefer the current item subtree to avoid grabbing controls from a stale/adjacent card.
		// Keep document fallback for layouts where controls are rendered outside the item root.
		const primary = querySlotContainer(item, BROWSER_ACTION_CONTAINER_SELECTORS.appPrimary);
		if (primary) {
			return { container: primary, insert: 'before' };
		}

		const fallback = querySlotContainer(item, BROWSER_ACTION_CONTAINER_SELECTORS.appFallback);
		if (fallback) {
			const insert = fallback.matches('section[class*="-SectionActionBarContainer"]') ? 'prepend' : 'append';
			return { container: fallback, insert };
		}

		return null;
	}

	if (data.env === TTDB.ENV.__NEXT) {
		const primary = querySlotContainer(item, BROWSER_ACTION_CONTAINER_SELECTORS.__nextPrimary);
		if (primary) {
			return { container: primary, insert: 'after' };
		}

		const fallback = querySlotContainer(item, BROWSER_ACTION_CONTAINER_SELECTORS.__nextFallback);
		if (fallback) {
			const insert = fallback.matches('section[class*="-SectionActionBarContainer"]') ? 'prepend' : 'append';
			return { container: fallback, insert };
		}
	}

	return null;
};

const placeBrowserButton = (slot, button) => {
	if (!slot?.container) return;
	button.classList.toggle('ttdb__button_browser--copy-row', !!slot.fullWidth);

	if (slot.insert === 'before') {
		slot.container.before(button);
		return;
	}

	if (slot.insert === 'after') {
		slot.container.after(button);
		return;
	}

	if (slot.insert === 'prepend') {
		slot.container.prepend(button);
		return;
	}

	slot.container.appendChild(button);
};

const injectBrowserActionButton = (data) => {
	const { resolveActionSlot, button, initializeButton, observeRoot } = data;
	injectActionButton<any>({
		owner: observeRoot,
		resolveSlot: resolveActionSlot,
		button,
		init: initializeButton,
		place: placeBrowserButton,
		resolveObserveTarget: (slot) => {
			// The information panel can be replaced when navigating between posts
			// (for example when comments are disabled). Watching the old slot's
			// parent would leave the observer attached to the discarded subtree.
			const dialog = observeRoot?.closest?.('[role="dialog"]');
			if (dialog && (!slot?.container || dialog.contains(slot.container))) return dialog;
			const overlay = observeRoot?.closest?.('div[class*="-DivBrowserModeContainer"]');
			if (overlay && slot?.container && overlay.contains(slot.container)) return overlay;
			// Without a slot yet, TikTok may render the controls in a sibling of
			// the video container. Watch their shared parent for that first insert.
			if (overlay && !slot?.container) return overlay.parentNode || overlay;

			if (slot?.container && observeRoot) {
				let sharedRoot: Node | null = observeRoot;
				while (sharedRoot && !sharedRoot.contains(slot.container)) sharedRoot = sharedRoot.parentNode;
				if (sharedRoot) return sharedRoot;
			}

			return slot?.container?.parentNode || observeRoot?.parentNode || observeRoot || null;
		},
		isButtonAlreadyPresent: (slot, nextButton) => {
			if (nextButton.classList.contains('ttdb__button_browser--copy-row') !== !!slot.fullWidth) return false;
			if (slot.insert === 'before') return nextButton.nextElementSibling === slot.container;
			if (slot.insert === 'after') return nextButton.previousElementSibling === slot.container;
			return nextButton.parentElement === slot.container;
		}
	});
};

const attachBrowserSlideshowPickerLauncher = (button, item) => {
	attachSlideshowLauncher({
		button,
		root: item,
		collectUrls: collectSlideshowImageUrls,
		pickerPrefix: 'browser-image',
		logNs: 'BROWSER'
	});
};

const syncBrowserButtonBehavior = (button, item, data) => {
	const kind = resolveBrowserContentKind(item);
	const changed = button.getAttribute('data-ttdb-content-type') !== kind;
	button.hidden = kind === 'none';
	if (kind !== 'video') {
		// The same viewer and control can survive video → photo → video.
		detachPreviewCapture(item);
		button.removeAttribute('video-id');
		button.removeAttribute('data-video-page-url');
		button.removeAttribute('filename');
		button.ttdbVideoData = undefined;
	}
	button.setAttribute('data-ttdb-content-type', kind);
	if (kind === 'none') return false;

	if (kind === 'video') {
		if (changed) setDownloadButtonIconVariant(button, 'regular');
		void downloadHook(button, itemData.get(item, data));
	} else {
		if (changed) setDownloadButtonIconVariant(button, 'list');
		attachBrowserSlideshowPickerLauncher(button, item);
	}
	setBrowserButtonInteractive(button);
	return true;
};

const setupBrowserContentObserver = (button, item, data) => {
	if (TTDB.observers.browserObserver) {
		TTDB.observers.browserObserver.disconnect();
	}

	clearTimeout(TTDB.timers.browserObserver);
	const observer = new MutationObserver((records) => {
		if (records.every(record => button.contains(record.target))) return;
		clearTimeout(TTDB.timers.browserObserver);
		TTDB.timers.browserObserver = setTimeout(() => {
			if (item.isConnected) syncBrowserButtonBehavior(button, item, data);
		}, 100);
	});
	TTDB.observers.browserObserver = observer;
	observer.observe(item, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ['id', 'src']
	});
};

export const createBrowserMode = () => (item, data) => {
	if (resolveBrowserContentKind(item) === 'none') {
		return false;
	}

	const button = createButton.BROWSER();
	button.ttdbItem = item;
	// Reserve the slot even while TikTok is rendering the controls.
	item.setAttribute('is-downloadable', 'true');
	// TikTok can switch the viewer's post before the debounced content observer
	// updates this reused button. Refuse a stale click instead of downloading a
	// different post. Preserve legacy layouts where no post ID is available.
	button.addEventListener('click', (event) => {
		if (!item.isConnected || button.hidden || button.getAttribute('data-ttdb-content-type') !== resolveBrowserContentKind(item)) {
			event.preventDefault();
			event.stopImmediatePropagation();
			return;
		}
		if (button.getAttribute('data-ttdb-content-type') !== 'video') return;
		const buttonId = button.getAttribute('video-id');
		const pageId = /^\/@[^/]+\/video\/(\d+)(?:\/|$)/.exec(window.location.pathname)?.[1];
		const wrapperId = /(?:^|-)xgwrapper-\d+-(\d+)$/.exec(item.querySelector('[id^="xgwrapper-"]')?.id || '')?.[1];
		if ((pageId && pageId !== buttonId) || (wrapperId && wrapperId !== buttonId)) {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	}, true);
	button.setAttribute('ttdb_mode', data.env === TTDB.ENV.__NEXT ? '__NEXT' : 'APP');
	injectBrowserActionButton({
		resolveActionSlot: () => resolveBrowserActionSlot(item, data),
		button,
		observeRoot: item,
		initializeButton: (browserButton) => {
			syncBrowserButtonBehavior(browserButton, item, data);
			setupBrowserContentObserver(browserButton, item, data);
		}
	});

	return true;
};

