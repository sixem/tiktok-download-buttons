// Captures and caches "real" video URLs (HTTP(S)) by observing ResourceTiming entries.
//
// Why this exists:
// - On Firefox, TikTok often serves challenge pages / empty API responses, so we can't reliably
//   resolve an MP4 URL via HTML parsing or the item-detail API.
// - The DOM <video> element frequently uses blob: URLs (MediaSource), which are not reliably
//   downloadable from a content script in Firefox.
//
// Instead, we observe the network URLs TikTok requests for previews (often on hover),
// then associate those URLs with a video-id during a short "capture window".

import { TTDB } from '@/content/core/state';
import { PREVIEW_CACHE } from '@/content/download/constants';

type CaptureReason = 'hover' | 'click' | 'autoplay';

type CaptureWindow = {
	videoId: string;
	reason: CaptureReason;
	armedAtPerfMs: number;
	expiresAtPerfMs: number;
};

type CachedPreviewUrl = {
	url: string;
	capturedAtMs: number;
	expiresAtMs: number;
	expireParamMs?: number;
	initiatorType?: string;
};

// Map preserves insertion order, which we use as our LRU ordering.
const previewUrlCache = new Map<string, CachedPreviewUrl>();
const captureWindows: CaptureWindow[] = [];
const pendingWaiters = new Map<string, Set<(url: string) => void>>();

let observerStarted = false;

const shouldDebug = () => {
	try {
		return !!(TTDB && (TTDB.debug?.previewCache || (globalThis as any).__TTDB_DEBUG_PREVIEW_CACHE));
	} catch (_) {
		return false;
	}
};

const logDebug = (...args: any[]) => {
	if (!shouldDebug()) return;
	try {
		TTDB?.LOG?.ns?.('preview-cache')?.debug?.(...args);
	} catch (_) {
		// Fallback: avoid throwing if LOG isn't ready.
		console.debug('[TTDB]', '[preview-cache]', ...args);
	}
};

const pruneCaptureWindows = (nowPerfMs: number) => {
	// Keep the window list small and remove expired entries.
	for (let i = captureWindows.length - 1; i >= 0; i -= 1) {
		if (captureWindows[i].expiresAtPerfMs <= nowPerfMs) {
			captureWindows.splice(i, 1);
		}
	}

	if (captureWindows.length > 12) {
		captureWindows.splice(0, captureWindows.length - 12);
	}
};

const pruneCache = (nowMs: number) => {
	for (const [videoId, entry] of previewUrlCache.entries()) {
		if (entry.expiresAtMs <= nowMs) {
			previewUrlCache.delete(videoId);
		}
	}
};

const parseExpireParamMs = (rawUrl: string) => {
	if (!rawUrl) return null;

	// TikTok signed CDN URLs frequently include `expire=<unix seconds>`.
	try {
		const url = new URL(rawUrl);
		const expire = url.searchParams.get('expire');
		if (!expire) return null;

		const seconds = Number(expire);
		if (!Number.isFinite(seconds) || seconds <= 0) return null;

		return seconds * 1000;
	} catch (_) {
		return null;
	}
};

// Some resources carry a post ID. For untagged requests we can only use a
// single unambiguous forward capture window, never an earlier post's preload.
const previewResource = (rawUrl: string) => {
	if (!rawUrl || !/video_mp4|mime_type=video|bytevc|hev1|hvc1|\.mp4/i.test(rawUrl)) return null;
	try {
		const url = new URL(rawUrl);
		if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
		if (!/(^|\.)(tiktok|tiktokcdn(?:-eu|-us)?|tiktokv|ibytedtos)\.(com|eu)$/i.test(url.hostname)) return null;
		if (/playback|\.m3u8/i.test(url.pathname)) return null;
		const ids = ['item_id', 'itemId', 'aweme_id'].flatMap(key => url.searchParams.getAll(key));
		if (ids.some(value => value !== ids[0])) return null;
		const expires = parseExpireParamMs(rawUrl);
		if (url.searchParams.has('expire') && (!expires || expires <= Date.now() + PREVIEW_CACHE.expirySafetyBufferMs)) return null;
		return { id: ids[0] || null };
	} catch {
		return null;
	}
};

