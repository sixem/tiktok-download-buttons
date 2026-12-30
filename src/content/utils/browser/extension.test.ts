import { afterEach, expect, it, vi } from 'vitest';
import { getRuntimeInfo } from './extension';

afterEach(() => vi.unstubAllGlobals());

it('shares a runtime lookup and retries after a transient extension error', async () => {
	const sendMessage = vi.fn()
		.mockImplementationOnce((_, reply) => reply({ success: false }))
		.mockImplementationOnce((_, reply) => reply({ success: true, isFirefox: true }));
	vi.stubGlobal('chrome', { runtime: { sendMessage } });
	const first = getRuntimeInfo();
	expect(getRuntimeInfo()).toBe(first);
	await expect(first).rejects.toThrow('Runtime info is unavailable');
	await expect(getRuntimeInfo()).resolves.toEqual({ isFirefox: true, isChromium: false });
	await getRuntimeInfo();
	expect(sendMessage).toHaveBeenCalledTimes(2);
});
