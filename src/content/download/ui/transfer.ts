// A short moving average smooths bursty transfers. Do not invent an ETA
// until we know the byte total or have finished at least one image.
export const createTransferMeter = () => {
	let last = performance.now();
	let previous = 0;
	let speed = 0;
	let started = last;
	let label = '';

	const reset = (received = 0) => {
		started = last = performance.now();
		previous = Number.isFinite(received) ? received : 0;
		speed = 0;
		label = '';
	};
	const update = (received: number, total?: number, completed = 0, count = 0) => {
		if (!Number.isFinite(received) || received < 0) return label;
		if (received < previous) reset();
		const now = performance.now();
		const elapsed = (now - last) / 1000;
		if (elapsed < 0.4) return label;
		const sample = (received - previous) / elapsed;
		last = now;
		previous = received;
		speed = speed ? speed * 0.65 + sample * 0.35 : sample;
		if (!speed) return '';
		const seconds = total > received ? (total - received) / speed
			: completed && count > completed ? (now - started) / 1000 * (count - completed) / completed : 0;
		const rate = speed >= 1048576 ? `${(speed / 1048576).toFixed(1)} MB/s`
			: `${Math.max(1, Math.round(speed / 1024))} KB/s`;
		const eta = seconds >= 3600 ? `${Math.ceil(seconds / 3600)}h`
			: seconds >= 60 ? `${Math.ceil(seconds / 60)}m` : `${Math.ceil(seconds)}s`;
		label = seconds ? `${rate} · ${eta} left` : rate;
		return label;
	};
	return { update, reset };
};

export const downloadError = (reason: unknown) => {
	const code = String(reason || '');
	switch (code) {
		case 'USER_CANCELED': return 'Download cancelled';
		case 'USER_SHUTDOWN':
		case 'CRASH':
		case 'interrupted': return 'Download interrupted';
		case 'FILE_FAILED':
		case 'FILE_TRANSIENT_ERROR': return 'Could not write file';
		case 'FILE_NO_SPACE': return 'Not enough disk space';
		case 'FILE_NAME_TOO_LONG': return 'Filename too long';
		case 'FILE_ACCESS_DENIED': return 'Folder access denied';
		case 'FILE_BLOCKED':
		case 'FILE_SECURITY_CHECK_FAILED':
		case 'FILE_VIRUS_INFECTED': return 'Browser blocked the file';
		case 'FILE_TOO_LARGE': return 'File too large';
		case 'NETWORK_TIMEOUT': return 'Connection timed out';
		case 'NETWORK_DISCONNECTED': return 'Connection lost';
		case 'SERVER_UNAUTHORIZED':
		case 'SERVER_FORBIDDEN': return 'TikTok denied access';
		case 'SERVER_FAILED': return 'TikTok server error';
		case 'SERVER_CERT_PROBLEM': return 'Secure connection failed';
		case 'SERVER_BAD_CONTENT': return 'Invalid media response';
		case 'INVALID_VIDEO': return 'Invalid or incomplete video';
		case 'EXPIRED': return 'Image link expired';
		case 'IMAGE_UNAVAILABLE': return 'Image unavailable';
		case 'INVALID_IMAGE': return 'Invalid or incomplete image';
		case 'ZIP_TOO_LARGE': return 'Select fewer images';
		case 'STATUS_UNAVAILABLE': return 'Check browser downloads';
		case 'NETWORK_INVALID_REQUEST':
		case 'NETWORK_SERVER_DOWN':
		case 'NETWORK_FAILED': return 'Network request failed';
		case 'START_FAILED': return 'Browser could not start save';
		default: return 'Download failed';
	}
};
