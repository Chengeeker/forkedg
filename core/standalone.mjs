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

// 桌面版的云端只负责转发。凭据必须与手机导入的 UUID 相同。
export default {
	async fetch(request, env) {
		const url = 解析请求地址(request);
		const transport = 识别传输(request, url);
		const uuid = env.UUID || env.uuid;
		if (transport && typeof uuid === 'string' && 用户标识格式正则.test(uuid)) {
			const response = await 处理传输(request, url, env, uuid.toLowerCase(), transport);
			if (response) return response;
		}
		if (request.body && !request.body.locked) void request.body.cancel().catch(() => {});
		return new Response(request.method === 'HEAD' ? null : 'Not Found', {
			status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
		});
	}
};