const resolveWaiters = (videoId: string, url: string) => {
	const waiters = pendingWaiters.get(videoId);
	if (!waiters?.size) return;

	pendingWaiters.delete(videoId);
	for (const resolve of waiters) {
		try {
			resolve(url);
		} catch (_) {
			// Ignore waiter errors; they are consumer-side.
		}
	}
};

const touchLru = (videoId: string, entry: CachedPreviewUrl) => {
	// Refresh insertion order so the entry stays "hot" in our LRU.
	previewUrlCache.delete(String(videoId));
	previewUrlCache.set(String(videoId), entry);
};

const evictIfNeeded = () => {
	while (previewUrlCache.size > PREVIEW_CACHE.maxEntries) {
		const oldestKey = previewUrlCache.keys().next().value;
		if (!oldestKey) break;
		previewUrlCache.delete(oldestKey);
	}
};

const shouldReplaceEntry = (existing: CachedPreviewUrl | null, incomingExpireMs: number | null) => {
	if (!existing) return true;

	const nowMs = Date.now();
	if (existing.expiresAtMs <= nowMs) return true;

	// Prefer the URL that stays valid longer when we can measure it.
	if (incomingExpireMs && existing.expireParamMs) {
		return incomingExpireMs > existing.expireParamMs;
	}
	if (incomingExpireMs && !existing.expireParamMs) return true;

	// Otherwise, keep the existing (avoid flapping on noisy candidates).
	return false;
};

const storePreviewUrl = (videoId: string, url: string, initiatorType?: string) => {
	const nowMs = Date.now();
	pruneCache(nowMs);

	const expireParamMs = parseExpireParamMs(url);
	const computedExpiryMs = expireParamMs
		? Math.max(nowMs, expireParamMs - PREVIEW_CACHE.expirySafetyBufferMs)
		: nowMs + PREVIEW_CACHE.cacheTtlMs;

	const id = String(videoId);
	const existing = previewUrlCache.get(id) || null;
	if (!shouldReplaceEntry(existing, expireParamMs)) {
		// Still touch the LRU order since we observed this video again.
		if (existing) {
			touchLru(id, existing);
		}
		return;
	}

	const entry: CachedPreviewUrl = {
		url,
		initiatorType,
		capturedAtMs: nowMs,
		expiresAtMs: computedExpiryMs,
		...(expireParamMs ? { expireParamMs } : {})
	};

	touchLru(id, entry);
	evictIfNeeded();

	logDebug('stored', {
		videoId: id,
		initiatorType,
		expiresInMs: entry.expiresAtMs - nowMs,
		hasExpireParam: !!expireParamMs
	});

	resolveWaiters(id, url);
};

const findMatchingWindow = (start: number, id: string | null) => {
	let match: CaptureWindow | null = null;
	for (const win of captureWindows) {
		if (start < win.armedAtPerfMs || start > win.expiresAtPerfMs) continue;
		if (id && id !== win.videoId) continue;
		if (match && match.videoId !== win.videoId) return null;
		match = win;
	}
	return match;
};

const recentVideoUrlEvents: Array<{ perfMs: number; url: string; initiatorType?: string }> = [];

const onResourceEntry = (entry: PerformanceEntry) => {
	const asResource: any = entry as any;
	const url = typeof asResource?.name === 'string' ? asResource.name : '';
	const resource = previewResource(url);
	if (!resource) return;

	const startTime = typeof asResource?.startTime === 'number' ? asResource.startTime : performance.now();
	const initiatorType = typeof asResource?.initiatorType === 'string' ? asResource.initiatorType : undefined;

	pruneCaptureWindows(performance.now());
	const win = findMatchingWindow(startTime, resource.id);
	if (!win) return;

	recentVideoUrlEvents.push({ perfMs: performance.now(), url, initiatorType });
	if (recentVideoUrlEvents.length > 12) {
		recentVideoUrlEvents.splice(0, recentVideoUrlEvents.length - 12);
	}

	storePreviewUrl(win.videoId, url, initiatorType);
};

