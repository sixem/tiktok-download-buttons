// Toast-style notifications for the content scripts.
import { SPLASH } from '@/content/core/state';
import type {
	SplashMessage as ToastMessage,
	SplashOptions as ToastOptions
} from '@/types';

const DEFAULT_TOAST_ID = 'global';
// Dismissing an active notification never cancels the underlying operation.
const dismissed = new Set<string>();

type ToastPayload = {
	title: string;
	detail: string | null;
	meta: string | null;
	tag: string | null;
	spinner: boolean;
};

const getToastId = (options: ToastOptions) => {
	if (options && options.id !== undefined && options.id !== null) {
		return String(options.id);
	}

	if (typeof SPLASH.toastCounter !== 'number') {
		SPLASH.toastCounter = 0;
	}

	SPLASH.toastCounter += 1;

	return `toast-${Date.now()}-${SPLASH.toastCounter}`;
};

const ensureWrapper = () => {
	if (SPLASH.wrapper) {
		return SPLASH.wrapper;
	}

	return SPLASH.create();
};

const updateWrapperState = () => {
	const wrapper = SPLASH.wrapper;
	if (!wrapper) return;

	wrapper.classList.toggle('is-stacked', wrapper.childElementCount > 1);
	const hasToasts = wrapper.childElementCount > 0;

	if (hasToasts) {
		wrapper.classList.add('is-active');
	} else {
		wrapper.classList.remove('is-active');
	}
};

const setToastState = (toast: HTMLElement, state: number) => {
	toast.classList.remove('state-info', 'state-success', 'state-warn', 'state-error');

	if (state === 1) {
		toast.classList.add('state-success');
	} else if (state === 2) {
		toast.classList.add('state-warn');
	} else if (state === 3) {
		toast.classList.add('state-error');
	} else {
		toast.classList.add('state-info');
	}
};

const resolveToastPayload = (message: ToastMessage, options: ToastOptions): ToastPayload => {
	if (typeof message === 'string') {
		return {
			title: message,
			detail: options.detail || null,
			meta: options.meta || null,
			tag: options.tag || null,
			spinner: !!options.spinner
		};
	}

	if (message && typeof message === 'object') {
		return {
			title: message.title || '',
			detail: message.detail || null,
			meta: message.meta || null,
			tag: options.tag || null,
			spinner: typeof message.spinner === 'boolean' ? message.spinner : !!options.spinner
		};
	}

	return {
		title: '',
		detail: null,
		meta: null,
		tag: options.tag || null,
		spinner: !!options.spinner
	};
};

const ensureToastParts = (toast: HTMLElement) => {
	let dot = toast.querySelector<HTMLSpanElement>(':scope > span.toast__dot');
	let body = toast.querySelector<HTMLDivElement>(':scope > div.toast__body');

	if (!body) {
		body = document.createElement('div');
		body.classList.add('toast__body');
	}

	if (!dot) {
		dot = document.createElement('span');
		dot.classList.add('toast__dot');
	}

	if (!dot.parentElement) {
		if (body.parentElement) {
			toast.insertBefore(dot, body);
		} else {
			toast.appendChild(dot);
		}
	}

	if (!body.parentElement) {
		toast.appendChild(body);
	}

	let title = body.querySelector<HTMLDivElement>(':scope > div.toast__title');
	if (!title) {
		title = document.createElement('div');
		title.classList.add('toast__title');
		body.appendChild(title);
	}

	let titleText = title.querySelector<HTMLSpanElement>(':scope > span.toast__titleText');
	if (!titleText) {
		titleText = document.createElement('span');
		titleText.classList.add('toast__titleText');
		title.appendChild(titleText);
	}

	let tag = title.querySelector<HTMLSpanElement>(':scope > span.toast__tag');
	if (!tag) {
		tag = document.createElement('span');
		tag.classList.add('toast__tag');
		title.appendChild(tag);
	}

	let summary = body.querySelector<HTMLDivElement>(':scope > div.toast__summary');
	if (!summary) {
		summary = document.createElement('div');
		summary.classList.add('toast__summary');
		body.appendChild(summary);
	}

	let detail = summary.querySelector<HTMLDivElement>(':scope > div.toast__detail');
	if (!detail) {
		detail = document.createElement('div');
		detail.classList.add('toast__detail');
		summary.appendChild(detail);
	}

	let meta = summary.querySelector<HTMLDivElement>(':scope > div.toast__meta');
	if (!meta) {
		meta = document.createElement('div');
		meta.classList.add('toast__meta');
		summary.appendChild(meta);
	}

	let spinner = toast.querySelector<HTMLSpanElement>(':scope > span.toast__spinner');
	if (!spinner) {
		spinner = document.createElement('span');
		spinner.classList.add('toast__spinner');
		toast.appendChild(spinner);
	}

	return {
		dot: dot as HTMLSpanElement,
		body: body as HTMLDivElement,
		title: title as HTMLDivElement,
		titleText: titleText as HTMLSpanElement,
		tag: tag as HTMLSpanElement,
		detail: detail as HTMLDivElement,
		meta: meta as HTMLDivElement,
		spinner: spinner as HTMLSpanElement
	};
};

