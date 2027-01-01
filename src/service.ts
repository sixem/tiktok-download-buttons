// Service worker entrypoint.
//
// Important constraint:
// - MV3 service workers (and content scripts) are loaded as classic scripts.
// - That means they cannot use ESM `import ... from ...` unless the manifest opts into modules.
//
// Vite/Rollup can emit `import` statements when entrypoints share modules. Keep
// service-worker helpers local until the manifest/build explicitly supports module workers.

import type {
	DownloadProgressMessage,
	DownloadStatusMessage,
	FileDownloadMessage,
	FileDownloadResponse,
	RuntimeInfoResponse,
	RuntimeTask
} from '@/types';

const SERVICE = {
	downloadSessions: {
		maxEntries: 800,
		ttlMs: 12 * 60 * 60 * 1000 // 12 hours
	}
} as const;

type DownloadSession = {
	tabId: number;
	lastUpdate: number;
	timer?: ReturnType<typeof setTimeout>;
};

type ServiceGlobalState = typeof globalThis & {
	downloadSessions: Map<number, DownloadSession>;
	__ttdbDownloadChangeListener?: (delta: any) => void;
	__ttdbDownloadChangeListenerInstalled?: boolean;
};

type ServiceTaskArgs<TData = Record<string, unknown>> = {
	data: TData;
	sender?: {
		url?: string;
		tab?: {
			id?: number;
		};
	};
	sendResponse: (response?: unknown) => void;
};

// Active TTDB download sessions.
//
// Chromium and Brave download events are global to the browser. Registering
// `chrome.downloads.onChanged` can make unrelated downloads consult/wake this
// extension and delay filename dialogs or browser download UI, so the listener
// below is installed only while we have TTDB item IDs to watch.
const globalState = globalThis as ServiceGlobalState;
globalState.downloadSessions = globalState.downloadSessions || new Map();

const hasDownloadSessions = () => {
	const sessions = globalState.downloadSessions;
	return !!sessions && typeof sessions.size === 'number' && sessions.size > 0;
};

const removeDownloadChangeListenerIfIdle = () => {
	if (hasDownloadSessions()) return;
	if (!globalState.__ttdbDownloadChangeListenerInstalled) return;
	if (typeof globalState.__ttdbDownloadChangeListener !== 'function') return;

	chrome.downloads.onChanged.removeListener(globalState.__ttdbDownloadChangeListener);
	globalState.__ttdbDownloadChangeListenerInstalled = false;
};

