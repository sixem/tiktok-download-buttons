// Shared action-button injection primitive.
//
// Keep a viewer action attached across panel replacements.
// - resolve a live slot container
// - initialize button once
// - place/re-place button when DOM mutates
// - stop observing detached content after inactivity

import { isNode } from '@/content/utils';

type AnySlot = unknown;

type InjectActionButtonArgs<TSlot = AnySlot> = {
	owner?: Element;
	resolveSlot: () => TSlot | null;
	button: HTMLElement;
	init: (button: HTMLElement) => void;
	place: (slot: TSlot, button: HTMLElement) => void;
	resolveObserveTarget?: (slot: TSlot | null) => Node | null;
	isButtonAlreadyPresent?: (slot: TSlot, button: HTMLElement) => boolean;
	observerDisconnectMs?: number;
	fadeInDelayMs?: number;
};

const DEFAULT_DISCONNECT_MS = 1E5;
const DEFAULT_FADE_IN_DELAY_MS = 50;

const defaultObserveTarget = (slot: AnySlot): Node | null => {
	if (!slot || typeof slot !== 'object') return null;

	const container = (slot as any).container;
	if (isNode(container)) {
		return (container as any).parentNode || container;
	}

	if (isNode(slot as any)) {
		return ((slot as any).parentNode || slot) as Node;
	}

	return null;
};

export const injectActionButton = <TSlot = AnySlot>({
	owner,
	resolveSlot,
	button,
	init,
	place,
	resolveObserveTarget = defaultObserveTarget,
	isButtonAlreadyPresent,
	observerDisconnectMs = DEFAULT_DISCONNECT_MS,
	fadeInDelayMs = DEFAULT_FADE_IN_DELAY_MS
}: InjectActionButtonArgs<TSlot>) => {
	const ensureInjected = () => {
		const slot = resolveSlot();
		if (!slot) return;

		if (!button.ttIsInitialized) {
			init(button);
			button.ttIsInitialized = true;
		}

		const alreadyPresent = typeof isButtonAlreadyPresent === 'function'
			? isButtonAlreadyPresent(slot, button)
			: button.isConnected;
		if (alreadyPresent) return;

		place(slot, button);
		setTimeout(() => {
			button.style.opacity = '1';
		}, fadeInDelayMs);
	};

	ensureInjected();

	let timer: number | null = null;
	const observeTarget = resolveObserveTarget(resolveSlot());
	if (!observeTarget || !isNode(observeTarget)) return;

	const releaseIfDetached = () => {
		if (observeTarget.isConnected && (!owner || owner.isConnected)) return false;
		observer.disconnect();
		if (timer !== null) clearTimeout(timer);
		if (owner) {
			button.remove();
			owner.removeAttribute('is-downloadable');
		}
		return true;
	};

	const scheduleDisconnect = () => {
		if (timer !== null) {
			clearTimeout(timer);
		}

		timer = setTimeout(() => {
			// Keep repairing controls for as long as their page is still mounted.
			// A video viewer can remain open long after the inactivity interval.
			if (!releaseIfDetached()) scheduleDisconnect();
		}, observerDisconnectMs) as unknown as number;
	};

	const observer = new MutationObserver(() => {
		if (!releaseIfDetached()) ensureInjected();
	});

	observer.observe(observeTarget, {
		childList: true,
		subtree: true
	});
	scheduleDisconnect();
};
