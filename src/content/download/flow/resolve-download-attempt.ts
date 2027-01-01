// Download attempt resolution pipeline.
//
// This module is intentionally side-effect free at the call-site level:
// - callers pass resolved inputs (button attrs, DOM URL candidates, runtime flags)
// - this module returns a deterministic decision object used by UI/event wiring
//
// Keeping this logic centralized makes strategy selection easier to test.

import { getWebApiData } from '@/content/api/web-detail';
import { getItemDetailApiData } from '@/content/api/item-detail';
import { discardPreviewUrl } from '@/content/download/state/preview-url-cache';
import { isUsableVideoUrl, matchesPostId } from '@/content/extractors/media-identity';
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

const getWebVideoUrl = (webData: any, apiId: string | null, rejectedUrl?: string) => {
	if (apiId && !matchesPostId(webData, apiId, true)) return null;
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
			if (value !== rejectedUrl && isUsableVideoUrl(value, apiId)) return value;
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
	pageUrl,
	fresh
}: {
	videoData: any;
	apiId: string | null;
	pageUrl: string | null;
	fresh: boolean;
}): Promise<ApiResolution> => {
	let metadata: any = null;
	try {
		const webData = await getWebApiData({ ...videoData, videoApiId: apiId, pageUrl }, fresh);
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
			const itemDetailData = await getItemDetailApiData(apiId, fresh);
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

// Re-resolve the original post. The active viewer and its embedded JSON may
// already belong to another post, or still contain the rejected CDN URL.
export const refreshVideoUrl = async (
	{ videoId, user, pageUrl }: { videoId?: string; user?: string | null; pageUrl?: string | null },
	rejectedUrl: string
) => {
	if (!videoId || !/^\d+$/.test(videoId)) return null;
	discardPreviewUrl(videoId, rejectedUrl);
	try {
		const item = await getItemDetailApiData(videoId, true);
		const url = getWebVideoUrl(item, videoId, rejectedUrl);
		if (url) return url;
	} catch { /* Try fresh page metadata below. */ }

	const page = /^https:\/\/(?:www\.)?tiktok\.com\/@[\w.-]+\/video\/(\d+)(?:[/?#]|$)/i.exec(pageUrl || '');
	try {
		const data = await getWebApiData({
			videoApiId: videoId,
			user: /^[\w.-]+$/.test(user || '') ? user : null,
			pageUrl: page?.[1] === videoId ? page[0].split(/[?#]/)[0] : null
		}, true);
		return getWebVideoUrl(data, videoId, rejectedUrl);
	} catch {
		return null;
	}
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
	const domUrl = candidates.domVideoUrl || null;
	const domIsBlob = isBlobUrl(domUrl);
	const getPreview = () => [candidates.previewCachedUrl, candidates.previewWaitedUrl]
		.find(url => isUsableVideoUrl(url, attrs.apiId));

	// The first pass already tried both endpoints. If hover supplied a usable
	// source, keep the original metadata and avoid a second round of requests.
	const apiResolution = candidates.previewWaitAttempted && (isUsableVideoUrl(domUrl, attrs.apiId) || getPreview())
		? null
		: await resolveApiSource({
			videoData, apiId: attrs.apiId, pageUrl: attrs.pageUrl, fresh: candidates.previewWaitAttempted
		});

	let videoUrl: string | null = null;
	let source: DownloadAttemptSource = null;
	let needsPreviewWait = false;
	let blockedReason: 'firefox-blob' | null = null;

	if (apiResolution?.videoUrl) {
		videoUrl = apiResolution.videoUrl;
		source = apiResolution.source;
	} else if (isUsableVideoUrl(domUrl, attrs.apiId)) {
		videoUrl = domUrl;
		source = 'dom';
	}

	const preview = !videoUrl && getPreview();
	if (preview) {
		videoUrl = preview;
		source = 'preview-cache';
	}

	if (!videoUrl && attrs.apiId && !candidates.previewWaitAttempted) {
		needsPreviewWait = true;
	}

	if (!videoUrl && !needsPreviewWait && domIsBlob) {
		if (env.chromium) {
			videoUrl = domUrl;
			source = 'dom-blob';
		} else {
			blockedReason = 'firefox-blob';
		}
	}

	const apiData = mergeMetadata(previousMetadata, apiResolution?.apiData);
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
