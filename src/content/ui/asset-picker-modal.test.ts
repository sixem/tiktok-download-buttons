// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { openAssetPickerModal } from './asset-picker-modal';
import { assetPickerState } from './asset-picker/state';

it('offers ZIP only for supported pickers and honors the current selection', () => {
	const onPrimary = vi.fn();
	const onZip = vi.fn();
	const assets = ['a', 'b', 'c'].map(id => ({ id, url: `https://example.com/${id}.jpg` }));
	openAssetPickerModal({ assets, onPrimary, onZip });
	const { zipButton, clearAllButton, selectAllButton, grid } = assetPickerState.dom;
	expect(zipButton.hidden).toBe(false);
	clearAllButton.click();
	expect(zipButton.disabled).toBe(true);
	selectAllButton.click();
	grid.querySelector<HTMLButtonElement>('[data-entry-id="b"]').click();
	zipButton.click();
	expect(onZip).toHaveBeenCalledExactlyOnceWith([assets[0], assets[2]]);
	expect(onPrimary).not.toHaveBeenCalled();
	expect(assetPickerState.isOpen).toBe(false);
	openAssetPickerModal({ assets, onPrimary });
	expect(zipButton.hidden).toBe(true);
});
