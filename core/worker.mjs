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
import { 解析请求地址, 读取用户标识, 获取访问IP } from '../shared/runtime.mjs';
import { 识别传输, 处理传输 } from './transport.mjs';

export default {
	async fetch(传入请求, 环境绑定) {
		const 请求地址对象 = 解析请求地址(传入请求);
		const 传输 = 识别传输(传入请求, 请求地址对象);
		if (!传输) return 交给面板(传入请求, 环境绑定);
		const { 管理员密码, 用户凭据标识 } = await 读取用户标识(环境绑定);
		if (!管理员密码) return 交给面板(传入请求, 环境绑定);
		const 响应 = await 处理传输(传入请求, 请求地址对象, 环境绑定, 用户凭据标识, 传输);
		return 响应 || 处理无效传输(传入请求, 环境绑定);
	}
};

async function 交给面板(请求, 环境, 公开首页 = false) {
	try {
		// 保留内部回退标记的专用含义，外部请求不能用它跳过常规路由。
		if (!公开首页 && 请求.headers.has('X-Forkedg-Public-Page')) {
			const headers = new Headers(请求.headers);
			headers.delete('X-Forkedg-Public-Page');
			请求 = new Request(请求, { headers });
		}
		if (环境.PANEL) return await 环境.PANEL.fetch(请求);
	} catch {
		// 绑定不可用时只影响管理与订阅，绝不将登录凭据提交给外部地址。
	}
	return new Response('Panel unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
}

function 处理无效传输(请求, 环境) {
	if (请求.body && !请求.body.locked) {
		try { void 请求.body.cancel().catch(() => {}); } catch {}
	}
	if (!环境.URL || !环境.PANEL) {
		return new Response(请求.method === 'HEAD' ? null : 'Not Found', {
			status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
		});
	}
	// 与旧入口一致，只请求公开首页，丢弃原路径、查询、Cookie、Upgrade 和已消费的正文。
	const headers = new Headers({ 'X-Forkedg-Public-Page': '1' });
	if (环境.URL === '1101') {
		const IP = 获取访问IP(请求);
		if (IP !== '未知IP') headers.set('CF-Connecting-IP', IP);
	}
	if (请求.headers.has('User-Agent')) headers.set('User-Agent', 请求.headers.get('User-Agent'));
	return 交给面板(new Request(new URL('/', 请求.url), { headers, cf: 请求.cf }), 环境, true);
}
