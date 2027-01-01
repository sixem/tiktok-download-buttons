import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getWebApiDataMock: vi.fn(),
	getItemDetailApiDataMock: vi.fn(),
	getFileNameTemplateMock: vi.fn()
}));

vi.mock('@/content/api/web-detail', () => ({
	getWebApiData: mocks.getWebApiDataMock
}));

vi.mock('@/content/api/item-detail', () => ({
	getItemDetailApiData: mocks.getItemDetailApiDataMock
}));

vi.mock('@/content/download/filename', () => ({
	getFileNameTemplate: mocks.getFileNameTemplateMock
}));

import { refreshVideoUrl, resolveDownloadAttempt } from '@/content/download/flow/resolve-download-attempt';

describe('resolveDownloadAttempt', () => {
	beforeEach(() => {
		mocks.getWebApiDataMock.mockReset();
		mocks.getItemDetailApiDataMock.mockReset();
		mocks.getFileNameTemplateMock.mockReset();
	});

	it('bypasses stale document metadata and discards expired, rejected and mismatched URLs on refresh', async () => {
		const rejected = 'https://v.tiktokcdn.com/bad.mp4';
		const fresh = 'https://v.tiktokcdn.com/good.mp4?item_id=123';
		mocks.getItemDetailApiDataMock.mockResolvedValue({ video: { playAddr: [rejected] } });
		mocks.getWebApiDataMock.mockResolvedValue({ id: '123', video: { playAddr: [
			'https://v.tiktokcdn.com/wrong.mp4?item_id=456', 'https://v.tiktokcdn.com/old.mp4?expire=1', fresh
		] } });
		const url = await refreshVideoUrl({ videoId: '123', pageUrl: 'https://www.tiktok.com/@other/video/456' }, rejected);
		expect(url).toBe(fresh);
		expect(mocks.getWebApiDataMock).toHaveBeenCalledWith(expect.objectContaining({ videoApiId: '123', pageUrl: null }), true);
	});

	it('prefers the web API URL when available', async () => {
		mocks.getWebApiDataMock.mockResolvedValue({
			video: {
				playAddr: ['https://cdn.example.com/api.mp4']
			}
		});

		const result = await resolveDownloadAttempt({
			videoData: { user: 'creator' },
			attrs: {
				filename: 'video.mp4',
				apiId: '123',
				url: null,
				pageUrl: 'https://www.tiktok.com/@creator/video/123'
			},
			env: { chromium: true },
			nameTemplate: false,
			candidates: {
				domVideoUrl: 'https://cdn.example.com/dom.mp4',
				previewCachedUrl: 'https://cdn.example.com/preview.mp4',
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(result.videoUrl).toBe('https://cdn.example.com/api.mp4');
		expect(result.source).toBe('web-api');
		expect(result.needsPreviewWait).toBe(false);
	});

	it('falls back to the item-detail API when the web API throws', async () => {
		mocks.getWebApiDataMock.mockRejectedValue(new Error('blocked'));
		mocks.getItemDetailApiDataMock.mockResolvedValue({
			video: {
				downloadAddr: {
					urlList: ['https://cdn.example.com/item-detail.mp4']
				}
			}
		});

		const result = await resolveDownloadAttempt({
			videoData: {},
			attrs: {
				filename: 'video.mp4',
				apiId: '123',
				url: null,
				pageUrl: null
			},
			env: { chromium: true },
			nameTemplate: false,
			candidates: {
				domVideoUrl: null,
				previewCachedUrl: null,
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(result.videoUrl).toBe('https://cdn.example.com/item-detail.mp4');
		expect(result.source).toBe('item-detail-api');
	});

	it('tries item-detail when web metadata has no usable media URL', async () => {
		mocks.getWebApiDataMock.mockResolvedValue({ video: { playAddr: ['javascript:bad'] } });
		mocks.getItemDetailApiDataMock.mockResolvedValue({ video: { playAddr: ['https://cdn.example.com/item.mp4'] } });
		const result = await resolveDownloadAttempt({
			videoData: {}, attrs: { filename: 'video.mp4', apiId: '123', url: null, pageUrl: null },
			env: { chromium: true }, nameTemplate: false,
			candidates: { domVideoUrl: null, previewCachedUrl: null, previewWaitedUrl: null, previewWaitAttempted: false }
		});
		expect(result.source).toBe('item-detail-api');
		expect(result.videoUrl).toBe('https://cdn.example.com/item.mp4');
	});

	it('keeps verified metadata for naming when the video URL comes from the page', async () => {
		const metadata = { author: { uniqueId: 'creator' }, desc: 'A caption' };
		mocks.getWebApiDataMock.mockResolvedValue(metadata);
		mocks.getItemDetailApiDataMock.mockRejectedValue(new Error('unavailable'));
		mocks.getFileNameTemplateMock.mockReturnValue('creator - A caption.mp4');
		const videoData = { user: 'creator' };
		const result = await resolveDownloadAttempt({
			videoData, attrs: { filename: 'fallback.mp4', apiId: '123', url: null, pageUrl: null },
			env: { chromium: true }, nameTemplate: '{uploader} - {desc}',
			candidates: { domVideoUrl: 'https://cdn.example.com/video.mp4', previewCachedUrl: null, previewWaitedUrl: null, previewWaitAttempted: false }
		});
		expect(result.source).toBe('dom');
		expect(mocks.getFileNameTemplateMock).toHaveBeenCalledWith(videoData, metadata, '{uploader} - {desc}');
		expect(result.filename).toBe('creator - A caption.mp4');
	});

	it('skips malformed, expired and mismatched API URLs and uses a later valid URL', async () => {
		mocks.getWebApiDataMock.mockResolvedValue({ video: {
			playAddr: { urlList: { broken: true } },
			downloadAddr: ['', 'https://', 'https://cdn.example.com/clip.mp4?expire=1',
				'https://cdn.example.com/clip.mp4?item_id=456', 'https://cdn.example.com/valid.mp4']
		} });
		const result = await resolveDownloadAttempt({
			videoData: {}, attrs: { filename: 'video.mp4', apiId: '123', url: null, pageUrl: null },
			env: { chromium: true }, nameTemplate: false,
			candidates: { domVideoUrl: null, previewCachedUrl: null, previewWaitedUrl: null, previewWaitAttempted: false }
		});
		expect(result.source).toBe('web-api');
		expect(result.videoUrl).toBe('https://cdn.example.com/valid.mp4');
		expect(mocks.getItemDetailApiDataMock).not.toHaveBeenCalled();
	});

	it('signals preview wait when no URL is resolved yet but an apiId exists', async () => {
		mocks.getWebApiDataMock.mockResolvedValue(null);

		const result = await resolveDownloadAttempt({
			videoData: {},
			attrs: {
				filename: 'video.mp4',
				apiId: '123',
				url: null,
				pageUrl: null
			},
			env: { chromium: true },
			nameTemplate: false,
			candidates: {
				domVideoUrl: null,
				previewCachedUrl: null,
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(result.videoUrl).toBeNull();
		expect(result.source).toBeNull();
		expect(result.needsPreviewWait).toBe(true);
	});

	it('uses a cached preview URL before waiting again', async () => {
		mocks.getWebApiDataMock.mockResolvedValue(null);

		const result = await resolveDownloadAttempt({
			videoData: {},
			attrs: {
				filename: 'video.mp4',
				apiId: '123',
				url: null,
				pageUrl: null
			},
			env: { chromium: true },
			nameTemplate: false,
			candidates: {
				domVideoUrl: null,
				previewCachedUrl: 'https://cdn.example.com/preview.mp4',
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(result.videoUrl).toBe('https://cdn.example.com/preview.mp4');
		expect(result.source).toBe('preview-cache');
		expect(result.needsPreviewWait).toBe(false);
	});

	it('allows blob URLs on chromium when no better URL exists', async () => {
		mocks.getWebApiDataMock.mockResolvedValue(null);

		const result = await resolveDownloadAttempt({
			videoData: {},
			attrs: {
				filename: 'video.mp4',
				apiId: null,
				url: null,
				pageUrl: null
			},
			env: { chromium: true },
			nameTemplate: false,
			candidates: {
				domVideoUrl: 'blob:https://www.tiktok.com/123',
				previewCachedUrl: null,
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(result.videoUrl).toBe('blob:https://www.tiktok.com/123');
		expect(result.source).toBe('dom-blob');
		expect(result.blockedReason).toBeNull();
	});

	it('blocks blob-only downloads on non-chromium runtimes', async () => {
		mocks.getWebApiDataMock.mockResolvedValue(null);

		const result = await resolveDownloadAttempt({
			videoData: {},
			attrs: {
				filename: 'video.mp4',
				apiId: null,
				url: null,
				pageUrl: null
			},
			env: { chromium: false },
			nameTemplate: false,
			candidates: {
				domVideoUrl: 'blob:https://www.tiktok.com/123',
				previewCachedUrl: null,
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(result.videoUrl).toBeNull();
		expect(result.source).toBeNull();
		expect(result.blockedReason).toBe('firefox-blob');
	});

	it('uses the naming template result when provided', async () => {
		mocks.getWebApiDataMock.mockResolvedValue({
			video: {
				playAddr: ['https://cdn.example.com/api.mp4']
			}
		});
		mocks.getFileNameTemplateMock.mockReturnValue('templated-name.mp4');

		const result = await resolveDownloadAttempt({
			videoData: { user: 'creator' },
			attrs: {
				filename: 'fallback.mp4',
				apiId: '123',
				url: null,
				pageUrl: null
			},
			env: { chromium: true },
			nameTemplate: '{uploader}',
			candidates: {
				domVideoUrl: null,
				previewCachedUrl: null,
				previewWaitedUrl: null,
				previewWaitAttempted: false
			}
		});

		expect(mocks.getFileNameTemplateMock).toHaveBeenCalled();
		expect(result.filename).toBe('templated-name.mp4');
	});

	it('uses a newly captured preview with the first lookup’s metadata without another network round trip', async () => {
		const previousMetadata = { author: 'creator', desc: 'Caption' };
		const preview = 'https://cdn.example.com/preview.mp4?item_id=123';
		const result = await resolveDownloadAttempt({
			previousMetadata, videoData: {}, attrs: { filename: '123.mp4', apiId: '123', url: null, pageUrl: null },
			env: { chromium: false }, nameTemplate: '{uploader} - {desc}',
			candidates: { domVideoUrl: 'blob:video', previewCachedUrl: null, previewWaitedUrl: preview, previewWaitAttempted: true }
		});
		expect(result).toMatchObject({ videoUrl: preview, source: 'preview-cache', needsPreviewWait: false });
		expect(mocks.getFileNameTemplateMock).toHaveBeenCalledWith({}, previousMetadata, '{uploader} - {desc}');
		expect(mocks.getWebApiDataMock).not.toHaveBeenCalled();
		expect(mocks.getItemDetailApiDataMock).not.toHaveBeenCalled();
	});

	it('retains creator and caption when the retry supplies only a media URL', async () => {
		mocks.getWebApiDataMock.mockResolvedValue({ author: { uniqueId: '' }, desc: null });
		mocks.getItemDetailApiDataMock.mockResolvedValue({
			video: { playAddr: 'https://cdn.example.com/item.mp4' }, desc: '  '
		});
		await resolveDownloadAttempt({
			previousMetadata: { author: 'creator', desc: 'Original caption' },
			videoData: {}, attrs: { filename: '123.mp4', apiId: '123', url: null, pageUrl: null },
			env: { chromium: false }, nameTemplate: '{uploader} - {desc}',
			candidates: { domVideoUrl: null, previewCachedUrl: null, previewWaitedUrl: null, previewWaitAttempted: true }
		});
		expect(mocks.getWebApiDataMock).toHaveBeenCalledWith(expect.objectContaining({ videoApiId: '123' }), true);
		expect(mocks.getItemDetailApiDataMock).toHaveBeenCalledWith('123', true);
		expect(mocks.getFileNameTemplateMock).toHaveBeenCalledWith({}, expect.objectContaining({
			author: { uniqueId: 'creator' }, desc: 'Original caption'
		}), '{uploader} - {desc}');
	});
});
