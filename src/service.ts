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
	stallMs: 60_000,
	downloadSessions: {
		maxEntries: 800,
		ttlMs: 12 * 60 * 60 * 1000 // 12 hours
	}
} as const;

type DownloadSession = {
	tabId: number;
	lastUpdate: number;
	expectedSize?: number;
	trackBytes?: boolean;
	archiveUrl?: string;
	stalledBytes?: number;
	retrying?: boolean;
	cancelling?: boolean;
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

// Keep only short-lived ID-to-tab receipts for the "Show in folder" action.
const completed = new Map<number, { tabId: number; expires: number }>();

const finishDownload = (itemId: number, error?: string, bytesReceived?: number) => {
	const session = globalState.downloadSessions.get(itemId);
	if (!session) return;
	clearTimeout(session.timer);
	if (session.archiveUrl) URL.revokeObjectURL(session.archiveUrl);
	globalState.downloadSessions.delete(itemId);
	if (!error) {
		if (completed.size >= 128) completed.delete(completed.keys().next().value);
		completed.set(itemId, { tabId: session.tabId, expires: Date.now() + 30_000 });
	}
	if (session.cancelling && error && error !== 'STATUS_UNAVAILABLE') {
		error = 'USER_CANCELED';
	} else if (session.retrying && (error === 'USER_CANCELED' || error === 'interrupted')) {
		error = 'RETRY_STALLED';
	}
	removeDownloadChangeListenerIfIdle();
	sendUpdate(session, error
		? { task: 'downloadStatus', itemId, state: 'error', error }
		: { task: 'downloadStatus', itemId, state: 'complete', ...(session.trackBytes && bytesReceived > 0 && { bytesReceived }) });
};

const ensureDownloadChangeListener = () => {
	if (globalState.__ttdbDownloadChangeListenerInstalled) return;

	globalState.__ttdbDownloadChangeListener ??= (delta) => {
		if (!globalState.downloadSessions.has(delta?.id)) return;
		const state = delta.state?.current;
		const error = delta.error?.current || (state === 'interrupted' ? 'interrupted' : null);
		// A direct download needs a final byte count. The next ID lookup
		// verifies it even when onChanged fires before the last progress update.
		const session = globalState.downloadSessions.get(delta.id);
		const bytes = delta.fileSize?.current ?? delta.totalBytes?.current;
		if (state === 'complete' && !error && session.trackBytes && !bytes && chrome.downloads.search && !session.expectedSize) {
			chrome.downloads.search({ id: delta.id }, items => {
				const item = !chrome.runtime.lastError && items?.[0];
				if (globalState.downloadSessions.get(delta.id) === session) {
					finishDownload(delta.id, undefined, item?.fileSize || item?.bytesReceived);
				}
			});
		} else if (error || (state === 'complete' && !session?.expectedSize)) {
			finishDownload(delta.id, error, bytes);
		}
	};

	chrome.downloads.onChanged.addListener(globalState.__ttdbDownloadChangeListener);
	globalState.__ttdbDownloadChangeListenerInstalled = true;
};

const isTransferring = (item: any) => item?.state === 'in_progress' && !item.paused
	&& Number.isFinite(item.bytesReceived) && item.bytesReceived >= 0
	&& !(item.totalBytes > 0 && item.bytesReceived >= item.totalBytes);

const cancelDownload = ({ data, sender, sendResponse }: ServiceTaskArgs<{ itemId: number }>) => {
	const session = globalState.downloadSessions.get(data.itemId);
	if (!session || session.tabId !== sender?.tab?.id || !chrome.downloads.cancel) {
		sendResponse({ success: false });
		return;
	}
	// Explicit cancellation wins if the stalled retry is still checking the ID
	// or waiting for the browser to confirm its own interruption.
	session.cancelling = true;
	if (session.retrying) {
		sendResponse({ success: true });
		return;
	}
	chrome.downloads.cancel(data.itemId, () => {
		session.cancelling = !chrome.runtime.lastError;
		sendResponse({ success: session.cancelling });
	});
};

// Only replace an explicitly retried, still-frozen transfer owned by this tab.
// Wait for a confirmed interruption before starting anything else.
const retryStalled = ({ data, sender, sendResponse }: ServiceTaskArgs<{ itemId: number }>) => {
	const id = data.itemId;
	const session = globalState.downloadSessions.get(id);
	if (!session || session.tabId !== sender?.tab?.id || session.stalledBytes === undefined
		|| session.retrying || session.cancelling || !chrome.downloads.cancel) {
		sendResponse({ success: false });
		return;
	}
	chrome.downloads.search({ id }, (items) => {
		const item = !chrome.runtime.lastError && items?.[0];
		if (globalState.downloadSessions.get(id) !== session || session.retrying || session.cancelling
			|| !isTransferring(item) || item.bytesReceived !== session.stalledBytes) {
			sendResponse({ success: false });
			return;
		}
		session.retrying = true;
		chrome.downloads.cancel(id, () => {
			const failed = !!chrome.runtime.lastError;
			if (failed) {
				session.retrying = false;
				session.cancelling = false;
			}
			sendResponse({ success: !failed });
		});
	});
};

// onChanged doesn't report transferred bytes. Check only the IDs we started,
// serially per item. This also catches completion before the listener was attached.
const watchDownload = (itemId: number, tabId: number, options: Partial<FileDownloadMessage> = {}, archiveUrl?: string) => {
	const { image, expectedSize, trackBytes } = options;
	if (typeof tabId !== 'number') return;
	const sessions = globalState.downloadSessions;
	for (const [id, session] of sessions) {
		if (Date.now() - session.lastUpdate > SERVICE.downloadSessions.ttlMs) finishDownload(id, 'STATUS_UNAVAILABLE');
	}
	if (sessions.size >= SERVICE.downloadSessions.maxEntries) {
		finishDownload(sessions.keys().next().value, 'STATUS_UNAVAILABLE');
	}

	const session: DownloadSession = { tabId, lastUpdate: Date.now(), expectedSize, trackBytes, archiveUrl };
	sessions.set(itemId, session);
	ensureDownloadChangeListener();
	if (!chrome.downloads.search) return;

	let wasPaused = false;
	let wasSaving = false;
	let lastBytes = 0;
	let lastMovement = Date.now();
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
			if (item.state === 'complete') {
				if (expectedSize) {
					const size = item.fileSize > 0 ? item.fileSize : item.bytesReceived;
					if (size !== expectedSize || (item.mime && !/^(video\/|application\/octet-stream)/i.test(item.mime))) {
						return finishDownload(itemId, 'INVALID_VIDEO');
					}
				}
				return finishDownload(itemId, undefined, item.fileSize > 0 ? item.fileSize : item.bytesReceived);
			}
			if (item.state === 'interrupted') return finishDownload(itemId, item.error || 'interrupted');

			const totalBytes = item.totalBytes > 0 ? item.totalBytes : expectedSize;
			const percent = !image && totalBytes > 0 && item.bytesReceived >= 0
				? Math.min(99, Math.floor(item.bytesReceived * 100 / totalBytes))
				: null;
			const now = Date.now();
			const wasStalled = session.stalledBytes !== undefined;
			const paused = !!item.paused;
			const saving = !paused && totalBytes > 0 && item.bytesReceived >= totalBytes;
			const phaseChanged = paused !== wasPaused || saving !== wasSaving;
			const sendBytes = trackBytes && item.bytesReceived !== lastBytes;
			wasPaused = paused;
			wasSaving = saving;
			if (!isTransferring(item) || item.bytesReceived !== lastBytes) lastMovement = now;
			lastBytes = item.bytesReceived;
			const stalled = !saving && now - lastMovement >= SERVICE.stallMs;
			session.stalledBytes = stalled ? lastBytes : undefined;
			// Heartbeats keep bookkeeping alive but never count as byte movement.
			if (phaseChanged || sendBytes || stalled !== wasStalled || percent !== lastPercent || now - session.lastUpdate >= 60_000) {
				sendUpdate(session, {
					task: 'downloadProgress', itemId, percent,
					...(stalled && { stalled }), ...(paused && { paused }), ...(saving && { saving }),
					...(trackBytes && { bytesReceived: item.bytesReceived, totalBytes })
				});
				lastPercent = percent;
				session.lastUpdate = now;
			}
			session.timer = setTimeout(check, paused || image ? 1500 : 400);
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
	const { filename, subFolder, archive } = args.data;
	let { url } = args.data;
	let archiveUrl: string | undefined;
	const referer = typeof args.data.referer === 'string' ? args.data.referer : '';

	if (typeof filename !== 'string' || !filename.trim() || (!archive && !isSupportedDownloadUrl(url))) {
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
		if (archive) {
			// Firefox can pass a Blob by structured clone. Create its URL in the
			// extension so the native save honors the selected subfolder.
			if (!isFirefox || !(archive instanceof Blob) || archive.type !== 'application/zip'
				|| !filename.endsWith('.zip') || typeof args.sender?.tab?.id !== 'number') {
				args.sendResponse({ success: false });
				return;
			}
			archiveUrl = URL.createObjectURL(archive);
			url = archiveUrl;
		} else if (isFirefox && typeof url === 'string' && url.startsWith('blob:')) {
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
				if (archiveUrl) URL.revokeObjectURL(archiveUrl);
				console.warn('[TTDB]', 'Download failed to start');
				const response: FileDownloadResponse = { success: false, error: lastError.message || String(lastError) };
				args.sendResponse(response);
				return;
			}

			if (typeof itemId !== 'number') {
				if (archiveUrl) URL.revokeObjectURL(archiveUrl);
				console.warn('[TTDB]', 'Download failed to start (no itemId)');
				const response: FileDownloadResponse = { success: false, error: 'Download did not start (no itemId).' };
				args.sendResponse(response);
				return;
			}

			watchDownload(itemId, args.sender?.tab?.id, args.data, archiveUrl);

			// IMPORTANT: respond immediately. Holding the message channel open until the
			// download completes is fragile in Firefox MV3 (service worker suspension).
			const response: FileDownloadResponse = { itemId, success: true };
			args.sendResponse(response);
		});
	} catch (error) {
		if (archiveUrl) URL.revokeObjectURL(archiveUrl);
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

const showDownload = ({ data, sender }: ServiceTaskArgs<{ itemId?: number }>) => {
	if (data.itemId === undefined) return chrome.downloads.showDefaultFolder();
	const receipt = completed.get(data.itemId);
	if (!receipt || receipt.tabId !== sender?.tab?.id || receipt.expires < Date.now()) return;
	// The browser tracks the final filename even after conflict renaming.
	const downloads = (globalThis as any).browser?.downloads ?? chrome.downloads;
	try {
		Promise.resolve(downloads.show(data.itemId)).then(shown => {
			if (shown === false) chrome.downloads.showDefaultFolder();
		}).catch(() => chrome.downloads.showDefaultFolder());
	} catch {
		chrome.downloads.showDefaultFolder();
	}
};

// Some image CDNs allow display in a post but block content-script reads.
// Stream only public images from already-permitted TikTok hosts. Closing the
// port aborts the request when the user cancels or navigates away.
chrome.runtime.onConnect?.addListener(port => {
	if (port.name !== 'ttdb-zip-image' || !port.sender?.tab) return;
	const controller = new AbortController();
	const { signal } = controller;
	port.onDisconnect.addListener(() => controller.abort());
	const read = async (value: string) => {
		port.onMessage.removeListener(read);
		try {
			const url = new URL(value);
			if (url.protocol !== 'https:' || url.port || url.username || url.password
				|| !/(^|\.)(tiktokcdn|tiktokv|tiktok)\.com$/i.test(url.hostname)) throw new Error();
			const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal });
			if (response.status !== 200 || !/^image\/(jpeg|png|webp|gif|avif|heic|heif)\b/i.test(response.headers.get('content-type') || '')) {
				controller.abort();
				port.postMessage({ error: [401, 403, 410].includes(response.status) ? 'EXPIRED' : 'IMAGE_UNAVAILABLE' });
				return;
			}
			const reader = response.body.getReader();
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				// Chrome ports use JSON. Bound the temporary strings per message.
				for (let i = 0; i < value.length; i += 32768) {
					port.postMessage({ chunk: btoa(String.fromCharCode(...value.subarray(i, i + 32768))) });
				}
			}
			port.postMessage({ done: true });
		} catch {
			if (!signal.aborted) port.postMessage({ error: 'NETWORK_FAILED' });
		}
	};
	port.onMessage.addListener(read);
});

/**
 * `onMessage` listener
 */
chrome.runtime.onMessage.addListener((data, sender, sendResponse) => {
	// Task IDs and their corresponding methods
	const tasks: Partial<Record<RuntimeTask, (args: ServiceTaskArgs<any>) => unknown>> = {
		'fileDownload': fileDownload,
		'retryStalled': retryStalled,
		'watchBlobDownload': watchBlobDownload,
		'fileShow': showDownload,
		'cancelDownload': cancelDownload,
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
