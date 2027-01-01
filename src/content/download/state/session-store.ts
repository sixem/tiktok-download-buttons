// Pending download session store.
//
// This module keeps long-lived download bookkeeping out of the coordinator:
// - tracks in-flight sessions by browser `itemId`
// - cleans up object URLs and timers
// - listens for `downloadStatus` events from the service worker

import { TTDB } from '@/content/core/state';
import { PENDING_DOWNLOAD } from '@/content/download/constants';
import { isDownloadUpdate } from '@/content/download/state/messages';
import type { DownloadTag } from '@/types';

export type PendingDownloadSession = {
	objectUrl: string | null;
	lastUpdate: number;
	onProgress?: (percent: number) => void;
	terminalTag?: string;
	toastId: string;
	filename: string;
	sourceTag: DownloadTag;
	originalUrl: string;
	retry: { method: 'chromium'; subFolder: string } | { method: 'in-page' } | null;
	revokeTimerId: number | null;
};

type DownloadStatusTerminalPayload = {
	itemId: number;
	state: string;
	error: unknown;
	session: PendingDownloadSession;
};

type DownloadStatusRetryPayload = {
	itemId: number;
	error: unknown;
	session: PendingDownloadSession;
};

type DownloadStatusHandlers = {
	onTerminalStatus?: (payload: DownloadStatusTerminalPayload) => void;
	onRetryRequested?: (payload: DownloadStatusRetryPayload) => void;
};

const globalState = globalThis as any;

// Store on `globalThis` so hot reload/content reinjection can keep state.
const pendingDownloadSessions: Map<number, PendingDownloadSession> = globalState.__ttdbPendingDownloadObjectUrls || new Map();
const statusHandlers: DownloadStatusHandlers = globalState.__ttdbDownloadStatusHandlers || {};

globalState.__ttdbPendingDownloadObjectUrls = pendingDownloadSessions;
globalState.__ttdbDownloadStatusHandlers = statusHandlers;

const clearSessionResources = (session: PendingDownloadSession) => {
	if (session.revokeTimerId !== null) {
		clearTimeout(session.revokeTimerId);
	}

	if (typeof session?.objectUrl === 'string') {
		try {
			URL.revokeObjectURL(session.objectUrl);
		} catch (_) {
			// Best-effort cleanup.
		}
	}
};

const dropSession = (itemId: number, session: PendingDownloadSession) => {
	clearSessionResources(session);
	pendingDownloadSessions.delete(itemId);
};

const shouldRetryWithInPageFetch = (error: unknown) => {
	if (!error) return false;
	const text = String(error).toUpperCase();
	return text.includes('SERVER_FORBIDDEN') || text.includes('FORBIDDEN');
};

const expireSession = (itemId: number, session: PendingDownloadSession) => {
	dropSession(itemId, session);
	statusHandlers.onTerminalStatus?.({
		itemId, state: 'error', error: 'STATUS_UNAVAILABLE', session
	});
};

export const prunePendingDownloadSessions = (reason: string) => {
	const now = Date.now();
	for (const [itemId, session] of pendingDownloadSessions) {
		if (now - session.lastUpdate > PENDING_DOWNLOAD.sessionTtlMs) expireSession(itemId, session);
	}

	if (pendingDownloadSessions.size > PENDING_DOWNLOAD.maxSessions) {
		// Prefer releasing idle sessions that don't own an object URL.
		const oldest = [...pendingDownloadSessions].sort(([, a], [, b]) =>
			Number(!!a.objectUrl) - Number(!!b.objectUrl) || a.lastUpdate - b.lastUpdate
		);
		for (const [id, session] of oldest) {
			if (pendingDownloadSessions.size <= PENDING_DOWNLOAD.maxSessions) break;
			expireSession(id, session);
		}
	}

	TTDB.LOG?.ns?.('download')?.debug?.('pruned pending download sessions', {
		reason,
		remaining: pendingDownloadSessions.size
	});
};

export const registerPendingDownloadSession = ({
	itemId,
	session,
	safetyTimeoutMs = PENDING_DOWNLOAD.sessionTtlMs
}: {
	itemId: number;
	session: Omit<PendingDownloadSession, 'revokeTimerId' | 'lastUpdate'>;
	safetyTimeoutMs?: number;
}) => {
	const pending: PendingDownloadSession = { ...session, lastUpdate: Date.now(), revokeTimerId: null };
	const checkIdle = () => {
		if (pendingDownloadSessions.get(itemId) !== pending) return;
		const remaining = safetyTimeoutMs - (Date.now() - pending.lastUpdate);
		if (remaining <= 0) return expireSession(itemId, pending);
		pending.revokeTimerId = setTimeout(checkIdle, remaining);
	};
	pending.revokeTimerId = setTimeout(checkIdle, safetyTimeoutMs);
	pendingDownloadSessions.set(itemId, pending);
	prunePendingDownloadSessions('register');
};

export const ensureDownloadStatusListener = (handlers: DownloadStatusHandlers = {}) => {
	if (typeof handlers.onTerminalStatus === 'function') {
		statusHandlers.onTerminalStatus = handlers.onTerminalStatus;
	}

	if (typeof handlers.onRetryRequested === 'function') {
		statusHandlers.onRetryRequested = handlers.onRetryRequested;
	}

	if (globalState.__ttdbDownloadStatusListenerInstalled) return;
	globalState.__ttdbDownloadStatusListenerInstalled = true;

	chrome.runtime.onMessage.addListener((data) => {
		if (!isDownloadUpdate(data)) return;
		const { itemId } = data;
		const session = pendingDownloadSessions.get(itemId);
		if (!session) return;
		if (data.task === 'downloadProgress') {
			session.lastUpdate = Date.now();
			if (data.percent !== null) session.onProgress?.(data.percent);
			return;
		}

		const { state, error } = data;
		dropSession(itemId, session);
		if (state === 'error' && shouldRetryWithInPageFetch(error) && session.originalUrl && session.retry) {
			statusHandlers.onRetryRequested?.({ itemId, error, session });
			return;
		}

		statusHandlers.onTerminalStatus?.({ itemId, state, error, session });
	});
};
