// GPL-2.0. Shared Pages boundary for the desktop app and compatible single-file Workers.
import { 解析请求地址, 用户标识格式正则 } from '../shared/runtime.mjs';
import { 识别传输 } from './transport.mjs';
import { cloudSubscription } from './cloud-subscription.mjs';

// 转发优先。只有单独配置 SUB_KEY 和 SUB_KV 时才提供桌面端上传的订阅副本。
export function desktopFetch(forward) {
	return async function fetch(request, env, ctx) {
		const url = 解析请求地址(request);
		const transport = 识别传输(request, url);
		const uuid = env.UUID || env.uuid;
		if (transport && typeof uuid === 'string' && 用户标识格式正则.test(uuid)) {
			const response = await forward(request, url, env, uuid.toLowerCase(), transport, ctx);
			if (response) return response;
		}
		let subscription;
		if (!transport && url.pathname === '/sub') {
			const valid = typeof uuid === 'string' && 用户标识格式正则.test(uuid);
			subscription = await cloudSubscription(request, url, env, valid ? uuid.toLowerCase() : null);
		}
		if (request.body && !request.body.locked) void request.body.cancel().catch(() => {});
		return subscription ?? new Response(request.method === 'HEAD' ? null : 'Not Found', {
			status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
		});
	};
}
