// Entry point for the content script bootstrap sequence.
import { TTDB, SPLASH } from '@/content/core/state';
import { setupLogging } from '@/content/core/logging';
import { setupUtils } from '@/content/utils/setup';
import { setupExpressions } from '@/content/extractors/expressions';
import { setupActiveDownloads } from '@/content/ui/active-downloads';
import { setupSplash } from '@/content/ui/splash';
import { setupAssetPickerModal } from '@/content/ui/asset-picker-modal';
import { setupAutoplayPreviewCapture } from '@/content/download/state/autoplay-preview-capture';
import { watchApp } from '@/content/observe';

export const bootstrap = () => {
	// Keep bootstrap idempotent so repeated content-script initialization does not
	// stack observers, timers, or global event listeners.
	if (TTDB.__ttdbBootstrapped) return;
	TTDB.__ttdbBootstrapped = true;

	setupLogging();
	setupUtils();
	setupExpressions();
	setupActiveDownloads();
	setupSplash();
	setupAssetPickerModal();
	setupAutoplayPreviewCapture();

	watchApp();
	SPLASH.create();
};