// Match the cadence of the transfer without polling or running a per-frame JS loop.
const lastProgressUpdate = new WeakMap<HTMLElement, number>();

const updateProgress = (toast: HTMLElement, title: string, percent: number) => {
	let bar = toast.querySelector<HTMLElement>(':scope > .toast__progress');
	if (!bar) {
		bar = document.createElement('span');
		bar.className = 'toast__progress';
		bar.setAttribute('role', 'progressbar');
		toast.appendChild(bar);
	}
	if (bar.getAttribute('aria-label') !== title) bar.setAttribute('aria-label', title);
	if (bar.getAttribute('aria-valuenow') === String(percent)) return;

	const now = performance.now();
	const previous = lastProgressUpdate.get(bar);
	const elapsed = previous === undefined ? 300 : now - previous;
	const duration = percent === 100 ? 180 : Math.max(140, Math.min(420, Math.round(elapsed)));
	bar.style.setProperty('--ttdb-duration', `${duration}ms`);
	bar.style.setProperty('--ttdb-progress', String(percent / 100));
	bar.setAttribute('aria-valuenow', String(percent));
	lastProgressUpdate.set(bar, now);
};

const setToastLine = (line: HTMLElement, text: string | null) => {
	if (line.textContent !== (text || '')) line.textContent = text || '';
	line.style.display = text ? '' : 'none';
};

const setToastContent = (toast: HTMLElement, payload: ToastPayload, progress?: number) => {
	const parts = ensureToastParts(toast);
	if (Number.isFinite(progress)) {
		const percent = Math.max(0, Math.min(100, Math.floor(progress)));
		updateProgress(toast, payload.title, percent);
		payload.spinner = false;
		payload.tag ??= `${percent}%`;
	} else {
		toast.querySelector(':scope > .toast__progress')?.remove();
	}
	toast.classList.toggle('has-spinner', payload.spinner);

	if (parts.titleText.textContent !== payload.title) parts.titleText.textContent = payload.title;
	setToastLine(parts.tag, payload.tag);
	setToastLine(parts.detail, payload.detail);
	setToastLine(parts.meta, payload.meta);
	parts.spinner.style.display = payload.spinner ? '' : 'none';
};

const setToastAction = (toast: HTMLElement, label: 'Retry' | 'Cancel', action?: () => Promise<unknown>) => {
	const name = `toast__${label.toLowerCase()}`;
	let button = toast.querySelector<HTMLButtonElement>(`:scope > .${name}`);
	if (!action) {
		button?.remove();
		return;
	}
	if (!button) {
		button = document.createElement('button');
		button.type = 'button';
		button.className = name;
		button.textContent = label;
		toast.appendChild(button);
	}
	button.onclick = async (event) => {
		event.stopPropagation();
		if (button.disabled || !button.isConnected) return;
		button.disabled = true;
		try {
			await action();
		} finally {
			button.disabled = false;
		}
	};
};

const clearToastTimer = (toastId: string) => {
	if (!SPLASH.timers?.has(toastId)) return;

	clearTimeout(SPLASH.timers.get(toastId));
	SPLASH.timers.delete(toastId);
};

const hideToast = (toastId: string, toast: HTMLElement, callback: (() => void) | null = null) => {
	clearToastTimer(toastId);

	toast.classList.remove('is-visible');
	toast.dataset.closing = 'true';

	const removal = setTimeout(() => {
		toast.remove();
		SPLASH.timers?.delete(toastId);

		if (SPLASH.toasts) {
			SPLASH.toasts.delete(toastId);
		}

		updateWrapperState();

		if (callback) {
			callback();
		}
	}, 220);
	SPLASH.timers?.set(toastId, removal);
};