const ensureObserver = () => {
	if (observerStarted) return;
	observerStarted = true;

	if (typeof PerformanceObserver === 'undefined') return;

	try {
		const observer = new PerformanceObserver((list) => {
			const entries = list.getEntries();
			for (const entry of entries) {
				onResourceEntry(entry);
			}
		});

		// Try modern API first; fall back to entryTypes for older implementations.
		// `buffered: true` helps when the observer starts after the first preview request.
		try {
			(observer as any).observe({ type: 'resource', buffered: true });
		} catch (_) {
			observer.observe({ entryTypes: ['resource'] });
		}
	} catch (_) {
		// If the observer cannot be created, we silently disable this cache.
	}
};

export const armPreviewCapture = (
	videoId: string,
	reason: CaptureReason,
	windowMs = PREVIEW_CACHE.defaultCaptureWindowMs
) => {
	if (!videoId) return;

	ensureObserver();

	const nowPerfMs = performance.now();
	pruneCaptureWindows(nowPerfMs);

	// Backdate slightly so we can match resource entries that start at nearly the same moment
	// as the hover/click event (the observer callback can run after the request is already started).
	const backdateMs = 250;
	const armedAt = Math.max(0, nowPerfMs - backdateMs);

	captureWindows.push({
		videoId: String(videoId),
		reason,
		armedAtPerfMs: armedAt,
		expiresAtPerfMs: armedAt + windowMs
	});

	logDebug('armed', { videoId: String(videoId), reason, windowMs });
};

export const getCachedPreviewUrl = (videoId: string) => {
	if (!videoId) return null;

	const nowMs = Date.now();
	pruneCache(nowMs);

	const entry = previewUrlCache.get(String(videoId));
	if (!entry) return null;
	if (entry.expiresAtMs <= nowMs) {
		previewUrlCache.delete(String(videoId));
		return null;
	}

	// Touch the LRU order so frequently-used IDs stay around.
	touchLru(String(videoId), entry);

	return entry.url || null;
};

export const seedPreviewUrlFromLookback = (
	videoId: string,
	{
		lookbackMs = 60_000,
		referencePerfMs = performance.now()
	}: { lookbackMs?: number; referencePerfMs?: number } = {}
) => {
	if (!videoId) return null;

	ensureObserver();

	const entries = performance.getEntriesByType('resource') || [];
	let best: PerformanceResourceTiming | null = null;
	for (let i = entries.length - 1; i >= Math.max(0, entries.length - 250); i--) {
		const entry = entries[i] as PerformanceResourceTiming;
		const ageMs = referencePerfMs - entry.responseEnd;
		if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > lookbackMs) continue;
		if (best && entry.responseEnd <= best.responseEnd) continue;
		if (previewResource(entry.name)?.id === videoId) best = entry;
	}
	if (!best) return null;
	storePreviewUrl(videoId, best.name, best.initiatorType);
	return best.name;
};

export const waitForPreviewUrl = (videoId: string, timeoutMs: number) => {
	if (!videoId) return Promise.resolve(null);

	const cached = getCachedPreviewUrl(videoId);
	if (cached) return Promise.resolve(cached);

	ensureObserver();

	return new Promise<string | null>((resolve) => {
		const id = String(videoId);

		let waiters = pendingWaiters.get(id);
		if (!waiters) {
			waiters = new Set();
			pendingWaiters.set(id, waiters);
		}

		const onReady = (url: string) => {
			clearTimeout(timer);
			resolve(url);
		};
		waiters.add(onReady);

		const timer = setTimeout(() => {
			const activeWaiters = pendingWaiters.get(id);
			if (activeWaiters) {
				activeWaiters.delete(onReady);
				if (!activeWaiters.size) {
					pendingWaiters.delete(id);
				}
			}

			logDebug('wait-timeout', {
				videoId: id,
				recentVideoUrls: recentVideoUrlEvents.slice(-6)
			});
			resolve(null);
		}, Math.max(0, timeoutMs || 0));
	});
};
