// Observes the TikTok app DOM and queues new video items for processing.
import { TTDB } from '@/content/core/state';
import { DOM } from '@/content/core/dom';
import { pipe } from '@/content/core/logging';
import { EXPLORE_HERO, EXPLORE_ITEM } from '@/content/item-data/explore';
import { itemSetup } from '@/content/items/setup-registry';
import { isElement, isParentNode } from '@/content/utils';
import { invalidateStaleCard } from '@/content/modes/shared/card-binding';
import { createAnchoredFeedController } from '@/content/modes/anchored-feed';

const APP_BROWSER_CONTROL_SELECTOR = '[data-e2e="browse-close"], [data-e2e="browse-sound"], [data-e2e="arrow-left"], [data-e2e="arrow-right"], [data-e2e="browse-ellipsis"]';

const GRID_CARD = 'div[id^="grid-item-container-"]';
const FEED_CARD = 'article[data-e2e="recommend-list-item-container"], article[id^="one-column-item-"]';
const CARD = [
	FEED_CARD, GRID_CARD, EXPLORE_HERO, EXPLORE_ITEM, 'main > div#column-list-container > article',
	'div[class*="-DivItemContainer"]:not([class*="-kdocy-"])',
	'div.video-feed div.video-feed-item', 'div.video-feed-container div.feed-item-content'
].join(', ');

const VIDEO_ITEM_SELECTORS = DOM.multiSelector({
	appCard: CARD,
	appBrowserMode: 'div[class*="-DivBrowserModeContainer"]:not([is-downloadable])',
	appBrowserControls: APP_BROWSER_CONTROL_SELECTOR,
	appBasicPlayer: 'div[class*="-DivLeftContainer "] div[class*="-DivVideoContainer "] div[class*="-DivContainer "]:not([is-downloadable])',
	__nextBrowser: 'div.tt-feed div.video-card-big.browse-mode:not([is-downloadable])'
});

const pendingRoots = new Set<ParentNode>();
let flushScheduled = false;

let anchoredFeed: ReturnType<typeof createAnchoredFeedController> | null = null;
const MAX_ROOTS_PER_FLUSH = 8;
const APP_BROWSER_ROOT_SELECTOR = [
	'div[class*="-DivBrowserModeContainer"]',
	'div[class*="-DivVideoContainer"]',
	'div.video-card-big.browse-mode',
	'div.feed-item-content'
].join(', ');

const queueRoot = (node: Node | null) => {
	if (!node || !isParentNode(node)) return;

	if (pendingRoots.has(node)) return;

	if (node instanceof Document) {
		pendingRoots.clear();
		pendingRoots.add(node);
		return;
	}

	if (isElement(node)) {
		for (const existing of pendingRoots) {
			if (existing === node) return;

			if (existing instanceof Document) {
				return;
			}

			if (isElement(existing)) {
				if (existing.contains(node)) {
					return;
				}

				if (node.contains(existing)) {
					pendingRoots.delete(existing);
				}
			}
		}
	}

	pendingRoots.add(node);
};

const shouldQueueNode = (node: Node | null) => {
	if (!isElement(node)) return false;

	if (node.matches(VIDEO_ITEM_SELECTORS)) {
		return true;
	}

	return !!node.querySelector(VIDEO_ITEM_SELECTORS);
};

const queueInitialScan = (root: ParentNode) => {
	pendingRoots.clear();
	queueRoot(root);
	scheduleFlush();
};

export const getAppContainer = () => {
	return document.querySelector(DOM.multiSelector({
		APP: 'div#app',
		__NEXT: 'div#main'
	}));
};

const collectVideoItems = (root: ParentNode) => {
	const items = new Set<Element>();

	if (root instanceof Element && root.matches(VIDEO_ITEM_SELECTORS)) {
		items.add(root);
	}

	root.querySelectorAll(VIDEO_ITEM_SELECTORS).forEach((item) => {
		items.add(item);
	});

	return items;
};

// Some "grid-like" TikTok UI panels (for example the "You may like" list under a video page)
// use `DivItemContainer` cards without the usual inner `div[mode]` marker.
//
// When that happens, our mode detection must not assume "no `mode` attribute" means "__NEXT".
// Instead we treat these as GRID cards when they contain a canonical video link.
const hasGridVideoLink = (item: Element) => {
	// Accept both absolute and relative URLs:
	// - https://www.tiktok.com/@user/video/<id>
	// - /@user/video/<id>
	return !!item.querySelector(
		'a[href*="/@"][href*="/video/"], a[href*="tiktok.com/@"][href*="/video/"]'
	);
};

