// Shared types for image batch downloads.
//
// Keeping these contracts small lets the runner, session store, filename helpers,
// and toast presenter evolve independently without reintroducing one large module.

export type {
	DownloadableImageAsset,
	DownloadImageBatchArgs,
	DownloadStartResponse,
	DownloadStatusMessage,
	DownloadLogger as ImageBatchLogger
} from '@/types';

import type { createTransferMeter } from '@/content/download/ui/transfer';

export type BatchSession = {
	cancelled?: boolean;
	onCancel?: () => Promise<void>;
	lastCompletedId?: number;
	lastError?: unknown;
	phases: Map<number, 'paused' | 'saving'>;
	stats?: {
		meter: ReturnType<typeof createTransferMeter>;
		byId: Map<number, number>;
		bytes: number;
	};
	id: string;
	toastId: string;
	total: number;
	completed: number;
	failed: number;
	launchComplete: boolean;
	pendingItemIds: Set<number>;
	stalledItemIds: Set<number>;
	retryItems: Map<number, { refreshed: boolean; retry: (rejected: boolean) => Promise<void> }>;
	lastUpdate: number;
	timeoutId: number | null;
};