const scheduleHide = (toastId: string, toast: HTMLElement, duration: number, callback: (() => void) | null = null) => {
	clearToastTimer(toastId);

	if (duration <= 0) return;

	if (!SPLASH.timers) {
		SPLASH.timers = new Map();
	}

	const timer = setTimeout(() => hideToast(toastId, toast, callback), duration);
	SPLASH.timers.set(toastId, timer);
};

const ensureToast = (toastId: string) => {
	if (!SPLASH.toasts) {
		SPLASH.toasts = new Map();
	}

	const existing = SPLASH.toasts.get(toastId);
	if (existing) {
		return existing;
	}

	const wrapper = ensureWrapper();
	if (!wrapper) return null;

	const toast = document.createElement('div');
	toast.classList.add('ttdb_splash-content');
	toast.dataset.toastId = toastId;
	toast.textContent = '';

	const close = document.createElement('button');
	close.type = 'button';
	close.className = 'toast__close';
	close.textContent = '×';
	close.setAttribute('aria-label', 'Dismiss notification');
	close.onclick = (event) => {
		event.stopPropagation();
		if (toast.dataset.active === 'true') {
			dismissed.add(toastId);
			if (dismissed.size > 512) dismissed.delete(dismissed.values().next().value);
		}
		hideToast(toastId, toast);
	};
	toast.appendChild(close);

	wrapper.prepend(toast);
	SPLASH.toasts.set(toastId, toast);

	return toast;
};

export const setupSplash = () => {
	SPLASH.create = () => {
		const body = document.body;
		const wrapper = document.createElement('div');

		wrapper.classList.add('ttdb_splash-wrapper');
		wrapper.textContent = '';

		if (body) {
			body.appendChild(wrapper);

			SPLASH.wrapper = wrapper;
			SPLASH.toasts = new Map();
			SPLASH.timers = new Map();
			SPLASH.toastCounter = 0;
		}

		return wrapper;
	};

	SPLASH.message = (message: ToastMessage, options: ToastOptions = {}, callback: (() => void) | null = null) => {
		const wrapper = ensureWrapper();
		if (!wrapper) return false;

		const toastId = getToastId(options);
		if (dismissed.has(toastId)) {
			if (!options.sticky) dismissed.delete(toastId);
			return false;
		}
		const toast = ensureToast(toastId);

		if (!toast) return false;

		const state = typeof options.state === 'number' ? options.state : 0;
		setToastState(toast, state);
		const payload = resolveToastPayload(message, options);
		payload.meta = options.hideMeta ? null : (payload.meta || (typeof options.revealId === 'number' ? 'Show in folder' : null));
		setToastContent(toast, payload, options.progress);
		toast.dataset.active = String(!!options.sticky);
		setToastAction(toast, 'Retry', options.onRetry);
		setToastAction(toast, 'Cancel', options.onCancel);
		const revealId = options.revealId;
		toast.title = typeof revealId === 'number' ? 'Show in folder' : '';
		toast.onclick = typeof revealId === 'number' ? () => {
			chrome.runtime.sendMessage({ task: 'fileShow', itemId: revealId });
		} : null;
		toast.classList.toggle('can-reveal', typeof revealId === 'number');
		const body = toast.querySelector<HTMLElement>('.toast__body');
		if (typeof revealId === 'number') {
			body.tabIndex = 0;
			body.setAttribute('role', 'button');
			body.setAttribute('aria-label', `Show in folder, ${payload.detail || payload.title}`);
			body.onkeydown = event => {
				if (event.key !== 'Enter' && event.key !== ' ') return;
				event.preventDefault();
				event.stopPropagation();
				toast.click();
			};
		} else if (body.hasAttribute('tabindex')) {
			body.removeAttribute('tabindex');
			body.removeAttribute('role');
			body.removeAttribute('aria-label');
			body.onkeydown = null;
		}

		updateWrapperState();

		delete toast.dataset.closing;
		if (!toast.classList.contains('is-visible')) {
			requestAnimationFrame(() => {
				if (!toast.dataset.closing) toast.classList.add('is-visible');
			});
		}

		const duration = options.sticky
			? 0
			: (typeof options.duration === 'number' ? options.duration : 4200);

		scheduleHide(toastId, toast, duration, callback);

		return true;
	};

	SPLASH.dismiss = (toastId: string | number = DEFAULT_TOAST_ID) => {
		if (!SPLASH.toasts?.size) return;

		const resolvedId = String(toastId);
		const toast = SPLASH.toasts.get(resolvedId);

		if (toast) {
			hideToast(resolvedId, toast);
		}
	};

	return SPLASH;
};