// Browser overlay cards expose dedicated controls (`browse-close`, arrows, sound).
// Use these markers so photo-mode browser cards route to BROWSER mode consistently.
const isAppBrowserOverlayCard = (item: Element) => {
	return !!item.querySelector(APP_BROWSER_CONTROL_SELECTOR);
};

const detectItemMode = (item: Element) => {
	let currentMode = null;
	let currentEnvironment = null;

	const modeElement = item.querySelector('div[mode]');

	if (item.matches(GRID_CARD) || item.matches(EXPLORE_HERO) || item.matches(EXPLORE_ITEM)) {
		return { mode: TTDB.MODE.GRID, env: TTDB.ENV.APP };
	}
	if (!modeElement && item.matches(FEED_CARD) && item.querySelector('[data-e2e="feed-video"]')) {
		return { mode: TTDB.MODE.FEED, env: TTDB.ENV.APP };
	}
	if (modeElement) {
		currentMode = modeElement.getAttribute('mode');
		currentEnvironment = TTDB.ENV.APP;
	} else {
		// App cards without `div[mode]` (example: "You may like").
		if (hasGridVideoLink(item)) {
			currentMode = TTDB.MODE.GRID;
			currentEnvironment = TTDB.ENV.APP;
		}
		else if (isAppBrowserOverlayCard(item)) {
			currentMode = TTDB.MODE.BROWSER;
			currentEnvironment = TTDB.ENV.APP;
		}

		const classList = item.classList;

		if (classList.contains('video-feed-item') || classList.contains('three-column-item')) {
			currentMode = TTDB.MODE.GRID;
		} else if (classList.contains('feed-item-content')) {
			currentMode = TTDB.MODE.FEED;
		} else if (classList.contains('browse-mode') || classList.contains('video-card-big')) {
			currentMode = TTDB.MODE.BROWSER;
		} else if (item.querySelector('div.tiktok-web-player > video')) {
			currentMode = TTDB.MODE.BASIC_PLAYER;
		}

		if (currentMode !== null && currentEnvironment === null) {
			currentEnvironment = TTDB.ENV.__NEXT;
		}
	}

	if (!currentMode) return null;

	return {
		mode: currentMode,
		env: currentEnvironment ?? TTDB.DEFAULT_ENV
	};
};

const findBrowserOverlayRoot = (origin: Element) => {
	const rootFromSelector = origin.closest(APP_BROWSER_ROOT_SELECTOR);
	if (rootFromSelector) return rootFromSelector;

	let current: Element | null = origin.parentElement;
	while (current) {
		const hasBrowserControls = !!current.querySelector(APP_BROWSER_CONTROL_SELECTOR);
		const hasMedia = !!current.querySelector(
			'div.swiper-wrapper, div.tiktok-web-player > video, video[data-version], video[src]'
		);

		if (hasBrowserControls && hasMedia) {
			return current;
		}

		current = current.parentElement;
	}

	return null;
};

const normalizeObservedItem = (item: Element) => {
	// Reattached virtual cards may have changed identity off-tree.
	if (item.hasAttribute('is-downloadable') && !invalidateStaleCard(item)) return null;

	const hero = item.closest(EXPLORE_HERO);
	if (hero) return hero.hasAttribute('is-downloadable') ? null : hero;
	// A wrapped Explore item and its grid cell share a single button.
	const gridCard = item.closest(GRID_CARD) || item.closest(EXPLORE_ITEM);
	if (gridCard) {
		if (gridCard.hasAttribute('is-downloadable') || !hasGridVideoLink(gridCard)) return null;
		return gridCard;
	}

	if (item.matches(APP_BROWSER_CONTROL_SELECTOR)) {
		const browserRoot = findBrowserOverlayRoot(item);
		if (!browserRoot || browserRoot.hasAttribute('is-downloadable')) {
			return null;
		}

		return browserRoot;
	}

	const control = item.querySelector(APP_BROWSER_CONTROL_SELECTOR);
	if (control) {
		const browserRoot = findBrowserOverlayRoot(control);
		if (browserRoot && !browserRoot.hasAttribute('is-downloadable')) {
			return browserRoot;
		}
	}

	return item;
};

