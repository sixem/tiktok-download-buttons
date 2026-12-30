import { DOM } from '@/content/core/dom';
import { createButton } from '@/content/ui/buttons';
import { itemData } from '@/content/items/data-registry';
import { EXPLORE_HERO, getExplorePost } from '@/content/item-data/explore';
import { extractGridData } from '@/content/item-data/grid';
import { downloadHook } from '@/content/download/flow/download-hook';
import { bindCardButton } from '@/content/modes/shared/card-binding';

export const createGridMode = () => (item, data) => {
	const hero = item.matches(EXPLORE_HERO);
	const videoData = hero ? getExplorePost(item) : itemData.get(item, data);
	if (!videoData?.videoApiId) return false;

	const button = createButton.GRID();
	// Keep the arrow outside TikTok's clickable cover and above its preview.
	if (hero) {
		item.appendChild(button);
		bindCardButton(item, button, () => {
			const post = getExplorePost(item);
			return post?.videoApiId === videoData.videoApiId && post.pageUrl === videoData.pageUrl;
		});
		void downloadHook(button, videoData);
		return true;
	}
	DOM.setStyle(item, { position: 'relative' });

	// Keep hover playback alive on covers in the "You may like" layout.
	const mode = item.querySelector('[mode]')?.getAttribute('mode');
	const cover = mode == null ? item.querySelector('[class*="DivCoverContainer"]') : null;
	(cover || item).appendChild(button);
	bindCardButton(item, button, () =>
		item.querySelector('[mode]')?.getAttribute('mode') === mode
		&& extractGridData(data).pageUrl === videoData.pageUrl);
	void downloadHook(button, videoData);
	return true;
};
