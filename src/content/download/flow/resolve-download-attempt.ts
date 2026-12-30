// Download attempt resolution pipeline.
//
// This module is intentionally side-effect free at the call-site level:
// - callers pass resolved inputs (button attrs, DOM URL candidates, runtime flags)
// - this module returns a deterministic decision object used by UI/event wiring
//
// Keeping this logic centralized makes strategy selection easier to test.

import { getWebApiData } from '@/content/api/web-detail';
import { getItemDetailApiData } from '@/content/api/item-detail';
import { isUsableVideoUrl } from '@/content/extractors/media-identity';
import { isBlobUrl } from '@/content/utils';
import { getFileNameTemplate } from '@/content/download/filename';

export type DownloadAttemptSource =
	| 'web-api'
	| 'item-detail-api'
	| 'dom'
	| 'preview-cache'
	| 'dom-blob'
	| null;

export type DownloadAttemptAttrs = {
	filename: string | null;
	apiId: string | null;
	url: string | null;
	pageUrl: string | null;
};

export type DownloadAttemptEnv = {
	chromium: boolean;
};

export type DownloadAttemptCandidates = {
	domVideoUrl: string | null;
	previewCachedUrl: string | null;
	previewWaitedUrl: string | null;
	previewWaitAttempted: boolean;
};

type ApiResolution = {
	videoUrl: string | null;
	source: DownloadAttemptSource;
	apiData: any;
};

export type ResolveDownloadAttemptResult = {
	videoUrl: string | null;
	source: DownloadAttemptSource;
	filename: string | null;
	apiData: any;
	needsPreviewWait: boolean;
	blockedReason: 'firefox-blob' | null;
};

const getWebVideoUrl = (webData: any, apiId: string | null) => {
	const video = webData?.video ? webData.video : null;
	if (!video) return null;

	const candidates = [
		video.playAddr,
		video.downloadAddr,
		video.playAddrH264,
		video.playAddrBytevc1
	];

	for (const candidate of candidates) {
		const values = typeof candidate === 'string' ? [candidate]
			: Array.isArray(candidate) ? candidate
			: candidate?.urlList || candidate?.url_list || [];
		if (!Array.isArray(values)) continue;
		for (const value of values) {
			if (isUsableVideoUrl(value, apiId)) return value;
		}
	}

	return null;
};

// A media retry may return a URL without the metadata from the first response.
// Preserve populated fields, including author handles returned as plain strings.
const mergeMetadata = (previous, incoming) => {
	if (!incoming || typeof incoming !== 'object') return previous;
	if (!previous) return incoming;
	const populated = (data) => Object.fromEntries(Object.entries(data).filter(([, value]) =>
		value != null && (typeof value !== 'string' || value.trim())));
	const author = (data) => typeof data.author === 'string' ? { uniqueId: data.author } : data.author;
	return {
		...previous,
		...populated(incoming),
		author: { ...author(previous), ...populated(author(incoming) || {}) }
	};
};

// Resolve URL and metadata from API sources when needed.
//
// Try item-detail when the web API fails or returns no usable video URL.
const resolveApiSource = async ({
	videoData,
	apiId,
	pageUrl
}: {
	videoData: any;
	apiId: string | null;
	pageUrl: string | null;
}): Promise<ApiResolution> => {
	let metadata: any = null;
	try {
		const webData = await getWebApiData({
			...videoData,
			...{
				videoApiId: apiId,
				pageUrl
			}
		});
		if (webData && typeof webData === 'object') metadata = webData;
		const webVideoUrl = getWebVideoUrl(webData, apiId);
		if (webVideoUrl) {
			return {
				videoUrl: webVideoUrl,
				source: 'web-api',
				apiData: webData
			};
		}
	} catch (_) {
		// Try item-detail below.
	}
	if (apiId) {
		try {
			const itemDetailData = await getItemDetailApiData(apiId);
			metadata = mergeMetadata(metadata, itemDetailData);
			const itemDetailUrl = getWebVideoUrl(itemDetailData, apiId);
			if (itemDetailUrl) {
				return { videoUrl: itemDetailUrl, source: 'item-detail-api', apiData: metadata };
			}
		} catch (_) {
			// Fall through to unresolved result.
		}
	}

	return {
		videoUrl: null,
		source: null,
		apiData: metadata
	};
};

const resolveFilename = ({
	defaultFilename,
	nameTemplate,
	videoData,
	apiData
}: {
	defaultFilename: string | null;
	nameTemplate: string | false;
	videoData: any;
	apiData: any;
}) => {
	if (!nameTemplate) {
		return defaultFilename;
	}

	return getFileNameTemplate(videoData, apiData || {}, nameTemplate) || defaultFilename;
};

export const resolveDownloadAttempt = async ({
	videoData,
	attrs,
	env,
	nameTemplate,
	candidates,
	previousMetadata = null
}: {
	previousMetadata?: unknown;
	videoData: any;
	attrs: DownloadAttemptAttrs;
	env: DownloadAttemptEnv;
	nameTemplate: string | false;
	candidates: DownloadAttemptCandidates;
}): Promise<ResolveDownloadAttemptResult> => {
	const apiResolution = await resolveApiSource({
		videoData,
		apiId: attrs.apiId,
		pageUrl: attrs.pageUrl
	});

	const domUrl = candidates.domVideoUrl || null;
	const domIsBlob = isBlobUrl(domUrl);
	const domIsHttp = isUsableVideoUrl(domUrl, attrs.apiId);

	let videoUrl: string | null = null;
	let source: DownloadAttemptSource = null;
	let needsPreviewWait = false;
	let blockedReason: 'firefox-blob' | null = null;

	if (apiResolution.videoUrl) {
		videoUrl = apiResolution.videoUrl;
		source = apiResolution.source;
	} else if (domIsHttp) {
		videoUrl = domUrl;
		source = 'dom';
	}

	if (!videoUrl && isUsableVideoUrl(candidates.previewCachedUrl, attrs.apiId)) {
		videoUrl = candidates.previewCachedUrl;
		source = 'preview-cache';
	}

	// Preview wait is a caller-managed UX step. The pipeline only signals whether it should run.
	if (!videoUrl && attrs.apiId && !candidates.previewWaitAttempted) {
		needsPreviewWait = true;
	}

	if (!videoUrl && isUsableVideoUrl(candidates.previewWaitedUrl, attrs.apiId)) {
		videoUrl = candidates.previewWaitedUrl;
		source = 'preview-cache';
	}

	if (!videoUrl && !needsPreviewWait && domIsBlob) {
		if (env.chromium) {
			videoUrl = domUrl;
			source = 'dom-blob';
		} else {
			blockedReason = 'firefox-blob';
		}
	}

	const apiData = mergeMetadata(previousMetadata, apiResolution.apiData);
	const filename = resolveFilename({
		defaultFilename: attrs.filename,
		nameTemplate,
		videoData,
		apiData
	});

	return {
		videoUrl,
		source,
		filename: filename || attrs.filename,
		apiData,
		needsPreviewWait,
		blockedReason
	};
};