const sanitizePathPart = (value: string) => {
	const cleaned = Array.from(value, (character) => character.charCodeAt(0) < 32 ? '-' : character)
		.join('').replace(/[<>:"/\\|?*]/g, '-').trim().replace(/[. ]+$/, '');
	if (!cleaned || cleaned === '.' || cleaned === '..') return '_';
	return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned) ? `_${cleaned}` : cleaned;
};

const buildDownloadPath = (filename: string, subFolder: unknown) => {
	const folders = typeof subFolder === 'string'
		? subFolder.replace(/\\/g, '/').split('/').filter(Boolean).map(sanitizePathPart)
		: [];
	return [...folders, sanitizePathPart(filename)].join('/');
};

const isSupportedDownloadUrl = (url: unknown): url is string => {
	if (typeof url !== 'string') return false;
	try {
		return ['http:', 'https:', 'blob:'].includes(new URL(url).protocol);
	} catch (_) {
		return false;
	}
};

const sendUpdate = (session: DownloadSession, message: DownloadProgressMessage | DownloadStatusMessage) => {
	chrome.tabs.sendMessage(session.tabId, message, () => {
		// The originating tab may have navigated or closed.
		void chrome.runtime.lastError;
	});
};

const finishDownload = (itemId: number, error?: string) => {
	const session = globalState.downloadSessions.get(itemId);
	if (!session) return;
	clearTimeout(session.timer);
	globalState.downloadSessions.delete(itemId);
	removeDownloadChangeListenerIfIdle();
	sendUpdate(session, error
		? { task: 'downloadStatus', itemId, state: 'error', error }
		: { task: 'downloadStatus', itemId, state: 'complete' });
};

const ensureDownloadChangeListener = () => {
	if (globalState.__ttdbDownloadChangeListenerInstalled) return;

	globalState.__ttdbDownloadChangeListener ??= (delta) => {
		if (!globalState.downloadSessions.has(delta?.id)) return;
		const state = delta.state?.current;
		const error = delta.error?.current || (state === 'interrupted' ? 'interrupted' : null);
		if (error || state === 'complete') finishDownload(delta.id, error);
	};

	chrome.downloads.onChanged.addListener(globalState.__ttdbDownloadChangeListener);
	globalState.__ttdbDownloadChangeListenerInstalled = true;
};

// onChanged doesn't report transferred bytes. Check only the IDs we started,
// serially per item. This also catches completion before the listener was attached.
const watchDownload = (itemId: number, tabId: number, image = false) => {
	if (typeof tabId !== 'number') return;
	const sessions = globalState.downloadSessions;
	for (const [id, session] of sessions) {
		if (Date.now() - session.lastUpdate > SERVICE.downloadSessions.ttlMs) finishDownload(id, 'STATUS_UNAVAILABLE');
	}
	if (sessions.size >= SERVICE.downloadSessions.maxEntries) {
		finishDownload(sessions.keys().next().value, 'STATUS_UNAVAILABLE');
	}

	const session: DownloadSession = { tabId, lastUpdate: Date.now() };
	sessions.set(itemId, session);
	ensureDownloadChangeListener();
	if (!chrome.downloads.search) return;

	let lastPercent: number | null = null;
	let misses = 0;
	const check = () => {
		chrome.downloads.search({ id: itemId }, (items) => {
			const item = !chrome.runtime.lastError && items?.[0];
			if (sessions.get(itemId) !== session) return;

			if (!item) {
				if (++misses >= 5) return finishDownload(itemId, 'STATUS_UNAVAILABLE');
				session.timer = setTimeout(check, 2000);
				return;
			}
			misses = 0;
			if (item.state === 'complete') return finishDownload(itemId);
			if (item.state === 'interrupted') return finishDownload(itemId, item.error || 'interrupted');

			const percent = !image && item.totalBytes > 0 && item.bytesReceived >= 0
				? Math.min(99, Math.floor(item.bytesReceived * 100 / item.totalBytes))
				: null;
			// Keep the inactivity watchdog alive even when paused or the total is unknown.
			if (percent !== lastPercent || Date.now() - session.lastUpdate >= 60_000) {
				sendUpdate(session, { task: 'downloadProgress', itemId, percent });
				lastPercent = percent;
				session.lastUpdate = Date.now();
			}
			session.timer = setTimeout(check, image || item.paused ? 5000 : 400);
		});
	};
	session.timer = setTimeout(check, 400);
};

// Firefox's page-anchor fallback has no download ID. Match its unique object URL
// exactly and use the same completion path as downloads started via the API.
const watchBlobDownload = ({ data, sender, sendResponse }: ServiceTaskArgs<{ url: string }>) => {
	const tabId = sender?.tab?.id;
	const url = data.url;
	if (typeof tabId !== 'number' || typeof url !== 'string'
		|| !/^blob:https:\/\/(?:www\.)?tiktok\.com\/[a-f0-9-]{36}$/i.test(url)
		|| !sender.url?.startsWith(`${new URL(url).origin}/`) || !chrome.downloads.search) {
		sendResponse({ success: false });
		return;
	}

	const deadline = Date.now() + 30_000;
	const find = () => {
		chrome.downloads.search({ url, limit: 1 }, (items) => {
			const item = !chrome.runtime.lastError && items?.[0];
			if (item?.url === url && typeof item.id === 'number') {
				watchDownload(item.id, tabId);
				sendResponse({ success: true, itemId: item.id });
			} else if (Date.now() < deadline) {
				setTimeout(find, 500);
			} else {
				sendResponse({ success: false });
			}
		});
	};
	find();
};

/**
 * Attempts to download a file using `browser.downloads.download`
 * 
 * @param {object} args 
 */
const fileDownload = async (args: ServiceTaskArgs<FileDownloadMessage>) => {
	const [filename, url, subFolder] = [
		args.data.filename,
		args.data.url,
		args.data.subFolder
	];
	const referer = typeof args.data.referer === 'string' ? args.data.referer : '';

	if (typeof filename !== 'string' || !filename.trim() || !isSupportedDownloadUrl(url)) {
		args.sendResponse({ success: false, error: 'Invalid download filename or URL.' } satisfies FileDownloadResponse);
		return;
	}

	try {
		// Firefox does not reliably support downloading page-origin `blob:` URLs via the
		// downloads API. (Those blob URLs belong to the website, not the extension.)
		//
		// Chromium-based browsers generally *do* handle these, so only block on Firefox.
		const rt = ((globalThis as any).browser ?? (globalThis as any).chrome ?? chrome)?.runtime as any;
		const isFirefox = typeof rt?.getBrowserInfo === 'function';
		if (isFirefox && typeof url === 'string' && url.startsWith('blob:')) {
			console.warn('[TTDB]', 'Download blocked (blob URL)');
			const response: FileDownloadResponse = {
				success: false,
				error: 'Cannot download blob URLs from the background script.'
			};
			args.sendResponse(response);
			return;
		}

		// Firefox background downloads come from the extension context instead of the
		// page, so some signed TikTok URLs need an explicit referer to succeed.
		const downloadHeaders = [];
		if (isFirefox && /^https?:/i.test(referer)) {
			downloadHeaders.push({
				name: 'Referer',
				value: referer
			});
		}

		chrome.downloads.download({
			conflictAction: 'uniquify',
			filename: buildDownloadPath(filename, subFolder),
			url: url,
			...(/^https?:/i.test(url) && { method: 'GET' }),
			...(downloadHeaders.length ? { headers: downloadHeaders } : {}),
			saveAs: false
		}, (itemId) => {
			const lastError = chrome.runtime?.lastError;
			if (lastError) {
				console.warn('[TTDB]', 'Download failed to start');
				const response: FileDownloadResponse = { success: false, error: lastError.message || String(lastError) };
				args.sendResponse(response);
				return;
			}

			if (typeof itemId !== 'number') {
				console.warn('[TTDB]', 'Download failed to start (no itemId)');
				const response: FileDownloadResponse = { success: false, error: 'Download did not start (no itemId).' };
				args.sendResponse(response);
				return;
			}

			watchDownload(itemId, args.sender?.tab?.id, args.data.image);

			// IMPORTANT: respond immediately. Holding the message channel open until the
			// download completes is fragile in Firefox MV3 (service worker suspension).
			const response: FileDownloadResponse = { itemId, success: true };
			args.sendResponse(response);
		});
	} catch (error) {
		const response: FileDownloadResponse = { success: false, error: error instanceof Error ? error.message : String(error) };
		args.sendResponse(response);
	}
};

/**
 * Exposes runtime/browser info to the content script for robust branching.
 *
 * Why:
 * - Websites can (and do) shim/override globals like `navigator.userAgent`.
 * - The service worker runs in the extension context and can reliably detect Firefox via
 *   `runtime.getBrowserInfo`.
 */
const runtimeInfo = async (args: ServiceTaskArgs) => {
	try {
		const rt = ((globalThis as any).browser ?? (globalThis as any).chrome ?? chrome)?.runtime as any;
		const isFirefox = typeof rt?.getBrowserInfo === 'function';

		// Keep the response minimal; content scripts only need stable booleans for behavior.
		const response: RuntimeInfoResponse = {
			success: true,
			isFirefox,
			isChromium: !isFirefox
		};
		args.sendResponse(response);
	} catch (error) {
		const response: RuntimeInfoResponse = { success: false, error };
		args.sendResponse(response);
	}
};

/**
 * Opens the default download folder
 */
const showDefaultFolder = () => {
	chrome.downloads.showDefaultFolder();
};

/**
 * `onMessage` listener
 */
chrome.runtime.onMessage.addListener((data, sender, sendResponse) => {
	// Task IDs and their corresponding methods
	const tasks: Partial<Record<RuntimeTask, (args: ServiceTaskArgs<any>) => unknown>> = {
		'fileDownload': fileDownload,
		'watchBlobDownload': watchBlobDownload,
		'fileShow': showDefaultFolder,
		'runtimeInfo': runtimeInfo
	};

	const task = data?.task as RuntimeTask | undefined;
	if (task && Object.hasOwn(tasks, task) && tasks[task]) {
		tasks[task]({ // Perform task
			data,
			sender,
			sendResponse
		});
		return task !== 'fileShow';
	}

	return false;
});
