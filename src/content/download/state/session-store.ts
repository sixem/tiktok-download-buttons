// Pending download session store.
//
// This module keeps long-lived download bookkeeping out of the coordinator:
// - tracks in-flight sessions by browser `itemId`
// - cleans up object URLs and timers
// - listens for `downloadStatus` events from the service worker

import { TTDB } from '@/content/core/state';
import { PENDING_DOWNLOAD } from '@/content/download/constants';
import { isDownloadUpdate, isRejectedLink } from '@/content/download/state/messages';
import type { DownloadToastPresenter } from '@/content/download/ui/toast-presenter';

export type VideoRetry = (reason: 'manual' | 'expired' | 'blocked') => Promise<void>;

export type PendingDownloadSession = {
	objectUrl: string | null;
	lastUpdate: number;
	presenter: DownloadToastPresenter;
	terminalTag: string | null;
	retry: VideoRetry;
	revokeTimerId: number | null;
};

const globalState = globalThis as any;

// Store on `globalThis` so hot reload/content reinjection can keep state.
const pendingDownloadSessions: Map<number, PendingDownloadSession> = globalState.__ttdbPendingDownloadObjectUrls || new Map();

globalState.__ttdbPendingDownloadObjectUrls = pendingDownloadSessions;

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
	session.presenter.unbind();
	clearSessionResources(session);
	pendingDownloadSessions.delete(itemId);
};

const expireSession = (itemId: number, session: PendingDownloadSession) => {
	dropSession(itemId, session);
	session.presenter.showUnconfirmed(session.terminalTag);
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
	pending.presenter.bind(itemId);
	prunePendingDownloadSessions('register');
};

export const ensureDownloadStatusListener = () => {
	if (globalState.__ttdbDownloadStatusListenerInstalled) return;
	globalState.__ttdbDownloadStatusListenerInstalled = true;

	chrome.runtime.onMessage.addListener((data) => {
		if (!isDownloadUpdate(data)) return;
		const { itemId } = data;
		const session = pendingDownloadSessions.get(itemId);
		if (!session) return;
		if (data.task === 'downloadProgress') {
			session.lastUpdate = Date.now();
			session.presenter.onNativeUpdate(data, !!session.objectUrl || session.terminalTag === 'ZIP');
			return;
		}

		const { state, error } = data;
		dropSession(itemId, session);
		const { presenter, terminalTag: tag } = session;
		if (error === 'STATUS_UNAVAILABLE') {
			presenter.showUnconfirmed(tag);
			return;
		}
		if (state === 'error' && error === 'RETRY_STALLED' && !presenter.signal.aborted) {
			void session.retry('manual');
			return;
		}
		if (state === 'error' && isRejectedLink(error) && !presenter.signal.aborted) {
			void session.retry('blocked');
			return;
		}

		presenter.showTerminalStatus({ itemId, isComplete: state === 'complete', error, tag });
	});
};
