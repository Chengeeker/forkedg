/*!
 * forkedg - modified version of the upstream edgetunnel project.
 * Upstream source: https://github.com/cmliu/edgetunnel
 * Fork modifications and additions by Chengeeker, 2026-09-30 and 2026-10-02.
 * 中文内部命名整理：Chengeeker，2026-11-03。
 * TCP 转发及上下行队列重构：Chengeeker，2026-12-16。
 * 独立部署转发 Worker 和管理订阅服务：Chengeeker，2026-12-16。
 *
 * This file is distributed under the GNU General Public License, version 2.
 * See the LICENSE file in the repository for the complete license text.
 */
import { 解析请求地址, 用户标识格式正则 } from '../shared/runtime.mjs';
import { 识别传输, 处理传输 } from './transport.mjs';
import { cloudSubscription } from './cloud-subscription.mjs';

// 转发优先。只有单独配置 SUB_KEY 和 SUB_KV 时才提供桌面端上传的订阅副本。
export default {
	async fetch(request, env) {
		const url = 解析请求地址(request);
		const transport = 识别传输(request, url);
		const uuid = env.UUID || env.uuid;
		if (transport && typeof uuid === 'string' && 用户标识格式正则.test(uuid)) {
			const response = await 处理传输(request, url, env, uuid.toLowerCase(), transport);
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
	}
};