const processVideoItems = (items: Iterable<Element>) => {
	const normalizedItems = new Set<Element>();
	let processed = 0;

	for (const item of items) {
		const normalized = normalizeObservedItem(item);
		if (normalized) {
			normalizedItems.add(normalized);
		}
	}

	for (const item of normalizedItems) {
		const detected = detectItemMode(item);

		if (!detected) continue;

		if (itemSetup.set(detected.mode, item, {
			mode: detected.mode,
			env: detected.env,
			container: item
		})) {
			processed++;
		}
	}

	return processed;
};

const flushPendingRoots = (deadline?: { timeRemaining: () => number }) => {
	let processed = 0;
	let handledRoots = 0;

	while (pendingRoots.size > 0) {
		const root = pendingRoots.values().next().value as ParentNode;
		pendingRoots.delete(root);

		handledRoots++;
		if (root instanceof Element && !root.isConnected) {
			continue;
		}

		processed += processVideoItems(collectVideoItems(root));

		if (deadline && deadline.timeRemaining() < 5) {
			break;
		}

		if (!deadline && handledRoots >= MAX_ROOTS_PER_FLUSH) {
			break;
		}
	}

	if (pendingRoots.size > 0) {
		scheduleFlush();
	}

	if (processed > 0) {
		pipe(`Processed ${processed} item${processed !== 1 ? 's' : ''}!`);
	}
};

const scheduleFlush = () => {
	if (flushScheduled) return;
	flushScheduled = true;

	const runFlush = (deadline?: { timeRemaining: () => number }) => {
		flushScheduled = false;
		flushPendingRoots(deadline);
	};

	const idleCallback = window.requestIdleCallback;

	if (typeof idleCallback === 'function') {
		idleCallback.call(window, runFlush, { timeout: 1000 });
		return;
	}

	setTimeout(() => runFlush(), 250);
};

export const observeApp = (container) => {
	anchoredFeed?.disconnect();
	anchoredFeed = createAnchoredFeedController(container);

	if (TTDB.observers.main) {
		TTDB.observers.main.disconnect();
	}

	TTDB.observers.main = new MutationObserver((mutationsList) => {
		anchoredFeed?.handleMutations(mutationsList);
		let hasWork = false;
		const changedCards = new Set<Element>();

		for (const mutation of mutationsList) {
			// An article or virtual grid cell can arrive empty. Retry just its
			// owning card as TikTok adds the player, controls or permalink.
			if (mutation.attributeName !== 'class' && isElement(mutation.target)) {
				const card = mutation.target.closest('[is-downloadable]') || mutation.target.closest(CARD);
				if (card) changedCards.add(card);
			}

			if (mutation.type === 'childList') {
				mutation.addedNodes.forEach((node) => {
					if (shouldQueueNode(node)) {
						queueRoot(node);
						hasWork = true;
					}
				});
			}

			if (mutation.type === 'attributes') {
				if (mutation.target instanceof Element && !mutation.target.hasAttribute('is-downloadable') && mutation.target.matches(VIDEO_ITEM_SELECTORS)) {
					queueRoot(mutation.target);
					hasWork = true;
				}
			}
		}

		for (const card of changedCards) {
			if (!card.hasAttribute('is-downloadable') || invalidateStaleCard(card)) {
				queueRoot(card);
				hasWork = true;
			}
		}

		if (hasWork) {
			scheduleFlush();
		}
	});

	TTDB.observers.main.observe(container, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ['class', 'mode', 'data-e2e', 'data-hero-cover', 'id', 'href']
	});

	queueInitialScan(container);
	pipe('Watching for DOM changes ...');
};

// While waiting for TikTok to mount, watch for inserted roots. Once mounted,
// only observe direct changes along its ancestor chain for root replacement.
// Card updates are queued by the app observer and need no polling.
export const watchApp = () => {
	let app: Element | null = null;
	const sync = () => {
		if (app?.isConnected) return;
		const next = getAppContainer();
		if (app) {
			TTDB.observers.main?.disconnect();
			anchoredFeed?.disconnect();
			anchoredFeed = null;
			pendingRoots.clear();
		}
		app = next;
		if (!app) {
			watcher.observe(document, { childList: true, subtree: true });
			return;
		}
		watcher.disconnect();
		for (let node = app.parentNode; node; node = node.parentNode) {
			watcher.observe(node, { childList: true });
		}
		observeApp(app);
	};
	const watcher = new MutationObserver(sync);
	sync();
	return () => {
		watcher.disconnect();
		TTDB.observers.main?.disconnect();
		anchoredFeed?.disconnect();
		anchoredFeed = null;
		pendingRoots.clear();
	};
};
