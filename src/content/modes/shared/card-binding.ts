// Reuse the app observer for virtualized cards. A recycled card must release
// its old button before the next idle scan, even if the new post isn't ready.
import { detachPreviewCapture } from '@/content/download/flow/preview-button-interactivity';

const bindings = new WeakMap<Element, { button: HTMLElement; current: () => boolean }>();

export const isCurrentCardButton = (card: Element, button: HTMLElement) => {
	const binding = bindings.get(card);
	return binding?.button === button && card.isConnected && card.contains(button) && binding.current();
};

export const bindCardButton = (card: Element, button: HTMLElement, current: () => boolean) => {
	bindings.set(card, { button, current });
	card.setAttribute('is-downloadable', 'true');
	button.ttdbItem = card;
	button.setAttribute('role', 'button');
	button.setAttribute('aria-label', 'Download');
	button.tabIndex = 0;

	// A click can arrive in the same task as the DOM change, before observers run.
	button.addEventListener('click', (event) => {
		if (isCurrentCardButton(card, button)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	}, true);
	button.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat) button.click();
	});
	button.style.opacity = '1';
};

export const invalidateStaleCard = (card: Element) => {
	const binding = bindings.get(card);
	if (!binding || (card.contains(binding.button) && binding.current())) return false;
	bindings.delete(card);
	detachPreviewCapture(card);
	binding.button.remove();
	card.removeAttribute('is-downloadable');
	return true;
};
