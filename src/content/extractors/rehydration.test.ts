import { beforeEach, expect, it, vi } from 'vitest';
import { UTIL } from '@/content/core/state';
import { setupObjectUtils } from '@/content/utils/data/object';
import { extractWebappDetail } from './rehydration';

const id = '7300000000000000123';
const post = { id, author: 'creator', video: { id } };

beforeEach(() => {
	vi.restoreAllMocks();
	setupObjectUtils();
});

it('reads known detail and module layouts without a recursive page search', () => {
	const search = vi.spyOn(UTIL, 'traverseObj');
	const detail = { statusCode: 10216, itemInfo: { itemStruct: post } };
	const scope = { 'webapp.video-detail': detail };
	expect(extractWebappDetail({ __DEFAULT_SCOPE__: scope }, id)).toEqual({ status: 10216, webappDetail: post });
	expect(extractWebappDetail({ ItemModule: { [id]: post } }, id).webappDetail).toBe(post);
	expect(search).not.toHaveBeenCalled();
});

it('rejects conflicting IDs and unrelated nested posts', () => {
	const other = { id: '456', video: { id: '456' } };
	const conflict = { id, video: other.video };
	expect(extractWebappDetail({ ItemModule: { [id]: conflict } }, id).webappDetail).toBeNull();
	expect(extractWebappDetail({ id, itemStruct: other }, id).webappDetail).toBeNull();
	expect(extractWebappDetail({ data: { posts: [conflict, other, post] } }, id).webappDetail).toBe(post);
});

it('still finds older nested video details and ignores stale status from a different post', () => {
	const detail = { statusCode: 10216, itemInfo: { itemStruct: { id: '456', video: {} } } };
	const data = { nested: { 'webapp.video-detail': detail }, items: [{ itemStruct: post }] };
	expect(extractWebappDetail(data, id)).toEqual({ status: 0, webappDetail: post });
});
