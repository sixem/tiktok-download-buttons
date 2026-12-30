import { DOM } from '@/content/core/dom';
import { createButton } from '@/content/ui/buttons';
import { itemData } from '@/content/items/data-registry';
import { extractGridData } from '@/content/item-data/grid';
import { downloadHook } from '@/content/download/flow/download-hook';
import { bindCardButton } from '@/content/modes/shared/card-binding';

export const createGridMode = () => (item, data) => {
	const videoData = itemData.get(item, data);
	if (!videoData.videoApiId) return false;

	const pageUrl = videoData.pageUrl;
	const button = createButton.GRID();
	DOM.setStyle(item, { position: 'relative' });

	// Keep hover playback alive on covers in the "You may like" layout.
	const mode = item.querySelector('[mode]')?.getAttribute('mode');
	const cover = mode == null ? item.querySelector('[class*="DivCoverContainer"]') : null;
	(cover || item).appendChild(button);
	bindCardButton(item, button, () =>
		item.querySelector('[mode]')?.getAttribute('mode') === mode
		&& extractGridData(data).pageUrl === pageUrl);
	void downloadHook(button, videoData);
	return true;
};
