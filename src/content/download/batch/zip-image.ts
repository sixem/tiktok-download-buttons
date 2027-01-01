// Read one slide at a time. The extension worker is only needed if the CDN
// rejects page-origin fetches. Both paths share the idle timer and cancellation.
const readViaExtension = (url: string, signal: AbortSignal, append: (chunk: Uint8Array) => void) =>
	new Promise<void>((resolve, reject) => {
		const port = chrome.runtime.connect({ name: 'ttdb-zip-image' });
		const close = () => {
			port.disconnect();
			reject(new Error('NETWORK_FAILED'));
		};
		signal.addEventListener('abort', close, { once: true });
		port.onDisconnect.addListener(() => {
			void chrome.runtime.lastError;
			reject(new Error('NETWORK_FAILED'));
		});
		port.onMessage.addListener(message => {
			if (message.chunk) {
				try {
					append(Uint8Array.from(atob(message.chunk), char => char.charCodeAt(0)));
					return;
				} catch (error) { reject(error); }
			} else if (message.done) resolve();
			else reject(new Error(message.error));
			signal.removeEventListener('abort', close);
			port.disconnect();
		});
		port.postMessage(url);
	});

export const fetchZipImage = async (url: string, parent: AbortSignal, onBytes: (count: number) => void) => {
	parent.throwIfAborted();
	const controller = new AbortController();
	const { signal } = controller;
	const abort = () => controller.abort();
	parent.addEventListener('abort', abort, { once: true });
	let timer = setTimeout(abort, 60_000);
	let size = 0;
	const chunks: BlobPart[] = [];
	const append = (chunk: Uint8Array<ArrayBuffer>) => {
		if (!chunk.length) return;
		size += chunk.length;
		if (size > 32 * 1024 * 1024) throw new Error('FILE_TOO_LARGE');
		chunks.push(chunk);
		clearTimeout(timer);
		timer = setTimeout(abort, 60_000);
		onBytes(size);
	};
	try {
		let response: Response;
		try {
			response = await fetch(url, { signal, credentials: 'omit' });
		} catch (error) {
			if (signal.aborted || !chrome.runtime.connect) throw error;
			await readViaExtension(url, signal, append);
			return new Blob(chunks);
		}
		if ([401, 403, 410].includes(response.status)) throw new Error('EXPIRED');
		if (!response.ok || !response.body) throw new Error('IMAGE_UNAVAILABLE');
		if (response.status === 206) throw new Error('INVALID_IMAGE');
		const reader = response.body.getReader();
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			append(value);
		}
		if (!response.headers.get('content-encoding') && Number(response.headers.get('content-length')) > size) {
			throw new Error('INVALID_IMAGE');
		}
		return new Blob(chunks);
	} catch (error) {
		if (signal.aborted) throw new Error('NETWORK_TIMEOUT');
		if (error instanceof TypeError) throw new Error('NETWORK_FAILED');
		throw error;
	} finally {
		clearTimeout(timer);
		parent.removeEventListener('abort', abort);
		controller.abort();
	}
};
