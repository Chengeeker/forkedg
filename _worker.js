const Version = '2026-10-08 22:23:27';
/*
 * forkedg - modified version of the upstream edgetunnel project.
 * Upstream source: https://github.com/cmliu/edgetunnel
 * Fork modifications and additions by Chengeeker, 2026-09-30 and 2026-10-02.
 * 中文内部命名整理：Chengeeker，2026-11-03。
 *
 * This file is distributed under the GNU General Public License, version 2.
 * See the LICENSE file in the repository for the complete license text.
 */
// 首行 Version 供管理面板读取源码版本；平台接口、配置键和协议字段保留原名。
let 运行配置, 中转域名白名单缓存 = null, 调试日志打印 = false;
let 中转域名白名单 = ['*tapecontent.net', '*cloudatacdn.com', '*loadshare.org', '*cdn-centaurus.com', 'scholar.google.com'];
let 免费家宽节点缓存 = null, 免费家宽节点缓存到期时间 = 0;
let 用户标识派生缓存 = null;
const 管理静态页面地址 = 'https://edt-pages.github.io', 数字版本号 = Number(String(Version).replace(/\D+/g, ''));

// Cloudflare Pages Advanced mode 会自动提供 ASSETS 绑定。合并部署时优先从
// 当前仓库读取面板；没有 ASSETS（例如直接部署为普通 Worker）时回退到外部面板。
async function 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, 本地路径, 远程路径, search = '') {
	const 明确指定外部面板 = String(环境绑定.EDT_PAGES_URL || '').trim();
	if (!明确指定外部面板 && 环境绑定.ASSETS && typeof 环境绑定.ASSETS.fetch === 'function') {
		try {
			const 资源URL = new URL(传入请求.url);
			资源URL.pathname = 本地路径;
			资源URL.search = search;
			const 本地响应 = await 环境绑定.ASSETS.fetch(new Request(资源URL.toString(), {
				method: 'GET',
				headers: 传入请求.headers,
			}));
			if (本地响应.status !== 404) return 本地响应;
		} catch (异常对象) {
			console.warn('读取本地管理页面失败，改用外部面板:', 异常对象?.message || 异常对象);
		}
	}
	return fetch(管理页面地址 + 远程路径 + search);
}

///////////////////////////////////////////////////////全局常量和工具函数///////////////////////////////////////////////
const WS早期数据最大字节 = 8 * 1024, WS早期数据最大头长度 = Math.ceil(WS早期数据最大字节 * 4 / 3) + 4;
const 上行合包目标字节 = 20 * 1024, 上行队列最大字节 = 16 * 1024 * 1024, 上行队列最大条目 = 4096;
const 下行Grain包字节 = 32 * 1024, 下行Grain尾部阈值 = 512, 下行Grain低水位字节 = Math.max(4096, 下行Grain尾部阈值 * 12), 下行Grain最大等待轮次 = 4;
let TCP并发拨号数 = 2, 反代并发拨号数 = 1, 预加载竞速拨号 = false;
///////////////////////////////////////////////////////查杀特征码///////////////////////////////////////////////
const 特征码字典 = [
	(Proxy.name + "IP").toUpperCase(),
	(String.fromCharCode(67, 109) + URL.name[2] + 'i' + URL.name[0]).toLowerCase(),
	String(2407 * 300 - 10).split('').reverse().join('')
];
const 汇聚请求标识 = 'v2rayN/edge' + 'tunnel (https://github.com/' + 特征码字典[1] + '/edge' + 'tunnel)';
///////////////////////////////////////////////////////主程序入口///////////////////////////////////////////////
export default {
	async fetch(传入请求, 环境绑定, 执行上下文) {
		try { return await 处理入口请求(传入请求, 环境绑定, 执行上下文); }
		catch (错误) {
			if (!错误?.存储接口错误) throw 错误;
			return new Response(JSON.stringify({ error: 错误.message }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
		}
	}
};

const 接口存储缓存 = new Map();
function 获取配置存储(环境) {
	if (typeof 环境.KV?.get === 'function') return 环境.KV;
	const 账号 = String(环境.CLOUDFLARE_ACCOUNT_ID || '').trim(), 令牌 = String(环境.CLOUDFLARE_API_TOKEN || '').trim();
	const 指定标识 = String(环境.KV_NAMESPACE_ID || '').trim(), 名称 = String(环境.KV_NAMESPACE_NAME || '').trim();
	if (!账号 || !令牌 || (!指定标识 && !名称)) return 环境.KV;
	const 报错 = 信息 => Object.assign(new Error(信息), { 存储接口错误: true });
	if (!/^[a-f0-9]{32}$/i.test(账号) || (指定标识 && !/^[a-f0-9]{32}$/i.test(指定标识)) || 名称.length > 512) throw 报错('配置存储变量格式无效，请检查账号 ID、KV_NAMESPACE_ID 或 KV_NAMESPACE_NAME。');
	const 缓存键 = JSON.stringify([账号, 令牌, 指定标识, 名称]);
	if (接口存储缓存.has(缓存键)) return 接口存储缓存.get(缓存键);
	async function 请求接口(端点, 方法 = 'GET', 内容) {
		try {
			return await fetch(`https://api.cloudflare.com/client/v4/accounts/${账号}/storage/kv/namespaces${端点}`, {
				method: 方法, headers: { Authorization: `Bearer ${令牌}`, 'Content-Type': 方法 === 'POST' ? 'application/json' : 'text/plain; charset=utf-8' },
				body: 内容, redirect: 'manual', signal: AbortSignal.timeout(15000),
			});
		} catch (_) { throw 报错('配置存储 API 连接失败，请检查网络及 API Token；配置未保存。'); }
	}
	async function 读取结果(响应) {
		let 数据;
		try { 数据 = await 响应.json(); } catch (_) { throw 报错('配置存储 API 返回无效数据；配置未保存。'); }
		if (!响应.ok || 数据?.success !== true) {
			const 错误 = 报错(`配置存储 API 请求失败（HTTP ${响应.status}），请检查 Workers KV Storage 编辑权限及资源是否存在；配置未保存。`);
			错误.重复名称 = Array.isArray(数据?.errors) && 数据.errors.some(项 => 项.code === 10014);
			throw 错误;
		}
		return 数据;
	}
	let 初始化任务 = null;
	async function 获取命名空间() {
		if (!初始化任务) 初始化任务 = (async () => {
			if (指定标识) {
				const 数据 = await 读取结果(await 请求接口(`/${指定标识}`));
				if (String(数据.result?.id || '').toLowerCase() !== 指定标识.toLowerCase()) throw 报错('无法确认原配置存储 ID；不会自动替换原有数据。');
				return 指定标识;
			}
			async function 查找() {
				for (let 页码 = 1; ; 页码++) {
					const 数据 = await 读取结果(await 请求接口(`?per_page=100&page=${页码}`));
					if (!Array.isArray(数据.result)) throw 报错('配置存储清单无效；配置未保存。');
					const 命中 = 数据.result.find(项 => 项.title === 名称);
					if (命中) return 命中.id;
					if (数据.result.length < 100 || 页码 >= 数据.result_info?.total_pages) return null;
				}
			}
			let 标识 = await 查找();
			if (!标识) {
				try { 标识 = (await 读取结果(await 请求接口('', 'POST', JSON.stringify({ title: 名称 })))).result?.id; }
				catch (错误) { if (!错误.重复名称) throw 错误; 标识 = await 查找(); }
			}
			if (!/^[a-f0-9]{32}$/i.test(标识 || '')) throw 报错('未取得有效的配置存储 ID；配置未保存。');
			return 标识;
		})().catch(错误 => { 初始化任务 = null; throw 错误; });
		return 初始化任务;
	}
	const 存储 = {
		async get(键) {
			const 标识 = await 获取命名空间();
			const 响应 = await 请求接口(`/${标识}/values/${encodeURIComponent(键)}`);
			if (响应.status === 404) return null;
			if (!响应.ok) { await 读取结果(响应); throw 报错('配置存储读取失败。'); }
			try { return await 响应.text(); } catch (_) { throw 报错('配置存储读取中断；请重试。'); }
		},
		async put(键, 值) {
			const 标识 = await 获取命名空间();
			await 读取结果(await 请求接口(`/${标识}/values/${encodeURIComponent(键)}`, 'PUT', 值));
		},
	};
	if (接口存储缓存.size >= 8) 接口存储缓存.delete(接口存储缓存.keys().next().value);
	接口存储缓存.set(缓存键, 存储);
	return 存储;
}

async function 处理入口请求(传入请求, 环境绑定, 执行上下文) {
		let 请求URL文本 = 传入请求.url.replace(/%5[Cc]/g, '').replace(/\\/g, '');
		const 请求URL锚点索引 = 请求URL文本.indexOf('#');
		const 请求URL主体部分 = 请求URL锚点索引 === -1 ? 请求URL文本 : 请求URL文本.slice(0, 请求URL锚点索引);
		if (!请求URL主体部分.includes('?') && /%3f/i.test(请求URL主体部分)) {
			const 请求URL锚点部分 = 请求URL锚点索引 === -1 ? '' : 请求URL文本.slice(请求URL锚点索引);
			请求URL文本 = 请求URL主体部分.replace(/%3f/i, '?') + 请求URL锚点部分;
		}
		const 请求地址对象 = new URL(请求URL文本);
		const 自定义管理页面地址 = String(环境绑定.EDT_PAGES_URL || '').trim().replace(/\/+$/, '');
		const 管理页面地址 = 自定义管理页面地址 || 管理静态页面地址;
		const 请求客户端标识 = 传入请求.headers.get('User-Agent') || 'null';
		const 连接升级头 = (传入请求.headers.get('Upgrade') || '').toLowerCase(), 内容类型值 = (传入请求.headers.get('content-type') || '').toLowerCase();
		const 管理员密码 = 环境绑定.ADMIN || 环境绑定.admin || 环境绑定.PASSWORD || 环境绑定.password || 环境绑定.pswd || 环境绑定.TOKEN || 环境绑定.KEY || 环境绑定.UUID || 环境绑定.uuid;
		const 加密秘钥 = 环境绑定.KEY || '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
		const 用户标识格式正则 = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
		const 环境用户标识 = 环境绑定.UUID || 环境绑定.uuid;
		let 用户凭据标识;
		if (环境用户标识 && 用户标识格式正则.test(环境用户标识)) 用户凭据标识 = 环境用户标识.toLowerCase();
		else {
			const 派生输入 = 管理员密码 + 加密秘钥;
			if (用户标识派生缓存?.输入 === 派生输入) 用户凭据标识 = 用户标识派生缓存.标识;
			else {
				const 用户标识派生摘要 = await 计算双重摘要(派生输入);
				用户凭据标识 = [用户标识派生摘要.slice(0, 8), 用户标识派生摘要.slice(8, 12), '4' + 用户标识派生摘要.slice(13, 16), '8' + 用户标识派生摘要.slice(17, 20), 用户标识派生摘要.slice(20)].join('-');
				// 仅保留一份已完成的固定凭据结果，变量变化即重新派生，不跨请求复用异步任务。
				用户标识派生缓存 = { 输入: 派生输入, 标识: 用户凭据标识 };
			}
		}
		const 主机候选集合 = 环境绑定.HOST ? (await 整理成数组(环境绑定.HOST)).map(h => h.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0]) : [请求地址对象.hostname];
		const 首选主机 = 主机候选集合[0];
		const 访问路径 = 请求地址对象.pathname.slice(1).toLowerCase();
		let 是无效传输请求 = false;
		调试日志打印 = ['1', 'true'].includes(环境绑定.DEBUG) || 调试日志打印;
		预加载竞速拨号 = ['1', 'true'].includes(环境绑定.PRELOAD_RACE_DIAL) || 预加载竞速拨号;
		反代并发拨号数 = Math.max(1, Number(环境绑定.PROXY_CONCURRENT_DIAL) || 反代并发拨号数);
		TCP并发拨号数 = Math.max(1, Number(环境绑定.TCP_CONCURRENT_DIAL) || TCP并发拨号数);
		if (!环境绑定.TCP_CONCURRENT_DIAL && TCP并发拨号数 !== 1 && 识别运营商(传入请求) === 'cmcc') TCP并发拨号数 = 1;
		let 默认反代IP = (`${传入请求.cf.colo}.${特征码字典[0]}.${特征码字典[1]}SsSs.nEt`).toLowerCase(), 默认反代兜底 = true;
		if (环境绑定.PROXYIP) {
			const 备用出口集合 = await 整理成数组(环境绑定.PROXYIP);
			默认反代IP = 备用出口集合[Math.floor(Math.random() * 备用出口集合.length)];
			默认反代兜底 = false;
		};
		const 访问IP = 传入请求.headers.get('CF-Connecting-IP') || 传入请求.headers.get('True-Client-IP') || 传入请求.headers.get('X-Real-IP') || 传入请求.headers.get('X-Forwarded-For') || 传入请求.headers.get('Fly-Client-IP') || 传入请求.headers.get('X-Appengine-Remote-Addr') || 传入请求.headers.get('X-Cluster-Client-IP') || '未知IP';
		const [本机标识头, 本机标识键] = 获取本机标识(用户凭据标识);
		if (中转域名白名单缓存 === null) {
			if (环境绑定.GO2SOCKS5) 中转域名白名单 = [...new Set(中转域名白名单.concat(await 整理成数组(环境绑定.GO2SOCKS5)))];
			中转域名白名单缓存 = 中转域名白名单;
		} else 中转域名白名单 = 中转域名白名单缓存;
		if (访问路径 === 'version') {// 版本信息接口
			const 请求UUID = (请求地址对象.searchParams.get('uuid') || '').toLowerCase();
			if (用户标识格式正则.test(请求UUID)) {
				const 目标UUID = String(用户凭据标识).toLowerCase();
				let 请求前8总和 = 0, 目标前8总和 = 0;
				for (let i = 0; i < 8; i++) {
					const 请求码 = 请求UUID.charCodeAt(i);
					请求前8总和 += 请求码 <= 57 ? 请求码 - 48 : 请求码 - 87;
					const 目标码 = 目标UUID.charCodeAt(i);
					目标前8总和 += 目标码 <= 57 ? 目标码 - 48 : 目标码 - 87;
				}
				if (请求前8总和 === 目标前8总和 && 请求UUID.slice(-12) === 目标UUID.slice(-12)) return new Response(JSON.stringify({ Version: 数字版本号 }), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
			}
		} else if (管理员密码 && 连接升级头 === 'websocket') {// WebSocket代理
			const 反代上下文 = await 反代参数获取(请求地址对象, 用户凭据标识, 默认反代IP, 默认反代兜底);
			输出调试信息(`[WebSocket] 命中请求: ${请求地址对象.pathname}${请求地址对象.search}`);
			const 传输响应 = await 处理WS请求(传入请求, 用户凭据标识, 请求地址对象, 反代上下文);
			if (传输响应) return 传输响应;
			是无效传输请求 = true;
		} else if (管理员密码 && !访问路径.startsWith('admin/') && 访问路径 !== 'login' && 传入请求.method === 'POST') {// gRPC/叉HTTP代理
			const 反代上下文 = await 反代参数获取(请求地址对象, 用户凭据标识, 默认反代IP, 默认反代兜底);
			const 命中叉HTTP特征 = !!传入请求.headers.get(本机标识头) || !!请求地址对象.searchParams.get(本机标识键);
			let 传输响应;
			if (!命中叉HTTP特征 && 内容类型值.startsWith('application/grpc')) {
				输出调试信息(`[gRPC] 命中请求: ${请求地址对象.pathname}${请求地址对象.search}`);
				传输响应 = await 处理gRPC请求(传入请求, 用户凭据标识, 反代上下文);
			} else {
				输出调试信息(`[叉HTTP] 命中请求: ${请求地址对象.pathname}${请求地址对象.search}`);
				传输响应 = await 处理叉HTTP请求(传入请求, 用户凭据标识, 反代上下文);
			}
			if (传输响应) return 传输响应;
			是无效传输请求 = true;
		} else {
			if (请求地址对象.protocol === 'http:') return Response.redirect(请求地址对象.href.replace(`http://${请求地址对象.hostname}`, `https://${请求地址对象.hostname}`), 301);
			if (!管理员密码) return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/noADMIN/index.html', '/noADMIN').then(r => { const 报头集合 = new Headers(r.headers); 报头集合.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'); 报头集合.set('Pragma', 'no-cache'); 报头集合.set('Expires', '0'); return new Response(r.body, { status: 404, statusText: r.statusText, headers: 报头集合 }) });
			环境绑定 = { ...环境绑定, KV: 获取配置存储(环境绑定) };
			if (环境绑定.KV && typeof 环境绑定.KV.get === 'function') {
				const 区分大小写访问路径 = 请求地址对象.pathname.slice(1);
				if (区分大小写访问路径 === 加密秘钥 && 加密秘钥 !== '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改') {//快速订阅
					const 查询参数集合 = new URLSearchParams(请求地址对象.search);
					查询参数集合.set('token', await 计算双重摘要(首选主机 + 用户凭据标识));
					return new Response('重定向中...', { status: 302, headers: { 'Location': `/sub?${查询参数集合.toString()}` } });
				} else if (访问路径 === 'login') {//处理登录页面和登录请求
					const 请求会话字段 = 传入请求.headers.get('Cookie') || '';
					const 认证会话值 = 请求会话字段.split(';').find(c => c.trim().startsWith('auth='))?.split('=')[1];
					if (认证会话值 == await 计算双重摘要(请求客户端标识 + 加密秘钥 + 管理员密码)) return new Response('重定向中...', { status: 302, headers: { 'Location': '/admin' } });
					if (传入请求.method === 'POST') {
						const 表单文本 = await 传入请求.text();
						const 查询参数集合 = new URLSearchParams(表单文本);
						const 输入密码 = 查询参数集合.get('password');
						if (输入密码 === (typeof 管理员密码 === 'string' ? 管理员密码.replace(/[\r\n]/g, '') : 管理员密码)) {
							// 密码正确，设置cookie并返回成功标记
							const 响应 = new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							响应.headers.set('Set-Cookie', `auth=${await 计算双重摘要(请求客户端标识 + 加密秘钥 + 管理员密码)}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`);
							return 响应;
						}
					}
					return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/login/index.html', '/login');
				} else if (访问路径 === 'admin' || 访问路径.startsWith('admin/')) {//验证cookie后响应管理页面
					const 请求会话字段 = 传入请求.headers.get('Cookie') || '';
					const 认证会话值 = 请求会话字段.split(';').find(c => c.trim().startsWith('auth='))?.split('=')[1];
					// 没有cookie或cookie错误，跳转到/login页面
					if (!认证会话值 || 认证会话值 !== await 计算双重摘要(请求客户端标识 + 加密秘钥 + 管理员密码)) return new Response('重定向中...', { status: 302, headers: { 'Location': '/login' } });
					if (访问路径 === 'admin/log.json') {// 读取日志内容
						const 读取日志内容 = await 环境绑定.KV.get('log.json') || '[]';
						return new Response(读取日志内容, { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
					} else if (区分大小写访问路径 === 'admin/getCloudflareUsage') {// 查询请求量
						try {
							const Usage_JSON = await 查询平台使用量(请求地址对象.searchParams.get('Email'), 请求地址对象.searchParams.get('GlobalAPIKey'), 请求地址对象.searchParams.get('AccountID'), 请求地址对象.searchParams.get('APIToken'));
							return new Response(JSON.stringify(Usage_JSON, null, 2), { status: 200, headers: { 'Content-Type': 'application/json' } });
						} catch (失败原因) {
							const 错误响应内容 = { msg: '查询请求量失败，失败原因：' + 失败原因.message, error: 失败原因.message };
							return new Response(JSON.stringify(错误响应内容, null, 2), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
						}
					} else if (区分大小写访问路径 === 'admin/getADDAPI') {// 验证优选API
						if (请求地址对象.searchParams.get('url')) {
							const 待验证优选URL = 请求地址对象.searchParams.get('url');
							try {
								new URL(待验证优选URL);
								const 请求优选API内容 = await 请求优选API([待验证优选URL], 请求地址对象.searchParams.get('port') || '443', 本机标识头);
								let 优选API的IP = 请求优选API内容[0].length > 0 ? 请求优选API内容[0] : 请求优选API内容[1];
								优选API的IP = 优选API的IP.map(item => item.replace(/#(.+)$/, (_, remark) => '#' + decodeURIComponent(remark)));
								return new Response(JSON.stringify({ success: true, data: 优选API的IP }, null, 2), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							} catch (失败原因) {
								const 错误响应内容 = { msg: '验证优选API失败，失败原因：' + 失败原因.message, error: 失败原因.message };
								return new Response(JSON.stringify(错误响应内容, null, 2), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							}
						}
						return new Response(JSON.stringify({ success: false, data: [] }, null, 2), { status: 403, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
					} else if (访问路径 === 'admin/check') {// 代理检查
						const 代理协议 = ['socks5', 'http', 'https', 'turn', 'sstp'].find(类型 => 请求地址对象.searchParams.has(类型)) || null;
						if (!代理协议) return new Response(JSON.stringify({ error: '缺少代理参数' }), { status: 400, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
						const 代理参数 = 请求地址对象.searchParams.get(代理协议);
						const 开始时刻 = Date.now();
						let 检测代理响应;
						try {
							const 解析后检测账号 = await 获取SOCKS5账号(代理参数, 获取代理默认端口(代理协议));
							const { username, password, hostname, port } = 解析后检测账号;
							const 完整代理参数 = username && password ? `${username}:${password}@${hostname}:${port}` : `${hostname}:${port}`;
							try {
								const 检测主机 = 'cloudflare.com', 检测端口 = 443, 局部文本编码器 = new TextEncoder(), 局部文本解码器 = new TextDecoder();
								const TCP连接 = 创建请求TCP连接器(传入请求);
								let 字节流连接 = null, 加密字节流连接 = null;
								try {
									字节流连接 = 代理协议 === 'socks5'
										? await 建立认证中转连接(检测主机, 检测端口, new Uint8Array(0), TCP连接, 解析后检测账号)
										: 代理协议 === 'turn'
											? await 建立中继出口连接(解析后检测账号, 检测主机, 检测端口, TCP连接)
											: 代理协议 === 'sstp'
												? await 建立封装流出口连接(解析后检测账号, 检测主机, 检测端口, TCP连接)
												: (代理协议 === 'https' && 是数字主机地址(hostname)
													? await 建立加密中转连接(检测主机, 检测端口, new Uint8Array(0), TCP连接, 解析后检测账号)
													: await 建立隧道中转连接(检测主机, 检测端口, new Uint8Array(0), 代理协议 === 'https', TCP连接, 解析后检测账号));
									if (!字节流连接) throw new Error('无法连接到代理服务器');
									加密字节流连接 = new 安全层客户端(字节流连接, { serverName: 检测主机, insecure: true });
									await 加密字节流连接.handshake();
									await 加密字节流连接.write(局部文本编码器.encode(`GET /cdn-cgi/trace HTTP/1.1\r\nHost: ${检测主机}\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n`));
									let 响应缓存字节 = new Uint8Array(0), 响应头结束索引 = -1, 响应正文长度 = null, 采用分块编码 = false;
									const 最大响应字节 = 64 * 1024;
									while (响应缓存字节.length < 最大响应字节) {
										const value = await 加密字节流连接.read();
										if (!value) break;
										if (value.byteLength === 0) continue;
										响应缓存字节 = 拼接字节数据(响应缓存字节, value);
										if (响应头结束索引 === -1) {
											const crlfcrlf = 响应缓存字节.findIndex((_, i) => i < 响应缓存字节.length - 3 && 响应缓存字节[i] === 0x0d && 响应缓存字节[i + 1] === 0x0a && 响应缓存字节[i + 2] === 0x0d && 响应缓存字节[i + 3] === 0x0a);
											if (crlfcrlf !== -1) {
												响应头结束索引 = crlfcrlf + 4;
												const 报头集合 = 局部文本解码器.decode(响应缓存字节.slice(0, 响应头结束索引));
												const 响应状态行 = 报头集合.split('\r\n')[0] || '';
												const 响应状态匹配 = 响应状态行.match(/HTTP\/\d\.\d\s+(\d+)/);
												const 响应状态码 = 响应状态匹配 ? parseInt(响应状态匹配[1], 10) : NaN;
												if (!Number.isFinite(响应状态码) || 响应状态码 < 200 || 响应状态码 >= 300) throw new Error(`代理检测请求失败: ${响应状态行 || '无效响应'}`);
												const 正文长度匹配 = 报头集合.match(/\r\nContent-Length:\s*(\d+)/i);
												if (正文长度匹配) 响应正文长度 = parseInt(正文长度匹配[1], 10);
												采用分块编码 = /\r\nTransfer-Encoding:\s*chunked/i.test(报头集合);
											}
										}
										if (响应头结束索引 !== -1 && 响应正文长度 !== null && 响应缓存字节.length >= 响应头结束索引 + 响应正文长度) break;
										if (响应头结束索引 !== -1 && 采用分块编码 && 局部文本解码器.decode(响应缓存字节).includes('\r\n0\r\n\r\n')) break;
									}
									if (响应头结束索引 === -1) throw new Error('代理检测响应头过长或无效');
									const 接收响应 = 局部文本解码器.decode(响应缓存字节);
									const ip = 接收响应.match(/(?:^|\n)ip=(.*)/)?.[1];
									const loc = 接收响应.match(/(?:^|\n)loc=(.*)/)?.[1];
									if (!ip || !loc) throw new Error('代理检测响应无效');
									检测代理响应 = { success: true, proxy: 代理协议 + "://" + 完整代理参数, ip, loc, responseTime: Date.now() - 开始时刻 };
								} finally {
									try { 加密字节流连接 ? 加密字节流连接.close() : await 字节流连接?.close?.() } catch (e) { }
								}
							} catch (异常对象) {
								检测代理响应 = { success: false, error: 异常对象.message, proxy: 代理协议 + "://" + 完整代理参数, responseTime: Date.now() - 开始时刻 };
							}
						} catch (失败原因) {
							检测代理响应 = { success: false, error: 失败原因.message, proxy: 代理协议 + "://" + 代理参数, responseTime: Date.now() - 开始时刻 };
						}
						return new Response(JSON.stringify(检测代理响应, null, 2), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
					}

					运行配置 = await 读取config_JSON(环境绑定, 首选主机, 用户凭据标识, 请求客户端标识);

					if (访问路径 === 'admin/init') {// 重置配置为默认值
						try {
							运行配置 = await 读取config_JSON(环境绑定, 首选主机, 用户凭据标识, 请求客户端标识, true);
							执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Init_Config', 运行配置));
							运行配置.init = '配置已重置为默认值';
							return new Response(JSON.stringify(运行配置, null, 2), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
						} catch (失败原因) {
							if (失败原因?.存储接口错误) throw 失败原因;
							const 错误响应内容 = { msg: '配置重置失败，失败原因：' + 失败原因.message, error: 失败原因.message };
							return new Response(JSON.stringify(错误响应内容, null, 2), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
						}
					} else if (传入请求.method === 'POST') {// 处理 KV 操作（POST 请求）
						if (访问路径 === 'admin/config.json') { // 保存config.json配置
							try {
								const newConfig = await 传入请求.json();
								// 验证配置完整性
								if (!newConfig.UUID || !newConfig.HOST) return new Response(JSON.stringify({ error: '配置不完整' }), { status: 400, headers: { 'Content-Type': 'application/json;charset=utf-8' } });

								// 保存到 KV
								await 环境绑定.KV.put('config.json', JSON.stringify(newConfig, null, 2));
								执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Save_Config', 运行配置));
								return new Response(JSON.stringify({ success: true, message: '配置已保存' }), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							} catch (异常对象) {
								if (异常对象?.存储接口错误) throw 异常对象;
								console.error('保存配置失败:', 异常对象);
								return new Response(JSON.stringify({ error: '保存配置失败: ' + 异常对象.message }), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							}
						} else if (访问路径 === 'admin/cf.json') { // 保存cf.json配置
							try {
								const newConfig = await 传入请求.json();
								const CF_JSON = { Email: null, GlobalAPIKey: null, AccountID: null, APIToken: null, UsageAPI: null };
								if (!newConfig.init || newConfig.init !== true) {
									if (newConfig.Email && newConfig.GlobalAPIKey) {
										CF_JSON.Email = newConfig.Email;
										CF_JSON.GlobalAPIKey = newConfig.GlobalAPIKey;
									} else if (newConfig.AccountID && newConfig.APIToken) {
										CF_JSON.AccountID = newConfig.AccountID;
										CF_JSON.APIToken = newConfig.APIToken;
									} else if (newConfig.UsageAPI) {
										CF_JSON.UsageAPI = newConfig.UsageAPI;
									} else {
										return new Response(JSON.stringify({ error: '配置不完整' }), { status: 400, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
									}
								}

								// 保存到 KV
								await 环境绑定.KV.put('cf.json', JSON.stringify(CF_JSON, null, 2));
								执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Save_Config', 运行配置));
								return new Response(JSON.stringify({ success: true, message: '配置已保存' }), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							} catch (异常对象) {
								if (异常对象?.存储接口错误) throw 异常对象;
								console.error('保存配置失败:', 异常对象);
								return new Response(JSON.stringify({ error: '保存配置失败: ' + 异常对象.message }), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							}
						} else if (访问路径 === 'admin/tg.json') { // 保存tg.json配置
							try {
								const newConfig = await 传入请求.json();
								if (newConfig.init && newConfig.init === true) {
									const TG_JSON = { BotToken: null, ChatID: null };
									await 环境绑定.KV.put('tg.json', JSON.stringify(TG_JSON, null, 2));
								} else {
									if (!newConfig.BotToken || !newConfig.ChatID) return new Response(JSON.stringify({ error: '配置不完整' }), { status: 400, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
									await 环境绑定.KV.put('tg.json', JSON.stringify(newConfig, null, 2));
								}
								执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Save_Config', 运行配置));
								return new Response(JSON.stringify({ success: true, message: '配置已保存' }), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							} catch (异常对象) {
								if (异常对象?.存储接口错误) throw 异常对象;
								console.error('保存配置失败:', 异常对象);
								return new Response(JSON.stringify({ error: '保存配置失败: ' + 异常对象.message }), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							}
						} else if (区分大小写访问路径 === 'admin/ADD.txt') { // 保存自定义优选IP
							try {
								const customIPs = await 传入请求.text();
								await 环境绑定.KV.put('ADD.txt', customIPs);// 保存到 KV
								执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Save_Custom_IPs', 运行配置));
								return new Response(JSON.stringify({ success: true, message: '自定义IP已保存' }), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							} catch (异常对象) {
								if (异常对象?.存储接口错误) throw 异常对象;
								console.error('保存自定义IP失败:', 异常对象);
								return new Response(JSON.stringify({ error: '保存自定义IP失败: ' + 异常对象.message }), { status: 500, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
							}
						} else return new Response(JSON.stringify({ error: '不支持的POST请求路径' }), { status: 404, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
					} else if (访问路径 === 'admin/config.json') {// 处理 admin/config.json 请求，返回JSON
						return new Response(JSON.stringify(运行配置, null, 2), { status: 200, headers: { 'Content-Type': 'application/json' } });
					} else if (区分大小写访问路径 === 'admin/ADD.txt') {// 处理 admin/ADD.txt 请求，返回本地优选IP
						let 本地优选IP = await 环境绑定.KV.get('ADD.txt') || 'null';
						if (本地优选IP == 'null') 本地优选IP = (await 生成随机IP(传入请求, 运行配置.优选订阅生成.本地IP库.随机数量, 运行配置.优选订阅生成.本地IP库.指定端口))[1];
						return new Response(本地优选IP, { status: 200, headers: { 'Content-Type': 'text/plain;charset=utf-8', 'asn': 传入请求.cf.asn } });
					} else if (访问路径 === 'admin/cf.json') {// CF配置文件
						return new Response(JSON.stringify(传入请求.cf, null, 2), { status: 200, headers: { 'Content-Type': 'application/json;charset=utf-8' } });
					}

					执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Admin_Login', 运行配置));
					return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/admin/index.html', '/admin', 请求地址对象.search);
				} else if (访问路径 === 'logout' || 用户标识格式正则.test(访问路径)) {//清除cookie并跳转到登录页面
					const 响应 = new Response('重定向中...', { status: 302, headers: { 'Location': '/login' } });
					响应.headers.set('Set-Cookie', 'auth=; Path=/; Max-Age=0; HttpOnly');
					return 响应;
				} else if (访问路径 === 'sub') {//处理订阅请求
					const 订阅TOKEN = await 计算双重摘要(首选主机 + 用户凭据标识), 作为优选订阅生成器 = ['1', 'true'].includes(环境绑定.BEST_SUB) && 请求地址对象.searchParams.get('host') === 'example.com' && 请求地址对象.searchParams.get('uuid') === '00000000-0000-4000-8000-000000000000' && 请求客户端标识.toLowerCase().includes('tunnel (https://github.com/' + 特征码字典[1] + '/edge');
					const 请求TOKEN = 请求地址对象.searchParams.get('token');
					const 用户客户端请求订阅 = 请求TOKEN === 订阅TOKEN;
					const 当前日序号 = Math.floor(Date.now() / 86400000);
					const 订阅转换后端TOKEN种子 = 编码带密钥文本(订阅TOKEN, 用户凭据标识);
					const [今日订阅转换后端专属TOKEN, 昨日订阅转换后端专属TOKEN] = await Promise.all([
						计算双重摘要(订阅转换后端TOKEN种子 + 当前日序号),
						计算双重摘要(订阅转换后端TOKEN种子 + (当前日序号 - 1)),
					]);
					const 订阅转换后端请求订阅 = 请求TOKEN === 今日订阅转换后端专属TOKEN || 请求TOKEN === 昨日订阅转换后端专属TOKEN;
					if (用户客户端请求订阅 || 订阅转换后端请求订阅 || 作为优选订阅生成器) {
						运行配置 = await 读取config_JSON(环境绑定, 首选主机, 用户凭据标识, 请求客户端标识);
						if (作为优选订阅生成器) 执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Get_Best_SUB', 运行配置, false));
						else 执行上下文.waitUntil(请求日志记录(环境绑定, 传入请求, 访问IP, 'Get_SUB', 运行配置));
						const 小写客户端标识 = 请求客户端标识.toLowerCase();
						const 响应头集合 = {
							"content-type": "text/plain; charset=utf-8",
							"Profile-Update-Interval": 运行配置.优选订阅生成.SUBUpdateTime,
							"Profile-web-page-url": 请求地址对象.protocol + '//' + 请求地址对象.host + '/admin',
							"Cache-Control": "no-store",
						};
						const 家宽订阅请求 = ['home', 'vg', 'jk', '家宽'].includes((请求地址对象.searchParams.get('target') || '').trim().toLowerCase());
						if (家宽订阅请求) {
							if (运行配置.订阅转换配置.免费家宽 !== true) {
								return new Response('免费家宽链式未启用，请先在管理后台的「订阅转换配置」中开启。', {
									status: 403,
									headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
								});
							}
							try {
								const 家宽订阅内容 = await 生成免费家宽订阅(运行配置, 请求地址对象.hostname);
								响应头集合['content-type'] = 'application/x-yaml; charset=utf-8';
								if (!小写客户端标识.includes('mozilla')) 响应头集合['Content-Disposition'] = `attachment; filename*=utf-8''${encodeURIComponent(运行配置.优选订阅生成.SUBNAME + '-home')}.yaml`;
								return new Response(家宽订阅内容, { status: 200, headers: 响应头集合 });
							} catch (异常对象) {
								console.error('[免费家宽] 生成订阅失败:', 异常对象?.message || 异常对象);
								return new Response('免费家宽节点暂时拉取失败：' + (异常对象?.message || 异常对象) + '\n请稍后重试，客户端会继续保留上一份订阅。', {
									status: 503,
									headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
								});
							}
						}
						if (运行配置.CF.Usage.success) {
							const 页面请求统计 = 运行配置.CF.Usage.pages;
							const 脚本请求统计 = 运行配置.CF.Usage.workers;
							const total = Number.isFinite(运行配置.CF.Usage.max) ? (运行配置.CF.Usage.max / 1000) * 1024 : 1024 * 100;
							响应头集合["Subscription-Userinfo"] = `upload=${页面请求统计}; download=${脚本请求统计}; total=${total}; expire=4102329600`; // 2099-12-31 到期时间
						}
						const 来自订阅转换服务 = 请求地址对象.searchParams.has('b64') || 请求地址对象.searchParams.has('base64') || 传入请求.headers.get('subconverter-request') || 传入请求.headers.get('subconverter-version') || 小写客户端标识.includes('subconverter') || 小写客户端标识.includes(('CF-Workers-SUB').toLowerCase()) || 作为优选订阅生成器;
						const 订阅类型 = 来自订阅转换服务
							? 'mixed'
							: 请求地址对象.searchParams.has('target')
								? 请求地址对象.searchParams.get('target')
								: 请求地址对象.searchParams.has('clash') || 小写客户端标识.includes('clash') || 小写客户端标识.includes('meta') || 小写客户端标识.includes('mihomo')
									? 'clash'
									: 请求地址对象.searchParams.has('sb') || 请求地址对象.searchParams.has('singbox') || 小写客户端标识.includes('singbox') || 小写客户端标识.includes('sing-box')
										? 'singbox'
										: 请求地址对象.searchParams.has('surge') || 小写客户端标识.includes('surge')
											? 'surge&ver=4'
											: 请求地址对象.searchParams.has('quanx') || 小写客户端标识.includes('quantumult')
												? 'quanx'
												: 请求地址对象.searchParams.has('loon') || 小写客户端标识.includes('loon')
													? 'loon'
													: 'mixed';

						if (!小写客户端标识.includes('mozilla')) 响应头集合["Content-Disposition"] = `attachment; filename*=utf-8''${encodeURIComponent(运行配置.优选订阅生成.SUBNAME)}`;
						const 协议类型 = ((请求地址对象.searchParams.has('surge') || 小写客户端标识.includes('surge')) && 运行配置.协议类型 !== 'ss') ? 'tro' + 'jan' : 运行配置.协议类型;
						let 订阅内容 = '';
						if (订阅类型 === 'mixed') {
							const TLS分片参数 = 运行配置.TLS分片 == 'Shadowrocket' ? `&fragment=${encodeURIComponent('1,40-60,30-50,tlshello')}` : 运行配置.TLS分片 == 'Happ' ? `&fragment=${encodeURIComponent('3,1,tlshello')}` : '';
							let 完整优选IP = [], 其他节点LINK = '', 反代IP池 = [];

							if (!请求地址对象.searchParams.has('sub') && 运行配置.优选订阅生成.local) { // 本地生成订阅
								const 完整优选列表 = 运行配置.优选订阅生成.本地IP库.随机IP ? (
									await 生成随机IP(传入请求, 运行配置.优选订阅生成.本地IP库.随机数量, 运行配置.优选订阅生成.本地IP库.指定端口)
								)[0] : await 环境绑定.KV.get('ADD.txt') ? await 整理成数组(await 环境绑定.KV.get('ADD.txt')) : (
									await 生成随机IP(传入请求, 运行配置.优选订阅生成.本地IP库.随机数量, 运行配置.优选订阅生成.本地IP库.指定端口)
								)[0];
								const 优选API = [], 优选IP = [], 其他节点 = [];
								for (const 元素 of 完整优选列表) {
									if (元素.toLowerCase().startsWith('sub://')) {
										优选API.push(元素);
									} else {
										const 备注位置 = 元素.indexOf('#');
										const 地址部分 = 备注位置 > -1 ? 元素.slice(0, 备注位置) : 元素;
										const 备注部分 = 备注位置 > -1 ? 元素.slice(备注位置) : '';
										const subMatch = 元素.match(/sub\s*=\s*([^\s&#]+)/i);
										if (subMatch && subMatch[1].trim().includes('.')) {
											const 优选IP作为反代IP = 元素.toLowerCase().includes('proxyip=true');
											if (优选IP作为反代IP) 优选API.push('sub://' + subMatch[1].trim() + "?proxyip=true" + (元素.includes('#') ? ('#' + 元素.split('#')[1]) : ''));
											else 优选API.push('sub://' + subMatch[1].trim() + (元素.includes('#') ? ('#' + 元素.split('#')[1]) : ''));
										} else if (地址部分.toLowerCase().startsWith('https://')) {
											优选API.push(元素);
										} else if (地址部分.toLowerCase().includes('://')) {
											if (元素.includes('#')) {
												const 地址备注分离 = 元素.split('#');
												其他节点.push(地址备注分离[0] + '#' + encodeURIComponent(decodeURIComponent(地址备注分离[1])));
											} else 其他节点.push(元素);
										} else {
											if (地址部分.includes('*')) {
												优选IP.push(替换星号为随机字符(地址部分) + 备注部分);
											} else 优选IP.push(元素);
										}
									}
								}
								const 请求优选API内容 = await 请求优选API(优选API, '443', 本机标识头);
								const 合并其他节点数组 = [...new Set(其他节点.concat(请求优选API内容[1]))];
								其他节点LINK = 合并其他节点数组.length > 0 ? 合并其他节点数组.join('\n') + '\n' : '';
								const 优选API的IP = 请求优选API内容[0];
								反代IP池 = 请求优选API内容[3] || [];
								完整优选IP = [...new Set(优选IP.concat(优选API的IP))];
							} else { // 优选订阅生成器
								let 优选订阅生成器HOST = 请求地址对象.searchParams.get('sub') || 运行配置.优选订阅生成.SUB;
								const [优选生成器IP数组, 优选生成器其他节点] = await 获取优选订阅生成器数据(优选订阅生成器HOST, 本机标识头);
								完整优选IP = 完整优选IP.concat(优选生成器IP数组);
								其他节点LINK += 优选生成器其他节点;
							}
							const ECHLINK参数 = 运行配置.ECH ? `&ech=${encodeURIComponent((运行配置.ECHConfig.SNI ? 运行配置.ECHConfig.SNI + '+' : '') + 运行配置.ECHConfig.DNS)}` : '';
							const isLoonOrSurge = 小写客户端标识.includes('loon') || 小写客户端标识.includes('surge');
							const { type: 传输协议, 路径字段名, 域名字段名 } = 获取传输协议配置(运行配置);
							订阅内容 = 其他节点LINK + 完整优选IP.map(原始地址 => {
								// 统一正则: 匹配 域名/IPv4/IPv6地址 + 可选端口 + 可选备注
								// 示例:
								//   - 域名: hj.xmm1993.top:2096#备注 或 example.com
								//   - IPv4: 166.0.188.128:443#Los Angeles 或 166.0.188.128
								//   - IPv6: [2606:4700::]:443#CMCC 或 [2606:4700::]
								const regex = /^(\[[\da-fA-F:]+\]|[\d.]+|[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*)(?::(\d+))?(?:#(.+))?$/;
								const match = 原始地址.match(regex);

								let 节点地址, 节点端口 = "443", 节点备注;

								if (match) {
									节点地址 = match[1];  // IP地址或域名(可能带方括号)
									节点端口 = match[2] ? match[2] : '443';  // 端口默认443，SS noTLS在生成链接时再映射
									节点备注 = match[3] || 节点地址;  // 备注,默认为地址本身
								} else {
									// 不规范的格式，跳过处理返回null
									console.warn(`[订阅内容] 不规范的IP格式已忽略: ${原始地址}`);
									return null;
								}

								let 完整节点路径 = 运行配置.完整节点路径;

								const 链式代理匹配 = 节点备注.match(/\$(socks5|http|https|turn|sstp):\/\/([^#\s]+)/i);
								if (链式代理匹配) {
									try {
										const 代理协议 = 链式代理匹配[1].toLowerCase(), 代理参数 = 链式代理匹配[2];
										const 链式代理数据 = { type: 代理协议, ...获取SOCKS5账号(代理参数, 获取代理默认端口(代理协议)) };
										完整节点路径 = `/video/${编码带密钥文本(JSON.stringify(链式代理数据), 用户凭据标识) + (运行配置.启用0RTT ? '?ed=2560' : '')}`;
										节点备注 = 节点备注.replace(链式代理匹配[0], '').trim() || 节点地址;
									} catch (异常对象) {
										console.warn(`[订阅内容] 链式代理解析失败，已忽略该指令: ${链式代理匹配[0]} (${异常对象 && 异常对象.message ? 异常对象.message : 异常对象})`);
									}
								} else if (反代IP池.length > 0) {
									const 匹配到的反代IP = 反代IP池.find(p => p.includes(节点地址));
									if (匹配到的反代IP) 完整节点路径 = (`${运行配置.PATH}/proxyip=${匹配到的反代IP}`).replace(/\/\//g, '/') + (运行配置.启用0RTT ? '?ed=2560' : '');
								}
								if (isLoonOrSurge) 完整节点路径 = 完整节点路径.replace(/,/g, '%2C');

								if (协议类型 === 'ss' && !作为优选订阅生成器) {
									if (!运行配置.SS.TLS) {
										const TLS端口 = [443, 2053, 2083, 2087, 2096, 8443];
										const NOTLS端口 = [80, 2052, 2082, 2086, 2095, 8080];
										节点端口 = String(NOTLS端口[TLS端口.indexOf(Number(节点端口))] ?? 节点端口);
									}
									完整节点路径 = (完整节点路径.includes('?') ? 完整节点路径.replace('?', '?enc=' + 运行配置.SS.加密方式 + '&') : (完整节点路径 + '?enc=' + 运行配置.SS.加密方式)).replace(/([=,])/g, '\\$1');
									if (!来自订阅转换服务) 完整节点路径 = 完整节点路径 + ';mux=0';
									return `${协议类型}://${btoa(运行配置.SS.加密方式 + ':00000000-0000-4000-8000-000000000000')}@${节点地址}:${节点端口}?plugin=v2${encodeURIComponent('ray-plugin;mode=websocket;host=example.com;path=' + (运行配置.随机路径 ? 随机路径(完整节点路径) : 完整节点路径) + (运行配置.SS.TLS ? ';tls' : '')) + ECHLINK参数 + TLS分片参数}#${encodeURIComponent(节点备注)}`;
								} else {
									const 传输路径参数值 = 获取传输路径参数值(运行配置, 完整节点路径, 作为优选订阅生成器);
									return `${协议类型}://00000000-0000-4000-8000-000000000000@${节点地址}:${节点端口}?security=tls&type=${传输协议 + ECHLINK参数}&${域名字段名}=example.com&fp=${运行配置.Fingerprint}&sni=example.com&${路径字段名}=${encodeURIComponent(传输路径参数值) + TLS分片参数}&encryption=none&alpn=${encodeURIComponent(运行配置.ALPN)}#${encodeURIComponent(节点备注)}`;
								}
							}).filter(item => item !== null).join('\n');
						} else { // 订阅转换
							const 订阅转换URL = `${运行配置.订阅转换配置.SUBAPI}/sub?target=${订阅类型}&url=${encodeURIComponent(请求地址对象.protocol + '//' + 请求地址对象.host + '/sub?target=mixed&token=' + 今日订阅转换后端专属TOKEN + '&cnIspCode=' + 识别运营商(传入请求) + (请求地址对象.searchParams.has('sub') && 请求地址对象.searchParams.get('sub') != '' ? `&sub=${请求地址对象.searchParams.get('sub')}` : ''))}&config=${encodeURIComponent(运行配置.订阅转换配置.SUBCONFIG)}&emoji=${运行配置.订阅转换配置.SUBEMOJI}&list=${运行配置.订阅转换配置.SUBLIST}&scv=${运行配置.跳过证书验证}&xudp=${运行配置.订阅转换配置.XUDP}&udp=${运行配置.订阅转换配置.UDP}&tls13=${运行配置.订阅转换配置.TLS13}&append_type=${运行配置.订阅转换配置.APPEND_TYPE}&sort=${运行配置.订阅转换配置.SORT}&expand=${运行配置.订阅转换配置.EXPAND}`;
							try {
								const 接收响应 = await fetch(订阅转换URL, { headers: { 'User-Agent': 'Subconverter for ' + 订阅类型 + ' edge' + 'tunnel (https://github.com/' + 特征码字典[1] + '/edge' + 'tunnel) Uid/0x' + 本机标识头 + ' Version/' + 数字版本号 } });
								if (接收响应.ok) {
									订阅内容 = await 接收响应.text();
									if (请求地址对象.searchParams.has('surge') || 小写客户端标识.includes('surge')) 订阅内容 = 修补策略客户端订阅(订阅内容, 请求地址对象.protocol + '//' + 请求地址对象.host + '/sub?token=' + 订阅TOKEN + '&surge', 运行配置);
								} else return new Response('订阅转换后端异常：' + 接收响应.statusText, { status: 接收响应.status });
							} catch (异常对象) {
								return new Response('订阅转换后端异常：' + 异常对象.message, { status: 403 });
							}
						}

						if (!小写客户端标识.includes('subconverter') && 用户客户端请求订阅) {
							const 打乱后HOSTS = [...运行配置.HOSTS].sort(() => Math.random() - 0.5);
							let 替换域名计数 = 0, 当前随机HOST = null;
							订阅内容 = 订阅内容
								.replace(/00000000-0000-4000-8000-000000000000/g, 运行配置.UUID)
								.replace(/MDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAw/g, btoa(运行配置.UUID))
								.replace(/example\.com/g, () => {
									if (替换域名计数 % 2 === 0) {
										const 原始host = 打乱后HOSTS[Math.floor(替换域名计数 / 2) % 打乱后HOSTS.length];
										当前随机HOST = 替换星号为随机字符(原始host);
									}
									替换域名计数++;
									return 当前随机HOST;
								});
						}

						if (订阅类型 === 'mixed' && (!小写客户端标识.includes('mozilla') || 请求地址对象.searchParams.has('b64') || 请求地址对象.searchParams.has('base64'))) 订阅内容 = btoa(订阅内容);

						if (订阅类型 === 'singbox') {
							订阅内容 = await 修补通用客户端订阅(订阅内容, 运行配置);
							响应头集合["content-type"] = 'application/json; charset=utf-8';
						} else if (订阅类型 === 'clash') {
							订阅内容 = 修补规则客户端订阅(订阅内容, 运行配置);
							响应头集合["content-type"] = 'application/x-yaml; charset=utf-8';
						}
						return new Response(订阅内容, { status: 200, headers: 响应头集合 });
					}
				} else if (访问路径 === 'cdn-cgi/trace') {//面板登录页需要的网络位置探测文件
					return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/cdn-cgi/trace', '/cdn-cgi/trace', 请求地址对象.search);
				} else if (访问路径 === 'locations') {//反代locations列表
					const 请求会话字段 = 传入请求.headers.get('Cookie') || '';
					const 认证会话值 = 请求会话字段.split(';').find(c => c.trim().startsWith('auth='))?.split('=')[1];
					if (认证会话值 && 认证会话值 == await 计算双重摘要(请求客户端标识 + 加密秘钥 + 管理员密码)) return fetch(new Request('https://speed.cloudflare.com/locations', { headers: { 'Referer': 'https://speed.cloudflare.com/' } }));
				} else if (访问路径 === 'robots.txt') return new Response('User-agent: *\nDisallow: /', { status: 200, headers: { 'Content-Type': 'text/plain; charset=UTF-8' } });
			} else if (!环境用户标识) return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/noKV/index.html', '/noKV').then(r => { const 报头集合 = new Headers(r.headers); 报头集合.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'); 报头集合.set('Pragma', 'no-cache'); 报头集合.set('Expires', '0'); return new Response(r.body, { status: 404, statusText: r.statusText, headers: 报头集合 }) });
		}

		if (是无效传输请求 && 传入请求.body && !传入请求.body.locked) {
			try { void 传入请求.body.cancel().catch(() => { }); } catch (e) { }
		}
		if (!环境绑定.URL) return new Response(传入请求.method === 'HEAD' ? null : 'Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
		let 伪装页URL = 环境绑定.URL;
		if (伪装页URL && 伪装页URL !== 'nginx' && 伪装页URL !== '1101') {
			伪装页URL = 伪装页URL.trim().replace(/\/$/, '');
			if (!伪装页URL.match(/^https?:\/\//i)) 伪装页URL = 'https://' + 伪装页URL;
			if (伪装页URL.toLowerCase().startsWith('http://')) 伪装页URL = 'https://' + 伪装页URL.substring(7);
			try { const u = new URL(伪装页URL); 伪装页URL = u.protocol + '//' + u.host } catch (e) { 伪装页URL = 'nginx' }
		}
		if (伪装页URL === '1101') return new Response(await 生成备用错误页面(请求地址对象.host, 访问IP), { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
		try {
			// 无效传输只取公开首页，不把凭据、查询参数或已读取的请求体交给外部站点。
			const 反代URL = new URL(伪装页URL), 新请求头 = new Headers(是无效传输请求 ? undefined : 传入请求.headers);
			新请求头.set('Host', 反代URL.host);
			新请求头.set('Referer', 反代URL.origin);
			新请求头.set('Origin', 反代URL.origin);
			if (!新请求头.has('User-Agent') && 请求客户端标识 && 请求客户端标识 !== 'null') 新请求头.set('User-Agent', 请求客户端标识);
			const 反代响应 = await fetch(反代URL.origin + (是无效传输请求 ? '/' : 请求地址对象.pathname + 请求地址对象.search), { method: 是无效传输请求 ? 'GET' : 传入请求.method, headers: 新请求头, body: 是无效传输请求 ? null : 传入请求.body, cf: 传入请求.cf });
			const 内容类型 = 反代响应.headers.get('content-type') || '';
			// 只处理文本类型的响应
			if (/text|javascript|json|xml/.test(内容类型)) {
				const 响应内容 = (await 反代响应.text()).replaceAll(反代URL.host, 请求地址对象.host);
				return new Response(响应内容, { status: 反代响应.status, headers: { ...Object.fromEntries(反代响应.headers), 'Cache-Control': 'no-store' } });
			}
			return 反代响应;
		} catch (异常对象) { }
		return new Response(await 生成默认欢迎页面(), { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
	}
///////////////////////////////////////////////////////////////////////叉HTTP传输数据///////////////////////////////////////////////
const HPACKHuffman码长 = [
	13, 23, 28, 28, 28, 28, 28, 28, 28, 24, 30, 28, 28, 30, 28, 28,
	28, 28, 28, 28, 28, 28, 30, 28, 28, 28, 28, 28, 28, 28, 28, 28,
	6, 10, 10, 12, 13, 6, 8, 11, 10, 10, 8, 11, 8, 6, 6, 6,
	5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 7, 8, 15, 6, 12, 10,
	13, 6, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
	7, 7, 7, 7, 7, 7, 7, 7, 8, 7, 8, 13, 19, 13, 14, 6,
	15, 5, 6, 5, 6, 5, 6, 6, 6, 5, 7, 7, 6, 6, 6, 5,
	6, 7, 6, 5, 5, 6, 7, 7, 7, 7, 7, 15, 11, 14, 13, 28,
	20, 22, 20, 20, 22, 22, 22, 23, 22, 23, 23, 23, 23, 23, 24, 23,
	24, 24, 22, 23, 24, 23, 23, 23, 23, 21, 22, 23, 22, 23, 23, 24,
	22, 21, 20, 22, 22, 23, 23, 21, 23, 22, 22, 24, 21, 22, 23, 23,
	21, 21, 22, 21, 23, 22, 23, 23, 20, 22, 22, 22, 23, 22, 22, 23,
	26, 26, 20, 19, 22, 23, 22, 25, 26, 26, 26, 27, 27, 26, 24, 25,
	19, 21, 26, 27, 27, 26, 27, 24, 21, 21, 26, 26, 28, 27, 27, 27,
	20, 24, 20, 21, 22, 21, 21, 23, 22, 22, 25, 25, 24, 24, 26, 23,
	26, 27, 26, 26, 27, 27, 27, 27, 27, 28, 27, 27, 27, 27, 27, 26,
	30
];

function 获取本机标识(目标用户凭据) {
	return [目标用户凭据.slice(1, 7), '_' + 目标用户凭据.slice(25, 31)];
}

function 计算HPACKHuffman字节长度(字符串) {
	const 字节 = new TextEncoder().encode(字符串);
	let 总位数 = 0;
	for (let i = 0; i < 字节.length; i++) {
		总位数 += HPACKHuffman码长[字节[i]];
	}
	return Math.ceil(总位数 / 8);
}

function 提取叉HTTPPadding值(传入请求, 本机标识头, 本机标识键) {
	const 头值 = 传入请求.headers.get(本机标识头);
	if (头值) {
		try {
			const 解析URL = new URL(头值, 'https://x.invalid');
			const 查询值 = 解析URL.searchParams.get(本机标识键);
			if (查询值) return 查询值;
		} catch (e) { }
		return 头值;
	}
	const 请求URL = new URL(传入请求.url);
	return 请求URL.searchParams.get(本机标识键) || '';
}

function 校验叉HTTPPadding(传入请求, 本机标识头, 本机标识键) {
	const padding值 = 提取叉HTTPPadding值(传入请求, 本机标识头, 本机标识键);
	if (!padding值) return true;
	const huffman长度 = 计算HPACKHuffman字节长度(padding值);
	return huffman长度 >= 98 && huffman长度 <= 1002;
}

const 叉HTTPBase62字符集 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function 生成叉HTTPPadding串(长度) {
	const 字符集长度 = 叉HTTPBase62字符集.length;
	let 结果 = '';
	for (let i = 0; i < 长度; i++) {
		结果 += 叉HTTPBase62字符集[Math.floor(Math.random() * 字符集长度)];
	}
	return 结果;
}

async function 处理叉HTTP请求(传入请求, 目标用户凭据, 反代上下文 = {}) {
	if (!传入请求.body) return null;
	const [本机标识头, 本机标识键] = 获取本机标识(目标用户凭据);
	if (!校验叉HTTPPadding(传入请求, 本机标识头, 本机标识键)) return null;
	const reader = 传入请求.body.getReader();
	let 首包;
	try { 首包 = await 读取叉HTTP首包(reader, 目标用户凭据); }
	catch (失败原因) { 输出调试信息(`[叉HTTP] 首包读取失败: ${失败原因?.message || 失败原因}`); }
	if (!首包) {
		try { reader.releaseLock() } catch (e) { }
		return null;
	}
	if (是测速目标站(首包.hostname) && 反代上下文.代理类型 === null) {
		try { reader.releaseLock() } catch (e) { }
		return new Response(构造本地204响应(首包.respHeader), {
			status: 200,
			headers: {
				'Content-Type': 'application/octet-stream',
				'X-Accel-Buffering': 'no',
				'Cache-Control': 'no-store'
			}
		});
	}
	if (首包.isUDP && 首包.协议 !== 'trojan' && 首包.port !== 53) {
		try { reader.releaseLock() } catch (e) { }
		return new Response('UDP is not supported', { status: 400 });
	}

	const 响应头集合 = new Headers({
		'Content-Type': 'application/octet-stream',
		'X-Accel-Buffering': 'no',
		'Cache-Control': 'no-store'
	});

	try {
		const 响应URL = new URL('https://x.invalid/');
		响应URL.searchParams.set(本机标识键, 生成叉HTTPPadding串(100 + Math.floor(Math.random() * 901)));
		响应头集合.set(本机标识头, 响应URL.toString());
	} catch (e) { }

	if (首包.isUDP) return 处理叉HTTPUDP请求(首包, reader, 传入请求, 反代上下文, 响应头集合);

	try { reader.releaseLock() } catch (e) { }

	const 远端连接容器 = { socket: null, connectingPromise: null, retryConnect: null, downlinkDrain: Promise.resolve() };
	const 任务终止控制器 = new AbortController();
	let 已清理 = false;
	const 清理 = (reason) => {
		if (已清理) return;
		已清理 = true;
		try { 任务终止控制器.abort(reason) } catch (e) { }
		失效TCP连接世代(远端连接容器);
	};

	const 占位WS = { readyState: WebSocket.OPEN };

	let 当前连接句柄;
	try {
		当前连接句柄 = await 转发字节流(首包.hostname, 首包.port, 首包.rawData, 占位WS, 首包.respHeader, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文, 首包.协议 === 'trojan', 首包.原始数据, true);
	} catch (失败原因) {
		输出调试信息(`[叉HTTP-Pipe] 连接失败: ${失败原因?.message || 失败原因}`);
		清理(失败原因);
		return new Response('bad gateway', { status: 502 });
	}
	if (!当前连接句柄) {
		清理(new Error('socket is null'));
		return new Response('bad gateway', { status: 502 });
	}

	const 上行Promise = (async () => {
		const 上行合包器 = 创建上行Grain合包流();
		const 搬运Promise = 上行合包器.readable.pipeTo(当前连接句柄.writable, { signal: 任务终止控制器.signal });
		void 搬运Promise.catch(清理);
		const 上行reader = 传入请求.body.getReader();
		const 取消上行reader = () => {
			try { 上行reader.cancel(任务终止控制器.signal.reason).catch(() => { }); } catch (e) { }
		};
		任务终止控制器.signal.addEventListener('abort', 取消上行reader, { once: true });
		try {
			try {
				while (true) {
					const { done, value } = await 上行reader.read();
					if (done) break;
					if (value?.byteLength) await 上行合包器.写入(value);
				}
			} finally {
				任务终止控制器.signal.removeEventListener('abort', 取消上行reader);
				try { 上行reader.releaseLock() } catch (e) { }
			}
		} finally {
			try { await 上行合包器.结束() } catch (e) { }
		}
		await 搬运Promise;
	})();

	const 响应流 = typeof IdentityTransformStream !== 'undefined'
		? new IdentityTransformStream()
		: new TransformStream();
	const 下行Promise = (async () => {
		const writer = 响应流.writable.getWriter();
		try {
			if (有效数据长度(首包.respHeader) > 0) await writer.write(首包.respHeader);
		} catch (异常对象) {
			try { await writer.abort(异常对象) } catch (e) { }
			throw 异常对象;
		} finally {
			try { writer.releaseLock() } catch (e) { }
		}
		await 当前连接句柄.readable.pipeTo(响应流.writable, { signal: 任务终止控制器.signal });
	})();

	void 上行Promise.catch(清理);
	void 下行Promise.then(() => 清理(), 清理);
	void Promise.allSettled([上行Promise, 下行Promise]);

	return new Response(响应流.readable, { status: 200, headers: 响应头集合 });
}

function 处理叉HTTPUDP请求(首包, reader, 传入请求, 反代上下文, 响应头集合) {
	const 木马UDP上下文 = { 缓存: new Uint8Array(0), 反代地址: 反代上下文.木马反代地址 };
	return new Response(new ReadableStream({
		async start(局部流控制器) {
			let 已关闭 = false;
			let udpRespHeader = 首包.respHeader;
			const 叉桥 = {
				readyState: WebSocket.OPEN,
				send(data) {
					if (已关闭) return;
					try {
						const chunk = data instanceof Uint8Array
							? data
							: data instanceof ArrayBuffer
								? new Uint8Array(data)
								: ArrayBuffer.isView(data)
									? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
									: new Uint8Array(data);
						局部流控制器.enqueue(chunk);
					} catch (e) {
						已关闭 = true;
						this.readyState = WebSocket.CLOSED;
					}
				},
				close() {
					if (已关闭) return;
					已关闭 = true;
					this.readyState = WebSocket.CLOSED;
					try { 局部流控制器.close() } catch (e) { }
				}
			};
			let 转发失败 = false;
			try {
				if (首包.协议 === 'trojan') {
					木马UDP上下文.目标主机 = 首包.hostname;
					木马UDP上下文.目标端口 = 首包.port;
					if (木马UDP上下文.反代地址) await 转发木马UDP数据(首包.原始数据, 叉桥, 木马UDP上下文, 传入请求);
				}
				if (!(首包.协议 === 'trojan' && 木马UDP上下文.反代地址) && 首包.rawData?.byteLength) {
					if (首包.协议 === 'trojan') await 转发木马UDP数据(首包.rawData, 叉桥, 木马UDP上下文, 传入请求);
					else await 转发数据报(首包.rawData, 叉桥, udpRespHeader, 传入请求);
					udpRespHeader = null;
				}
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					if (!value || value.byteLength === 0) continue;
					if (首包.协议 === 'trojan') await 转发木马UDP数据(value, 叉桥, 木马UDP上下文, 传入请求);
					else await 转发数据报(value, 叉桥, udpRespHeader, 传入请求);
					udpRespHeader = null;
				}
			} catch (失败原因) {
				转发失败 = true;
				输出调试信息(`[叉HTTP转发] 处理失败: ${失败原因?.message || 失败原因}`);
				安静关闭连接(叉桥);
			} finally {
				const 保持木马UDP反代下行 = !转发失败 && 首包.协议 === 'trojan' && 木马UDP上下文.反代地址 && 木马UDP上下文.反代Socket;
				if (!保持木马UDP反代下行) {
					try { 木马UDP上下文.反代Socket?.close() } catch (e) { }
					安静关闭连接(叉桥);
				}
				try { reader.releaseLock() } catch (e) { }
			}
		},
		cancel() {
			try { 木马UDP上下文.反代Socket?.close() } catch (e) { }
			try { reader.releaseLock() } catch (e) { }
		}
	}), { status: 200, headers: 响应头集合 });
}

function 有效数据长度(data) {
	if (!data) return 0;
	if (typeof data.byteLength === 'number') return data.byteLength;
	if (typeof data.length === 'number') return data.length;
	return 0;
}

function 失效TCP连接世代(远端连接容器) {
	if (!远端连接容器) return;
	远端连接容器.generation = (Number.isInteger(远端连接容器.generation) ? 远端连接容器.generation : 0) + 1;
	const 当前连接句柄 = 远端连接容器.socket;
	远端连接容器.socket = null;
	远端连接容器.downlinkController = null;
	远端连接容器.downlinkDrain = Promise.resolve();
	try { 当前连接句柄?.close?.() } catch (e) { }
}

function 开始TCP连接世代(远端连接容器) {
	if (!Number.isInteger(远端连接容器.generation)) 远端连接容器.generation = 0;
	const generation = ++远端连接容器.generation;
	const previousSocket = 远端连接容器.socket;
	远端连接容器.socket = null;
	const previousDownlink = 远端连接容器.downlinkController;
	远端连接容器.downlinkController = null;
	const previousDrain = 远端连接容器.downlinkDrain || Promise.resolve();
	let currentDrain;
	try { currentDrain = previousDownlink?.停止并刷新?.() || Promise.resolve() }
	catch (异常对象) { currentDrain = Promise.reject(异常对象) }
	const downlinkDrain = Promise.all([previousDrain, currentDrain]);
	// Installation awaits this promise; attach a handler immediately in case draining fails before dialing completes.
	downlinkDrain.catch(() => { });
	远端连接容器.downlinkDrain = downlinkDrain;
	try { previousSocket?.close?.() } catch (e) { }
	return { generation, downlinkDrain };
}

async function 读取叉HTTP首包(reader, token) {
	const 局部文本解码器 = 魏烈思文本解码器;

	const 尝试解析魏烈思首包 = (data) => {
		const length = data.byteLength;
		if (length < 18) return { 状态: 'need_more' };
		if (!UUID字节匹配(data, 1, token)) return { 状态: 'invalid' };

		const optLen = data[17];
		const cmdIndex = 18 + optLen;
		if (length < cmdIndex + 1) return { 状态: 'need_more' };

		const cmd = data[cmdIndex];
		if (cmd !== 1 && cmd !== 2) return { 状态: 'invalid' };

		const portIndex = cmdIndex + 1;
		if (length < portIndex + 3) return { 状态: 'need_more' };

		const port = (data[portIndex] << 8) | data[portIndex + 1];
		const addressType = data[portIndex + 2];
		const addressIndex = portIndex + 3;
		let headerLen = -1;
		let hostname = '';

		if (addressType === 1) {
			if (length < addressIndex + 4) return { 状态: 'need_more' };
			hostname = `${data[addressIndex]}.${data[addressIndex + 1]}.${data[addressIndex + 2]}.${data[addressIndex + 3]}`;
			headerLen = addressIndex + 4;
		} else if (addressType === 2) {
			if (length < addressIndex + 1) return { 状态: 'need_more' };
			const domainLen = data[addressIndex];
			if (length < addressIndex + 1 + domainLen) return { 状态: 'need_more' };
			hostname = 局部文本解码器.decode(data.subarray(addressIndex + 1, addressIndex + 1 + domainLen));
			headerLen = addressIndex + 1 + domainLen;
		} else if (addressType === 3) {
			if (length < addressIndex + 16) return { 状态: 'need_more' };
			const ipv6 = [];
			for (let i = 0; i < 8; i++) {
				const base = addressIndex + i * 2;
				ipv6.push(((data[base] << 8) | data[base + 1]).toString(16));
			}
			hostname = ipv6.join(':');
			headerLen = addressIndex + 16;
		} else return { 状态: 'invalid' };

		if (!hostname) return { 状态: 'invalid' };

		return {
			状态: 'ok',
			结果: {
				协议: 'vl' + 'ess',
				hostname,
				port,
				isUDP: cmd === 2,
				rawData: data.subarray(headerLen),
				respHeader: new Uint8Array([data[0], 0]),
				原始数据: null,
			}
		};
	};

	const 尝试解析木马首包 = (data) => {
		const 密码哈希 = 计算认证摘要(token);
		const 密码哈希字节 = new TextEncoder().encode(密码哈希);
		const length = data.byteLength;
		if (length < 58) return { 状态: 'need_more' };
		if (data[56] !== 0x0d || data[57] !== 0x0a) return { 状态: 'invalid' };
		for (let i = 0; i < 56; i++) {
			if (data[i] !== 密码哈希字节[i]) return { 状态: 'invalid' };
		}

		const socksStart = 58;
		if (length < socksStart + 2) return { 状态: 'need_more' };
		const cmd = data[socksStart];
		if (cmd !== 1 && cmd !== 3) return { 状态: 'invalid' };
		const isUDP = cmd === 3;

		const atype = data[socksStart + 1];
		let cursor = socksStart + 2;
		let hostname = '';

		if (atype === 1) {
			if (length < cursor + 4) return { 状态: 'need_more' };
			hostname = `${data[cursor]}.${data[cursor + 1]}.${data[cursor + 2]}.${data[cursor + 3]}`;
			cursor += 4;
		} else if (atype === 3) {
			if (length < cursor + 1) return { 状态: 'need_more' };
			const domainLen = data[cursor];
			if (length < cursor + 1 + domainLen) return { 状态: 'need_more' };
			hostname = 局部文本解码器.decode(data.subarray(cursor + 1, cursor + 1 + domainLen));
			cursor += 1 + domainLen;
		} else if (atype === 4) {
			if (length < cursor + 16) return { 状态: 'need_more' };
			const ipv6 = [];
			for (let i = 0; i < 8; i++) {
				const base = cursor + i * 2;
				ipv6.push(((data[base] << 8) | data[base + 1]).toString(16));
			}
			hostname = ipv6.join(':');
			cursor += 16;
		} else return { 状态: 'invalid' };

		if (!hostname) return { 状态: 'invalid' };
		if (length < cursor + 4) return { 状态: 'need_more' };

		const port = (data[cursor] << 8) | data[cursor + 1];
		if (data[cursor + 2] !== 0x0d || data[cursor + 3] !== 0x0a) return { 状态: 'invalid' };
		const dataOffset = cursor + 4;

		return {
			状态: 'ok',
			结果: {
				协议: 'trojan',
				hostname,
				port,
				isUDP,
				rawData: data.subarray(dataOffset),
				原始数据: data,
				respHeader: null,
			}
		};
	};

	let buffer = new Uint8Array(1024);
	let offset = 0;

	while (true) {
		const { value, done } = await reader.read();
		if (done) {
			if (offset === 0) return null;
			break;
		}

		const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
		if (offset + chunk.byteLength > buffer.byteLength) {
			const newBuffer = new Uint8Array(Math.max(buffer.byteLength * 2, offset + chunk.byteLength));
			newBuffer.set(buffer.subarray(0, offset));
			buffer = newBuffer;
		}

		buffer.set(chunk, offset);
		offset += chunk.byteLength;

		const 当前数据 = buffer.subarray(0, offset);
		const 木马结果 = 尝试解析木马首包(当前数据);
		if (木马结果.状态 === 'ok') return { ...木马结果.结果, reader };

		const 魏烈思结果 = 尝试解析魏烈思首包(当前数据);
		if (魏烈思结果.状态 === 'ok') return { ...魏烈思结果.结果, reader };

		if (木马结果.状态 === 'invalid' && 魏烈思结果.状态 === 'invalid') return null;
	}

	const 最终数据 = buffer.subarray(0, offset);
	const 最终木马结果 = 尝试解析木马首包(最终数据);
	if (最终木马结果.状态 === 'ok') return { ...最终木马结果.结果, reader };
	const 最终魏烈思结果 = 尝试解析魏烈思首包(最终数据);
	if (最终魏烈思结果.状态 === 'ok') return { ...最终魏烈思结果.结果, reader };
	return null;
}
///////////////////////////////////////////////////////////////////////gRPC传输数据///////////////////////////////////////////////
async function 处理gRPC请求(传入请求, 目标用户凭据, 反代上下文 = {}) {
	if (!传入请求.body) return null;
	const reader = 传入请求.body.getReader();
	let 首包已验证 = false, 完成首包校验;
	const 首包校验任务 = new Promise(resolve => { 完成首包校验 = resolve; });
	const 远端连接容器 = { socket: null, connectingPromise: null, retryConnect: null, downlinkDrain: Promise.resolve() };
	const 失效远端连接 = () => 失效TCP连接世代(远端连接容器);
	let isDnsQuery = false;
	const 木马UDP上下文 = { 缓存: new Uint8Array(0), 反代地址: 反代上下文.木马反代地址 };
	let 判断是否是木马 = null;
	let 当前写入Socket = null;
	let 远端写入器 = null;
	let GRPC上行写入队列 = null;
	//log('[gRPC] 开始处理双向流');
	const grpcHeaders = new Headers({
		'Content-Type': 'application/grpc',
		'grpc-status': '0',
		'X-Accel-Buffering': 'no',
		'Cache-Control': 'no-store'
	});

	const 下行缓存上限 = 下行Grain包字节;
	const 下行刷新间隔 = 1;

	const 响应流 = new ReadableStream({
		async start(局部流控制器) {
			let 已关闭 = false;
			let 发送队列 = [];
			let 队列字节数 = 0;
			let 刷新定时器 = null;
			let 刷新Microtask已排队 = false;
			const grpcBridge = {
				readyState: WebSocket.OPEN,
				send(data) {
					if (已关闭) return;
					const chunk = data instanceof Uint8Array ? data : new Uint8Array(data);
					const lenBytes数组 = [];
					let remaining = chunk.byteLength >>> 0;
					while (remaining > 127) {
						lenBytes数组.push((remaining & 0x7f) | 0x80);
						remaining >>>= 7;
					}
					lenBytes数组.push(remaining);
					const lenBytes = new Uint8Array(lenBytes数组);
					const protobufLen = 1 + lenBytes.length + chunk.byteLength;
					const frame = new Uint8Array(5 + protobufLen);
					frame[0] = 0;
					frame[1] = (protobufLen >>> 24) & 0xff;
					frame[2] = (protobufLen >>> 16) & 0xff;
					frame[3] = (protobufLen >>> 8) & 0xff;
					frame[4] = protobufLen & 0xff;
					frame[5] = 0x0a;
					frame.set(lenBytes, 6);
					frame.set(chunk, 6 + lenBytes.length);
					发送队列.push(frame);
					队列字节数 += frame.byteLength;
					安排刷新发送队列();
				},
				close() {
					if (this.readyState === WebSocket.CLOSED) return;
					刷新发送队列(true);
					已关闭 = true;
					this.readyState = WebSocket.CLOSED;
					try { 局部流控制器.close() } catch (e) { }
				}
			};

			const 刷新发送队列 = (force = false) => {
				刷新Microtask已排队 = false;
				if (刷新定时器) {
					clearTimeout(刷新定时器);
					刷新定时器 = null;
				}
				if ((!force && 已关闭) || 队列字节数 === 0) return;
				const out = new Uint8Array(队列字节数);
				let offset = 0;
				for (const item of 发送队列) {
					out.set(item, offset);
					offset += item.byteLength;
				}
				发送队列 = [];
				队列字节数 = 0;
				try {
					局部流控制器.enqueue(out);
				} catch (e) {
					已关闭 = true;
					grpcBridge.readyState = WebSocket.CLOSED;
				}
			};

			const 安排刷新发送队列 = () => {
				if (队列字节数 >= 下行缓存上限) {
					刷新发送队列();
					return;
				}
				if (刷新Microtask已排队 || 刷新定时器) return;
				刷新Microtask已排队 = true;
				queueMicrotask(() => {
					刷新Microtask已排队 = false;
					if (已关闭 || 队列字节数 === 0 || 刷新定时器) return;
					刷新定时器 = setTimeout(刷新发送队列, 下行刷新间隔);
				});
			};

			const 关闭连接 = () => {
				if (已关闭) return;
				GRPC上行写入队列?.清空();
				失效远端连接();
				刷新发送队列(true);
				已关闭 = true;
				grpcBridge.readyState = WebSocket.CLOSED;
				if (刷新定时器) clearTimeout(刷新定时器);
				if (远端写入器) {
					try { 远端写入器.releaseLock() } catch (e) { }
					远端写入器 = null;
				}
				当前写入Socket = null;
				try { reader.releaseLock() } catch (e) { }
				try { 木马UDP上下文.反代Socket?.close() } catch (e) { }
				try { 局部流控制器.close() } catch (e) { }
			};

			const 释放远端写入器 = () => {
				if (远端写入器) {
					try { 远端写入器.releaseLock() } catch (e) { }
					远端写入器 = null;
				}
				当前写入Socket = null;
			};

			const 上行写入队列 = GRPC上行写入队列 = 创建上行写入队列({
				获取写入器: () => {
					const 当前连接句柄 = 远端连接容器.socket;
					if (!当前连接句柄) return null;
					if (当前连接句柄 !== 当前写入Socket) {
						释放远端写入器();
						当前写入Socket = 当前连接句柄;
						远端写入器 = 当前连接句柄.writable.getWriter();
					}
					return 远端写入器;
				},
				获取连接任务: () => 远端连接容器.connectingPromise,
				释放写入器: 释放远端写入器,
				重试连接: async () => {
					if (typeof 远端连接容器.retryConnect !== 'function') throw new Error('retry unavailable');
					await 远端连接容器.retryConnect();
				},
				关闭连接,
				名称: 'gRPC上行'
			});

			const 写入远端 = async (payload, allowRetry = true) => {
				return 上行写入队列.写入并等待(payload, allowRetry);
			};

			let 转发失败 = false;
			try {
				let pending = new Uint8Array(0);
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					if (!value || value.byteLength === 0) continue;
					const 当前块 = value instanceof Uint8Array ? value : new Uint8Array(value);
					const merged = new Uint8Array(pending.length + 当前块.length);
					merged.set(pending, 0);
					merged.set(当前块, pending.length);
					pending = merged;
					while (pending.byteLength >= 5) {
						const grpcLen = pending[1] * 0x1000000 + (pending[2] << 16) + (pending[3] << 8) + pending[4];
						if (!首包已验证 && grpcLen > 上行队列最大字节) throw new Error('Initial frame is too large');
						const frameSize = 5 + grpcLen;
						if (pending.byteLength < frameSize) break;
						const grpcPayload = pending.subarray(5, frameSize);
						pending = pending.slice(frameSize);
						if (!grpcPayload.byteLength) continue;
						let payload = grpcPayload;
						if (payload.byteLength >= 2 && payload[0] === 0x0a) {
							let shift = 0;
							let offset = 1;
							let varint有效 = false;
							while (offset < payload.length) {
								const current = payload[offset++];
								if ((current & 0x80) === 0) {
									varint有效 = true;
									break;
								}
								shift += 7;
								if (shift > 35) break;
							}
							if (varint有效) payload = payload.subarray(offset);
						}
						if (!payload.byteLength) continue;
						if (isDnsQuery) {
							if (判断是否是木马) await 转发木马UDP数据(payload, grpcBridge, 木马UDP上下文, 传入请求);
							else await 转发数据报(payload, grpcBridge, null, 传入请求);
							continue;
						}
						if (远端连接容器.socket || 远端连接容器.connectingPromise) {
							if (!(await 写入远端(payload))) throw new Error('Remote socket is not ready');
						} else {
							const 首包bytes = 数据转Uint8Array(payload);
							if (判断是否是木马 === null) 判断是否是木马 = 首包bytes.byteLength >= 58 && 首包bytes[56] === 0x0d && 首包bytes[57] === 0x0a;
							if (判断是否是木马) {
								const 解析结果 = 解析木马请求(首包bytes, 目标用户凭据);
								if (解析结果?.hasError) throw new Error(解析结果.message || 'Invalid trojan request');
								首包已验证 = true;
								完成首包校验(true);
								const { port, hostname, rawClientData, isUDP } = 解析结果;
								输出调试信息(`[gRPC] 木马首包: ${hostname}:${port} | UDP: ${isUDP ? '是' : '否'}`);
								if (是测速目标站(hostname) && 反代上下文.代理类型 === null) {
									grpcBridge.send(构造本地204响应());
									return;
								}
								if (isUDP) {
									isDnsQuery = true;
									木马UDP上下文.目标主机 = hostname;
									木马UDP上下文.目标端口 = port;
									if (木马UDP上下文.反代地址) await 转发木马UDP数据(首包bytes, grpcBridge, 木马UDP上下文, 传入请求);
									else if (有效数据长度(rawClientData) > 0) await 转发木马UDP数据(rawClientData, grpcBridge, 木马UDP上下文, 传入请求);
								} else {
									await 转发字节流(hostname, port, rawClientData, grpcBridge, null, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文, true, 首包bytes);
								}
							} else {
								判断是否是木马 = false;
								const 解析结果 = 解析魏烈思请求(首包bytes, 目标用户凭据);
								if (解析结果?.hasError) throw new Error(解析结果.message || 'Invalid 魏烈思 request');
								首包已验证 = true;
								完成首包校验(true);
								const { port, hostname, version, isUDP, rawClientData } = 解析结果;
								输出调试信息(`[gRPC] 魏烈思首包: ${hostname}:${port} | UDP: ${isUDP ? '是' : '否'}`);
								const 首包响应头 = new Uint8Array([version, 0]);
								if (是测速目标站(hostname) && 反代上下文.代理类型 === null) {
									grpcBridge.send(构造本地204响应(首包响应头));
									return;
								}
								if (isUDP) {
									if (port !== 53) throw new Error('UDP is not supported');
									isDnsQuery = true;
								}
								grpcBridge.send(首包响应头);
								const 原始字节内容 = rawClientData;
								if (isDnsQuery) {
									if (判断是否是木马) await 转发木马UDP数据(原始字节内容, grpcBridge, 木马UDP上下文, 传入请求);
									else await 转发数据报(原始字节内容, grpcBridge, null, 传入请求);
								}
								else await 转发字节流(hostname, port, 原始字节内容, grpcBridge, null, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文);
							}
						}
					}
					刷新发送队列();
				}
				await 上行写入队列.等待空();
			} catch (失败原因) {
				转发失败 = true;
				输出调试信息(`[gRPC转发] 处理失败: ${失败原因?.message || 失败原因}`);
			} finally {
				if (!首包已验证) 完成首包校验(false);
				const 保持木马UDP反代下行 = !转发失败 && isDnsQuery && 判断是否是木马 && 木马UDP上下文.反代地址 && 木马UDP上下文.反代Socket;
				if (保持木马UDP反代下行) {
					上行写入队列.清空();
					失效远端连接();
					释放远端写入器();
					try { reader.releaseLock() } catch (e) { }
				} else {
					关闭连接();
				}
			}
		},
		cancel() {
			GRPC上行写入队列?.清空();
			失效远端连接();
			try { 木马UDP上下文.反代Socket?.close() } catch (e) { }
			try { reader.releaseLock() } catch (e) { }
		}
	});
	// 只有凭据正确才发送协议响应头；合法客户端仍在首包后立即获得流式响应。
	if (!(await 首包校验任务)) return null;
	return new Response(响应流, { status: 200, headers: grpcHeaders });
}

function 是有效WS早期数据(bytes, token) {
	if (!bytes?.byteLength) return false;
	if (bytes.byteLength >= 18 && UUID字节匹配(bytes, 1, token)) return true;
	if (bytes.byteLength < 58 || bytes[56] !== 0x0d || bytes[57] !== 0x0a) return false;

	const trojanPassword = 计算认证摘要(token);
	for (let i = 0; i < 56; i++) {
		if (bytes[i] !== trojanPassword.charCodeAt(i)) return false;
	}
	return true;
}

function 解码WS早期数据(header, token) {
	if (!header) return null;
	if (header.length > WS早期数据最大头长度) throw new Error('early data is too large');

	let bytes;
	const Uint8ArrayBase64 = /** @type {any} */ (Uint8Array);
	if (typeof Uint8ArrayBase64.fromBase64 === 'function') {
		try {
			bytes = Uint8ArrayBase64.fromBase64(header, { alphabet: 'base64url' });
		} catch (_) { }
	}
	if (!bytes) {
		let normalized = header.replace(/-/g, '+').replace(/_/g, '/');
		const padding = normalized.length % 4;
		if (padding) normalized += '='.repeat(4 - padding);
		let binaryString;
		try {
			binaryString = atob(normalized);
		} catch (_) {
			return null;
		}
		bytes = new Uint8Array(binaryString.length);
		for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
	}

	if (bytes.byteLength > WS早期数据最大字节) throw new Error('early data is too large');
	return 是有效WS早期数据(bytes, token) ? bytes : null;
}

///////////////////////////////////////////////////////////////////////WS传输数据///////////////////////////////////////////////
async function 处理WS请求(传入请求, 目标用户凭据, 请求地址对象, 反代上下文 = {}) {
	const earlyDataHeader = 传入请求.headers.get('sec-websocket-protocol') || '';
	const SS模式禁用EarlyData = !!请求地址对象.searchParams.get('enc');
	let 早期数据 = null;
	try {
		if (!SS模式禁用EarlyData && earlyDataHeader) 早期数据 = 解码WS早期数据(earlyDataHeader, 目标用户凭据);
	} catch (失败原因) {
		输出调试信息(`[WebSocket] 早期数据无效: ${失败原因?.message || 失败原因}`);
		return null;
	}
	const WS套接字对 = new WebSocketPair();
	const [clientSock, serverSock] = Object.values(WS套接字对);
	try { (/** @type {any} */ (serverSock)).accept({ allowHalfOpen: true }) }
	catch (_) { serverSock.accept() }
	serverSock.binaryType = 'arraybuffer';
	let 远端连接容器 = { socket: null, connectingPromise: null, retryConnect: null, downlinkDrain: Promise.resolve() };
	const 失效远端连接 = () => 失效TCP连接世代(远端连接容器);
	let isDnsQuery = false;
	let 判断是否是木马 = null;
	const 木马UDP上下文 = { 缓存: new Uint8Array(0), 反代地址: 反代上下文.木马反代地址 };
	let WS上行写入队列 = null;
	let WS显式传输链 = Promise.resolve();
	let WS显式传输停止接收 = false, WS显式传输失败 = false, WS显式传输收尾已入队 = false;
	let WS显式队列字节 = 0, WS显式队列条目 = 0;
	let 判断协议类型 = null, 当前写入Socket = null, 远端写入器 = null;
	let ss上下文 = null, ss初始化任务 = null;
	let WS本地测速模式 = false, WS本地测速回包Socket = null;
	let WS本地测速请求缓存 = new Uint8Array(0);
	let WS本地测速首包响应头 = null;
	const WS本地测速请求上限 = 64 * 1024;

	const 发送WS本地测速响应 = async () => {
		if (!WS本地测速回包Socket) return;
		const 首包响应头 = WS本地测速首包响应头;
		WS本地测速首包响应头 = null;
		await 发送消息并等待(WS本地测速回包Socket, 构造WS本地204响应(首包响应头));
	};

	const 查找HTTP请求头结尾 = (data) => {
		for (let i = 0; i <= data.byteLength - 4; i++) {
			if (data[i] === 0x0d && data[i + 1] === 0x0a && data[i + 2] === 0x0d && data[i + 3] === 0x0a) return i + 4;
		}
		return -1;
	};

	const 处理WS本地测速数据 = async (data) => {
		const chunk = 数据转Uint8Array(data);
		if (!chunk.byteLength) return;
		if (WS本地测速请求缓存.byteLength + chunk.byteLength > WS本地测速请求上限) throw new Error('WS local speed-test request is too large');
		WS本地测速请求缓存 = 拼接字节数据(WS本地测速请求缓存, chunk);

		while (WS本地测速请求缓存.byteLength) {
			const headerEnd = 查找HTTP请求头结尾(WS本地测速请求缓存);
			if (headerEnd === -1) return;
			const headerText = 魏烈思文本解码器.decode(WS本地测速请求缓存.subarray(0, headerEnd));
			const contentLengthMatch = headerText.match(/(?:^|\r\n)content-length\s*:\s*(\d+)/i);
			const 响应正文长度 = contentLengthMatch ? Number(contentLengthMatch[1]) : 0;
			const requestLength = headerEnd + 响应正文长度;
			if (!Number.isSafeInteger(响应正文长度) || requestLength > WS本地测速请求上限) throw new Error('WS local speed-test request body is too large');
			if (WS本地测速请求缓存.byteLength < requestLength) return;
			WS本地测速请求缓存 = WS本地测速请求缓存.slice(requestLength);
			await 发送WS本地测速响应();
		}
	};

	const 启用WS本地测速模式 = async (回包Socket, 首包响应头 = null, 首请求数据 = null) => {
		WS本地测速模式 = true;
		WS本地测速回包Socket = 回包Socket;
		WS本地测速请求缓存 = new Uint8Array(0);
		WS本地测速首包响应头 = 首包响应头;
		if (有效数据长度(首请求数据) > 0) await 处理WS本地测速数据(首请求数据);
	};

	const 释放远端写入器 = () => {
		if (远端写入器) {
			try { 远端写入器.releaseLock() } catch (e) { }
			远端写入器 = null;
		}
		当前写入Socket = null;
	};

	const 上行写入队列 = WS上行写入队列 = 创建上行写入队列({
		获取写入器: () => {
			const 当前连接句柄 = 远端连接容器.socket;
			if (!当前连接句柄) return null;
			if (当前连接句柄 !== 当前写入Socket) {
				释放远端写入器();
				当前写入Socket = 当前连接句柄;
				远端写入器 = 当前连接句柄.writable.getWriter();
			}
			return 远端写入器;
		},
		获取连接任务: () => 远端连接容器.connectingPromise,
		释放写入器: 释放远端写入器,
		重试连接: async () => {
			if (typeof 远端连接容器.retryConnect !== 'function') throw new Error('retry unavailable');
			await 远端连接容器.retryConnect();
		},
		关闭连接: 失败原因 => 处理WS显式传输错误(失败原因),
		名称: 'WS上行'
	});

	const 写入远端 = async (chunk, allowRetry = true) => {
		return 上行写入队列.写入(chunk, allowRetry);
	};

	const 获取SS上下文 = async () => {
		if (ss上下文) return ss上下文;
		if (!ss初始化任务) {
			ss初始化任务 = (async () => {
				const 请求加密方式 = (请求地址对象.searchParams.get('enc') || '').toLowerCase();
				const 首选加密配置 = SS支持加密配置[请求加密方式] || SS支持加密配置['aes-128-gcm'];
				const 入站候选加密配置 = [首选加密配置, ...Object.values(SS支持加密配置).filter(c => c.method !== 首选加密配置.method)];
				const 入站主密钥任务缓存 = new Map();
				const 取入站主密钥任务 = (config) => {
					if (!入站主密钥任务缓存.has(config.method)) 入站主密钥任务缓存.set(config.method, SS派生主密钥(目标用户凭据, config.keyLen));
					return 入站主密钥任务缓存.get(config.method);
				};
				const 入站状态 = {
					buffer: new Uint8Array(0),
					hasSalt: false,
					waitPayloadLength: null,
					decryptKey: null,
					nonceCounter: new Uint8Array(SSNonce长度),
					加密配置: null,
				};
				const 初始化入站解密状态 = async () => {
					const lengthCipherTotalLength = 2 + SSAEAD标签长度;
					const 最大盐长度 = Math.max(...入站候选加密配置.map(c => c.saltLen));
					const 最大对齐扫描字节 = 16;
					const 可扫描最大偏移 = Math.min(最大对齐扫描字节, Math.max(0, 入站状态.buffer.byteLength - (lengthCipherTotalLength + Math.min(...入站候选加密配置.map(c => c.saltLen)))));
					for (let offset = 0; offset <= 可扫描最大偏移; offset++) {
						for (const 加密配置 of 入站候选加密配置) {
							const 初始化最小长度 = offset + 加密配置.saltLen + lengthCipherTotalLength;
							if (入站状态.buffer.byteLength < 初始化最小长度) continue;
							const salt = 入站状态.buffer.subarray(offset, offset + 加密配置.saltLen);
							const lengthCipher = 入站状态.buffer.subarray(offset + 加密配置.saltLen, 初始化最小长度);
							const masterKey = await 取入站主密钥任务(加密配置);
							const decryptKey = await SS派生会话密钥(加密配置, masterKey, salt, ['decrypt']);
							const nonceCounter = new Uint8Array(SSNonce长度);
							try {
								const lengthPlain = await SSAEAD解密(decryptKey, nonceCounter, lengthCipher);
								if (lengthPlain.byteLength !== 2) continue;
								const payloadLength = (lengthPlain[0] << 8) | lengthPlain[1];
								if (payloadLength < 0 || payloadLength > 加密配置.maxChunk) continue;
								if (offset > 0) 输出调试信息(`[SS入站] 检测到前导噪声 ${offset}B，已自动对齐`);
								if (加密配置.method !== 首选加密配置.method) 输出调试信息(`[SS入站] URL enc=${请求加密方式 || 首选加密配置.method} 与实际 ${加密配置.method} 不一致，已自动切换`);
								入站状态.buffer = 入站状态.buffer.subarray(初始化最小长度);
								入站状态.decryptKey = decryptKey;
								入站状态.nonceCounter = nonceCounter;
								入站状态.waitPayloadLength = payloadLength;
								入站状态.加密配置 = 加密配置;
								入站状态.hasSalt = true;
								return true;
							} catch (_) { }
						}
					}
					const 初始化失败判定长度 = 最大盐长度 + lengthCipherTotalLength + 最大对齐扫描字节;
					if (入站状态.buffer.byteLength >= 初始化失败判定长度) {
						throw new Error(`SS handshake decrypt failed (enc=${请求加密方式 || 'auto'}, candidates=${入站候选加密配置.map(c => c.method).join('/')})`);
					}
					return false;
				};
				const 入站解密器 = {
					async 输入(dataChunk) {
						const chunk = 数据转Uint8Array(dataChunk);
						if (chunk.byteLength > 0) 入站状态.buffer = 拼接字节数据(入站状态.buffer, chunk);
						if (!入站状态.hasSalt) {
							const 初始化成功 = await 初始化入站解密状态();
							if (!初始化成功) return [];
						}
						const plaintextChunks = [];
						while (true) {
							if (入站状态.waitPayloadLength === null) {
								const lengthCipherTotalLength = 2 + SSAEAD标签长度;
								if (入站状态.buffer.byteLength < lengthCipherTotalLength) break;
								const lengthCipher = 入站状态.buffer.subarray(0, lengthCipherTotalLength);
								入站状态.buffer = 入站状态.buffer.subarray(lengthCipherTotalLength);
								const lengthPlain = await SSAEAD解密(入站状态.decryptKey, 入站状态.nonceCounter, lengthCipher);
								if (lengthPlain.byteLength !== 2) throw new Error('SS length decrypt failed');
								const payloadLength = (lengthPlain[0] << 8) | lengthPlain[1];
								if (payloadLength < 0 || payloadLength > 入站状态.加密配置.maxChunk) throw new Error(`SS payload length invalid: ${payloadLength}`);
								入站状态.waitPayloadLength = payloadLength;
							}
							const payloadCipherTotalLength = 入站状态.waitPayloadLength + SSAEAD标签长度;
							if (入站状态.buffer.byteLength < payloadCipherTotalLength) break;
							const payloadCipher = 入站状态.buffer.subarray(0, payloadCipherTotalLength);
							入站状态.buffer = 入站状态.buffer.subarray(payloadCipherTotalLength);
							const payloadPlain = await SSAEAD解密(入站状态.decryptKey, 入站状态.nonceCounter, payloadCipher);
							plaintextChunks.push(payloadPlain);
							入站状态.waitPayloadLength = null;
						}
						return plaintextChunks;
					},
				};
				let 出站加密器 = null;
				const SS单批最大字节 = 32 * 1024;
				const 获取出站加密器 = async () => {
					if (出站加密器) return 出站加密器;
					if (!入站状态.加密配置) throw new Error('SS cipher is not negotiated');
					const 出站加密配置 = 入站状态.加密配置;
					const 出站主密钥 = await SS派生主密钥(目标用户凭据, 出站加密配置.keyLen);
					const 出站随机字节 = crypto.getRandomValues(new Uint8Array(出站加密配置.saltLen));
					const 出站加密密钥 = await SS派生会话密钥(出站加密配置, 出站主密钥, 出站随机字节, ['encrypt']);
					const 出站Nonce计数器 = new Uint8Array(SSNonce长度);
					let 随机字节已发送 = false;
					出站加密器 = {
						async 加密并发送(dataChunk, 发送封装分块) {
							const plaintextData = 数据转Uint8Array(dataChunk);
							if (!随机字节已发送) {
								await 发送封装分块(出站随机字节);
								随机字节已发送 = true;
							}
							if (plaintextData.byteLength === 0) return;
							let offset = 0;
							while (offset < plaintextData.byteLength) {
								const end = Math.min(offset + 出站加密配置.maxChunk, plaintextData.byteLength);
								const payloadPlain = plaintextData.subarray(offset, end);
								const lengthPlain = new Uint8Array(2);
								lengthPlain[0] = (payloadPlain.byteLength >>> 8) & 0xff;
								lengthPlain[1] = payloadPlain.byteLength & 0xff;
								const lengthCipher = await SSAEAD加密(出站加密密钥, 出站Nonce计数器, lengthPlain);
								const payloadCipher = await SSAEAD加密(出站加密密钥, 出站Nonce计数器, payloadPlain);
								const frame = new Uint8Array(lengthCipher.byteLength + payloadCipher.byteLength);
								frame.set(lengthCipher, 0);
								frame.set(payloadCipher, lengthCipher.byteLength);
								await 发送封装分块(frame);
								offset = end;
							}
						},
					};
					return 出站加密器;
				};
				let SS发送队列 = Promise.resolve();
				const SS入队发送 = (chunk) => {
					SS发送队列 = SS发送队列.then(async () => {
						if (serverSock.readyState !== WebSocket.OPEN) return;
						const 已初始化出站加密器 = await 获取出站加密器();
						await 已初始化出站加密器.加密并发送(chunk, async (encryptedChunk) => {
							if (encryptedChunk.byteLength > 0 && serverSock.readyState === WebSocket.OPEN) {
								await 发送消息并等待(serverSock, encryptedChunk.buffer);
							}
						});
					}).catch((异常对象) => {
						输出调试信息(`[SS发送] 加密失败: ${异常对象?.message || 异常对象}`);
						安静关闭连接(serverSock);
					});
					return SS发送队列;
				};
				const 回包Socket = {
					get readyState() {
						return serverSock.readyState;
					},
					send(data) {
						const chunk = 数据转Uint8Array(data);
						if (chunk.byteLength <= SS单批最大字节) {
							return SS入队发送(chunk);
						}
						for (let i = 0; i < chunk.byteLength; i += SS单批最大字节) {
							SS入队发送(chunk.subarray(i, Math.min(i + SS单批最大字节, chunk.byteLength)));
						}
						return SS发送队列;
					},
					close() {
						安静关闭连接(serverSock);
					}
				};
				ss上下文 = {
					入站解密器,
					回包Socket,
					首包已建立: false,
					目标主机: '',
					目标端口: 0,
				};
				return ss上下文;
			})().finally(() => { ss初始化任务 = null });
		}
		return ss初始化任务;
	};

	const 处理SS数据 = async (chunk) => {
		const 上下文 = await 获取SS上下文();
		let 明文块数组 = null;
		try {
			明文块数组 = await 上下文.入站解密器.输入(chunk);
		} catch (失败原因) {
			const msg = 失败原因?.message || `${失败原因}`;
			if (msg.includes('Decryption failed') || msg.includes('SS handshake decrypt failed') || msg.includes('SS length decrypt failed')) {
				输出调试信息(`[SS入站] 解密失败，连接关闭: ${msg}`);
				安静关闭连接(serverSock);
				return;
			}
			throw 失败原因;
		}
		for (const 明文块 of 明文块数组) {
			if (WS本地测速模式) {
				await 处理WS本地测速数据(明文块);
				continue;
			}
			let 已写入 = false;
			try {
				已写入 = await 写入远端(明文块, false);
			} catch (失败原因) {
				if ((/** @type {any} */ (失败原因))?.isQueueOverflow) throw 失败原因;
				已写入 = false;
			}
			if (已写入) continue;
			if (上下文.首包已建立 && 上下文.目标主机 && 上下文.目标端口 > 0) {
				await 转发字节流(上下文.目标主机, 上下文.目标端口, 明文块, 上下文.回包Socket, null, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文);
				continue;
			}
			const 明文数据 = 数据转Uint8Array(明文块);
			if (明文数据.byteLength < 3) throw new Error('invalid ss data');
			const addressType = 明文数据[0];
			let cursor = 1;
			let hostname = '';
			if (addressType === 1) {
				if (明文数据.byteLength < cursor + 4 + 2) throw new Error('invalid ss ipv4 length');
				hostname = `${明文数据[cursor]}.${明文数据[cursor + 1]}.${明文数据[cursor + 2]}.${明文数据[cursor + 3]}`;
				cursor += 4;
			} else if (addressType === 3) {
				if (明文数据.byteLength < cursor + 1) throw new Error('invalid ss domain length');
				const domainLength = 明文数据[cursor];
				cursor += 1;
				if (明文数据.byteLength < cursor + domainLength + 2) throw new Error('invalid ss domain data');
				hostname = SS文本解码器.decode(明文数据.subarray(cursor, cursor + domainLength));
				cursor += domainLength;
			} else if (addressType === 4) {
				if (明文数据.byteLength < cursor + 16 + 2) throw new Error('invalid ss ipv6 length');
				const ipv6 = [];
				const ipv6View = new DataView(明文数据.buffer, 明文数据.byteOffset + cursor, 16);
				for (let i = 0; i < 8; i++) ipv6.push(ipv6View.getUint16(i * 2).toString(16));
				hostname = ipv6.join(':');
				cursor += 16;
			} else {
				throw new Error(`invalid ss addressType: ${addressType}`);
			}
			if (!hostname) throw new Error(`invalid ss address: ${addressType}`);
			const port = (明文数据[cursor] << 8) | 明文数据[cursor + 1];
			cursor += 2;
			const rawClientData = 明文数据.subarray(cursor);
			if (是测速目标站(hostname) && 反代上下文.代理类型 === null) {
				await 启用WS本地测速模式(上下文.回包Socket, null, rawClientData);
				return;
			}
			上下文.首包已建立 = true;
			上下文.目标主机 = hostname;
			上下文.目标端口 = port;
			await 转发字节流(hostname, port, rawClientData, 上下文.回包Socket, null, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文);
		}
	};

	const 处理WS入站数据 = async (chunk) => {
		let 当前块字节 = null;
		if (isDnsQuery) {
			if (判断是否是木马) return await 转发木马UDP数据(chunk, serverSock, 木马UDP上下文, 传入请求);
			return await 转发数据报(chunk, serverSock, null, 传入请求);
		}
		if (判断协议类型 === 'ss') {
			await 处理SS数据(chunk);
			return;
		}
		if (WS本地测速模式) {
			await 处理WS本地测速数据(chunk);
			return;
		}
		if (await 写入远端(chunk)) return;

		if (判断协议类型 === null) {
			if (请求地址对象.searchParams.get('enc')) 判断协议类型 = 'ss';
			else {
				当前块字节 = 当前块字节 || 数据转Uint8Array(chunk);
				const bytes = 当前块字节;
				判断协议类型 = bytes.byteLength >= 58 && bytes[56] === 0x0d && bytes[57] === 0x0a ? '木马' : '魏烈思';
			}
			判断是否是木马 = 判断协议类型 === '木马';
			输出调试信息(`[WS转发] 协议类型: ${判断协议类型} | 来自: ${请求地址对象.host} | UA: ${传入请求.headers.get('user-agent') || '未知'}`);
		}

		if (判断协议类型 === 'ss') {
			await 处理SS数据(chunk);
			return;
		}
		if (await 写入远端(chunk)) return;
		if (判断协议类型 === '木马') {
			const 解析结果 = 解析木马请求(chunk, 目标用户凭据);
			if (解析结果?.hasError) throw new Error(解析结果.message || 'Invalid trojan request');
			const { port, hostname, rawClientData, isUDP } = 解析结果;
			if (是测速目标站(hostname) && 反代上下文.代理类型 === null) {
				await 启用WS本地测速模式(serverSock, null, rawClientData);
				return;
			}
			if (isUDP) {
				isDnsQuery = true;
				木马UDP上下文.目标主机 = hostname;
				木马UDP上下文.目标端口 = port;
				if (木马UDP上下文.反代地址) return 转发木马UDP数据(当前块字节 || 数据转Uint8Array(chunk), serverSock, 木马UDP上下文, 传入请求);
				if (有效数据长度(rawClientData) > 0) return 转发木马UDP数据(rawClientData, serverSock, 木马UDP上下文, 传入请求);
				return;
			}
			await 转发字节流(hostname, port, rawClientData, serverSock, null, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文, true, 当前块字节 || 数据转Uint8Array(chunk));
		} else {
			判断是否是木马 = false;
			当前块字节 = 当前块字节 || 数据转Uint8Array(chunk);
			const bytes = 当前块字节;
			const 解析结果 = 解析魏烈思请求(bytes, 目标用户凭据);
			if (解析结果?.hasError) throw new Error(解析结果.message || 'Invalid 魏烈思 request');
			const { port, hostname, version, isUDP, rawClientData } = 解析结果;
			const 首包响应头 = new Uint8Array([version, 0]);
			if (是测速目标站(hostname) && 反代上下文.代理类型 === null) {
				await 启用WS本地测速模式(serverSock, 首包响应头, rawClientData);
				return;
			}
			if (isUDP) {
				if (port === 53) isDnsQuery = true;
				else throw new Error('UDP is not supported');
			}
			const 原始字节内容 = rawClientData;
			if (isDnsQuery) {
				if (判断是否是木马) return 转发木马UDP数据(原始字节内容, serverSock, 木马UDP上下文, 传入请求);
				return 转发数据报(原始字节内容, serverSock, 首包响应头, 传入请求);
			}
			await 转发字节流(hostname, port, 原始字节内容, serverSock, 首包响应头, 远端连接容器, 目标用户凭据, 传入请求, 反代上下文);
		}
	};

	const 处理WS显式传输错误 = (失败原因) => {
		if (WS显式传输失败) return;
		WS显式传输失败 = true;
		WS显式传输停止接收 = true;
		WS显式队列字节 = 0;
		WS显式队列条目 = 0;
		const msg = 失败原因?.message || `${失败原因}`;
		if (msg.includes('Network connection lost') || msg.includes('ReadableStream is closed')) {
			输出调试信息(`[WS转发] 连接结束: ${msg}`);
		} else {
			输出调试信息(`[WS转发] 处理失败: ${msg}`);
		}
		上行写入队列.清空();
		释放远端写入器();
		失效远端连接();
		try { 木马UDP上下文.反代Socket?.close() } catch (e) { }
		安静关闭连接(serverSock);
	};

	const 追加WS显式传输任务 = (任务) => {
		WS显式传输链 = WS显式传输链.then(任务).catch(处理WS显式传输错误);
		return WS显式传输链;
	};

	const 入队WS显式传输 = (data) => {
		if (WS显式传输停止接收 || WS显式传输失败) return;
		const chunkSize = Math.max(0, 有效数据长度(data));
		const nextBytes = WS显式队列字节 + chunkSize;
		const nextItems = WS显式队列条目 + 1;
		if (nextBytes > 上行队列最大字节 || nextItems > 上行队列最大条目) {
			处理WS显式传输错误(new Error(`[WS显式传输] 队列溢出: ${nextBytes}B/${nextItems}`));
			return;
		}
		WS显式队列字节 = nextBytes;
		WS显式队列条目 = nextItems;
		追加WS显式传输任务(async () => {
			WS显式队列字节 = Math.max(0, WS显式队列字节 - chunkSize);
			WS显式队列条目 = Math.max(0, WS显式队列条目 - 1);
			if (WS显式传输失败) return;
			await 处理WS入站数据(data);
		});
	};

	const 收尾WS显式传输 = () => {
		if (WS显式传输收尾已入队) return;
		WS显式传输收尾已入队 = true;
		WS显式传输停止接收 = true;
		追加WS显式传输任务(async () => {
			if (WS显式传输失败) return;
			await 上行写入队列.等待空();
			释放远端写入器();
			失效远端连接();
			try { 木马UDP上下文.反代Socket?.close() } catch (e) { }
		});
	};

	serverSock.addEventListener('message', (event) => {
		入队WS显式传输(event.data);
	});
	serverSock.addEventListener('close', () => {
		安静关闭连接(serverSock);
		收尾WS显式传输();
	});
	serverSock.addEventListener('error', (失败原因) => {
		处理WS显式传输错误(失败原因);
	});

	// SS 模式下禁用 sec-websocket-protocol early-data，避免把子协议值（如 "binary"）误当作 base64 数据注入首包导致 AEAD 解密失败。
	if (早期数据?.byteLength) 入队WS显式传输(早期数据.buffer);

	return new Response(null, { status: 101, webSocket: clientSock, headers: { 'Sec-WebSocket-Extensions': '' } });
}

const 木马文本解码器 = new TextDecoder();

function 解析木马反代地址(address) {
	const raw = String(address || '').trim();
	if (!raw || raw.includes('/') || raw.includes('@') || raw.includes('://')) throw new Error('木马反代仅支持 host:port');
	let hostname = '', portText = '';
	if (raw.startsWith('[')) {
		const 匹配 = raw.match(/^(\[[^\]]+\]):(\d+)$/);
		if (!匹配) throw new Error('无效的 IPv6 木马反代地址');
		hostname = 匹配[1];
		portText = 匹配[2];
	} else {
		const parts = raw.split(':');
		if (parts.length !== 2) throw new Error('木马反代仅支持 host:port');
		hostname = parts[0];
		portText = parts[1];
	}
	const port = Number(portText);
	if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的木马反代端口');
	return { hostname, port };
}

async function 连接木马反代(首包数据, TCP连接, 木马反代目标) {
	if (!木马反代目标) throw new Error('trojan fallback is not configured');
	const 当前连接句柄 = TCP连接({ hostname: 移除地址方括号(木马反代目标.hostname), port: 木马反代目标.port });
	let writer = null;
	try {
		if (当前连接句柄.opened) await 当前连接句柄.opened;
		if (有效数据长度(首包数据) > 0) {
			writer = 当前连接句柄.writable.getWriter();
			await writer.write(数据转Uint8Array(首包数据));
		}
		return 当前连接句柄;
	} catch (异常对象) {
		try { 当前连接句柄?.close?.() } catch (e) { }
		throw 异常对象;
	} finally {
		try { writer?.releaseLock() } catch (e) { }
	}
}

function 提取木马反代握手数据(首包数据, 原始字节内容) {
	const 首包 = 数据转Uint8Array(首包数据);
	const payload = 数据转Uint8Array(原始字节内容);
	if (!payload.byteLength) return 首包;
	const 握手长度 = 首包.byteLength - payload.byteLength;
	if (握手长度 <= 0) return 首包;
	for (let i = 0; i < payload.byteLength; i++) {
		if (首包[握手长度 + i] !== payload[i]) return 首包;
	}
	return 首包.subarray(0, 握手长度);
}

async function 转发木马UDP反代数据(chunk, 消息双向连接, 上下文, 传入请求) {
	const data = 数据转Uint8Array(chunk);
	if (!上下文.反代Socket) {
		const TCP连接 = 创建请求TCP连接器(传入请求);
		const 当前连接句柄 = await 连接木马反代(data, TCP连接, 上下文.反代地址);
		上下文.反代Socket = 当前连接句柄;
		当前连接句柄.closed.catch(() => { }).finally(() => 安静关闭连接(消息双向连接));
		桥接下行数据流(当前连接句柄, 消息双向连接, null, null);
		return;
	}
	if (!data.byteLength) return;
	const writer = 上下文.反代Socket.writable.getWriter();
	try { await writer.write(data) }
	finally { try { writer.releaseLock() } catch (e) { } }
}

function 解析木马请求(buffer, passwordPlainText) {
	const data = 数据转Uint8Array(buffer);
	const sha224Password = 计算认证摘要(passwordPlainText);
	if (data.byteLength < 58) return { hasError: true, message: "invalid data" };
	let crLfIndex = 56;
	if (data[crLfIndex] !== 0x0d || data[crLfIndex + 1] !== 0x0a) return { hasError: true, message: "invalid header format" };
	for (let i = 0; i < crLfIndex; i++) {
		if (data[i] !== sha224Password.charCodeAt(i)) return { hasError: true, message: "invalid password" };
	}

	const socks5Index = crLfIndex + 2;
	if (data.byteLength < socks5Index + 6) return { hasError: true, message: "invalid S5 request data" };

	const cmd = data[socks5Index];
	if (cmd !== 1 && cmd !== 3) return { hasError: true, message: "unsupported command, only TCP/UDP is allowed" };
	const isUDP = cmd === 3;

	const atype = data[socks5Index + 1];
	let addressLength = 0;
	let addressIndex = socks5Index + 2;
	let address = "";
	switch (atype) {
		case 1: // IPv4
			addressLength = 4;
			if (data.byteLength < addressIndex + addressLength + 4) return { hasError: true, message: "invalid S5 request data" };
			address = `${data[addressIndex]}.${data[addressIndex + 1]}.${data[addressIndex + 2]}.${data[addressIndex + 3]}`;
			break;
		case 3: // Domain
			if (data.byteLength < addressIndex + 1) return { hasError: true, message: "invalid S5 request data" };
			addressLength = data[addressIndex];
			addressIndex += 1;
			if (data.byteLength < addressIndex + addressLength + 4) return { hasError: true, message: "invalid S5 request data" };
			address = 木马文本解码器.decode(data.subarray(addressIndex, addressIndex + addressLength));
			break;
		case 4: // IPv6
			addressLength = 16;
			if (data.byteLength < addressIndex + addressLength + 4) return { hasError: true, message: "invalid S5 request data" };
			const ipv6 = [];
			for (let i = 0; i < 8; i++) {
				const partIndex = addressIndex + i * 2;
				ipv6.push(((data[partIndex] << 8) | data[partIndex + 1]).toString(16));
			}
			address = ipv6.join(":");
			break;
		default:
			return { hasError: true, message: `invalid addressType is ${atype}` };
	}

	if (!address) {
		return { hasError: true, message: `address is empty, addressType is ${atype}` };
	}

	const portIndex = addressIndex + addressLength;
	if (data.byteLength < portIndex + 4) return { hasError: true, message: "invalid S5 request data" };
	const portRemote = (data[portIndex] << 8) | data[portIndex + 1];

	return {
		hasError: false,
		addressType: atype,
		port: portRemote,
		hostname: address,
		isUDP,
		rawClientData: data.subarray(portIndex + 4)
	};
}

const UUID字节缓存 = new Map();
const 魏烈思文本解码器 = new TextDecoder();

function 读取十六进制半字节(code) {
	if (code >= 48 && code <= 57) return code - 48;
	code |= 32;
	if (code >= 97 && code <= 102) return code - 87;
	return -1;
}

function 获取UUID字节(uuid) {
	const key = String(uuid || '');
	let cached = UUID字节缓存.get(key);
	if (cached) return cached;

	const clean = key.replace(/-/g, '');
	if (clean.length !== 32) return null;

	const bytes = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		const high = 读取十六进制半字节(clean.charCodeAt(i * 2));
		const low = 读取十六进制半字节(clean.charCodeAt(i * 2 + 1));
		if (high < 0 || low < 0) return null;
		bytes[i] = (high << 4) | low;
	}

	if (UUID字节缓存.size >= 32) UUID字节缓存.clear();
	UUID字节缓存.set(key, bytes);
	return bytes;
}

function UUID字节匹配(data, offset, uuid) {
	const expected = 获取UUID字节(uuid);
	if (!expected || data.byteLength < offset + 16) return false;
	for (let i = 0; i < 16; i++) {
		if (data[offset + i] !== expected[i]) return false;
	}
	return true;
}

function 解析魏烈思请求(chunk, token) {
	const data = 数据转Uint8Array(chunk);
	const length = data.byteLength;
	if (length < 24) return { hasError: true, message: 'Invalid data' };
	const version = data[0];
	if (!UUID字节匹配(data, 1, token)) return { hasError: true, message: 'Invalid uuid' };

	const optLen = data[17];
	const cmdIndex = 18 + optLen;
	if (length < cmdIndex + 4) return { hasError: true, message: 'Invalid data' };

	const cmd = data[cmdIndex];
	let isUDP = false;
	if (cmd === 1) { } else if (cmd === 2) { isUDP = true } else { return { hasError: true, message: 'Invalid command' } }

	const portIdx = cmdIndex + 1;
	const port = (data[portIdx] << 8) | data[portIdx + 1];
	let addrValIdx = portIdx + 3, addrLen = 0, hostname = '';
	const addressType = data[portIdx + 2];
	switch (addressType) {
		case 1:
			addrLen = 4;
			if (length < addrValIdx + addrLen) return { hasError: true, message: 'Invalid IPv4 address length' };
			hostname = `${data[addrValIdx]}.${data[addrValIdx + 1]}.${data[addrValIdx + 2]}.${data[addrValIdx + 3]}`;
			break;
		case 2:
			if (length < addrValIdx + 1) return { hasError: true, message: 'Invalid domain length' };
			addrLen = data[addrValIdx];
			addrValIdx += 1;
			if (length < addrValIdx + addrLen) return { hasError: true, message: 'Invalid domain data' };
			hostname = 魏烈思文本解码器.decode(data.subarray(addrValIdx, addrValIdx + addrLen));
			break;
		case 3:
			addrLen = 16;
			if (length < addrValIdx + addrLen) return { hasError: true, message: 'Invalid IPv6 address length' };
			const ipv6 = [];
			for (let i = 0; i < 8; i++) {
				const base = addrValIdx + i * 2;
				ipv6.push(((data[base] << 8) | data[base + 1]).toString(16));
			}
			hostname = ipv6.join(':');
			break;
		default:
			return { hasError: true, message: `Invalid address type: ${addressType}` };
	}
	if (!hostname) return { hasError: true, message: `Invalid address: ${addressType}` };
	const rawIndex = addrValIdx + addrLen;
	return { hasError: false, addressType, port, hostname, isUDP, rawClientData: data.subarray(rawIndex), version };
}

const SS支持加密配置 = {
	'aes-128-gcm': { method: 'aes-128-gcm', keyLen: 16, saltLen: 16, maxChunk: 0x3fff, aesLength: 128 },
	'aes-256-gcm': { method: 'aes-256-gcm', keyLen: 32, saltLen: 32, maxChunk: 0x3fff, aesLength: 256 },
};

const SSAEAD标签长度 = 16, SSNonce长度 = 12;
const SS子密钥信息 = new TextEncoder().encode('ss-subkey');
const SS文本编码器 = new TextEncoder(), SS文本解码器 = new TextDecoder(), SS主密钥缓存 = new Map();

function 数据转Uint8Array(data) {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	return new Uint8Array(data || 0);
}

function 拼接字节数据(...chunkList) {
	if (!chunkList || chunkList.length === 0) return new Uint8Array(0);
	const chunks = chunkList.map(数据转Uint8Array);
	const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
	const result = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) { result.set(c, offset); offset += c.byteLength }
	return result;
}

async function 转发木马UDP数据(chunk, 消息双向连接, 上下文, 传入请求) {
	const 当前块 = 数据转Uint8Array(chunk);
	if (上下文?.反代地址) return 转发木马UDP反代数据(当前块, 消息双向连接, 上下文, 传入请求);
	const 缓存块 = 上下文?.缓存 instanceof Uint8Array ? 上下文.缓存 : new Uint8Array(0);
	const input = 缓存块.byteLength ? 拼接字节数据(缓存块, 当前块) : 当前块;
	let cursor = 0;

	while (cursor < input.byteLength) {
		const packetStart = cursor;
		const atype = input[cursor];
		let addrCursor = cursor + 1;
		let addrLen = 0;
		if (atype === 1) addrLen = 4;
		else if (atype === 4) addrLen = 16;
		else if (atype === 3) {
			if (input.byteLength < addrCursor + 1) break;
			addrLen = 1 + input[addrCursor];
		} else throw new Error(`invalid trojan udp addressType: ${atype}`);

		const portCursor = addrCursor + addrLen;
		if (input.byteLength < portCursor + 6) break;

		const port = (input[portCursor] << 8) | input[portCursor + 1];
		const payloadLength = (input[portCursor + 2] << 8) | input[portCursor + 3];
		if (input[portCursor + 4] !== 0x0d || input[portCursor + 5] !== 0x0a) throw new Error('invalid trojan udp delimiter');

		const payloadStart = portCursor + 6;
		const payloadEnd = payloadStart + payloadLength;
		if (input.byteLength < payloadEnd) break;

		const 地址端口头 = input.slice(packetStart, portCursor + 2);
		const payload = input.slice(payloadStart, payloadEnd);
		cursor = payloadEnd;

		if (port !== 53) throw new Error('UDP is not supported');
		if (!payload.byteLength) continue;

		let tcpDNS查询 = payload;
		if (payload.byteLength < 2 || ((payload[0] << 8) | payload[1]) !== payload.byteLength - 2) {
			tcpDNS查询 = new Uint8Array(payload.byteLength + 2);
			tcpDNS查询[0] = (payload.byteLength >>> 8) & 0xff;
			tcpDNS查询[1] = payload.byteLength & 0xff;
			tcpDNS查询.set(payload, 2);
		}

		const dns响应上下文 = { 缓存: new Uint8Array(0) };
		await 转发数据报(tcpDNS查询, 消息双向连接, null, 传入请求, (dnsRespChunk) => {
			const 当前响应块 = 数据转Uint8Array(dnsRespChunk);
			const 响应输入 = dns响应上下文.缓存.byteLength ? 拼接字节数据(dns响应上下文.缓存, 当前响应块) : 当前响应块;
			const 响应帧列表 = [];
			let responseCursor = 0;
			while (responseCursor + 2 <= 响应输入.byteLength) {
				const dnsLen = (响应输入[responseCursor] << 8) | 响应输入[responseCursor + 1];
				const dnsStart = responseCursor + 2;
				const dnsEnd = dnsStart + dnsLen;
				if (dnsEnd > 响应输入.byteLength) break;
				const dnsPayload = 响应输入.slice(dnsStart, dnsEnd);
				const frame = new Uint8Array(地址端口头.byteLength + 4 + dnsPayload.byteLength);
				frame.set(地址端口头, 0);
				frame[地址端口头.byteLength] = (dnsPayload.byteLength >>> 8) & 0xff;
				frame[地址端口头.byteLength + 1] = dnsPayload.byteLength & 0xff;
				frame[地址端口头.byteLength + 2] = 0x0d;
				frame[地址端口头.byteLength + 3] = 0x0a;
				frame.set(dnsPayload, 地址端口头.byteLength + 4);
				响应帧列表.push(frame);
				responseCursor = dnsEnd;
			}
			dns响应上下文.缓存 = 响应输入.slice(responseCursor);
			return 响应帧列表.length ? 响应帧列表 : new Uint8Array(0);
		});
	}

	if (上下文) 上下文.缓存 = input.slice(cursor);
}

function SS递增Nonce计数器(counter) {
	for (let i = 0; i < counter.length; i++) { counter[i] = (counter[i] + 1) & 0xff; if (counter[i] !== 0) return }
}

async function SS派生主密钥(passwordText, keyLen) {
	const cacheKey = `${keyLen}:${passwordText}`;
	if (SS主密钥缓存.has(cacheKey)) return SS主密钥缓存.get(cacheKey);
	const deriveTask = (async () => {
		const pwBytes = SS文本编码器.encode(passwordText || '');
		let prev = new Uint8Array(0), result = new Uint8Array(0);
		while (result.byteLength < keyLen) {
			const input = new Uint8Array(prev.byteLength + pwBytes.byteLength);
			input.set(prev, 0); input.set(pwBytes, prev.byteLength);
			prev = new Uint8Array(await crypto.subtle.digest('MD5', input));
			result = 拼接字节数据(result, prev);
		}
		return result.slice(0, keyLen);
	})();
	SS主密钥缓存.set(cacheKey, deriveTask);
	try { return await deriveTask }
	catch (异常对象) { SS主密钥缓存.delete(cacheKey); throw 异常对象 }
}

async function SS派生会话密钥(config, masterKey, salt, usages) {
	const hmacOpts = { name: 'HMAC', hash: 'SHA-1' };
	const saltHmacKey = await crypto.subtle.importKey('raw', salt, hmacOpts, false, ['sign']);
	const prk = new Uint8Array(await crypto.subtle.sign('HMAC', saltHmacKey, masterKey));
	const prkHmacKey = await crypto.subtle.importKey('raw', prk, hmacOpts, false, ['sign']);
	const subKey = new Uint8Array(config.keyLen);
	let prev = new Uint8Array(0), written = 0, counter = 1;
	while (written < config.keyLen) {
		const input = 拼接字节数据(prev, SS子密钥信息, new Uint8Array([counter]));
		prev = new Uint8Array(await crypto.subtle.sign('HMAC', prkHmacKey, input));
		const copyLen = Math.min(prev.byteLength, config.keyLen - written);
		subKey.set(prev.subarray(0, copyLen), written);
		written += copyLen; counter += 1;
	}
	return crypto.subtle.importKey('raw', subKey, { name: 'AES-GCM', length: config.aesLength }, false, usages);
}

async function SSAEAD加密(cryptoKey, nonceCounter, plaintext) {
	const iv = nonceCounter.slice();
	const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, cryptoKey, plaintext);
	SS递增Nonce计数器(nonceCounter);
	return new Uint8Array(ct);
}

async function SSAEAD解密(cryptoKey, nonceCounter, ciphertext) {
	const iv = nonceCounter.slice();
	const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, cryptoKey, ciphertext);
	SS递增Nonce计数器(nonceCounter);
	return new Uint8Array(pt);
}

async function 转发字节流(首选主机, 目标端口数值, 原始字节内容, 消息连接句柄, 首包响应头, 远端连接容器, 目标用户凭据, 传入请求 = null, 反代上下文 = {}, 允许木马反代 = false, 木马反代首包数据 = null, 仅建立连接 = false) {
	const ctx反代IP = 反代上下文.反代IP || '';
	const ctx代理类型 = 反代上下文.代理类型 !== undefined ? 反代上下文.代理类型 : null;
	const ctx代理全局 = 反代上下文.代理全局 !== undefined ? 反代上下文.代理全局 : false;
	const ctx代理参数 = 反代上下文.代理参数 || {};
	const ctx反代兜底 = 反代上下文.反代兜底 !== undefined ? 反代上下文.反代兜底 : true;
	let 反代数组索引 = 0;
	输出调试信息(`[TCP转发] 目标: ${首选主机}:${目标端口数值} | 反代IP: ${ctx反代IP} | 反代兜底: ${ctx反代兜底 ? '是' : '否'} | 反代类型: ${ctx代理类型 || 'proxyip'} | 全局: ${ctx代理全局 ? '是' : '否'}`);
	const 连接超时毫秒 = 1000;
	let 已通过代理发送首包 = false;
	const TCP连接 = 创建请求TCP连接器(传入请求);
	const 使用木马反代 = 允许木马反代 && (反代上下文.木马反代地址 || null);
	const 木马反代目标 = 使用木马反代 ? 反代上下文.木马反代地址 : null;
	const 木马反代握手数据 = 使用木马反代 ? 提取木马反代握手数据(木马反代首包数据, 原始字节内容) : null;
	let 待发送响应头 = 首包响应头;
	const 取出响应头 = () => {
		const header = 待发送响应头;
		待发送响应头 = null;
		return header;
	};
	if (!Number.isInteger(远端连接容器.generation)) 远端连接容器.generation = 0;

	const 安装当前连接 = async (当前连接句柄, generation, downlinkDrain, 重连处理函数 = null) => {
		try { await downlinkDrain } catch (e) {
			if (远端连接容器.downlinkDrain === downlinkDrain) 远端连接容器.downlinkDrain = Promise.resolve();
			try { 当前连接句柄?.close?.() } catch (_) { }
			if (远端连接容器.generation === generation) 安静关闭连接(消息连接句柄);
			throw e;
		}
		if (远端连接容器.downlinkDrain === downlinkDrain) 远端连接容器.downlinkDrain = Promise.resolve();
		const 连接仍有效 = () => 远端连接容器.generation === generation && 远端连接容器.socket === 当前连接句柄;
		if (远端连接容器.generation !== generation || 消息连接句柄.readyState !== WebSocket.OPEN) {
			try { 当前连接句柄?.close?.() } catch (e) { }
			if (远端连接容器.generation === generation) 远端连接容器.socket = null;
			throw new Error('connection superseded or client closed');
		}
		远端连接容器.socket = 当前连接句柄;
		if (仅建立连接) return 当前连接句柄;
		桥接下行数据流(当前连接句柄, 消息连接句柄, 取出响应头, 重连处理函数, 连接仍有效, 远端连接容器).catch(失败原因 => {
			if (!连接仍有效()) return;
			输出调试信息(`[TCP下行] 处理失败: ${失败原因?.message || 失败原因}`);
			try { 当前连接句柄?.close?.() } catch (e) { }
			安静关闭连接(消息连接句柄);
		});
		return true;
	};

	async function 等待连接建立(远端连接句柄, timeoutMs = 连接超时毫秒) {
		await Promise.race([
			远端连接句柄.opened,
			new Promise((_, reject) => setTimeout(() => reject(new Error('连接超时')), timeoutMs))
		]);
	}

	async function 打开TCP连接(address, port) {
		const 远端连接句柄 = TCP连接({ hostname: address, port });
		try {
			await 等待连接建立(远端连接句柄);
			return 远端连接句柄;
		} catch (失败原因) {
			try { 远端连接句柄?.close?.() } catch (e) { }
			throw 失败原因;
		}
	}

	async function 写入首包(远端连接句柄, data) {
		if (有效数据长度(data) <= 0) return;
		const writer = 远端连接句柄.writable.getWriter();
		try { await writer.write(数据转Uint8Array(data)) }
		finally { try { writer.releaseLock() } catch (e) { } }
	}

	async function 并发打开候选连接(候选列表) {
		if (候选列表.length === 1) {
			const 候选 = 候选列表[0];
			return { socket: await 打开TCP连接(候选.hostname, 候选.port), candidate: 候选 };
		}
		const attempts = 候选列表.map(候选 => 打开TCP连接(候选.hostname, 候选.port).then(当前连接句柄 => ({ socket: 当前连接句柄, candidate: 候选 })));
		let winner = null;
		try {
			winner = await Promise.any(attempts);
			return winner;
		} finally {
			if (winner) {
				for (const attempt of attempts) {
					attempt.then(({ socket: 当前连接句柄 }) => {
						if (当前连接句柄 !== winner.socket) {
							try { 当前连接句柄?.close?.() } catch (e) { }
						}
					}).catch(() => { });
				}
			}
		}
	}

	async function 构建预加载竞速候选列表(address, port) {
		if (!预加载竞速拨号 || 是数字主机地址(address)) return null;
		输出调试信息(`[TCP直连] 预加载竞速拨号开启，开始并发查询 ${address} 的 A/AAAA 记录`);
		const [aRecords, aaaaRecords] = await Promise.all([
			DoH查询(address, 'A'),
			DoH查询(address, 'AAAA')
		]);
		const ipv4List = [...new Set(aRecords.flatMap(r => {
			const data = r.data;
			return r.type === 1 && typeof data === 'string' && 是四段地址(data) ? [data] : [];
		}))];
		const ipv6List = [...new Set(aaaaRecords.flatMap(r => {
			const data = r.data;
			return r.type === 28 && typeof data === 'string' && 是数字主机地址(data) ? [data] : [];
		}))];
		const 拨号上限 = Math.max(1, TCP并发拨号数 | 0);
		const ipList = ipv4List.length >= 拨号上限
			? ipv4List.slice(0, 拨号上限)
			: ipv4List.concat(ipv6List.slice(0, 拨号上限 - ipv4List.length));
		const 使用记录类型 = ipv4List.length > 0
			? (ipList.length > ipv4List.length ? 'A+AAAA' : 'A')
			: 'AAAA';
		if (ipList.length === 0) {
			输出调试信息(`[TCP直连] ${address} 的 A/AAAA 未获得可用解析结果，预加载竞速不可用，回退到原始 hostname 直连。`);
			return null;
		}
		const 选中IP列表 = ipList;
		输出调试信息(`[TCP直连] ${address} A记录:${ipv4List.length} AAAA记录:${ipv6List.length}，使用${使用记录类型}记录，竞速拨号 ${选中IP列表.length}/${拨号上限}: ${选中IP列表.join(', ')}`);
		return 选中IP列表.map((hostname, attempt) => ({ hostname, port, attempt, resolvedFrom: address }));
	}

	async function 建立直出连接(address, port, data = null, 启用预加载 = false) {
		const 预加载候选列表 = 启用预加载 ? await 构建预加载竞速候选列表(address, port) : null;
		const 候选列表 = 预加载候选列表 || Array.from({ length: TCP并发拨号数 }, (_, attempt) => ({ hostname: address, port, attempt }));
		输出调试信息(预加载候选列表
			? `[TCP直连] 并发尝试 ${候选列表.length} 路: ${候选列表.map(候选 => `${候选.hostname}:${候选.port}`).join(', ')}`
			: `[TCP直连] 并发尝试 ${候选列表.length} 路: ${address}:${port}`);
		let 当前连接句柄 = null;
		try {
			const 连接结果 = await 并发打开候选连接(候选列表);
			当前连接句柄 = 连接结果.socket;
			if (预加载候选列表) {
				const winner = 连接结果.candidate;
				输出调试信息(`[TCP直连] 预加载竞速结果: ${winner.hostname}:${winner.port} 胜出，源域名: ${winner.resolvedFrom || address}`);
			}
			await 写入首包(当前连接句柄, data);
			return 当前连接句柄;
		} catch (失败原因) {
			try { 当前连接句柄?.close?.() } catch (e) { }
			if (预加载候选列表) 输出调试信息(`[TCP直连] 预加载竞速失败: ${失败原因.message || 失败原因}`);
			throw 失败原因;
		}
	}

	async function 建立备用出口连接(address, port, data = null, 所有反代数组 = null, 启用反代失败兜底 = true) {
		if (所有反代数组 && 所有反代数组.length > 0) {
			const 实际并发数 = Math.max(1, Math.floor(Number(反代并发拨号数) || 1));
			for (let i = 0; i < 所有反代数组.length; i += 实际并发数) {
				const 候选列表 = [];
				for (let j = 0; j < 实际并发数 && i + j < 所有反代数组.length; j++) {
					const 索引 = (反代数组索引 + i + j) % 所有反代数组.length;
					const [反代地址, 反代端口] = 所有反代数组[索引];
					候选列表.push({ hostname: 反代地址, port: 反代端口, index: 索引 });
				}
				let 当前连接句柄 = null, candidate = null;
				try {
					输出调试信息(`[反代连接] 并发尝试 ${候选列表.length} 路: ${候选列表.map(候选 => `${候选.hostname}:${候选.port}`).join(', ')}`);
					const 连接结果 = await 并发打开候选连接(候选列表);
					当前连接句柄 = 连接结果.socket;
					candidate = 连接结果.candidate;
					await 写入首包(当前连接句柄, data);
					输出调试信息(`[反代连接] 成功连接到: ${candidate.hostname}:${candidate.port} (索引: ${candidate.index})`);
					反代数组索引 = candidate.index;
					return 当前连接句柄;
				} catch (失败原因) {
					try { 当前连接句柄?.close?.() } catch (e) { }
					输出调试信息(`[反代连接] 本批连接失败: ${失败原因.message || 失败原因}`);
				}
			}
		}

		if (启用反代失败兜底) return 建立直出连接(address, port, data, false);
		else {
			throw new Error('[反代连接] 所有反代连接失败，且未启用反代兜底，连接终止。');
		}
	}

	async function 建立链式出口连接(允许发送首包 = true) {
		if (远端连接容器.connectingPromise) {
			await 远端连接容器.connectingPromise;
			return;
		}
		const { generation: 当前连接世代, downlinkDrain } = 开始TCP连接世代(远端连接容器);

		let 本次发送首包 = false, 本次首包数据 = null;
		if (使用木马反代) {
			if (允许发送首包 && !已通过代理发送首包 && 有效数据长度(木马反代首包数据) > 0) {
				本次首包数据 = 木马反代首包数据;
				本次发送首包 = 有效数据长度(原始字节内容) > 0;
			} else {
				本次首包数据 = 木马反代握手数据;
			}
		} else {
			本次发送首包 = 允许发送首包 && !已通过代理发送首包 && 有效数据长度(原始字节内容) > 0;
			本次首包数据 = 本次发送首包 ? 原始字节内容 : null;
		}

		const 当前连接任务 = (async () => {
			let newSocket = null;
			try {
				if (使用木马反代) {
					输出调试信息(`[木马反代] 代理到: ${首选主机}:${目标端口数值}`);
					newSocket = await 连接木马反代(本次首包数据, TCP连接, 木马反代目标);
				} else if (ctx代理类型 === 'socks5') {
					输出调试信息(`[SOCKS5代理] 代理到: ${首选主机}:${目标端口数值}`);
					newSocket = await 建立认证中转连接(首选主机, 目标端口数值, 本次首包数据, TCP连接, ctx代理参数);
				} else if (ctx代理类型 === 'http') {
					输出调试信息(`[HTTP代理] 代理到: ${首选主机}:${目标端口数值}`);
					newSocket = await 建立隧道中转连接(首选主机, 目标端口数值, 本次首包数据, false, TCP连接, ctx代理参数);
				} else if (ctx代理类型 === 'https') {
					输出调试信息(`[HTTPS代理] 代理到: ${首选主机}:${目标端口数值}`);
					newSocket = 是数字主机地址(ctx代理参数.hostname)
						? await 建立加密中转连接(首选主机, 目标端口数值, 本次首包数据, TCP连接, ctx代理参数)
						: await 建立隧道中转连接(首选主机, 目标端口数值, 本次首包数据, true, TCP连接, ctx代理参数);
				} else if (ctx代理类型 === 'turn') {
					输出调试信息(`[TURN代理] 代理到: ${首选主机}:${目标端口数值}`);
					newSocket = await 建立中继出口连接(ctx代理参数, 首选主机, 目标端口数值, TCP连接);
					if (有效数据长度(本次首包数据) > 0) {
						const writer = newSocket.writable.getWriter();
						try { await writer.write(数据转Uint8Array(本次首包数据)) }
						finally { try { writer.releaseLock() } catch (e) { } }
					}
				} else if (ctx代理类型 === 'sstp') {
					输出调试信息(`[SSTP代理] 代理到: ${首选主机}:${目标端口数值}`);
					newSocket = await 建立封装流出口连接(ctx代理参数, 首选主机, 目标端口数值, TCP连接);
					if (有效数据长度(本次首包数据) > 0) {
						const writer = newSocket.writable.getWriter();
						try { await writer.write(数据转Uint8Array(本次首包数据)) }
						finally { try { writer.releaseLock() } catch (e) { } }
					}
				} else {
					输出调试信息(`[反代连接] 代理到: ${首选主机}:${目标端口数值}`);
					const 所有反代数组 = await 解析地址端口(ctx反代IP, 首选主机, 目标用户凭据);
					newSocket = await 建立备用出口连接(`${特征码字典[0]}.tp1.${特征码字典[2]}.xyz`, 1, 本次首包数据, 所有反代数组, ctx反代兜底);
				}
				await 安装当前连接(newSocket, 当前连接世代, downlinkDrain);
				if (本次发送首包) 已通过代理发送首包 = true;
			} catch (失败原因) {
				try { newSocket?.close?.() } catch (e) { }
				if (远端连接容器.generation === 当前连接世代) {
					远端连接容器.socket = null;
					安静关闭连接(消息连接句柄);
					throw 失败原因;
				}
			}
		})();

		远端连接容器.connectingPromise = 当前连接任务;
		try {
			await 当前连接任务;
		} finally {
			if (远端连接容器.connectingPromise === 当前连接任务) {
				远端连接容器.connectingPromise = null;
			}
		}
	}
	远端连接容器.retryConnect = async () => 建立链式出口连接(!已通过代理发送首包);

	if (ctx代理类型 && (ctx代理全局 || 中转域名白名单.some(p => new RegExp(`^${p.replace(/\*/g, '.*')}$`, 'i').test(首选主机)))) {
		输出调试信息(`[TCP转发] 启用 SOCKS5/HTTP/HTTPS/TURN/SSTP 全局代理`);
		try {
			await 建立链式出口连接();
			if (仅建立连接) return 远端连接容器.socket;
		} catch (失败原因) {
			输出调试信息(`[TCP转发] SOCKS5/HTTP/HTTPS/TURN/SSTP 代理连接失败: ${失败原因.message}`);
			throw 失败原因;
		}
	} else {
		let 直连世代 = 远端连接容器.generation;
		try {
			输出调试信息(`[TCP转发] 尝试直连到: ${首选主机}:${目标端口数值}`);
			const 世代连接 = 开始TCP连接世代(远端连接容器);
			直连世代 = 世代连接.generation;
			const 初始连接句柄 = await 建立直出连接(首选主机, 目标端口数值, 原始字节内容, true);
			await 安装当前连接(初始连接句柄, 直连世代, 世代连接.downlinkDrain, async () => {
				if (远端连接容器.generation !== 直连世代 || 远端连接容器.socket !== 初始连接句柄) return;
				await 建立链式出口连接();
			});
			if (仅建立连接) return 初始连接句柄;
		} catch (失败原因) {
			输出调试信息(`[TCP转发] 直连 ${首选主机}:${目标端口数值} 失败: ${失败原因.message}`);
			if (远端连接容器.generation !== 直连世代) throw 失败原因;
			if (失败原因 instanceof Error && 失败原因.name === '预加载解析为空') {
				安静关闭连接(消息连接句柄);
				throw 失败原因;
			}
			if (消息连接句柄.readyState !== WebSocket.OPEN) throw 失败原因;
			await 建立链式出口连接();
			if (仅建立连接) return 远端连接容器.socket;
		}
	}
}

async function 转发数据报(数据报分块, 消息双向连接, 首包响应头, 传入请求, 响应封装器 = null) {
	const 请求数据 = 数据转Uint8Array(数据报分块);
	const 请求字节数 = 请求数据.byteLength;
	输出调试信息(`[UDP转发] 收到 DNS 请求: ${请求字节数}B -> 8.8.4.4:53`);
	try {
		const TCP连接 = 创建请求TCP连接器(传入请求);
		const 字节流连接 = TCP连接({ hostname: '8.8.4.4', port: 53 });
		let 魏烈思Header = 首包响应头;
		const writer = 字节流连接.writable.getWriter();
		await writer.write(请求数据);
		输出调试信息(`[UDP转发] DNS 请求已写入上游: ${请求字节数}B`);
		writer.releaseLock();
		await 字节流连接.readable.pipeTo(new WritableStream({
			async write(chunk) {
				const 原始响应 = 数据转Uint8Array(chunk);
				输出调试信息(`[UDP转发] 收到 DNS 响应: ${原始响应.byteLength}B`);
				const 封装结果 = 响应封装器 ? await 响应封装器(原始响应) : 原始响应;
				const 发送片段列表 = Array.isArray(封装结果) ? 封装结果 : [封装结果];
				if (!发送片段列表.length) return;
				if (消息双向连接.readyState !== WebSocket.OPEN) return;
				for (const fragment of 发送片段列表) {
					const 转发响应 = 数据转Uint8Array(fragment);
					if (!转发响应.byteLength) continue;
					if (魏烈思Header) {
						const 接收响应 = new Uint8Array(魏烈思Header.length + 转发响应.byteLength);
						接收响应.set(魏烈思Header, 0);
						接收响应.set(转发响应, 魏烈思Header.length);
						await 发送消息并等待(消息双向连接, 接收响应.buffer);
						魏烈思Header = null;
					} else {
						await 发送消息并等待(消息双向连接, 转发响应);
					}
				}
			},
		}));
	} catch (异常对象) {
		输出调试信息(`[UDP转发] DNS 转发失败: ${异常对象?.message || 异常对象}`);
	}
}

function 安静关闭连接(当前连接句柄) {
	try {
		if (当前连接句柄.readyState === WebSocket.OPEN || 当前连接句柄.readyState === WebSocket.CLOSING) {
			当前连接句柄.close();
		}
	} catch (异常对象) { }
}

function 格式化用户标识(arr, offset = 0) {
	const hex = [...arr.slice(offset, offset + 16)].map(b => b.toString(16).padStart(2, '0')).join('');
	return `${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}`;
}

async function 发送消息并等待(消息双向连接, payload) {
	const sendResult = 消息双向连接.send(payload);
	if (sendResult && typeof sendResult.then === 'function') await sendResult;
}

function 创建Grain收纳器(容量, 复制合包结果 = false) {
	let 队列 = [];
	let 头 = 0;
	let 字节数 = 0;
	let 合包缓冲 = null;

	const 为空 = () => 头 >= 队列.length;
	const 压缩 = () => {
		if (头 > 32 && 头 * 2 >= 队列.length) {
			队列 = 队列.slice(头);
			头 = 0;
		}
	};
	const 取出 = () => {
		if (为空()) return null;
		const item = 队列[头];
		队列[头++] = undefined;
		字节数 -= item.chunk.byteLength;
		压缩();
		return item;
	};

	return {
		get 字节数() { return 字节数 },
		get 条目数() { return 队列.length - 头 },
		get 为空() { return 为空() },
		清空(处理项目 = null) {
			if (处理项目) {
				for (let i = 头; i < 队列.length; i++) {
					if (队列[i]) 处理项目(队列[i]);
				}
			}
			队列 = [];
			头 = 0;
			字节数 = 0;
		},
		收纳(item) {
			if (!item?.chunk?.byteLength) return false;
			队列.push(item);
			字节数 += item.chunk.byteLength;
			return true;
		},
		合包() {
			const first = 取出();
			if (!first) return null;
			const items = [first];
			if (为空() || first.chunk.byteLength >= 容量) return { chunk: first.chunk, items };

			let totalBytes = first.chunk.byteLength;
			let end = 头;
			while (end < 队列.length) {
				const nextBytes = totalBytes + 队列[end].chunk.byteLength;
				if (nextBytes > 容量) break;
				totalBytes = nextBytes;
				end++;
			}
			if (end === 头) return { chunk: first.chunk, items };

			const output = 复制合包结果 ? new Uint8Array(totalBytes) : (合包缓冲 ||= new Uint8Array(容量));
			output.set(first.chunk, 0);
			let offset = first.chunk.byteLength;
			while (头 < end) {
				const next = 队列[头];
				队列[头++] = undefined;
				字节数 -= next.chunk.byteLength;
				items.push(next);
				output.set(next.chunk, offset);
				offset += next.chunk.byteLength;
			}
			压缩();
			const bundled = 复制合包结果 ? output : output.subarray(0, totalBytes);
			return { chunk: bundled, items };
		}
	};
}

function 创建上行Grain合包流(目标字节 = 上行合包目标字节) {
	const identity = typeof IdentityTransformStream !== 'undefined'
		? new IdentityTransformStream()
		: new TransformStream();
	const writer = identity.writable.getWriter();
	const 缓冲 = new Uint8Array(目标字节);
	let 缓冲长度 = 0;
	let 定时器 = null;
	let 在途写 = null;
	let 冲刷链 = Promise.resolve();

	const 清理定时器 = () => {
		if (定时器) {
			clearTimeout(定时器);
			定时器 = null;
		}
	};

	const 串行写 = async (chunk) => {
		if (在途写) await 在途写;
		在途写 = writer.write(chunk);
		try { await 在途写 } finally { 在途写 = null; }
	};

	const 冲刷 = async () => {
		if (缓冲长度) {
			const chunk = 缓冲.slice(0, 缓冲长度);
			缓冲长度 = 0;
			await 串行写(chunk);
		}
	};

	const 排队冲刷 = () => {
		冲刷链 = 冲刷链.then(() => 冲刷()).catch(() => { });
	};

	const 启动定时器 = () => {
		if (定时器) return;
		定时器 = setTimeout(() => {
			定时器 = null;
			排队冲刷();
		}, 1);
	};

	return {
		readable: identity.readable,
		写入: async (chunk) => {
			const data = 数据转Uint8Array(chunk);
			if (!data.byteLength) return;
			if (data.byteLength >= 目标字节) {
				清理定时器();
				if (缓冲长度) await 冲刷();
				await 串行写(data);
				return;
			}
			if (缓冲长度 + data.byteLength >= 目标字节) {
				const output = new Uint8Array(缓冲长度 + data.byteLength);
				output.set(缓冲.subarray(0, 缓冲长度), 0);
				output.set(data, 缓冲长度);
				缓冲长度 = 0;
				清理定时器();
				await 串行写(output);
			} else {
				缓冲.set(data, 缓冲长度);
				缓冲长度 += data.byteLength;
				启动定时器();
			}
		},
		结束: async () => {
			清理定时器();
			try {
				await 冲刷链;
				await 冲刷();
				await writer.close();
			} finally {
				try { writer.releaseLock() } catch (e) { }
			}
		}
	};
}

function 创建上行写入队列({ 获取写入器, 获取连接任务 = null, 释放写入器, 重试连接, 关闭连接, 名称 = '上行队列' }) {
	const grain = 创建Grain收纳器(上行合包目标字节);
	let draining = false;
	let closed = false;
	let idleResolvers = [];
	let activeCompletions = null;

	const settleCompletions = (completions, 失败原因 = null) => {
		if (!completions) return;
		for (const completion of completions) {
			if (失败原因) completion.reject(失败原因);
			else completion.resolve();
		}
	};

	const resolveIdle = () => {
		if (grain.字节数 || draining || !idleResolvers.length) return;
		const resolvers = idleResolvers;
		idleResolvers = [];
		for (const resolve of resolvers) resolve();
	};

	const clear = (失败原因 = null) => {
		const closeErr = 失败原因 || (closed ? new Error(`${名称}: queue closed`) : null);
		if (closeErr) {
			grain.清空(item => settleCompletions(item.completions, closeErr));
			settleCompletions(activeCompletions, closeErr);
			activeCompletions = null;
		} else grain.清空();
		resolveIdle();
	};

	const bundle = () => {
		const packed = grain.合包();
		if (!packed) return null;
		let allowRetry = true;
		let completions = null;
		for (const item of packed.items) {
			allowRetry = allowRetry && item.allowRetry;
			if (item.completions) completions = completions ? completions.concat(item.completions) : item.completions;
		}
		return { chunk: packed.chunk, allowRetry, completions };
	};

	const 等待可用写入器 = async () => {
		let writer = 获取写入器();
		if (writer) return writer;
		const connectionTask = 获取连接任务?.();
		if (connectionTask) await connectionTask;
		return 获取写入器();
	};

	const drain = async () => {
		if (draining || closed) return;
		draining = true;
		try {
			for (; ;) {
				if (closed) break;
				const item = bundle();
				if (!item) break;
				const completions = item.completions || null;
				activeCompletions = completions;
				try {
					let writer = await 等待可用写入器();
					if (closed) break;
					if (!writer) throw new Error(`${名称}: remote writer unavailable`);
					try {
						await writer.write(item.chunk);
					} catch (失败原因) {
						释放写入器?.();
						if (closed) break;
						if (!item.allowRetry || typeof 重试连接 !== 'function') throw 失败原因;
						await 重试连接();
						if (closed) break;
						writer = 获取写入器();
						if (!writer) throw 失败原因;
						await writer.write(item.chunk);
					}
					settleCompletions(completions);
				} catch (失败原因) {
					settleCompletions(completions, 失败原因);
					throw 失败原因;
				} finally {
					if (activeCompletions === completions) activeCompletions = null;
				}
			}
		} catch (失败原因) {
			closed = true;
			clear(失败原因);
			输出调试信息(`[${名称}] 写入失败: ${失败原因?.message || 失败原因}`);
			try { 关闭连接?.(失败原因) } catch (_) { }
		} finally {
			draining = false;
			if (!closed && !grain.为空) drain();
			else resolveIdle();
		}
	};

	const enqueue = (data, allowRetry = true, waitForFlush = false) => {
		if (closed) return false;
		// 首包解析阶段既没有 writer 也没有连接任务；返回 false 交给上层继续协议解析。
		// 已建立会话的重拨阶段则先收纳，drain 会等待新 writer，避免数据被误当成首包。
		if (!获取写入器() && !获取连接任务?.()) return false;
		const chunk = 数据转Uint8Array(data);
		if (!chunk.byteLength) return true;
		const nextBytes = grain.字节数 + chunk.byteLength;
		const nextItems = grain.条目数 + 1;
		if (nextBytes > 上行队列最大字节 || nextItems > 上行队列最大条目) {
			closed = true;
			const 失败原因 = Object.assign(new Error(`${名称}: upload queue overflow (${nextBytes}B/${nextItems})`), { isQueueOverflow: true });
			clear(失败原因);
			输出调试信息(`[${名称}] 队列超限，关闭连接`);
			try { 关闭连接?.(失败原因) } catch (_) { }
			throw 失败原因;
		}
		let completionPromise = null;
		let completions = null;
		if (waitForFlush) {
			completions = [];
			completionPromise = new Promise((resolve, reject) => completions.push({ resolve, reject }));
		}
		grain.收纳({ chunk, allowRetry, completions });
		if (!draining) drain();
		return waitForFlush ? completionPromise.then(() => true) : true;
	};

	return {
		写入(data, allowRetry = true) {
			return enqueue(data, allowRetry, false);
		},
		写入并等待(data, allowRetry = true) {
			return enqueue(data, allowRetry, true);
		},
		async 等待空() {
			if (!grain.字节数 && !draining) return;
			await new Promise(resolve => idleResolvers.push(resolve));
		},
		清空() {
			closed = true;
			clear();
		}
	};
}

function 创建下行Grain发送器(消息双向连接, 首部数据 = null, isActive = null) {
	const packetCap = 下行Grain包字节;
	const tailBytes = 下行Grain尾部阈值;
	const grain = 创建Grain收纳器(packetCap, true);
	let header = typeof 首部数据 === 'function' ? null : 首部数据;
	const 获取响应头 = typeof 首部数据 === 'function' ? 首部数据 : () => {
		const value = header;
		header = null;
		return value;
	};
	let flushTimer = null;
	let generation = 0;
	let scheduledGeneration = 0;
	let waitRounds = 0;
	let flushPromise = null;
	let directSendPromise = null;
	let 强制排空 = false;
	let 停止已开始 = false;
	let 活动发送数 = 0;
	let 活动直发数 = 0;
	let 活动发送错误 = null;
	let 活动发送等待者 = [];
	const 等待活动发送完成 = () => {
		if (!活动发送数 && !活动直发数) return Promise.resolve();
		return new Promise(resolve => 活动发送等待者.push(resolve));
	};
	const 标记发送完成 = () => {
		if (活动发送数 || 活动直发数 || !活动发送等待者.length) return;
		const resolvers = 活动发送等待者;
		活动发送等待者 = [];
		for (const resolve of resolvers) resolve();
	};
	const 检查活动发送错误 = () => {
		if (!活动发送错误) return;
		const 失败原因 = 活动发送错误;
		grain.清空();
		throw 失败原因;
	};
	const 当前发送器有效 = () => 强制排空 || !isActive || isActive();
	const 关闭活动连接 = () => {
		if (当前发送器有效()) 安静关闭连接(消息双向连接);
	};

	const 发送原始块 = async (chunk) => {
		if (!当前发送器有效()) return;
		if (消息双向连接.readyState !== WebSocket.OPEN) throw new Error('ws.readyState is not open');
		chunk = 附加响应头(chunk);
		await 发送消息并等待(消息双向连接, chunk);
	};

	const 串行发送原始块 = async (chunk) => {
		while (directSendPromise) await directSendPromise;
		const sendTask = 发送原始块(chunk);
		directSendPromise = sendTask;
		try { await sendTask }
		finally {
			if (directSendPromise === sendTask) directSendPromise = null;
		}
	};

	const 附加响应头 = (chunk) => {
		const responseHeader = 获取响应头();
		if (!responseHeader) return chunk;
		const merged = new Uint8Array(responseHeader.length + chunk.byteLength);
		merged.set(responseHeader, 0);
		merged.set(chunk, responseHeader.length);
		return merged;
	};

	const flush = async () => {
		while (flushPromise) await flushPromise;
		if (flushTimer) clearTimeout(flushTimer);
		flushTimer = null;
		waitRounds = 0;
		if (!当前发送器有效()) {
			grain.清空();
			return;
		}
		if (grain.为空) return;
		const 发送任务 = (async () => {
			for (; ;) {
				if (!当前发送器有效()) {
					grain.清空();
					break;
				}
				const packed = grain.合包();
				if (!packed) break;
				await 串行发送原始块(packed.chunk);
			}
		})();
		flushPromise = 发送任务.catch(失败原因 => {
			活动发送错误 ||= 失败原因;
			throw 失败原因;
		}).finally(() => { flushPromise = null });
		return flushPromise;
	};

	const scheduleFlush = () => {
		if (!当前发送器有效()) {
			grain.清空();
			return;
		}
		if (grain.为空 || flushTimer) return;
		if (grain.字节数 >= packetCap || packetCap - grain.字节数 < tailBytes) {
			flush().catch(关闭活动连接);
			return;
		}
		flushTimer = setTimeout(() => {
			flushTimer = null;
			if (!当前发送器有效()) {
				grain.清空();
				return;
			}
			if (grain.为空) return;
			if (grain.字节数 >= packetCap || packetCap - grain.字节数 < tailBytes) {
				flush().catch(关闭活动连接);
				return;
			}
			if (waitRounds < 下行Grain最大等待轮次 && (generation !== scheduledGeneration || grain.字节数 < 下行Grain低水位字节)) {
				waitRounds++;
				scheduledGeneration = generation;
				scheduleFlush();
				return;
			}
			flush().catch(关闭活动连接);
		}, 1);
	};

	return {
		async 直接发送(data) {
			if (停止已开始 || !当前发送器有效()) return;
			活动直发数++;
			try {
				const chunk = 数据转Uint8Array(data);
				if (!chunk.byteLength) return;
				await 串行发送原始块(chunk);
			} catch (失败原因) {
				活动发送错误 ||= 失败原因;
				throw 失败原因;
			} finally {
				活动直发数--;
				标记发送完成();
			}
		},
		async 发送(data) {
			if (停止已开始 || !当前发送器有效()) return;
			活动发送数++;
			try {
				const chunk = 数据转Uint8Array(data);
				if (!chunk.byteLength) return;
				let offset = 0;
				const totalBytes = chunk.byteLength;
				while (offset < totalBytes) {
					const remainingBytes = totalBytes - offset;
					if (grain.为空 && remainingBytes >= packetCap) {
						const 发送封装字节 = Math.min(packetCap, remainingBytes);
						const view = offset || 发送封装字节 !== totalBytes ? chunk.subarray(offset, offset + 发送封装字节) : chunk;
						await 串行发送原始块(view);
						offset += 发送封装字节;
						continue;
					}
					const copyBytes = Math.min(packetCap - grain.字节数, totalBytes - offset);
					if (!copyBytes) {
						await flush();
						continue;
					}
					grain.收纳({ chunk: offset || copyBytes !== totalBytes ? chunk.subarray(offset, offset + copyBytes) : chunk });
					offset += copyBytes;
					generation++;
					if (grain.字节数 >= packetCap || packetCap - grain.字节数 < tailBytes) await flush();
					else scheduleFlush();
				}
			} catch (失败原因) {
				活动发送错误 ||= 失败原因;
				throw 失败原因;
			} finally {
				活动发送数--;
				标记发送完成();
			}
		},
		flush,
		async 停止并刷新() {
			if (停止已开始) {
				await 等待活动发送完成();
				while (directSendPromise) await directSendPromise;
				检查活动发送错误();
				await flush();
				return;
			}
			停止已开始 = true;
			强制排空 = true;
			if (flushTimer) clearTimeout(flushTimer);
			flushTimer = null;
			await 等待活动发送完成();
			while (directSendPromise) await directSendPromise;
			检查活动发送错误();
			await flush();
		}
	};
}

async function 桥接下行数据流(远端数据连接, 消息双向连接, 首部数据, 重连处理函数, 检查当前连接 = null, 远端连接容器 = null) {
	let header = 首部数据, hasData = false, reader, useBYOB = false, readError = null;
	const BYOB单次读取上限 = 64 * 1024;
	const 当前连接仍有效 = () => !检查当前连接 || 检查当前连接();
	const 下行发送器 = 创建下行Grain发送器(消息双向连接, header, 当前连接仍有效);
	header = null;
	const 下行控制器 = { 停止并刷新: () => 下行发送器.停止并刷新() };
	if (远端连接容器) 远端连接容器.downlinkController = 下行控制器;
	try { 远端数据连接.closed?.catch?.(() => { }) } catch (e) { }

	try { reader = 远端数据连接.readable.getReader({ mode: 'byob' }); useBYOB = true }
	catch (e) { reader = 远端数据连接.readable.getReader() }

	try {
		if (!useBYOB) {
			while (true) {
				const { done, value } = await reader.read();
				if (!当前连接仍有效()) break;
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				hasData = true;
				if (value.byteLength >= 下行Grain包字节) {
					await 下行发送器.flush();
					await 下行发送器.直接发送(value);
				} else {
					await 下行发送器.发送(value);
				}
			}
		} else {
			let readBuffer = new ArrayBuffer(BYOB单次读取上限);
			while (true) {
				const { done, value } = await reader.read(new Uint8Array(readBuffer, 0, BYOB单次读取上限));
				if (!当前连接仍有效()) break;
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				hasData = true;
				if (value.byteLength >= 下行Grain包字节) {
					await 下行发送器.flush();
					await 下行发送器.直接发送(value);
					readBuffer = new ArrayBuffer(BYOB单次读取上限);
				} else {
					await 下行发送器.发送(value.slice());
					readBuffer = value.buffer.byteLength >= BYOB单次读取上限 ? value.buffer : new ArrayBuffer(BYOB单次读取上限);
				}
			}
		}
		if (当前连接仍有效()) await 下行发送器.flush();
	} catch (失败原因) { readError = 失败原因 }
	finally {
		if (当前连接仍有效() && 消息双向连接.readyState === WebSocket.OPEN) {
			try { await 下行发送器.停止并刷新() } catch (失败原因) { readError ||= 失败原因 }
		}
		if (远端连接容器?.downlinkController === 下行控制器) 远端连接容器.downlinkController = null;
		try { await reader.cancel() } catch (e) { }
		try { reader.releaseLock() } catch (e) { }
		try { 远端数据连接.close() } catch (e) { }
	}
	if (!hasData && 重连处理函数 && 消息双向连接.readyState === WebSocket.OPEN && 当前连接仍有效()) {
		try {
			await 重连处理函数();
			return;
		} catch (失败原因) {
			readError ||= 失败原因;
		}
	}
	if (!当前连接仍有效()) return;
	if (readError) 输出调试信息(`[TCP下行] 读取失败: ${readError?.message || readError}`);
	安静关闭连接(消息双向连接);
}

function 是测速目标站(hostname) {
	const speedTestDomains = ['speed.cloudflare.com', 'cp.cloudflare.com'];
	hostname = hostname.toLowerCase();
	return speedTestDomains.some(domain => hostname === domain || hostname.endsWith('.' + domain));
}

function 构造本地204响应(首包响应头 = null) {
	const 本地204响应 = new TextEncoder().encode(
		'HTTP/1.1 204 No Content\r\n' +
		'Content-Length: 0\r\n' +
		'Connection: close\r\n' +
		'\r\n'
	);
	if (有效数据长度(首包响应头) === 0) return 本地204响应;
	const 协议响应头 = 数据转Uint8Array(首包响应头);
	const 接收响应 = new Uint8Array(协议响应头.byteLength + 本地204响应.byteLength);
	接收响应.set(协议响应头, 0);
	接收响应.set(本地204响应, 协议响应头.byteLength);
	输出调试信息(`[TCP转发] 构造本地204响应: ${接收响应.byteLength}B`);
	return 接收响应;
}

function 构造WS本地204响应(首包响应头 = null) {
	const WS本地204响应 = new TextEncoder().encode(
		'HTTP/1.1 204 No Content\r\n' +
		'Content-Length: 0\r\n' +
		'Connection: keep-alive\r\n' +
		'\r\n'
	);
	if (有效数据长度(首包响应头) === 0) return WS本地204响应;
	const 协议响应头 = 数据转Uint8Array(首包响应头);
	const 接收响应 = new Uint8Array(协议响应头.byteLength + WS本地204响应.byteLength);
	接收响应.set(协议响应头, 0);
	接收响应.set(WS本地204响应, 协议响应头.byteLength);
	return 接收响应;
}

///////////////////////////////////////////////////////SOCKS5/HTTP函数///////////////////////////////////////////////
async function 建立认证中转连接(目的主机, 目的端口, 初始发送数据, TCP连接, 解析后中转账号) {
	const { username, password, hostname, port } = 解析后中转账号 || {};
	const 当前连接句柄 = TCP连接({ hostname, port }), writer = 当前连接句柄.writable.getWriter(), reader = 当前连接句柄.readable.getReader();
	try {
		const authMethods = username && password ? new Uint8Array([0x05, 0x02, 0x00, 0x02]) : new Uint8Array([0x05, 0x01, 0x00]);
		await writer.write(authMethods);
		let 接收响应 = await reader.read();
		if (接收响应.done || 接收响应.value.byteLength < 2) throw new Error('S5 method selection failed');

		const selectedMethod = new Uint8Array(接收响应.value)[1];
		if (selectedMethod === 0x02) {
			if (!username || !password) throw new Error('S5 requires authentication');
			const userBytes = new TextEncoder().encode(username), passBytes = new TextEncoder().encode(password);
			const authPacket = new Uint8Array([0x01, userBytes.length, ...userBytes, passBytes.length, ...passBytes]);
			await writer.write(authPacket);
			接收响应 = await reader.read();
			if (接收响应.done || new Uint8Array(接收响应.value)[1] !== 0x00) throw new Error('S5 authentication failed');
		} else if (selectedMethod !== 0x00) throw new Error(`S5 unsupported auth method: ${selectedMethod}`);

		const hostBytes = new TextEncoder().encode(目的主机);
		const connectPacket = new Uint8Array([0x05, 0x01, 0x00, 0x03, hostBytes.length, ...hostBytes, 目的端口 >> 8, 目的端口 & 0xff]);
		await writer.write(connectPacket);
		接收响应 = await reader.read();
		if (接收响应.done || new Uint8Array(接收响应.value)[1] !== 0x00) throw new Error('S5 connection failed');

		if (有效数据长度(初始发送数据) > 0) await writer.write(初始发送数据);
		writer.releaseLock(); reader.releaseLock();
		return 当前连接句柄;
	} catch (异常对象) {
		try { writer.releaseLock() } catch (e) { }
		try { reader.releaseLock() } catch (e) { }
		try { 当前连接句柄.close() } catch (e) { }
		throw 异常对象;
	}
}

async function 建立隧道中转连接(目的主机, 目的端口, 初始发送数据, HTTPS代理 = false, TCP连接, 解析后中转账号) {
	const { username, password, hostname, port } = 解析后中转账号 || {};
	const 当前连接句柄 = HTTPS代理
		? TCP连接({ hostname, port }, { secureTransport: 'on', allowHalfOpen: false })
		: TCP连接({ hostname, port });
	const writer = 当前连接句柄.writable.getWriter(), reader = 当前连接句柄.readable.getReader();
	const 局部文本编码器 = new TextEncoder();
	const 局部文本解码器 = new TextDecoder();
	try {
		if (HTTPS代理) await 当前连接句柄.opened;

		const auth = username && password ? `Proxy-Authorization: Basic ${btoa(`${username}:${password}`)}\r\n` : '';
		const 传入请求 = `CONNECT ${目的主机}:${目的端口} HTTP/1.1\r\nHost: ${目的主机}:${目的端口}\r\n${auth}User-Agent: Mozilla/5.0\r\nConnection: keep-alive\r\n\r\n`;
		await writer.write(局部文本编码器.encode(传入请求));
		writer.releaseLock();

		let 响应缓存字节 = new Uint8Array(0), 响应头结束索引 = -1, bytesRead = 0;
		while (响应头结束索引 === -1 && bytesRead < 8192) {
			const { done, value } = await reader.read();
			if (done || !value) throw new Error(`${HTTPS代理 ? 'HTTPS' : 'HTTP'} 代理在返回 CONNECT 响应前关闭连接`);
			响应缓存字节 = new Uint8Array([...响应缓存字节, ...value]);
			bytesRead = 响应缓存字节.length;
			const crlfcrlf = 响应缓存字节.findIndex((_, i) => i < 响应缓存字节.length - 3 && 响应缓存字节[i] === 0x0d && 响应缓存字节[i + 1] === 0x0a && 响应缓存字节[i + 2] === 0x0d && 响应缓存字节[i + 3] === 0x0a);
			if (crlfcrlf !== -1) 响应头结束索引 = crlfcrlf + 4;
		}

		if (响应头结束索引 === -1) throw new Error('代理 CONNECT 响应头过长或无效');
		const 响应状态匹配 = 局部文本解码器.decode(响应缓存字节.slice(0, 响应头结束索引)).split('\r\n')[0].match(/HTTP\/\d\.\d\s+(\d+)/);
		const 响应状态码 = 响应状态匹配 ? parseInt(响应状态匹配[1], 10) : NaN;
		if (!Number.isFinite(响应状态码) || 响应状态码 < 200 || 响应状态码 >= 300) throw new Error(`Connection failed: HTTP ${响应状态码}`);

		reader.releaseLock();

		if (有效数据长度(初始发送数据) > 0) {
			const 远端写入器 = 当前连接句柄.writable.getWriter();
			await 远端写入器.write(初始发送数据);
			远端写入器.releaseLock();
		}

		// CONNECT 响应头后可能夹带隧道数据，先回灌到可读流，避免首包被吞。
		if (bytesRead > 响应头结束索引) {
			const { readable, writable } = new TransformStream();
			const transformWriter = writable.getWriter();
			await transformWriter.write(响应缓存字节.subarray(响应头结束索引, bytesRead));
			transformWriter.releaseLock();
			当前连接句柄.readable.pipeTo(writable).catch(() => { });
			return { readable, writable: 当前连接句柄.writable, closed: 当前连接句柄.closed, close: () => 当前连接句柄.close() };
		}

		return 当前连接句柄;
	} catch (异常对象) {
		try { writer.releaseLock() } catch (e) { }
		try { reader.releaseLock() } catch (e) { }
		try { 当前连接句柄.close() } catch (e) { }
		throw 异常对象;
	}
}

async function 建立加密中转连接(目的主机, 目的端口, 初始发送数据, TCP连接, 解析后中转账号) {
	const { username, password, hostname, port } = 解析后中转账号 || {};
	const 局部文本编码器 = new TextEncoder();
	const 局部文本解码器 = new TextDecoder();
	let 加密字节流连接 = null;
	const tlsServerName = 是数字主机地址(hostname) ? '' : 移除地址方括号(hostname);
	const 打开HTTPS代理TLS = async (allowChacha = false) => {
		const 中转连接句柄 = TCP连接({ hostname, port });
		try {
			await 中转连接句柄.opened;
			const 当前连接句柄 = new 安全层客户端(中转连接句柄, { serverName: tlsServerName, insecure: true, allowChacha });
			await 当前连接句柄.handshake();
			输出调试信息(`[HTTPS代理] TLS版本: ${当前连接句柄.isTls13 ? '1.3' : '1.2'} | Cipher: 0x${当前连接句柄.cipherSuite.toString(16)}${当前连接句柄.cipherConfig?.chacha ? ' (ChaCha20)' : ' (AES-GCM)'}`);
			return 当前连接句柄;
		} catch (异常对象) {
			try { 中转连接句柄.close() } catch (e) { }
			throw 异常对象;
		}
	};
	try {
		try {
			加密字节流连接 = await 打开HTTPS代理TLS(false);
		} catch (异常对象) {
			if (!/cipher|handshake|TLS Alert|ServerHello|Finished|Unsupported|Missing TLS/i.test(异常对象?.message || `${异常对象 || ''}`)) throw 异常对象;
			输出调试信息(`[HTTPS代理] AES-GCM TLS 握手失败，回退 ChaCha20 兼容模式: ${异常对象?.message || 异常对象}`);
			加密字节流连接 = await 打开HTTPS代理TLS(true);
		}

		const auth = username && password ? `Proxy-Authorization: Basic ${btoa(`${username}:${password}`)}\r\n` : '';
		const 传入请求 = `CONNECT ${目的主机}:${目的端口} HTTP/1.1\r\nHost: ${目的主机}:${目的端口}\r\n${auth}User-Agent: Mozilla/5.0\r\nConnection: keep-alive\r\n\r\n`;
		await 加密字节流连接.write(局部文本编码器.encode(传入请求));

		let 响应缓存字节 = new Uint8Array(0), 响应头结束索引 = -1, bytesRead = 0;
		while (响应头结束索引 === -1 && bytesRead < 8192) {
			const value = await 加密字节流连接.read();
			if (!value) throw new Error('HTTPS 代理在返回 CONNECT 响应前关闭连接');
			响应缓存字节 = 拼接字节数据(响应缓存字节, value);
			bytesRead = 响应缓存字节.length;
			const crlfcrlf = 响应缓存字节.findIndex((_, i) => i < 响应缓存字节.length - 3 && 响应缓存字节[i] === 0x0d && 响应缓存字节[i + 1] === 0x0a && 响应缓存字节[i + 2] === 0x0d && 响应缓存字节[i + 3] === 0x0a);
			if (crlfcrlf !== -1) 响应头结束索引 = crlfcrlf + 4;
		}

		if (响应头结束索引 === -1) throw new Error('HTTPS 代理 CONNECT 响应头过长或无效');
		const 响应状态匹配 = 局部文本解码器.decode(响应缓存字节.slice(0, 响应头结束索引)).split('\r\n')[0].match(/HTTP\/\d\.\d\s+(\d+)/);
		const 响应状态码 = 响应状态匹配 ? parseInt(响应状态匹配[1], 10) : NaN;
		if (!Number.isFinite(响应状态码) || 响应状态码 < 200 || 响应状态码 >= 300) throw new Error(`Connection failed: HTTP ${响应状态码}`);

		if (有效数据长度(初始发送数据) > 0) await 加密字节流连接.write(数据转Uint8Array(初始发送数据));
		const bufferedData = bytesRead > 响应头结束索引 ? 响应缓存字节.subarray(响应头结束索引, bytesRead) : null;
		let closedSettled = false, resolveClosed, rejectClosed;
		const settleClosed = (settle, value) => {
			if (!closedSettled) {
				closedSettled = true;
				settle(value);
			}
		};
		const closed = new Promise((resolve, reject) => {
			resolveClosed = resolve;
			rejectClosed = reject;
		});
		const close = () => {
			try { 加密字节流连接.close() } catch (e) { }
			settleClosed(resolveClosed);
		};
		const readable = new ReadableStream({
			async start(局部流控制器) {
				try {
					if (有效数据长度(bufferedData) > 0) 局部流控制器.enqueue(bufferedData);
					while (true) {
						const data = await 加密字节流连接.read();
						if (!data) break;
						if (data.byteLength > 0) 局部流控制器.enqueue(data);
					}
					try { 局部流控制器.close() } catch (e) { }
					settleClosed(resolveClosed);
				} catch (异常对象) {
					try { 局部流控制器.error(异常对象) } catch (e) { }
					settleClosed(rejectClosed, 异常对象);
				}
			},
			cancel() {
				close();
			}
		});
		const writable = new WritableStream({
			async write(chunk) {
				await 加密字节流连接.write(数据转Uint8Array(chunk));
			},
			close,
			abort(异常对象) {
				close();
				if (异常对象) settleClosed(rejectClosed, 异常对象);
			}
		});
		return { readable, writable, closed, close };
	} catch (异常对象) {
		try { 加密字节流连接?.close() } catch (e) { }
		throw 异常对象;
	}
}

function 创建请求TCP连接器(传入请求) {
	const 请求对象 = /** @type {any} */ (传入请求);
	const fetcher = 请求对象?.fetcher;
	if (!fetcher || typeof fetcher.connect !== 'function') throw new Error('request.fetcher.connect unavailable');
	return (options, init) => init === undefined ? fetcher.connect(options) : fetcher.connect(options, init);
}
////////////////////////////////////////////TLSClient by: @Alexandre_Kojeve////////////////////////////////////////////////
const 安全层版本一零 = 769, 安全层版本一二 = 771, 安全层版本一三 = 772;
const 记录类型切换密钥 = 20, 记录类型警报 = 21, 记录类型握手 = 22, 记录类型应用数据 = 23;
const 握手类型客户端问候 = 1, 握手类型服务端问候 = 2, 握手类型新会话票据 = 4, 握手类型加密扩展 = 8, 握手类型证书 = 11, 握手类型服务端密钥交换 = 12, 握手类型证书请求 = 13, 握手类型服务端问候结束 = 14, 握手类型证书验证 = 15, 握手类型客户端密钥交换 = 16, 握手类型完成 = 20, 握手类型密钥更新 = 24;
const 扩展类型服务名称 = 0, 扩展类型支持分组 = 10, 扩展类型曲线点格式 = 11, 扩展类型签名算法 = 13, 扩展类型应用协议协商 = 16, 扩展类型支持版本 = 43, 扩展类型预共享密钥交换模式 = 45, 扩展类型共享密钥 = 51;

const 警报关闭通知 = 0, 警报警告级别 = 1, 警报名称未识别 = 112;
const 可忽略安全层警报 = fragment => fragment?.[0] === 警报警告级别 && fragment?.[1] === 警报名称未识别;

const 通用文本编码器 = new TextEncoder();
const 通用文本解码器 = new TextDecoder();
const 通用空字节 = new Uint8Array(0);

const 加密套件索引 = new Map([
	[4865, { id: 4865, keyLen: 16, ivLen: 12, hash: "SHA-256", tls13: !0 }],
	[4866, { id: 4866, keyLen: 32, ivLen: 12, hash: "SHA-384", tls13: !0 }],
	[4867, { id: 4867, keyLen: 32, ivLen: 12, hash: "SHA-256", tls13: !0, chacha: !0 }],
	[49199, { id: 49199, keyLen: 16, ivLen: 4, hash: "SHA-256", kex: "ECDHE" }],
	[49200, { id: 49200, keyLen: 32, ivLen: 4, hash: "SHA-384", kex: "ECDHE" }],
	[52392, { id: 52392, keyLen: 32, ivLen: 12, hash: "SHA-256", kex: "ECDHE", chacha: !0 }],
	[49195, { id: 49195, keyLen: 16, ivLen: 4, hash: "SHA-256", kex: "ECDHE" }],
	[49196, { id: 49196, keyLen: 32, ivLen: 4, hash: "SHA-384", kex: "ECDHE" }],
	[52393, { id: 52393, keyLen: 32, ivLen: 12, hash: "SHA-256", kex: "ECDHE", chacha: !0 }]
]);
const 密钥分组索引 = new Map([[29, "X25519"], [23, "P-256"]]);
const 支持的签名算法列表 = [2052, 2053, 2054, 1025, 1281, 1537, 1027, 1283, 1539];

const 组装安全层字节 = (...parts) => {
	const flattenBytes = values => values.flatMap(value => value instanceof Uint8Array ? [...value] : Array.isArray(value) ? flattenBytes(value) : "number" == typeof value ? [value] : []);
	return new Uint8Array(flattenBytes(parts))
};
const 编码双字节大端整数 = value => [value >> 8 & 255, 255 & value];
const 读取双字节大端整数 = (buffer, offset) => buffer[offset] << 8 | buffer[offset + 1];
const 读取三字节大端整数 = (buffer, offset) => buffer[offset] << 16 | buffer[offset + 1] << 8 | buffer[offset + 2];
const 合并安全层字节 = (...chunks) => {
	const nonEmptyChunks = chunks.filter((chunk => chunk && chunk.length > 0)),
		length = nonEmptyChunks.reduce(((total, chunk) => total + chunk.length), 0),
		result = new Uint8Array(length);
	let offset = 0;
	for (const chunk of nonEmptyChunks) result.set(chunk, offset), offset += chunk.length;
	return result
};
const 生成随机字节 = length => crypto.getRandomValues(new Uint8Array(length));
const 恒时比较字节 = (left, right) => {
	if (!left || !right || left.length !== right.length) return !1;
	let diff = 0; for (let index = 0; index < left.length; index++) diff |= left[index] ^ right[index];
	return 0 === diff
};
const 摘要字节长度 = hash => "SHA-512" === hash ? 64 : "SHA-384" === hash ? 48 : 32;
async function 计算密钥摘要(hash, key, data) {
	const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash }, !1, ["sign"]);
	return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, data))
}
async function 计算字节摘要(hash, data) { return new Uint8Array(await crypto.subtle.digest(hash, data)) }
async function 派生旧版安全层密钥(secret, label, seed, length, hash = "SHA-256") {
	const labelSeed = 合并安全层字节(通用文本编码器.encode(label), seed);
	let output = new Uint8Array(0),
		currentA = labelSeed;
	for (; output.length < length;) {
		currentA = await 计算密钥摘要(hash, secret, currentA);
		const block = await 计算密钥摘要(hash, secret, 合并安全层字节(currentA, labelSeed));
		output = 合并安全层字节(output, block)
	}
	return output.slice(0, length)
}
async function 提取派生密钥(hash, salt, inputKeyMaterial) {
	return salt && salt.length || (salt = new Uint8Array(摘要字节长度(hash))), 计算密钥摘要(hash, salt, inputKeyMaterial)
}
async function 按标签扩展密钥(hash, secret, label, context, length) {
	const fullLabel = 通用文本编码器.encode("tls13 " + label);
	return async function (hash, secret, info, length) {
		const hashLen = 摘要字节长度(hash),
			roundCount = Math.ceil(length / hashLen);
		let output = new Uint8Array(0),
			previousBlock = new Uint8Array(0);
		for (let round = 1; round <= roundCount; round++) previousBlock = await 计算密钥摘要(hash, secret, 合并安全层字节(previousBlock, info, [round])), output = 合并安全层字节(output, previousBlock);
		return output.slice(0, length)
	}(hash, secret, 组装安全层字节(编码双字节大端整数(length), fullLabel.length, fullLabel, context.length, context), length)
}
async function 生成交换密钥对(group = "P-256") {
	const algorithm = "X25519" === group ? { name: "X25519" } : { name: "ECDH", namedCurve: group };
	const keyPair = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey(algorithm, !0, ["deriveBits"]));
	const publicKeyRaw = /** @type {ArrayBuffer} */ (await crypto.subtle.exportKey("raw", keyPair.publicKey));
	return { keyPair, publicKeyRaw: new Uint8Array(publicKeyRaw) }
}
async function 派生共享秘密(privateKey, peerPublicKey, group = "P-256") {
	const algorithm = "X25519" === group ? { name: "X25519" } : { name: "ECDH", namedCurve: group },
		peerKey = await crypto.subtle.importKey("raw", peerPublicKey, algorithm, !1, []),
		bits = "P-384" === group ? 384 : "P-521" === group ? 528 : 256;
	return new Uint8Array(await crypto.subtle.deriveBits(/** @type {any} */({ name: algorithm.name, public: peerKey }), privateKey, bits))
}
async function 导入分组认证密钥(key, usages) { return crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, !1, usages) }
async function 执行分组认证加密(cryptoKey, initializationVector, plaintext, additionalData) {
	return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: initializationVector, additionalData, tagLength: 128 }, cryptoKey, plaintext))
}
async function 执行分组认证解密(cryptoKey, initializationVector, ciphertext, additionalData) {
	return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: initializationVector, additionalData, tagLength: 128 }, cryptoKey, ciphertext))
}

function 循环左移整字(value, bits) { return (value << bits | value >>> 32 - bits) >>> 0 }

function 执行流密码四分之一轮(state, indexA, indexB, indexC, indexD) {
	state[indexA] = state[indexA] + state[indexB] >>> 0, state[indexD] = 循环左移整字(state[indexD] ^ state[indexA], 16), state[indexC] = state[indexC] + state[indexD] >>> 0, state[indexB] = 循环左移整字(state[indexB] ^ state[indexC], 12), state[indexA] = state[indexA] + state[indexB] >>> 0, state[indexD] = 循环左移整字(state[indexD] ^ state[indexA], 8), state[indexC] = state[indexC] + state[indexD] >>> 0, state[indexB] = 循环左移整字(state[indexB] ^ state[indexC], 7)
}

function 生成流密码块(key, counter, nonce) {
	const state = new Uint32Array(16);
	state[0] = 1634760805, state[1] = 857760878, state[2] = 2036477234, state[3] = 1797285236;
	const keyView = new DataView(key.buffer, key.byteOffset, key.byteLength);
	for (let wordIndex = 0; wordIndex < 8; wordIndex++) state[4 + wordIndex] = keyView.getUint32(4 * wordIndex, !0);
	state[12] = counter;
	const nonceView = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
	state[13] = nonceView.getUint32(0, !0), state[14] = nonceView.getUint32(4, !0), state[15] = nonceView.getUint32(8, !0);
	const workingState = new Uint32Array(state);
	for (let round = 0; round < 10; round++) 执行流密码四分之一轮(workingState, 0, 4, 8, 12), 执行流密码四分之一轮(workingState, 1, 5, 9, 13), 执行流密码四分之一轮(workingState, 2, 6, 10, 14), 执行流密码四分之一轮(workingState, 3, 7, 11, 15), 执行流密码四分之一轮(workingState, 0, 5, 10, 15), 执行流密码四分之一轮(workingState, 1, 6, 11, 12), 执行流密码四分之一轮(workingState, 2, 7, 8, 13), 执行流密码四分之一轮(workingState, 3, 4, 9, 14);
	for (let wordIndex = 0; wordIndex < 16; wordIndex++) workingState[wordIndex] = workingState[wordIndex] + state[wordIndex] >>> 0;
	return new Uint8Array(workingState.buffer.slice(0))
}

function 执行流密码异或(key, nonce, data) {
	const output = new Uint8Array(data.length);
	let counter = 1;
	for (let offset = 0; offset < data.length; offset += 64) {
		const block = 生成流密码块(key, counter++, nonce),
			blockLength = Math.min(64, data.length - offset);
		for (let index = 0; index < blockLength; index++) output[offset + index] = data[offset + index] ^ block[index]
	}
	return output
}

function 计算多项式认证码(key, message) {
	const rKey = function (rBytes) {
		const clamped = new Uint8Array(rBytes);
		return clamped[3] &= 15, clamped[7] &= 15, clamped[11] &= 15, clamped[15] &= 15, clamped[4] &= 252, clamped[8] &= 252, clamped[12] &= 252, clamped
	}(key.slice(0, 16)),
		sKey = key.slice(16, 32);
	let accumulator = [0n, 0n, 0n, 0n, 0n];
	const rLimbs = [0x3ffffffn & BigInt(rKey[0] | rKey[1] << 8 | rKey[2] << 16 | rKey[3] << 24), 0x3ffffffn & BigInt(rKey[3] >> 2 | rKey[4] << 6 | rKey[5] << 14 | rKey[6] << 22), 0x3ffffffn & BigInt(rKey[6] >> 4 | rKey[7] << 4 | rKey[8] << 12 | rKey[9] << 20), 0x3ffffffn & BigInt(rKey[9] >> 6 | rKey[10] << 2 | rKey[11] << 10 | rKey[12] << 18), 0x3ffffffn & BigInt(rKey[13] | rKey[14] << 8 | rKey[15] << 16)];
	for (let offset = 0; offset < message.length; offset += 16) {
		const chunk = message.slice(offset, offset + 16),
			paddedChunk = new Uint8Array(17);
		paddedChunk.set(chunk), paddedChunk[chunk.length] = 1, accumulator[0] += BigInt(paddedChunk[0] | paddedChunk[1] << 8 | paddedChunk[2] << 16 | (3 & paddedChunk[3]) << 24), accumulator[1] += BigInt(paddedChunk[3] >> 2 | paddedChunk[4] << 6 | paddedChunk[5] << 14 | (15 & paddedChunk[6]) << 22), accumulator[2] += BigInt(paddedChunk[6] >> 4 | paddedChunk[7] << 4 | paddedChunk[8] << 12 | (63 & paddedChunk[9]) << 20), accumulator[3] += BigInt(paddedChunk[9] >> 6 | paddedChunk[10] << 2 | paddedChunk[11] << 10 | paddedChunk[12] << 18), accumulator[4] += BigInt(paddedChunk[13] | paddedChunk[14] << 8 | paddedChunk[15] << 16 | paddedChunk[16] << 24);
		const product = [0n, 0n, 0n, 0n, 0n];
		for (let accIndex = 0; accIndex < 5; accIndex++)
			for (let rIndex = 0; rIndex < 5; rIndex++) {
				const limbIndex = accIndex + rIndex;
				limbIndex < 5 ? product[limbIndex] += accumulator[accIndex] * rLimbs[rIndex] : product[limbIndex - 5] += accumulator[accIndex] * rLimbs[rIndex] * 5n
			}
		let carry = 0n;
		for (let index = 0; index < 5; index++) product[index] += carry, accumulator[index] = 0x3ffffffn & product[index], carry = product[index] >> 26n;
		accumulator[0] += 5n * carry, carry = accumulator[0] >> 26n, accumulator[0] &= 0x3ffffffn, accumulator[1] += carry
	}
	let tagValue = accumulator[0] | accumulator[1] << 26n | accumulator[2] << 52n | accumulator[3] << 78n | accumulator[4] << 104n;
	tagValue = tagValue + sKey.reduce(((total, byte, index) => total + (BigInt(byte) << BigInt(8 * index))), 0n) & (1n << 128n) - 1n;
	const tag = new Uint8Array(16);
	for (let index = 0; index < 16; index++) tag[index] = Number(tagValue >> BigInt(8 * index) & 0xffn);
	return tag
}

function 执行流式认证加密(key, nonce, plaintext, additionalData) {
	const polyKey = 生成流密码块(key, 0, nonce).slice(0, 32),
		ciphertext = 执行流密码异或(key, nonce, plaintext),
		aadPadding = (16 - additionalData.length % 16) % 16,
		ciphertextPadding = (16 - ciphertext.length % 16) % 16,
		macData = new Uint8Array(additionalData.length + aadPadding + ciphertext.length + ciphertextPadding + 16);
	macData.set(additionalData, 0), macData.set(ciphertext, additionalData.length + aadPadding);
	const lengthView = new DataView(macData.buffer, additionalData.length + aadPadding + ciphertext.length + ciphertextPadding);
	lengthView.setBigUint64(0, BigInt(additionalData.length), !0), lengthView.setBigUint64(8, BigInt(ciphertext.length), !0);
	const tag = 计算多项式认证码(polyKey, macData);
	return 合并安全层字节(ciphertext, tag)
}

function 执行流式认证解密(key, nonce, ciphertext, additionalData) {
	if (ciphertext.length < 16) throw new Error("Ciphertext too short");
	const tag = ciphertext.slice(-16),
		encryptedData = ciphertext.slice(0, -16),
		polyKey = 生成流密码块(key, 0, nonce).slice(0, 32),
		aadPadding = (16 - additionalData.length % 16) % 16,
		ciphertextPadding = (16 - encryptedData.length % 16) % 16,
		macData = new Uint8Array(additionalData.length + aadPadding + encryptedData.length + ciphertextPadding + 16);
	macData.set(additionalData, 0), macData.set(encryptedData, additionalData.length + aadPadding);
	const lengthView = new DataView(macData.buffer, additionalData.length + aadPadding + encryptedData.length + ciphertextPadding);
	lengthView.setBigUint64(0, BigInt(additionalData.length), !0), lengthView.setBigUint64(8, BigInt(encryptedData.length), !0);
	const expectedTag = 计算多项式认证码(polyKey, macData);
	let diff = 0;
	for (let index = 0; index < 16; index++) diff |= tag[index] ^ expectedTag[index];
	if (0 !== diff) throw new Error("ChaCha20-Poly1305 authentication failed");
	return 执行流密码异或(key, nonce, encryptedData)
}

const 安全层明文分片上限 = 16 * 1024;
function 构造安全层记录(内容类型值, fragment, version = 安全层版本一二) {
	const data = 数据转Uint8Array(fragment);
	const record = new Uint8Array(5 + data.byteLength);
	record[0] = 内容类型值;
	record[1] = version >> 8 & 255;
	record[2] = version & 255;
	record[3] = data.byteLength >> 8 & 255;
	record[4] = data.byteLength & 255;
	record.set(data, 5);
	return record;
}
function 构造握手消息(handshakeType, body) { return 组装安全层字节(handshakeType, (length => [length >> 16 & 255, length >> 8 & 255, 255 & length])(body.length), body) }
class 安全层记录解析器 {
	constructor() { this.buffer = new Uint8Array(0) }
	feed(chunk) {
		const bytes = 数据转Uint8Array(chunk);
		this.buffer = this.buffer.length ? 合并安全层字节(this.buffer, bytes) : bytes
	}
	next() {
		if (this.buffer.length < 5) return null;
		const 内容类型值 = this.buffer[0],
			version = 读取双字节大端整数(this.buffer, 1),
			length = 读取双字节大端整数(this.buffer, 3);
		if (this.buffer.length < 5 + length) return null;
		const fragment = this.buffer.subarray(5, 5 + length);
		return this.buffer = this.buffer.subarray(5 + length), { type: 内容类型值, version, length, fragment }
	}
}
class 握手消息解析器 {
	constructor() { this.buffer = new Uint8Array(0) }
	feed(chunk) {
		const bytes = 数据转Uint8Array(chunk);
		this.buffer = this.buffer.length ? 合并安全层字节(this.buffer, bytes) : bytes
	}
	next() {
		if (this.buffer.length < 4) return null;
		const handshakeType = this.buffer[0],
			length = 读取三字节大端整数(this.buffer, 1);
		if (this.buffer.length < 4 + length) return null;
		const body = this.buffer.subarray(4, 4 + length),
			raw = this.buffer.subarray(0, 4 + length);
		return this.buffer = this.buffer.subarray(4 + length), { type: handshakeType, length, body, raw }
	}
}

function 解析服务端问候(body) {
	let offset = 0;
	const legacyVersion = 读取双字节大端整数(body, offset);
	offset += 2;
	const serverRandom = body.slice(offset, offset + 32);
	offset += 32;
	const sessionIdLength = body[offset++],
		sessionId = body.slice(offset, offset + sessionIdLength);
	offset += sessionIdLength;
	const cipherSuite = 读取双字节大端整数(body, offset);
	offset += 2;
	const compression = body[offset++];
	let selectedVersion = legacyVersion,
		keyShare = null,
		alpn = null;
	if (offset < body.length) {
		const extensionsLength = 读取双字节大端整数(body, offset);
		offset += 2;
		const extensionsEnd = offset + extensionsLength;
		for (; offset + 4 <= extensionsEnd;) {
			const extensionType = 读取双字节大端整数(body, offset);
			offset += 2;
			const extensionLength = 读取双字节大端整数(body, offset);
			offset += 2;
			const extensionData = body.slice(offset, offset + extensionLength);
			if (offset += extensionLength, extensionType === 扩展类型支持版本 && extensionLength >= 2) selectedVersion = 读取双字节大端整数(extensionData, 0);
			else if (extensionType === 扩展类型共享密钥 && extensionLength >= 4) {
				const group = 读取双字节大端整数(extensionData, 0),
					keyLength = 读取双字节大端整数(extensionData, 2);
				keyShare = { group, key: extensionData.slice(4, 4 + keyLength) }
			} else extensionType === 扩展类型应用协议协商 && extensionLength >= 3 && (alpn = 通用文本解码器.decode(extensionData.slice(3, 3 + extensionData[2])))
		}
	}
	const helloRetryRequestRandom = new Uint8Array([207, 33, 173, 116, 229, 154, 97, 17, 190, 29, 140, 2, 30, 101, 184, 145, 194, 162, 17, 22, 122, 187, 140, 94, 7, 158, 9, 226, 200, 168, 51, 156]);
	return { version: legacyVersion, serverRandom, sessionId, cipherSuite, compression, selectedVersion, keyShare, alpn, isHRR: 恒时比较字节(serverRandom, helloRetryRequestRandom), isTls13: selectedVersion === 安全层版本一三 }
}

function 解析服务端密钥交换(body) {
	let offset = 1;
	const namedCurve = 读取双字节大端整数(body, offset);
	offset += 2;
	const keyLength = body[offset++];
	return { namedCurve, serverPublicKey: body.slice(offset, offset + keyLength) }
}

function 提取叶证书(body, hasContext = 0) {
	let offset = 0;
	if (hasContext) {
		const contextLength = body[offset++];
		offset += contextLength
	}
	if (offset + 3 > body.length) return null;
	const certificateListLength = 读取三字节大端整数(body, offset);
	if (offset += 3, !certificateListLength || offset + 3 > body.length) return null;
	const certificateLength = 读取三字节大端整数(body, offset);
	return offset += 3, certificateLength ? body.slice(offset, offset + certificateLength) : null
}

function 解析加密扩展(body) {
	const parsed = { alpn: null };
	let offset = 2;
	const extensionsEnd = 2 + 读取双字节大端整数(body, 0);
	for (; offset + 4 <= extensionsEnd;) {
		const extensionType = 读取双字节大端整数(body, offset);
		offset += 2;
		const extensionLength = 读取双字节大端整数(body, offset);
		if (offset += 2, extensionType === 扩展类型应用协议协商 && extensionLength >= 3) {
			const protocolLength = body[offset + 2];
			protocolLength > 0 && offset + 3 + protocolLength <= offset + extensionLength && (parsed.alpn = 通用文本解码器.decode(body.slice(offset + 3, offset + 3 + protocolLength)))
		}
		offset += extensionLength
	}
	return parsed
}

function 构造客户端问候(clientRandom, serverName, keyShares, { tls13: enableTls13 = !0, tls12: enableTls12 = !0, alpn = null, chacha = !0 } = {}) {
	const cipherIds = [];
	enableTls13 && cipherIds.push(4865, 4866, ...(chacha ? [4867] : [])), enableTls12 && cipherIds.push(49199, 49200, 49195, 49196, ...(chacha ? [52392, 52393] : []));
	const cipherBytes = 组装安全层字节(...cipherIds.flatMap(编码双字节大端整数)),
		extensions = [组装安全层字节(255, 1, 0, 1, 0)];
	if (serverName) {
		const serverNameBytes = 通用文本编码器.encode(serverName),
			serverNameList = 组装安全层字节(0, 编码双字节大端整数(serverNameBytes.length), serverNameBytes);
		extensions.push(组装安全层字节(编码双字节大端整数(扩展类型服务名称), 编码双字节大端整数(serverNameList.length + 2), 编码双字节大端整数(serverNameList.length), serverNameList))
	}
	extensions.push(组装安全层字节(编码双字节大端整数(扩展类型曲线点格式), 0, 2, 1, 0)), extensions.push(组装安全层字节(编码双字节大端整数(扩展类型支持分组), 0, 6, 0, 4, 0, 29, 0, 23));
	const signatureBytes = 组装安全层字节(...支持的签名算法列表.flatMap(编码双字节大端整数));
	extensions.push(组装安全层字节(编码双字节大端整数(扩展类型签名算法), 编码双字节大端整数(signatureBytes.length + 2), 编码双字节大端整数(signatureBytes.length), signatureBytes));
	const protocols = Array.isArray(alpn) ? alpn.filter(Boolean) : alpn ? [alpn] : [];
	if (protocols.length) {
		const alpnBytes = 合并安全层字节(...protocols.map((protocol => { const protocolBytes = 通用文本编码器.encode(protocol); return 组装安全层字节(protocolBytes.length, protocolBytes) })));
		extensions.push(组装安全层字节(编码双字节大端整数(扩展类型应用协议协商), 编码双字节大端整数(alpnBytes.length + 2), 编码双字节大端整数(alpnBytes.length), alpnBytes))
	}
	if (enableTls13 && keyShares) {
		let keyShareBytes;
		if (extensions.push(enableTls12 ? 组装安全层字节(编码双字节大端整数(扩展类型支持版本), 0, 5, 4, 3, 4, 3, 3) : 组装安全层字节(编码双字节大端整数(扩展类型支持版本), 0, 3, 2, 3, 4)), extensions.push(组装安全层字节(编码双字节大端整数(扩展类型预共享密钥交换模式), 0, 2, 1, 1)), keyShares?.x25519 && keyShares?.p256) keyShareBytes = 合并安全层字节(组装安全层字节(0, 29, 编码双字节大端整数(keyShares.x25519.length), keyShares.x25519), 组装安全层字节(0, 23, 编码双字节大端整数(keyShares.p256.length), keyShares.p256));
		else if (keyShares?.x25519) keyShareBytes = 组装安全层字节(0, 29, 编码双字节大端整数(keyShares.x25519.length), keyShares.x25519);
		else if (keyShares?.p256) keyShareBytes = 组装安全层字节(0, 23, 编码双字节大端整数(keyShares.p256.length), keyShares.p256);
		else {
			if (!(keyShares instanceof Uint8Array)) throw new Error("Invalid keyShares");
			keyShareBytes = 组装安全层字节(0, 23, 编码双字节大端整数(keyShares.length), keyShares)
		}
		extensions.push(组装安全层字节(编码双字节大端整数(扩展类型共享密钥), 编码双字节大端整数(keyShareBytes.length + 2), 编码双字节大端整数(keyShareBytes.length), keyShareBytes))
	}
	const extensionsBytes = 合并安全层字节(...extensions);
	return 构造握手消息(握手类型客户端问候, 组装安全层字节(编码双字节大端整数(安全层版本一二), clientRandom, 0, 编码双字节大端整数(cipherBytes.length), cipherBytes, 1, 0, 编码双字节大端整数(extensionsBytes.length), extensionsBytes))
}
const 编码八字节大端整数 = sequenceNumber => { const bytes = new Uint8Array(8); return new DataView(bytes.buffer).setBigUint64(0, sequenceNumber, !1), bytes },
	混入序号到初始向量 = (initializationVector, sequenceNumber) => {
		const nonce = initializationVector.slice(),
			sequenceBytes = 编码八字节大端整数(sequenceNumber);
		for (let index = 0; index < 8; index++) nonce[nonce.length - 8 + index] ^= sequenceBytes[index];
		return nonce
	},
	派生传输密钥 = (hash, secret, keyLen, ivLen) => Promise.all([按标签扩展密钥(hash, secret, "key", 通用空字节, keyLen), 按标签扩展密钥(hash, secret, "iv", 通用空字节, ivLen)]);
class 安全层客户端 {
	constructor(当前连接句柄, options = {}) {
		if (this.socket = 当前连接句柄, this.serverName = options.serverName || "", this.supportTls13 = !1 !== options.tls13, this.supportTls12 = !1 !== options.tls12, !this.supportTls13 && !this.supportTls12) throw new Error("At least one TLS version must be enabled");
		this.alpnProtocols = Array.isArray(options.alpn) ? options.alpn : options.alpn ? [options.alpn] : null, this.allowChacha = options.allowChacha !== false, this.timeout = options.timeout ?? 3e4, this.clientRandom = 生成随机字节(32), this.serverRandom = null, this.handshakeChunks = [], this.handshakeComplete = !1, this.negotiatedAlpn = null, this.cipherSuite = null, this.cipherConfig = null, this.isTls13 = !1, this.masterSecret = null, this.handshakeSecret = null, this.clientWriteKey = null, this.serverWriteKey = null, this.clientWriteIv = null, this.serverWriteIv = null, this.clientHandshakeKey = null, this.serverHandshakeKey = null, this.clientHandshakeIv = null, this.serverHandshakeIv = null, this.clientAppKey = null, this.serverAppKey = null, this.clientAppIv = null, this.serverAppIv = null, this.clientWriteCryptoKey = null, this.serverWriteCryptoKey = null, this.clientHandshakeCryptoKey = null, this.serverHandshakeCryptoKey = null, this.clientAppCryptoKey = null, this.serverAppCryptoKey = null, this.clientSeqNum = 0n, this.serverSeqNum = 0n, this.recordParser = new 安全层记录解析器, this.handshakeParser = new 握手消息解析器, this.keyPairs = new Map, this.ecdhKeyPair = null, this.sawCert = !1
	}
	recordHandshake(chunk) { this.handshakeChunks.push(chunk) }
	transcript() { return 1 === this.handshakeChunks.length ? this.handshakeChunks[0] : 合并安全层字节(...this.handshakeChunks) }
	getCipherConfig(cipherSuite) { return 加密套件索引.get(cipherSuite) || null }
	async readChunk(reader) { return this.timeout ? Promise.race([reader.read(), new Promise(((resolve, reject) => setTimeout((() => reject(new Error("TLS read timeout"))), this.timeout)))]) : reader.read() }
	async readRecordsUntil(reader, predicate, closedError) {
		for (; ;) {
			let record;
			for (; record = this.recordParser.next();)
				if (await predicate(record)) return;
			const { value, done } = await this.readChunk(reader);
			if (done) throw new Error(closedError);
			this.recordParser.feed(value)
		}
	}
	async readHandshakeUntil(reader, predicate, closedError) {
		for (let message; message = this.handshakeParser.next();)
			if (await predicate(message)) return;
		return this.readRecordsUntil(reader, (async record => {
			if (record.type === 记录类型警报) {
				if (可忽略安全层警报(record.fragment)) return;
				throw new Error(`TLS Alert: ${record.fragment[1]}`);
			}
			if (record.type === 记录类型握手) {
				this.handshakeParser.feed(record.fragment);
				for (let message; message = this.handshakeParser.next();)
					if (await predicate(message)) return 1
			}
		}), closedError)
	}
	async acceptCertificate(certificate) { if (!certificate?.length) throw new Error("Empty certificate"); this.sawCert = !0 }
	async handshake() {
		const [p256Share, x25519Share] = await Promise.all([生成交换密钥对("P-256"), 生成交换密钥对("X25519")]);
		this.keyPairs = new Map([[23, p256Share], [29, x25519Share]]), this.ecdhKeyPair = p256Share.keyPair;
		const reader = this.socket.readable.getReader(),
			writer = this.socket.writable.getWriter();
		try {
			const clientHello = 构造客户端问候(this.clientRandom, this.serverName, { x25519: x25519Share.publicKeyRaw, p256: p256Share.publicKeyRaw }, { tls13: this.supportTls13, tls12: this.supportTls12, alpn: this.alpnProtocols, chacha: this.allowChacha });
			this.recordHandshake(clientHello), await writer.write(构造安全层记录(记录类型握手, clientHello, 安全层版本一零));
			const serverHello = await this.receiveServerHello(reader);
			if (serverHello.isHRR) throw new Error("HelloRetryRequest is not supported by TLSClientMini");
			if (serverHello.keyShare?.group && this.keyPairs.has(serverHello.keyShare.group)) {
				const selectedKeyPair = this.keyPairs.get(serverHello.keyShare.group);
				this.ecdhKeyPair = selectedKeyPair.keyPair
			}
			serverHello.isTls13 ? await this.handshakeTls13(reader, writer, serverHello) : await this.handshakeTls12(reader, writer), this.handshakeComplete = !0
		} finally {
			reader.releaseLock(), writer.releaseLock()
		}
	}
	async receiveServerHello(reader) {
		for (; ;) {
			const { value, done } = await this.readChunk(reader);
			if (done) throw new Error("Connection closed waiting for ServerHello");
			let record;
			for (this.recordParser.feed(value); record = this.recordParser.next();) {
				if (record.type === 记录类型警报) {
					if (可忽略安全层警报(record.fragment)) continue;
					throw new Error(`TLS Alert: level=${record.fragment[0]}, desc=${record.fragment[1]}`);
				}
				if (record.type !== 记录类型握手) continue;
				let message;
				for (this.handshakeParser.feed(record.fragment); message = this.handshakeParser.next();) {
					if (message.type !== 握手类型服务端问候) continue;
					this.recordHandshake(message.raw);
					const serverHello = 解析服务端问候(message.body);
					if (this.serverRandom = serverHello.serverRandom, this.cipherSuite = serverHello.cipherSuite, this.cipherConfig = this.getCipherConfig(serverHello.cipherSuite), this.isTls13 = serverHello.isTls13, this.negotiatedAlpn = serverHello.alpn || null, !this.cipherConfig) throw new Error(`Unsupported cipher suite: 0x${serverHello.cipherSuite.toString(16)}`);
					return serverHello
				}
			}
		}
	}
	async handshakeTls12(reader, writer) {
		/** @type {{ namedCurve: number, serverPublicKey: Uint8Array } | null} */
		let serverKeyExchange = null;
		let sawServerHelloDone = !1;
		let clientCertRequested = !1;
		if (await this.readHandshakeUntil(reader, (async message => {
			switch (message.type) {
				case 握手类型证书: {
					this.recordHandshake(message.raw);
					const certificate = 提取叶证书(message.body, 1);
					if (!certificate) throw new Error("Missing TLS 1.2 certificate");
					await this.acceptCertificate(certificate);
					break
				}
				case 握手类型服务端密钥交换:
					this.recordHandshake(message.raw), serverKeyExchange = 解析服务端密钥交换(message.body);
					break;
				case 握手类型服务端问候结束:
					return this.recordHandshake(message.raw), sawServerHelloDone = !0, 1;
				case 握手类型证书请求:
					this.recordHandshake(message.raw), clientCertRequested = !0;
					break;
				default:
					this.recordHandshake(message.raw)
			}
		}), "Connection closed during TLS 1.2 handshake"), !this.sawCert) throw new Error("Missing TLS 1.2 leaf certificate");
		const serverKeyExchangeData = /** @type {{ namedCurve: number, serverPublicKey: Uint8Array } | null} */ (serverKeyExchange);
		if (!serverKeyExchangeData) throw new Error("Missing TLS 1.2 ServerKeyExchange");
		const curveName = 密钥分组索引.get(serverKeyExchangeData.namedCurve);
		if (!curveName) throw new Error(`Unsupported named curve: 0x${serverKeyExchangeData.namedCurve.toString(16)}`);
		const keyShare = this.keyPairs.get(serverKeyExchangeData.namedCurve);
		if (!keyShare) throw new Error(`Missing key pair for curve: 0x${serverKeyExchangeData.namedCurve.toString(16)}`);
		const preMasterSecret = await 派生共享秘密(keyShare.keyPair.privateKey, serverKeyExchangeData.serverPublicKey, curveName),
			clientKeyExchange = 构造握手消息(握手类型客户端密钥交换, 组装安全层字节(keyShare.publicKeyRaw.length, keyShare.publicKeyRaw));
		if (clientCertRequested) {
			const emptyCertificate = 构造握手消息(握手类型证书, 组装安全层字节(0, 0, 0));
			this.recordHandshake(emptyCertificate), await writer.write(构造安全层记录(记录类型握手, emptyCertificate))
		}
		this.recordHandshake(clientKeyExchange);
		const hashName = this.cipherConfig.hash;
		this.masterSecret = await 派生旧版安全层密钥(preMasterSecret, "master secret", 合并安全层字节(this.clientRandom, this.serverRandom), 48, hashName);
		const keyLen = this.cipherConfig.keyLen,
			ivLen = this.cipherConfig.ivLen,
			keyBlock = await 派生旧版安全层密钥(this.masterSecret, "key expansion", 合并安全层字节(this.serverRandom, this.clientRandom), 2 * keyLen + 2 * ivLen, hashName);
		this.clientWriteKey = keyBlock.slice(0, keyLen), this.serverWriteKey = keyBlock.slice(keyLen, 2 * keyLen), this.clientWriteIv = keyBlock.slice(2 * keyLen, 2 * keyLen + ivLen), this.serverWriteIv = keyBlock.slice(2 * keyLen + ivLen, 2 * keyLen + 2 * ivLen);
		if (!this.cipherConfig.chacha) [this.clientWriteCryptoKey, this.serverWriteCryptoKey] = await Promise.all([导入分组认证密钥(this.clientWriteKey, ["encrypt"]), 导入分组认证密钥(this.serverWriteKey, ["decrypt"])]);
		await writer.write(构造安全层记录(记录类型握手, clientKeyExchange)), await writer.write(构造安全层记录(记录类型切换密钥, 组装安全层字节(1)));
		const clientVerifyData = await 派生旧版安全层密钥(this.masterSecret, "client finished", await 计算字节摘要(hashName, this.transcript()), 12, hashName),
			finishedMessage = 构造握手消息(握手类型完成, clientVerifyData);
		this.recordHandshake(finishedMessage), await writer.write(构造安全层记录(记录类型握手, await this.encryptTls12(finishedMessage, 记录类型握手)));
		let sawChangeCipherSpec = !1;
		await this.readRecordsUntil(reader, (async record => {
			if (record.type === 记录类型警报) {
				if (可忽略安全层警报(record.fragment)) return;
				throw new Error(`TLS Alert: ${record.fragment[1]}`);
			}
			if (record.type === 记录类型切换密钥) return void (sawChangeCipherSpec = !0);
			if (record.type !== 记录类型握手 || !sawChangeCipherSpec) return;
			const decrypted = await this.decryptTls12(record.fragment, 记录类型握手);
			if (decrypted[0] !== 握手类型完成) return;
			const verifyLength = 读取三字节大端整数(decrypted, 1),
				verifyData = decrypted.slice(4, 4 + verifyLength),
				expectedVerifyData = await 派生旧版安全层密钥(this.masterSecret, "server finished", await 计算字节摘要(hashName, this.transcript()), 12, hashName);
			if (!恒时比较字节(verifyData, expectedVerifyData)) throw new Error("TLS 1.2 server Finished verify failed");
			return 1
		}), "Connection closed waiting for TLS 1.2 Finished")
	}
	async handshakeTls13(reader, writer, serverHello) {
		const groupName = 密钥分组索引.get(serverHello.keyShare?.group);
		if (!groupName || !serverHello.keyShare?.key?.length) throw new Error("Missing TLS 1.3 key_share");
		const hashName = this.cipherConfig.hash,
			hashLen = 摘要字节长度(hashName),
			keyLen = this.cipherConfig.keyLen,
			ivLen = this.cipherConfig.ivLen,
			sharedSecret = await 派生共享秘密(this.ecdhKeyPair.privateKey, serverHello.keyShare.key, groupName),
			earlySecret = await 提取派生密钥(hashName, null, new Uint8Array(hashLen)),
			derivedSecret = await 按标签扩展密钥(hashName, earlySecret, "derived", await 计算字节摘要(hashName, 通用空字节), hashLen);
		this.handshakeSecret = await 提取派生密钥(hashName, derivedSecret, sharedSecret);
		const transcriptHash = await 计算字节摘要(hashName, this.transcript()),
			clientHandshakeTrafficSecret = await 按标签扩展密钥(hashName, this.handshakeSecret, "c hs traffic", transcriptHash, hashLen),
			serverHandshakeTrafficSecret = await 按标签扩展密钥(hashName, this.handshakeSecret, "s hs traffic", transcriptHash, hashLen);
		[this.clientHandshakeKey, this.clientHandshakeIv] = await 派生传输密钥(hashName, clientHandshakeTrafficSecret, keyLen, ivLen), [this.serverHandshakeKey, this.serverHandshakeIv] = await 派生传输密钥(hashName, serverHandshakeTrafficSecret, keyLen, ivLen);
		if (!this.cipherConfig.chacha) [this.clientHandshakeCryptoKey, this.serverHandshakeCryptoKey] = await Promise.all([导入分组认证密钥(this.clientHandshakeKey, ["encrypt"]), 导入分组认证密钥(this.serverHandshakeKey, ["decrypt"])]);
		const serverFinishedKey = await 按标签扩展密钥(hashName, serverHandshakeTrafficSecret, "finished", 通用空字节, hashLen);
		let serverFinishedReceived = !1;
		let clientCertRequested = !1;
		const 处理封装握手消息 = async message => {
			switch (message.type) {
				case 握手类型加密扩展: {
					const encryptedExtensions = 解析加密扩展(message.body);
					encryptedExtensions.alpn && (this.negotiatedAlpn = encryptedExtensions.alpn), this.recordHandshake(message.raw);
					break
				}
				case 握手类型证书: {
					const certificate = 提取叶证书(message.body);
					if (!certificate) throw new Error("Missing TLS 1.3 certificate");
					await this.acceptCertificate(certificate), this.recordHandshake(message.raw);
					break
				}
				case 握手类型证书请求:
					this.recordHandshake(message.raw), clientCertRequested = !0;
					break;
				case 握手类型证书验证:
					this.recordHandshake(message.raw);
					break;
				case 握手类型完成: {
					const expectedVerifyData = await 计算密钥摘要(hashName, serverFinishedKey, await 计算字节摘要(hashName, this.transcript()));
					if (!恒时比较字节(expectedVerifyData, message.body)) throw new Error("TLS 1.3 server Finished verify failed");
					this.recordHandshake(message.raw), serverFinishedReceived = !0;
					break
				}
				default:
					this.recordHandshake(message.raw)
			}
		};
		await this.readRecordsUntil(reader, (async record => {
			if (record.type === 记录类型切换密钥 || record.type === 记录类型握手) return;
			if (record.type === 记录类型警报) {
				if (可忽略安全层警报(record.fragment)) return;
				throw new Error(`TLS Alert: ${record.fragment[1]}`);
			}
			if (record.type !== 记录类型应用数据) return;
			const decrypted = await this.decryptTls13Handshake(record.fragment),
				innerType = decrypted[decrypted.length - 1],
				plaintext = decrypted.slice(0, -1);
			if (innerType === 记录类型握手) {
				this.handshakeParser.feed(plaintext);
				for (let message; message = this.handshakeParser.next();)
					if (await 处理封装握手消息(message), serverFinishedReceived) return 1
			}
		}), "Connection closed during TLS 1.3 handshake");
		const applicationTranscriptHash = await 计算字节摘要(hashName, this.transcript()),
			masterDerivedSecret = await 按标签扩展密钥(hashName, this.handshakeSecret, "derived", await 计算字节摘要(hashName, 通用空字节), hashLen),
			masterSecret = await 提取派生密钥(hashName, masterDerivedSecret, new Uint8Array(hashLen)),
			clientAppTrafficSecret = await 按标签扩展密钥(hashName, masterSecret, "c ap traffic", applicationTranscriptHash, hashLen),
			serverAppTrafficSecret = await 按标签扩展密钥(hashName, masterSecret, "s ap traffic", applicationTranscriptHash, hashLen);
		[this.clientAppKey, this.clientAppIv] = await 派生传输密钥(hashName, clientAppTrafficSecret, keyLen, ivLen), [this.serverAppKey, this.serverAppIv] = await 派生传输密钥(hashName, serverAppTrafficSecret, keyLen, ivLen);
		if (!this.cipherConfig.chacha) [this.clientAppCryptoKey, this.serverAppCryptoKey] = await Promise.all([导入分组认证密钥(this.clientAppKey, ["encrypt"]), 导入分组认证密钥(this.serverAppKey, ["decrypt"])]);
		let clientFlightHandshake = 通用空字节;
		if (clientCertRequested) clientFlightHandshake = 构造握手消息(握手类型证书, 组装安全层字节(0, 0, 0, 0)), this.recordHandshake(clientFlightHandshake);
		const clientFinishedKey = await 按标签扩展密钥(hashName, clientHandshakeTrafficSecret, "finished", 通用空字节, hashLen),
			clientFinishedVerifyData = await 计算密钥摘要(hashName, clientFinishedKey, await 计算字节摘要(hashName, this.transcript())),
			clientFinishedMessage = 构造握手消息(握手类型完成, clientFinishedVerifyData);
		this.recordHandshake(clientFinishedMessage), await writer.write(构造安全层记录(记录类型应用数据, await this.encryptTls13Handshake(合并安全层字节(clientFlightHandshake, clientFinishedMessage, [记录类型握手])))), this.clientSeqNum = 0n, this.serverSeqNum = 0n
	}
	async encryptTls12(plaintext, 内容类型值) {
		const sequenceNumber = this.clientSeqNum++,
			sequenceBytes = 编码八字节大端整数(sequenceNumber),
			additionalData = 合并安全层字节(sequenceBytes, [内容类型值], 编码双字节大端整数(安全层版本一二), 编码双字节大端整数(plaintext.length));
		if (this.cipherConfig.chacha) {
			const nonce = 混入序号到初始向量(this.clientWriteIv, sequenceNumber);
			return 执行流式认证加密(this.clientWriteKey, nonce, plaintext, additionalData)
		}
		const explicitNonce = 生成随机字节(8);
		if (!this.clientWriteCryptoKey) this.clientWriteCryptoKey = await 导入分组认证密钥(this.clientWriteKey, ["encrypt"]);
		return 合并安全层字节(explicitNonce, await 执行分组认证加密(this.clientWriteCryptoKey, 合并安全层字节(this.clientWriteIv, explicitNonce), plaintext, additionalData))
	}
	async decryptTls12(ciphertext, 内容类型值) {
		const sequenceNumber = this.serverSeqNum++,
			sequenceBytes = 编码八字节大端整数(sequenceNumber);
		if (this.cipherConfig.chacha) {
			const nonce = 混入序号到初始向量(this.serverWriteIv, sequenceNumber);
			return 执行流式认证解密(this.serverWriteKey, nonce, ciphertext, 合并安全层字节(sequenceBytes, [内容类型值], 编码双字节大端整数(安全层版本一二), 编码双字节大端整数(ciphertext.length - 16)))
		}
		const explicitNonce = ciphertext.subarray(0, 8),
			encryptedData = ciphertext.subarray(8);
		if (!this.serverWriteCryptoKey) this.serverWriteCryptoKey = await 导入分组认证密钥(this.serverWriteKey, ["decrypt"]);
		return 执行分组认证解密(this.serverWriteCryptoKey, 合并安全层字节(this.serverWriteIv, explicitNonce), encryptedData, 合并安全层字节(sequenceBytes, [内容类型值], 编码双字节大端整数(安全层版本一二), 编码双字节大端整数(encryptedData.length - 16)))
	}
	async encryptTls13Handshake(plaintext) {
		const nonce = 混入序号到初始向量(this.clientHandshakeIv, this.clientSeqNum++),
			additionalData = 组装安全层字节(记录类型应用数据, 3, 3, 编码双字节大端整数(plaintext.length + 16));
		if (this.cipherConfig.chacha) return 执行流式认证加密(this.clientHandshakeKey, nonce, plaintext, additionalData);
		if (!this.clientHandshakeCryptoKey) this.clientHandshakeCryptoKey = await 导入分组认证密钥(this.clientHandshakeKey, ["encrypt"]);
		return 执行分组认证加密(this.clientHandshakeCryptoKey, nonce, plaintext, additionalData)
	}
	async decryptTls13Handshake(ciphertext) {
		const nonce = 混入序号到初始向量(this.serverHandshakeIv, this.serverSeqNum++),
			additionalData = 组装安全层字节(记录类型应用数据, 3, 3, 编码双字节大端整数(ciphertext.length));
		const decrypted = this.cipherConfig.chacha ? await 执行流式认证解密(this.serverHandshakeKey, nonce, ciphertext, additionalData) : await 执行分组认证解密(this.serverHandshakeCryptoKey || (this.serverHandshakeCryptoKey = await 导入分组认证密钥(this.serverHandshakeKey, ["decrypt"])), nonce, ciphertext, additionalData);
		let innerTypeIndex = decrypted.length - 1;
		for (; innerTypeIndex >= 0 && !decrypted[innerTypeIndex];) innerTypeIndex--;
		return innerTypeIndex < 0 ? 通用空字节 : decrypted.slice(0, innerTypeIndex + 1)
	}
	async encryptTls13(data) {
		const plaintext = 合并安全层字节(data, [记录类型应用数据]),
			nonce = 混入序号到初始向量(this.clientAppIv, this.clientSeqNum++),
			additionalData = 组装安全层字节(记录类型应用数据, 3, 3, 编码双字节大端整数(plaintext.length + 16));
		if (this.cipherConfig.chacha) return 执行流式认证加密(this.clientAppKey, nonce, plaintext, additionalData);
		if (!this.clientAppCryptoKey) this.clientAppCryptoKey = await 导入分组认证密钥(this.clientAppKey, ["encrypt"]);
		return 执行分组认证加密(this.clientAppCryptoKey, nonce, plaintext, additionalData)
	}
	async decryptTls13(ciphertext) {
		const nonce = 混入序号到初始向量(this.serverAppIv, this.serverSeqNum++),
			additionalData = 组装安全层字节(记录类型应用数据, 3, 3, 编码双字节大端整数(ciphertext.length)),
			plaintext = this.cipherConfig.chacha ? await 执行流式认证解密(this.serverAppKey, nonce, ciphertext, additionalData) : await 执行分组认证解密(this.serverAppCryptoKey || (this.serverAppCryptoKey = await 导入分组认证密钥(this.serverAppKey, ["decrypt"])), nonce, ciphertext, additionalData);
		let innerTypeIndex = plaintext.length - 1;
		for (; innerTypeIndex >= 0 && !plaintext[innerTypeIndex];) innerTypeIndex--;
		if (innerTypeIndex < 0) return {
			data: 通用空字节,
			type: 0
		};
		return {
			data: plaintext.slice(0, innerTypeIndex),
			type: plaintext[innerTypeIndex]
		}
	}
	async write(data) {
		if (!this.handshakeComplete) throw new Error("Handshake not complete");
		const plaintext = 数据转Uint8Array(data);
		if (!plaintext.byteLength) return;
		const writer = this.socket.writable.getWriter();
		try {
			const records = [];
			for (let offset = 0; offset < plaintext.byteLength; offset += 安全层明文分片上限) {
				const chunk = plaintext.subarray(offset, Math.min(offset + 安全层明文分片上限, plaintext.byteLength));
				const encrypted = this.isTls13 ? await this.encryptTls13(chunk) : await this.encryptTls12(chunk, 记录类型应用数据);
				records.push(构造安全层记录(记录类型应用数据, encrypted));
			}
			await writer.write(records.length === 1 ? records[0] : 合并安全层字节(...records))
		} finally {
			writer.releaseLock()
		}
	}
	async read() {
		for (; ;) {
			let record;
			for (; record = this.recordParser.next();) {
				if (record.type === 记录类型警报) {
					if (record.fragment[1] === 警报关闭通知) return null;
					throw new Error(`TLS Alert: ${record.fragment[1]}`)
				}
				if (record.type !== 记录类型应用数据) continue;
				if (!this.isTls13) return this.decryptTls12(record.fragment, 记录类型应用数据);
				const { data, type } = await this.decryptTls13(record.fragment);
				if (type === 记录类型应用数据) return data;
				if (type === 记录类型警报) {
					if (data[1] === 警报关闭通知) return null;
					throw new Error(`TLS Alert: ${data[1]}`)
				}
				if (type !== 记录类型握手) continue;
				let message;
				for (this.handshakeParser.feed(data); message = this.handshakeParser.next();)
					if (message.type !== 握手类型新会话票据 && message.type === 握手类型密钥更新) throw new Error("TLS 1.3 KeyUpdate is not supported by TLSClientMini")
			}
			const reader = this.socket.readable.getReader();
			try {
				const { value, done } = await this.readChunk(reader);
				if (done) return null;
				this.recordParser.feed(value)
			} finally {
				reader.releaseLock()
			}
		}
	}
	close() { this.socket.close() }
}

function 移除地址方括号(hostname = '') {
	const 首选主机 = String(hostname || '').trim();
	return 首选主机.startsWith('[') && 首选主机.endsWith(']') ? 首选主机.slice(1, -1) : 首选主机;
}

function 是数字主机地址(hostname = '') {
	const 首选主机 = 移除地址方括号(hostname);
	const ipv4Regex = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
	if (ipv4Regex.test(首选主机)) return true;
	if (!首选主机.includes(':')) return false;
	try {
		new URL(`http://[${首选主机}]/`);
		return true;
	} catch (e) {
		return false;
	}
}

//////////////////////////////////////////////////turnConnect///////////////////////////////////////////////
const 建立连接超时毫秒 = 9999;
const 中继消息魔数 = new Uint8Array([0x21, 0x12, 0xa4, 0x42]);
const 中继消息类型表 = {
	ALLOCATE_REQUEST: 0x0003, ALLOCATE_SUCCESS: 0x0103, ALLOCATE_ERROR: 0x0113,
	CREATE_PERMISSION_REQUEST: 0x0008, CREATE_PERMISSION_SUCCESS: 0x0108,
	CONNECT_REQUEST: 0x000a, CONNECT_SUCCESS: 0x010a,
	CONNECTION_BIND_REQUEST: 0x000b, CONNECTION_BIND_SUCCESS: 0x010b
};
const 中继消息属性表 = {
	USERNAME: 0x0006, MESSAGE_INTEGRITY: 0x0008, ERROR_CODE: 0x0009,
	XOR_PEER_ADDRESS: 0x0012, REALM: 0x0014, NONCE: 0x0015,
	REQUESTED_TRANSPORT: 0x0019, CONNECTION_ID: 0x002a
};

async function 等待任务并限制时长(promise, timeoutMs, message) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs) })
		]);
	} finally {
		clearTimeout(timer);
	}
}

function 是四段地址(value) {
	const parts = String(value || '').split('.');
	return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

function 计算中继对齐填充(length) {
	return -length & 3;
}

function 构造中继消息属性(type, value) {
	const body = 数据转Uint8Array(value);
	const attribute = new Uint8Array(4 + body.byteLength + 计算中继对齐填充(body.byteLength));
	const view = new DataView(attribute.buffer);
	view.setUint16(0, type);
	view.setUint16(2, body.byteLength);
	attribute.set(body, 4);
	return attribute;
}

function 构造中继消息(type, transactionId, attributes) {
	const body = 拼接字节数据(...attributes);
	const header = new Uint8Array(20);
	const view = new DataView(header.buffer);
	view.setUint16(0, type);
	view.setUint16(2, body.byteLength);
	header.set(中继消息魔数, 4);
	header.set(transactionId, 8);
	return 拼接字节数据(header, body);
}

function 解析中继错误码(data) {
	return data?.byteLength >= 4 ? (data[2] & 7) * 100 + data[3] : 0;
}

function 生成中继事务标识() {
	return crypto.getRandomValues(new Uint8Array(12));
}

async function 追加中继完整性校验(message, key) {
	const signedMessage = new Uint8Array(message);
	const view = new DataView(signedMessage.buffer);
	view.setUint16(2, view.getUint16(2) + 24);
	const hmacKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
	const signature = await crypto.subtle.sign('HMAC', hmacKey, signedMessage);
	return 拼接字节数据(signedMessage, 构造中继消息属性(中继消息属性表.MESSAGE_INTEGRITY, new Uint8Array(signature)));
}

async function 读取中继消息(reader, bufferedData = null, timeoutMessage = 'TURN response timed out') {
	let buffer = 有效数据长度(bufferedData) ? 数据转Uint8Array(bufferedData) : new Uint8Array(0);
	const pull = async () => {
		const { done, value } = await 等待任务并限制时长(reader.read(), 建立连接超时毫秒, timeoutMessage);
		if (done) throw new Error('TURN server closed connection');
		if (value?.byteLength) buffer = 拼接字节数据(buffer, value);
	};
	while (buffer.byteLength < 20) await pull();

	const messageLength = 20 + ((buffer[2] << 8) | buffer[3]);
	if (messageLength > 65555) throw new Error('TURN response is too large');
	while (buffer.byteLength < messageLength) await pull();
	const messageBuffer = buffer.subarray(0, messageLength);
	if (中继消息魔数.some((value, index) => messageBuffer[4 + index] !== value)) throw new Error('Invalid TURN/STUN response');

	const view = new DataView(messageBuffer.buffer, messageBuffer.byteOffset, messageBuffer.byteLength);
	const attributes = {};
	for (let offset = 20; offset + 4 <= messageLength;) {
		const type = view.getUint16(offset);
		const length = view.getUint16(offset + 2);
		if (offset + 4 + length > messageBuffer.byteLength) break;
		attributes[type] = messageBuffer.slice(offset + 4, offset + 4 + length);
		offset += 4 + length + 计算中继对齐填充(length);
	}
	return {
		message: { type: view.getUint16(0), attributes },
		extraData: buffer.byteLength > messageLength ? buffer.subarray(messageLength) : null
	};
}

async function 写入中继字节(writer, bytes, timeoutMessage) {
	await 等待任务并限制时长(writer.write(bytes), 建立连接超时毫秒, timeoutMessage);
}

async function 建立中继出口连接(中转服务参数, 目的主机, 目的端口, TCP连接) {
	中转服务参数 = { ...中转服务参数, username: 中转服务参数.username ?? null, password: 中转服务参数.password ?? null };
	const resolvedTargetHost = 移除地址方括号(目的主机);
	/** @type {string | null} */
	let targetIp = 是四段地址(resolvedTargetHost) ? resolvedTargetHost : null;
	if (!targetIp) {
		const records = await DoH查询(resolvedTargetHost, 'A');
		const recordData = records.find(item => item.type === 1 && 是四段地址(item.data))?.data;
		targetIp = typeof recordData === 'string' ? recordData : null;
	}
	if (!targetIp) throw new Error(`Could not resolve ${目的主机} to an IPv4 address for TURN CONNECT`);

	const turnHost = 移除地址方括号(中转服务参数.hostname);
	let controlSocket = null, dataSocket = null, controlWriter = null, controlReader = null, dataWriter = null, dataReader = null, dataReaderReleased = false;
	const close = () => {
		try { controlSocket?.close?.() } catch (e) { }
		try { dataSocket?.close?.() } catch (e) { }
	};
	const 释放数据读取器 = () => {
		if (dataReaderReleased) return;
		dataReaderReleased = true;
		try { dataReader?.releaseLock?.() } catch (e) { }
	};

	try {
		controlSocket = TCP连接({ hostname: turnHost, port: 中转服务参数.port });
		await 等待任务并限制时长(controlSocket.opened, 建立连接超时毫秒, 'TURN server connection timed out');
		controlWriter = controlSocket.writable.getWriter();
		controlReader = controlSocket.readable.getReader();

		const xorPeerAddress = new Uint8Array(8);
		xorPeerAddress[1] = 1;
		new DataView(xorPeerAddress.buffer).setUint16(2, 目的端口 ^ 0x2112);
		targetIp.split('.').forEach((value, index) => {
			xorPeerAddress[4 + index] = Number(value) ^ 中继消息魔数[index];
		});
		const peerAddress = 构造中继消息属性(中继消息属性表.XOR_PEER_ADDRESS, xorPeerAddress);
		const requestedTransport = new Uint8Array([6, 0, 0, 0]);

		await 写入中继字节(controlWriter, 构造中继消息(
			中继消息类型表.ALLOCATE_REQUEST,
			生成中继事务标识(),
			[构造中继消息属性(中继消息属性表.REQUESTED_TRANSPORT, requestedTransport)]
		), 'TURN Allocate request timed out');

		let turnResponse = await 读取中继消息(controlReader, null, 'TURN Allocate response timed out');
		let message = turnResponse.message;
		let bufferedData = turnResponse.extraData;
		let integrityKey = null;
		let authAttributes = [];
		const sign = messageToSign => integrityKey ? 追加中继完整性校验(messageToSign, integrityKey) : Promise.resolve(messageToSign);

		if (
			message.type === 中继消息类型表.ALLOCATE_ERROR
			&& 中转服务参数.username !== null
			&& 中转服务参数.password !== null
			&& 解析中继错误码(message.attributes[中继消息属性表.ERROR_CODE]) === 401
		) {
			const realmBytes = message.attributes[中继消息属性表.REALM];
			const nonce = message.attributes[中继消息属性表.NONCE];
			if (!realmBytes || !nonce?.byteLength) throw new Error('TURN authentication challenge is missing realm or nonce');

			const realm = 通用文本解码器.decode(realmBytes);
			integrityKey = new Uint8Array(await crypto.subtle.digest('MD5', 通用文本编码器.encode(`${中转服务参数.username}:${realm}:${中转服务参数.password}`)));
			authAttributes = [
				构造中继消息属性(中继消息属性表.USERNAME, 通用文本编码器.encode(中转服务参数.username)),
				构造中继消息属性(中继消息属性表.REALM, 通用文本编码器.encode(realm)),
				构造中继消息属性(中继消息属性表.NONCE, nonce)
			];

			const allocateRequest = await 追加中继完整性校验(构造中继消息(
				中继消息类型表.ALLOCATE_REQUEST,
				生成中继事务标识(),
				[
					构造中继消息属性(中继消息属性表.REQUESTED_TRANSPORT, requestedTransport),
					...authAttributes
				]
			), integrityKey);
			const pipelinedMessages = await Promise.all([
				sign(构造中继消息(中继消息类型表.CREATE_PERMISSION_REQUEST, 生成中继事务标识(), [peerAddress, ...authAttributes])),
				sign(构造中继消息(中继消息类型表.CONNECT_REQUEST, 生成中继事务标识(), [peerAddress, ...authAttributes]))
			]);
			await 写入中继字节(controlWriter, 拼接字节数据(allocateRequest, ...pipelinedMessages), 'TURN authenticated Allocate request timed out');
			turnResponse = await 读取中继消息(controlReader, bufferedData, 'TURN authenticated Allocate response timed out');
			message = turnResponse.message;
			bufferedData = turnResponse.extraData;
		} else if (message.type === 中继消息类型表.ALLOCATE_SUCCESS) {
			const pipelinedMessages = await Promise.all([
				sign(构造中继消息(中继消息类型表.CREATE_PERMISSION_REQUEST, 生成中继事务标识(), [peerAddress, ...authAttributes])),
				sign(构造中继消息(中继消息类型表.CONNECT_REQUEST, 生成中继事务标识(), [peerAddress, ...authAttributes]))
			]);
			if (pipelinedMessages.length) await 写入中继字节(controlWriter, 拼接字节数据(...pipelinedMessages), 'TURN pipelined request timed out');
		}

		if (message.type !== 中继消息类型表.ALLOCATE_SUCCESS) {
			const errorCode = 解析中继错误码(message.attributes[中继消息属性表.ERROR_CODE]);
			throw new Error(errorCode ? `TURN Allocate failed with ${errorCode}` : 'TURN Allocate failed');
		}

		dataSocket = TCP连接({ hostname: turnHost, port: 中转服务参数.port });
		turnResponse = await 读取中继消息(controlReader, bufferedData, 'TURN CreatePermission response timed out');
		message = turnResponse.message;
		bufferedData = turnResponse.extraData;
		if (message.type !== 中继消息类型表.CREATE_PERMISSION_SUCCESS) throw new Error('TURN CreatePermission failed');

		turnResponse = await 读取中继消息(controlReader, bufferedData, 'TURN CONNECT response timed out');
		message = turnResponse.message;
		bufferedData = turnResponse.extraData;
		if (message.type !== 中继消息类型表.CONNECT_SUCCESS || !message.attributes[中继消息属性表.CONNECTION_ID]) throw new Error('TURN CONNECT failed');

		await 等待任务并限制时长(dataSocket.opened, 建立连接超时毫秒, 'TURN data connection timed out');
		dataWriter = dataSocket.writable.getWriter();
		dataReader = dataSocket.readable.getReader();
		await 写入中继字节(dataWriter, await sign(构造中继消息(
			中继消息类型表.CONNECTION_BIND_REQUEST,
			生成中继事务标识(),
			[
				构造中继消息属性(中继消息属性表.CONNECTION_ID, message.attributes[中继消息属性表.CONNECTION_ID]),
				...authAttributes
			]
		)), 'TURN ConnectionBind request timed out');

		turnResponse = await 读取中继消息(dataReader, null, 'TURN ConnectionBind response timed out');
		message = turnResponse.message;
		const extraPayload = turnResponse.extraData;
		if (message.type !== 中继消息类型表.CONNECTION_BIND_SUCCESS) throw new Error('TURN ConnectionBind failed');

		controlWriter.releaseLock();
		controlWriter = null;
		controlReader.releaseLock();
		controlReader = null;
		dataWriter.releaseLock();
		dataWriter = null;

		const readable = new ReadableStream({
			start(局部流控制器) {
				if (extraPayload?.byteLength) 局部流控制器.enqueue(extraPayload);
			},
			pull(局部流控制器) {
				return dataReader.read().then(({ done, value }) => {
					if (done) {
						释放数据读取器();
						局部流控制器.close();
					} else if (value?.byteLength) 局部流控制器.enqueue(new Uint8Array(value));
				});
			},
			cancel() {
				try { dataReader?.cancel?.() } catch (e) { }
				释放数据读取器();
				close();
			}
		});

		return { readable, writable: dataSocket.writable, closed: dataSocket.closed, close };
	} catch (异常对象) {
		try { controlWriter?.releaseLock?.() } catch (e) { }
		try { controlReader?.releaseLock?.() } catch (e) { }
		try { dataWriter?.releaseLock?.() } catch (e) { }
		释放数据读取器();
		close();
		throw 异常对象;
	}
}
//////////////////////////////////////////////////sstpConnect///////////////////////////////////////////////
const 封装流单段上限 = 1400;
const 封装流空字节 = new Uint8Array(0);

function 读取封装流双字节整数(bytes, offset = 0) {
	return (bytes[offset] << 8) | bytes[offset + 1];
}

function 读取封装流四字节整数(bytes, offset = 0) {
	return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function 生成封装流随机整数() {
	return 读取封装流双字节整数(crypto.getRandomValues(new Uint8Array(2)));
}

function 计算网络校验和(bytes, offset, length) {
	let sum = 0;
	for (let index = offset; index < offset + length - 1; index += 2) sum += 读取封装流双字节整数(bytes, index);
	if (length & 1) sum += bytes[offset + length - 1] << 8;
	while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
	return (~sum) & 0xffff;
}

async function 建立封装流出口连接(中转服务参数, 目的主机, 目的端口, TCP连接) {
	中转服务参数 = { ...中转服务参数, username: 中转服务参数.username ?? null, password: 中转服务参数.password ?? null };
	let bufferedBytes = 封装流空字节, pppIdentifier = 1, 当前连接句柄 = null, reader = null, writer = null;
	let closedSettled = false, resolveClosed, rejectClosed;
	const closed = new Promise((resolve, reject) => {
		resolveClosed = resolve;
		rejectClosed = reject;
	});
	const settleClosed = (settle, value) => {
		if (closedSettled) return;
		closedSettled = true;
		settle(value);
	};
	const close = () => {
		try { reader?.cancel?.().catch?.(() => { }) } catch (e) { }
		try { reader?.releaseLock?.() } catch (e) { }
		try { writer?.close?.().catch?.(() => { }) } catch (e) { }
		try { writer?.releaseLock?.() } catch (e) { }
		try { 当前连接句柄?.close?.() } catch (e) { }
		settleClosed(resolveClosed);
	};

	const 读取连接分块 = async () => {
		const { value, done } = await reader.read();
		if (done || !value) throw new Error('SSTP socket closed');
		return 数据转Uint8Array(value);
	};
	const readBytes = async length => {
		while (bufferedBytes.byteLength < length) {
			const chunk = await 读取连接分块();
			bufferedBytes = bufferedBytes.byteLength ? 拼接字节数据(bufferedBytes, chunk) : chunk;
		}
		const result = bufferedBytes.subarray(0, length);
		bufferedBytes = bufferedBytes.subarray(length);
		return result;
	};
	const 读取隧道响应行 = async () => {
		for (; ;) {
			const lineEnd = bufferedBytes.indexOf(10);
			if (lineEnd >= 0) {
				const line = 通用文本解码器.decode(bufferedBytes.subarray(0, lineEnd));
				bufferedBytes = bufferedBytes.subarray(lineEnd + 1);
				return line.replace(/\r$/, '');
			}
			const chunk = await 读取连接分块();
			bufferedBytes = bufferedBytes.byteLength ? 拼接字节数据(bufferedBytes, chunk) : chunk;
		}
	};
	const 读取封装数据包 = async (timeoutMs = 建立连接超时毫秒) => {
		const header = await 等待任务并限制时长(readBytes(4), timeoutMs, 'SSTP read timeout');
		const length = 读取封装流双字节整数(header, 2) & 0x0fff;
		if (length < 4) throw new Error('Invalid SSTP packet length');
		return {
			isControl: (header[1] & 1) !== 0,
			body: length > 4 ? await 等待任务并限制时长(readBytes(length - 4), timeoutMs, 'SSTP packet body read timeout') : 封装流空字节
		};
	};
	const 构造封装流数据包 = pppFrame => {
		const packetLength = 6 + pppFrame.byteLength;
		const packet = new Uint8Array(packetLength);
		packet.set([0x10, 0x00, ((packetLength >> 8) & 0x0f) | 0x80, packetLength & 0xff, 0xff, 0x03]);
		packet.set(pppFrame, 6);
		return packet;
	};
	const 构造点对点协商包 = (protocol, code, id, options = []) => {
		const optionsLength = options.reduce((size, option) => size + 2 + option.data.byteLength, 0);
		const frame = new Uint8Array(6 + optionsLength);
		const view = new DataView(frame.buffer);
		view.setUint16(0, protocol);
		frame[2] = code;
		frame[3] = id;
		view.setUint16(4, 4 + optionsLength);
		options.reduce((offset, option) => {
			frame[offset] = option.type;
			frame[offset + 1] = 2 + option.data.byteLength;
			frame.set(option.data, offset + 2);
			return offset + 2 + option.data.byteLength;
		}, 6);
		return frame;
	};
	const 解析点对点数据帧 = data => {
		const offset = data.byteLength >= 2 && data[0] === 0xff && data[1] === 0x03 ? 2 : 0;
		if (data.byteLength - offset < 4) return null;
		const protocol = 读取封装流双字节整数(data, offset);
		if (protocol === 0x0021) return { protocol, ipPacket: data.subarray(offset + 2) };
		if (data.byteLength - offset < 6) return null;
		return { protocol, code: data[offset + 2], id: data[offset + 3], payload: data.subarray(offset + 6), rawPacket: data.subarray(offset) };
	};
	const 解析点对点选项 = data => {
		const options = [];
		for (let offset = 0; offset + 2 <= data.byteLength;) {
			const type = data[offset];
			const length = data[offset + 1];
			if (length < 2 || offset + length > data.byteLength) break;
			options.push({ type, data: data.subarray(offset + 2, offset + length) });
			offset += length;
		}
		return options;
	};

	try {
		const serverHost = 移除地址方括号(中转服务参数.hostname);
		const serverPort = 中转服务参数.port;
		当前连接句柄 = TCP连接({ hostname: serverHost, port: serverPort }, { secureTransport: 'on', allowHalfOpen: false });
		await 等待任务并限制时长(当前连接句柄.opened, 建立连接超时毫秒, 'SSTP server connection timed out');
		reader = 当前连接句柄.readable.getReader();
		writer = 当前连接句柄.writable.getWriter();

		const displayHost = serverHost.includes(':') ? `[${serverHost}]` : serverHost;
		const httpRequest = 通用文本编码器.encode(
			`SSTP_DUPLEX_POST /sra_{BA195980-CD49-458b-9E23-C84EE0ADCD75}/ HTTP/1.1\r\n`
			+ `Host: ${Number(serverPort) === 443 ? displayHost : `${displayHost}:${serverPort}`}\r\n`
			+ 'Content-Length: 18446744073709551615\r\n'
			+ `SSTPCORRELATIONID: {${crypto.randomUUID()}}\r\n\r\n`
		);
		const encapsulatedProtocol = new Uint8Array(2);
		new DataView(encapsulatedProtocol.buffer).setUint16(0, 1);
		const maximumReceiveUnit = new Uint8Array(2);
		new DataView(maximumReceiveUnit.buffer).setUint16(0, 1500);
		const sstpConnectRequest = new Uint8Array(12 + encapsulatedProtocol.byteLength);
		const sstpConnectView = new DataView(sstpConnectRequest.buffer);
		sstpConnectRequest[0] = 0x10;
		sstpConnectRequest[1] = 0x01;
		sstpConnectView.setUint16(2, sstpConnectRequest.byteLength | 0x8000);
		sstpConnectView.setUint16(4, 0x0001);
		sstpConnectView.setUint16(6, 1);
		sstpConnectRequest[9] = 1;
		sstpConnectView.setUint16(10, 4 + encapsulatedProtocol.byteLength);
		sstpConnectRequest.set(encapsulatedProtocol, 12);

		await 等待任务并限制时长(writer.write(拼接字节数据(
			httpRequest,
			sstpConnectRequest,
			构造封装流数据包(构造点对点协商包(0xc021, 1, pppIdentifier++, [
				{ type: 1, data: maximumReceiveUnit }
			]))
		)), 建立连接超时毫秒, 'SSTP HTTP handshake request timed out');

		const 响应状态行 = await 等待任务并限制时长(读取隧道响应行(), 建立连接超时毫秒, 'SSTP HTTP handshake timed out');
		for (; ;) {
			const line = await 等待任务并限制时长(读取隧道响应行(), 建立连接超时毫秒, 'SSTP HTTP header read timed out');
			if (line === '') break;
		}
		if (!/HTTP\/\d(?:\.\d)?\s+2\d\d/i.test(响应状态行)) throw new Error(`SSTP HTTP handshake failed: ${响应状态行 || 'invalid status'}`);

		let localLcpAcked = false, peerLcpAcked = false, papRequired = false, papSent = false, papDone = false, ipcpStarted = false, ipcpFinished = false, sourceIp = null;
		const 就绪后发送口令认证 = async () => {
			if (!localLcpAcked || !peerLcpAcked || !papRequired || papSent) return;
			if (中转服务参数.username === null || 中转服务参数.password === null) throw new Error('SSTP server requires PAP authentication');
			const username = 通用文本编码器.encode(中转服务参数.username);
			const password = 通用文本编码器.encode(中转服务参数.password);
			if (username.byteLength > 255 || password.byteLength > 255) throw new Error('SSTP username/password is too long');
			const papLength = 6 + username.byteLength + password.byteLength;
			const frame = new Uint8Array(2 + papLength);
			const view = new DataView(frame.buffer);
			view.setUint16(0, 0xc023);
			frame[2] = 1;
			frame[3] = pppIdentifier++;
			view.setUint16(4, papLength);
			frame[6] = username.byteLength;
			frame.set(username, 7);
			frame[7 + username.byteLength] = password.byteLength;
			frame.set(password, 8 + username.byteLength);
			await 等待任务并限制时长(writer.write(构造封装流数据包(frame)), 建立连接超时毫秒, 'SSTP PAP authentication request timed out');
			papSent = true;
		};
		const 就绪后启动地址协商 = async () => {
			if (!localLcpAcked || !peerLcpAcked || ipcpStarted || (papRequired && !papDone)) return;
			await 等待任务并限制时长(writer.write(构造封装流数据包(构造点对点协商包(0x8021, 1, pppIdentifier++, [
				{ type: 3, data: new Uint8Array(4) }
			]))), 建立连接超时毫秒, 'SSTP IPCP request timed out');
			ipcpStarted = true;
		};

		for (let round = 0; round < 50 && !ipcpFinished; round++) {
			const packet = await 读取封装数据包(建立连接超时毫秒);
			if (packet.isControl) continue;
			const ppp = 解析点对点数据帧(packet.body);
			if (!ppp) continue;

			if (ppp.protocol === 0xc021) {
				if (ppp.code === 1) {
					const authOption = 解析点对点选项(ppp.payload).find(option => option.type === 3);
					if (authOption?.data?.byteLength >= 2) {
						const authProtocol = 读取封装流双字节整数(authOption.data);
						if (authProtocol !== 0xc023) throw new Error(`SSTP unsupported PPP authentication protocol: 0x${authProtocol.toString(16)}`);
						papRequired = true;
					}
					const ack = new Uint8Array(ppp.rawPacket);
					ack[2] = 2;
					await 等待任务并限制时长(writer.write(构造封装流数据包(ack)), 建立连接超时毫秒, 'SSTP LCP Configure-Ack timed out');
					peerLcpAcked = true;
					await 就绪后发送口令认证();
					await 就绪后启动地址协商();
				} else if (ppp.code === 2) {
					localLcpAcked = true;
					await 就绪后发送口令认证();
					await 就绪后启动地址协商();
				}
				continue;
			}

			if (ppp.protocol === 0xc023) {
				if (ppp.code === 2) {
					papDone = true;
					await 就绪后启动地址协商();
				} else if (ppp.code === 3) throw new Error('SSTP PAP authentication failed');
				continue;
			}

			if (ppp.protocol === 0x8021) {
				if (ppp.code === 1) {
					const ack = new Uint8Array(ppp.rawPacket);
					ack[2] = 2;
					await 等待任务并限制时长(writer.write(构造封装流数据包(ack)), 建立连接超时毫秒, 'SSTP IPCP Configure-Ack timed out');
					await 就绪后启动地址协商();
				} else if (ppp.code === 3) {
					const addressOption = 解析点对点选项(ppp.payload).find(option => option.type === 3);
					if (addressOption?.data?.byteLength === 4) {
						sourceIp = [...addressOption.data].join('.');
						await 等待任务并限制时长(writer.write(构造封装流数据包(构造点对点协商包(0x8021, 1, pppIdentifier++, [
							{ type: 3, data: addressOption.data }
						]))), 建立连接超时毫秒, 'SSTP IPCP address request timed out');
						ipcpStarted = true;
					}
				} else if (ppp.code === 2) {
					const addressOption = 解析点对点选项(ppp.payload).find(option => option.type === 3);
					if (addressOption?.data?.byteLength === 4) sourceIp = [...addressOption.data].join('.');
					ipcpFinished = true;
				}
			}
		}
		if (!sourceIp) throw new Error('SSTP did not assign an IPv4 address');

		const target = 移除地址方括号(目的主机);
		/** @type {string | null} */
		let targetIp = 是四段地址(target) ? target : null;
		if (!targetIp) {
			const records = await DoH查询(target, 'A');
			const recordData = records.find(item => item.type === 1 && 是四段地址(item.data))?.data;
			targetIp = typeof recordData === 'string' ? recordData : null;
		}
		if (!targetIp) throw new Error(`Could not resolve ${目的主机} to an IPv4 address for SSTP`);

		const sourcePort = 10000 + (生成封装流随机整数() % 50000);
		const sourceAddress = new Uint8Array(String(sourceIp || '').split('.').map(Number));
		const destinationAddress = new Uint8Array(String(targetIp || '').split('.').map(Number));
		let sequenceNumber = 读取封装流四字节整数(crypto.getRandomValues(new Uint8Array(4)));
		let acknowledgementNumber = 0;
		const ipHeaderTemplate = new Uint8Array(20);
		ipHeaderTemplate.set([0x45, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x00, 64, 6]);
		ipHeaderTemplate.set(sourceAddress, 12);
		ipHeaderTemplate.set(destinationAddress, 16);
		const tcpPseudoHeader = new Uint8Array(1432);
		tcpPseudoHeader.set(sourceAddress);
		tcpPseudoHeader.set(destinationAddress, 4);
		tcpPseudoHeader[9] = 6;
		const 构造字节流数据帧 = (flags, payload = 封装流空字节) => {
			const bytes = 数据转Uint8Array(payload);
			const payloadLength = bytes.byteLength;
			const tcpLength = 20 + payloadLength;
			const ipLength = 20 + tcpLength;
			const sstpLength = 8 + ipLength;
			const frame = new Uint8Array(sstpLength);
			const view = new DataView(frame.buffer);
			frame.set([0x10, 0x00, ((sstpLength >> 8) & 0x0f) | 0x80, sstpLength & 0xff, 0xff, 0x03, 0x00, 0x21]);
			frame.set(ipHeaderTemplate, 8);
			view.setUint16(10, ipLength);
			view.setUint16(12, 生成封装流随机整数());
			view.setUint16(18, 计算网络校验和(frame, 8, 20));
			view.setUint16(28, sourcePort);
			view.setUint16(30, 目的端口);
			view.setUint32(32, sequenceNumber);
			view.setUint32(36, acknowledgementNumber);
			frame[40] = 0x50;
			frame[41] = flags;
			view.setUint16(42, 65535);
			if (payloadLength) frame.set(bytes, 48);
			tcpPseudoHeader[10] = tcpLength >> 8;
			tcpPseudoHeader[11] = tcpLength & 0xff;
			tcpPseudoHeader.set(frame.subarray(28, 28 + tcpLength), 12);
			view.setUint16(44, 计算网络校验和(tcpPseudoHeader, 0, 12 + tcpLength));
			return frame;
		};
		const 匹配入站网络包 = ipPacket => {
			if (ipPacket.byteLength < 40 || ipPacket[9] !== 6) return null;
			const ipHeaderLength = (ipPacket[0] & 0x0f) * 4;
			if (ipPacket.byteLength < ipHeaderLength + 20) return null;
			if (读取封装流双字节整数(ipPacket, ipHeaderLength) !== 目的端口) return null;
			if (读取封装流双字节整数(ipPacket, ipHeaderLength + 2) !== sourcePort) return null;
			return {
				flags: ipPacket[ipHeaderLength + 13],
				sequence: 读取封装流四字节整数(ipPacket, ipHeaderLength + 4),
				payloadOffset: ipHeaderLength + ((ipPacket[ipHeaderLength + 12] >> 4) & 0x0f) * 4
			};
		};

		await 等待任务并限制时长(writer.write(构造字节流数据帧(0x02)), 建立连接超时毫秒, 'SSTP TCP SYN write timed out');
		sequenceNumber = (sequenceNumber + 1) >>> 0;
		let tcpReady = false;
		for (let attempt = 0; attempt < 30; attempt++) {
			const packet = await 读取封装数据包(建立连接超时毫秒);
			if (packet.isControl) continue;
			const ppp = 解析点对点数据帧(packet.body);
			if (!ppp || ppp.protocol !== 0x0021) continue;
			const tcp = 匹配入站网络包(ppp.ipPacket);
			if (!tcp || (tcp.flags & 0x12) !== 0x12) continue;
			acknowledgementNumber = (tcp.sequence + 1) >>> 0;
			await 等待任务并限制时长(writer.write(构造字节流数据帧(0x10)), 建立连接超时毫秒, 'SSTP TCP ACK write timed out');
			tcpReady = true;
			break;
		}
		if (!tcpReady) throw new Error('TCP handshake through SSTP timed out');

		/** @type {ReadableStreamDefaultController<Uint8Array> | null} */
		let streamController = null;
		const readable = new ReadableStream({
			start(局部流控制器) {
				streamController = 局部流控制器;
			},
			cancel() {
				close();
			}
		});

		(async () => {
			try {
				let pendingChunks = [], pendingLength = 0;
				const flush = () => {
					if (!pendingLength) return;
					if (!streamController) throw new Error('SSTP readable stream is not ready');
					streamController.enqueue(pendingChunks.length === 1 ? pendingChunks[0] : 拼接字节数据(...pendingChunks));
					pendingChunks = [];
					pendingLength = 0;
					writer.write(构造字节流数据帧(0x10)).catch(() => { });
				};

				for (; ;) {
					const packet = await 读取封装数据包(60000);
					if (packet.isControl) continue;
					const ppp = 解析点对点数据帧(packet.body);
					if (!ppp || ppp.protocol !== 0x0021) continue;
					const incoming = 匹配入站网络包(ppp.ipPacket);
					if (!incoming) continue;

					if (incoming.payloadOffset < ppp.ipPacket.byteLength) {
						const payload = ppp.ipPacket.subarray(incoming.payloadOffset);
						if (payload.byteLength) {
							acknowledgementNumber = (incoming.sequence + payload.byteLength) >>> 0;
							pendingChunks.push(new Uint8Array(payload));
							pendingLength += payload.byteLength;
						}
					}

					if (incoming.flags & 0x01) {
						flush();
						acknowledgementNumber = (acknowledgementNumber + 1) >>> 0;
						writer.write(构造字节流数据帧(0x11)).catch(() => { });
						const 局部流控制器 = streamController;
						if (局部流控制器) {
							try { 局部流控制器.close() } catch (e) { }
						}
						close();
						return;
					}

					if (bufferedBytes.byteLength < 4 || pendingLength >= 32768) flush();
				}
			} catch (异常对象) {
				const 局部流控制器 = streamController;
				if (局部流控制器) {
					try { 局部流控制器.error(异常对象) } catch (e) { }
				}
				settleClosed(rejectClosed, 异常对象);
				try { 当前连接句柄?.close?.() } catch (e) { }
			}
		})();

		const writable = new WritableStream({
			async write(chunk) {
				const bytes = 数据转Uint8Array(chunk);
				if (!bytes.byteLength) return;
				if (bytes.byteLength <= 封装流单段上限) {
					await writer.write(构造字节流数据帧(0x18, bytes));
					sequenceNumber = (sequenceNumber + bytes.byteLength) >>> 0;
					return;
				}
				const frames = [];
				for (let offset = 0; offset < bytes.byteLength; offset += 封装流单段上限) {
					const segment = bytes.subarray(offset, Math.min(offset + 封装流单段上限, bytes.byteLength));
					frames.push(构造字节流数据帧(0x18, segment));
					sequenceNumber = (sequenceNumber + segment.byteLength) >>> 0;
				}
				await writer.write(拼接字节数据(...frames));
			},
			close() {
				return writer.write(构造字节流数据帧(0x11)).catch(() => { });
			},
			abort(异常对象) {
				close();
				if (异常对象) settleClosed(rejectClosed, 异常对象);
			}
		});

		return { readable, writable, closed, close };
	} catch (异常对象) {
		close();
		throw 异常对象;
	}
}
//////////////////////////////////////////////////功能性函数///////////////////////////////////////////////
/**
 * 带秘钥的 Base64 编码
 * @param {string} plaintext - 原始明文字符串
 * @param {string} secret - 秘钥字符串（如 "KEY123"）
 * @returns {string} 经过秘钥处理的 Base64 字符串
 */
function 编码带密钥文本(plaintext, secret) {
	const 局部文本编码器 = new TextEncoder();
	const data = 局部文本编码器.encode(plaintext);
	const key = 局部文本编码器.encode(secret);
	const mixed = new Uint8Array(data.length);

	for (let i = 0; i < data.length; i++) {
		mixed[i] = data[i] ^ key[i % key.length];
	}

	// 将 Uint8Array 转换为可被 btoa 处理的字符串
	let binary = '';
	for (let i = 0; i < mixed.length; i++) {
		binary += String.fromCharCode(mixed[i]);
	}
	return btoa(binary);
}

/**
 * 带秘钥的 Base64 解码
 * @param {string} encoded - 经秘钥处理过的 Base64 字符串
 * @param {string} secret - 秘钥字符串（必须与编码时相同）
 * @returns {string} 解码后的原始明文字符串
 */
function 解码带密钥文本(encoded, secret) {
	const binary = atob(encoded);
	const mixed = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		mixed[i] = binary.charCodeAt(i);
	}

	const 局部文本编码器 = new TextEncoder();
	const key = 局部文本编码器.encode(secret);
	const data = new Uint8Array(mixed.length);

	for (let i = 0; i < mixed.length; i++) {
		data[i] = mixed[i] ^ key[i % key.length];
	}

	const 局部文本解码器 = new TextDecoder();
	return 局部文本解码器.decode(data);
}

function 获取传输协议配置(配置 = {}) {
	const 是gRPC = 配置.传输协议 === 'grpc';
	const [本机标识头, 本机标识键] = 获取本机标识(配置.UUID);
	const 叉混淆JSON = {
		"noGRPCHeader": true,
		"xPaddingObfsMode": true,
		"xPaddingMethod": "tokenish",
		"xPaddingPlacement": "queryInHeader",
		"xPaddingHeader": 本机标识头,
		"xPaddingKey": 本机标识键
	};
	return {
		type: 是gRPC ? (配置.gRPC模式 === 'multi' ? 'grpc&mode=multi' : 'grpc&mode=gun') : (配置.传输协议 === 'xhttp' ? `xhttp&mode=stream-one&extra=${encodeURIComponent(JSON.stringify(叉混淆JSON))}` : 'ws'),
		路径字段名: 是gRPC ? 'serviceName' : 'path',
		域名字段名: 是gRPC ? 'authority' : 'host'
	};
}

function 获取传输路径参数值(配置 = {}, 节点路径 = '/', 作为优选订阅生成器 = false) {
	const 路径值 = 作为优选订阅生成器 ? '/' : (配置.随机路径 ? 随机路径(节点路径) : 节点路径);
	if (配置.传输协议 !== 'grpc') return 路径值;
	return 路径值.split('?')[0] || '/';
}

function 输出调试信息(...args) {
	if (调试日志打印) console.log(...args);
}

function 修补规则客户端订阅(Clash_原始订阅内容, 运行配置 = {}) {
	const uuid = 运行配置?.UUID || null;
	const ECH启用 = Boolean(运行配置?.ECH);
	const HOSTS = Array.isArray(运行配置?.HOSTS) ? [...运行配置.HOSTS] : [];
	const ECH_SNI = 运行配置?.ECHConfig?.SNI || null;
	const ECH_DNS = 运行配置?.ECHConfig?.DNS;
	const 需要处理ECH = Boolean(uuid && ECH启用);
	const gRPCUserAgent = (typeof 运行配置?.gRPCUserAgent === 'string' && 运行配置.gRPCUserAgent.trim()) ? 运行配置.gRPCUserAgent.trim() : null;
	const 需要处理gRPC = 运行配置?.传输协议 === "grpc" && Boolean(gRPCUserAgent);
	const gRPCUserAgentYAML = gRPCUserAgent ? JSON.stringify(gRPCUserAgent) : null;
	let clash_yaml = Clash_原始订阅内容.replace(/mode:\s*Rule\b/g, 'mode: rule');

	const baseDnsBlock = `dns:
  enable: true
  default-nameserver:
    - 223.5.5.5
    - 119.29.29.29
    - 114.114.114.114
  use-hosts: true
  nameserver:
    - https://sm2.doh.pub/dns-query
    - https://dns.alidns.com/dns-query
  fallback:
    - 8.8.4.4
    - 208.67.220.220
  fallback-filter:
    geoip: true
    geoip-code: CN
    ipcidr:
      - 240.0.0.0/4
      - 127.0.0.1/32
      - 0.0.0.0/32
    domain:
      - '+.google.com'
      - '+.facebook.com'
      - '+.youtube.com'
`;

	const 添加InlineGrpcUserAgent = (text) => text.replace(/grpc-opts:\s*\{([\s\S]*?)\}/i, (all, inner) => {
		if (/grpc-user-agent\s*:/i.test(inner)) return all;
		let content = inner.trim();
		if (content.endsWith(',')) content = content.slice(0, -1).trim();
		const patchedContent = content ? `${content}, grpc-user-agent: ${gRPCUserAgentYAML}` : `grpc-user-agent: ${gRPCUserAgentYAML}`;
		return `grpc-opts: {${patchedContent}}`;
	});
	const 匹配到gRPC网络 = (text) => /(?:^|[,{])\s*network:\s*(?:"grpc"|'grpc'|grpc)(?=\s*(?:[,}\n#]|$))/mi.test(text);
	const 获取代理类型 = (nodeText) => nodeText.match(/type:\s*(\w+)/)?.[1] || 'vl' + 'ess';
	const 获取凭据值 = (nodeText, isFlowStyle) => {
		const credentialField = 获取代理类型(nodeText) === 'trojan' ? 'password' : 'uuid';
		const pattern = new RegExp(`${credentialField}:\\s*${isFlowStyle ? '([^,}\\n]+)' : '([^\\n]+)'}`);
		const raw = nodeText.match(pattern)?.[1]?.trim();
		if (!raw) return null;
		const value = raw.replace(/\s+#.*$/, '').trim();
		return value.replace(/^(["'])([\s\S]*)\1$/, '$2');
	};
	const 插入NameserverPolicy = (yaml, hostsEntries) => {
		if (/^\s{2}nameserver-policy:\s*(?:\n|$)/m.test(yaml)) {
			return yaml.replace(/^(\s{2}nameserver-policy:\s*\n)/m, `$1${hostsEntries}\n`);
		}
		const lines = yaml.split('\n');
		let dnsBlockEndIndex = -1;
		let inDnsBlock = false;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (/^dns:\s*$/.test(line)) {
				inDnsBlock = true;
				continue;
			}
			if (inDnsBlock && /^[a-zA-Z]/.test(line)) {
				dnsBlockEndIndex = i;
				break;
			}
		}
		const nameserverPolicyBlock = `  nameserver-policy:\n${hostsEntries}`;
		if (dnsBlockEndIndex !== -1) lines.splice(dnsBlockEndIndex, 0, nameserverPolicyBlock);
		else lines.push(nameserverPolicyBlock);
		return lines.join('\n');
	};
	const 添加Flow格式gRPCUserAgent = (nodeText) => {
		if (!匹配到gRPC网络(nodeText) || /grpc-user-agent\s*:/i.test(nodeText)) return nodeText;
		if (/grpc-opts:\s*\{/i.test(nodeText)) return 添加InlineGrpcUserAgent(nodeText);
		return nodeText.replace(/\}(\s*)$/, `, grpc-opts: {grpc-user-agent: ${gRPCUserAgentYAML}}}$1`);
	};
	const 添加Block格式gRPCUserAgent = (nodeLines, topLevelIndent) => {
		const 顶级缩进 = ' '.repeat(topLevelIndent);
		let grpcOptsIndex = -1;
		for (let idx = 0; idx < nodeLines.length; idx++) {
			const line = nodeLines[idx];
			if (!line.trim()) continue;
			const indent = line.search(/\S/);
			if (indent !== topLevelIndent) continue;
			if (/^\s*grpc-opts:\s*(?:#.*)?$/.test(line) || /^\s*grpc-opts:\s*\{.*\}\s*(?:#.*)?$/.test(line)) {
				grpcOptsIndex = idx;
				break;
			}
		}
		if (grpcOptsIndex === -1) {
			let insertIndex = -1;
			for (let j = nodeLines.length - 1; j >= 0; j--) {
				if (nodeLines[j].trim()) {
					insertIndex = j;
					break;
				}
			}
			if (insertIndex >= 0) nodeLines.splice(insertIndex + 1, 0, `${顶级缩进}grpc-opts:`, `${顶级缩进}  grpc-user-agent: ${gRPCUserAgentYAML}`);
			return nodeLines;
		}
		const grpcLine = nodeLines[grpcOptsIndex];
		if (/^\s*grpc-opts:\s*\{.*\}\s*(?:#.*)?$/.test(grpcLine)) {
			if (!/grpc-user-agent\s*:/i.test(grpcLine)) nodeLines[grpcOptsIndex] = 添加InlineGrpcUserAgent(grpcLine);
			return nodeLines;
		}
		let blockEndIndex = nodeLines.length;
		let 子级缩进 = topLevelIndent + 2;
		let 已有gRPCUserAgent = false;
		for (let idx = grpcOptsIndex + 1; idx < nodeLines.length; idx++) {
			const line = nodeLines[idx];
			const trimmed = line.trim();
			if (!trimmed) continue;
			const indent = line.search(/\S/);
			if (indent <= topLevelIndent) {
				blockEndIndex = idx;
				break;
			}
			if (indent > topLevelIndent && 子级缩进 === topLevelIndent + 2) 子级缩进 = indent;
			if (/^grpc-user-agent\s*:/.test(trimmed)) {
				已有gRPCUserAgent = true;
				break;
			}
		}
		if (!已有gRPCUserAgent) nodeLines.splice(blockEndIndex, 0, `${' '.repeat(子级缩进)}grpc-user-agent: ${gRPCUserAgentYAML}`);
		return nodeLines;
	};
	const 添加Block格式ECHOpts = (nodeLines, topLevelIndent) => {
		if (nodeLines.some(line => /^\s*ech-opts\s*:/.test(line))) return nodeLines;
		let insertIndex = -1;
		for (let j = nodeLines.length - 1; j >= 0; j--) {
			if (nodeLines[j].trim()) {
				insertIndex = j;
				break;
			}
		}
		if (insertIndex < 0) return nodeLines;
		const indent = ' '.repeat(topLevelIndent);
		const echOptsLines = [`${indent}ech-opts:`, `${indent}  enable: true`];
		if (ECH_SNI) echOptsLines.push(`${indent}  query-server-name: ${ECH_SNI}`);
		nodeLines.splice(insertIndex + 1, 0, ...echOptsLines);
		return nodeLines;
	};

	if (!/^dns:\s*(?:\n|$)/m.test(clash_yaml)) clash_yaml = baseDnsBlock + clash_yaml;
	if (ECH_SNI && !HOSTS.includes(ECH_SNI)) HOSTS.push(ECH_SNI);

	if (ECH启用 && HOSTS.length > 0) {
		const hostsEntries = HOSTS.map(首选主机 => `    "${首选主机}": ${ECH_DNS ? ECH_DNS : ''}`).join('\n');
		clash_yaml = 插入NameserverPolicy(clash_yaml, hostsEntries);
	}

	if (!需要处理ECH && !需要处理gRPC) return clash_yaml;

	const lines = clash_yaml.split('\n');
	const processedLines = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];
		const trimmedLine = line.trim();

		if (trimmedLine.startsWith('- {')) {
			let fullNode = line;
			let braceCount = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
			while (braceCount > 0 && i + 1 < lines.length) {
				i++;
				fullNode += '\n' + lines[i];
				braceCount += (lines[i].match(/\{/g) || []).length - (lines[i].match(/\}/g) || []).length;
			}
			if (需要处理gRPC) fullNode = 添加Flow格式gRPCUserAgent(fullNode);
			if (需要处理ECH && 获取凭据值(fullNode, true) === uuid.trim() && !/\bech-opts\s*:/.test(fullNode)) {
				fullNode = fullNode.replace(/\}(\s*)$/, `, ech-opts: {enable: true${ECH_SNI ? `, query-server-name: ${ECH_SNI}` : ''}}}$1`);
			}
			processedLines.push(fullNode);
			i++;
		} else if (trimmedLine.startsWith('- name:')) {
			let nodeLines = [line];
			let baseIndent = line.search(/\S/);
			let topLevelIndent = baseIndent + 2;
			i++;
			while (i < lines.length) {
				const nextLine = lines[i];
				const nextTrimmed = nextLine.trim();
				if (!nextTrimmed) {
					nodeLines.push(nextLine);
					i++;
					break;
				}
				const nextIndent = nextLine.search(/\S/);
				if (nextIndent <= baseIndent && nextTrimmed.startsWith('- ')) {
					break;
				}
				if (nextIndent < baseIndent && nextTrimmed) {
					break;
				}
				nodeLines.push(nextLine);
				i++;
			}
			let nodeText = nodeLines.join('\n');
			if (需要处理gRPC && 匹配到gRPC网络(nodeText)) {
				nodeLines = 添加Block格式gRPCUserAgent(nodeLines, topLevelIndent);
				nodeText = nodeLines.join('\n');
			}
			if (需要处理ECH && 获取凭据值(nodeText, false) === uuid.trim()) nodeLines = 添加Block格式ECHOpts(nodeLines, topLevelIndent);
			processedLines.push(...nodeLines);
		} else {
			processedLines.push(line);
			i++;
		}
	}

	return processedLines.join('\n');
}

async function 修补通用客户端订阅(SingBox_原始订阅内容, 运行配置 = {}) {
	const uuid = 运行配置?.UUID || null;
	const fingerprint = 运行配置?.Fingerprint || "chrome";
	const ECH启用 = Boolean(运行配置?.ECH);
	const ECH_SNI = 运行配置?.ECHConfig?.SNI || "cloudflare-ech.com";
	const sb_json_text = SingBox_原始订阅内容.replace('1.1.1.1', '8.8.8.8').replace('1.0.0.1', '8.8.4.4');
	try {
		const config = JSON.parse(sb_json_text);
		const 数组化 = value => value === undefined || value === null ? [] : (Array.isArray(value) ? value : [value]);
		const 确保Route = () => config.route = config.route && typeof config.route === 'object' ? config.route : {};
		const 获取DNS规则服务器 = rule => rule && typeof rule === 'object' && !Array.isArray(rule) && typeof rule.server === 'string' ? rule.server : null;
		const 添加规则集 = (type, code) => {
			if (!code || typeof code !== 'string') return null;
			const route = 确保Route(), tag = `${type}-${code}`, ruleSet = Array.isArray(route.rule_set) ? route.rule_set : 数组化(route.rule_set);
			if (!ruleSet.some(item => item?.tag === tag)) {
				const legacyOptions = type === 'geoip' ? route.geoip : route.geosite;
				ruleSet.push({ tag, type: 'remote', format: 'binary', url: `https://raw.githubusercontent.com/SagerNet/sing-${type}/rule-set/${tag}.srs`, ...(legacyOptions?.download_detour ? { download_detour: legacyOptions.download_detour } : {}) });
				config.experimental = config.experimental && typeof config.experimental === 'object' ? config.experimental : {};
				config.experimental.cache_file = config.experimental.cache_file && typeof config.experimental.cache_file === 'object' ? config.experimental.cache_file : {};
				config.experimental.cache_file.enabled ??= true;
			}
			route.rule_set = ruleSet;
			return tag;
		};

		const 迁移规则集字段 = rule => {
			if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return rule;
			if (rule.type === 'logical' && Array.isArray(rule.rules)) {
				rule.rules = rule.rules.map(迁移规则集字段);
				return rule;
			}
			const tags = [];
			for (const geoip of 数组化(rule.geoip)) {
				if (typeof geoip !== 'string') continue;
				if (geoip.toLowerCase() === 'private') rule.ip_is_private = true;
				else tags.push(添加规则集('geoip', geoip));
			}
			for (const sourceGeoip of 数组化(rule.source_geoip)) {
				if (typeof sourceGeoip !== 'string') continue;
				tags.push(添加规则集('geoip', sourceGeoip));
				rule.rule_set_ip_cidr_match_source = true;
			}
			for (const geosite of 数组化(rule.geosite)) if (typeof geosite === 'string') tags.push(添加规则集('geosite', geosite));
			if (tags.length) rule.rule_set = [...new Set([...数组化(rule.rule_set), ...tags].filter(Boolean))];
			delete rule.geoip;
			delete rule.source_geoip;
			delete rule.geosite;
			return rule;
		};

		const 迁移DNS规则 = (rule, rcodeServerMap) => {
			rule = 迁移规则集字段(rule);
			if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return rule;
			if (rule.type === 'logical' && Array.isArray(rule.rules)) {
				rule.rules = rule.rules.map(childRule => 迁移DNS规则(childRule, rcodeServerMap));
				return rule;
			}
			const serverTag = 获取DNS规则服务器(rule);
			if (serverTag && rcodeServerMap.has(serverTag)) {
				for (const key of ['server', 'strategy', 'disable_cache', 'rewrite_ttl', 'client_subnet', 'timeout']) delete rule[key];
				rule.action = 'predefined';
				rule.rcode = rcodeServerMap.get(serverTag);
			} else if (serverTag && !rule.action) rule.action = 'route';
			return rule;
		};

		if (Array.isArray(config.inbounds)) {
			for (const inbound of config.inbounds) {
				if (!inbound || typeof inbound !== 'object' || inbound.type !== 'tun') continue;
				for (const migration of [
					{ targetKey: 'address', sourceKeys: ['inet4_address', 'inet6_address'] },
					{ targetKey: 'route_address', sourceKeys: ['inet4_route_address', 'inet6_route_address'] },
					{ targetKey: 'route_exclude_address', sourceKeys: ['inet4_route_exclude_address', 'inet6_route_exclude_address'] }
				]) {
					const values = 数组化(inbound[migration.targetKey]);
					for (const sourceKey of migration.sourceKeys) values.push(...数组化(inbound[sourceKey]));
					if (values.length) inbound[migration.targetKey] = [...new Set(values)];
					for (const sourceKey of migration.sourceKeys) delete inbound[sourceKey];
				}
				if (inbound.tag) {
					const addedRules = [];
					if (inbound.domain_strategy) addedRules.push({ inbound: inbound.tag, action: 'resolve', strategy: inbound.domain_strategy });
					if (inbound.sniff) {
						const sniffRule = { inbound: inbound.tag, action: 'sniff' };
						if (inbound.sniff_timeout) sniffRule.timeout = inbound.sniff_timeout;
						addedRules.push(sniffRule);
					}
					if (addedRules.length) {
						const route = 确保Route();
						route.rules = [...addedRules, ...数组化(route.rules)];
					}
				}
				delete inbound.sniff;
				delete inbound.sniff_timeout;
				delete inbound.domain_strategy;
			}
		}

		if (config?.route && typeof config.route === 'object' && Array.isArray(config.route.rules)) {
			const 修补路由规则 = rule => {
				rule = 迁移规则集字段(rule);
				if (rule?.type === 'logical' && Array.isArray(rule.rules)) rule.rules = rule.rules.map(修补路由规则);
				else if (rule && typeof rule === 'object' && !Array.isArray(rule) && rule.outbound && !rule.action) rule.action = 'route';
				return rule;
			};
			config.route.rules = config.route.rules.map(修补路由规则);
		}

		const dns = config?.dns;
		if (dns && typeof dns === 'object') {
			const legacyFakeIP = dns.fakeip && typeof dns.fakeip === 'object' ? dns.fakeip : null;
			const rcodeServerMap = new Map();
			const DNS地址协议类型 = { 'tcp:': 'tcp', 'udp:': 'udp', 'tls:': 'tls', 'quic:': 'quic', 'https:': 'https', 'h3:': 'h3' };
			const RCode映射 = { success: 'NOERROR', format_error: 'FORMERR', server_failure: 'SERVFAIL', name_error: 'NXDOMAIN', not_implemented: 'NOTIMP', refused: 'REFUSED' };
			let hasFakeIPServer = false;

			if (Array.isArray(dns.servers)) {
				const migratedServers = [];
				for (const originalServer of dns.servers) {
					if (!originalServer || typeof originalServer !== 'object' || Array.isArray(originalServer)) {
						migratedServers.push(originalServer);
						continue;
					}

					const server = { ...originalServer };
					let parsedAddress = null, parsedRCode = '', rawAddress = typeof server.address === 'string' ? server.address.trim() : '';
					if (rawAddress) {
						const lowerAddress = rawAddress.toLowerCase();
						if (lowerAddress === 'fakeip') parsedAddress = { type: 'fakeip' };
						else if (lowerAddress === 'local') parsedAddress = { type: 'local' };
						else if (lowerAddress.startsWith('rcode://')) {
							parsedAddress = { type: 'rcode' };
							parsedRCode = rawAddress.slice('rcode://'.length).toLowerCase();
						}
						else if (lowerAddress.startsWith('dhcp://')) {
							const dhcpInterface = rawAddress.slice('dhcp://'.length);
							parsedAddress = dhcpInterface && dhcpInterface.toLowerCase() !== 'auto' ? { type: 'dhcp', interface: dhcpInterface } : { type: 'dhcp' };
						} else {
							try {
								const addressURL = new URL(rawAddress);
								const type = DNS地址协议类型[addressURL.protocol.toLowerCase()];
								if (type) {
									const parsedServer = addressURL.hostname?.startsWith('[') && addressURL.hostname.endsWith(']') ? addressURL.hostname.slice(1, -1) : addressURL.hostname;
									parsedAddress = {
										type,
										server: parsedServer || addressURL.host || rawAddress,
										...(addressURL.port ? { server_port: Number(addressURL.port) } : {}),
										...((type === 'https' || type === 'h3') && addressURL.pathname && addressURL.pathname !== '/dns-query' ? { path: addressURL.pathname } : {})
									};
								}
							} catch (_) { }
							if (!parsedAddress) parsedAddress = { type: 'udp', server: rawAddress };
						}
					}

					if (parsedAddress?.type === 'rcode') {
						const rcode = RCode映射[parsedRCode] || 'NOERROR';
						if (typeof server.tag === 'string' && server.tag) {
							rcodeServerMap.set(server.tag, rcode);
							rcodeServerMap.set(server.tag.startsWith('dns_') ? server.tag.slice(4) : `dns_${server.tag}`, rcode);
						}
						continue;
					}

					if (parsedAddress) {
						delete server.address;
						Object.assign(server, parsedAddress);
					}
					if (server.address_resolver !== undefined && server.domain_resolver === undefined) server.domain_resolver = server.address_resolver;
					if (server.address_strategy !== undefined && server.domain_strategy === undefined) server.domain_strategy = server.address_strategy;
					delete server.address_resolver;
					delete server.address_strategy;
					if (server.detour === 'DIRECT') delete server.detour;

					if (server.type === 'fakeip') {
						hasFakeIPServer = true;
						if (legacyFakeIP) {
							for (const key of ['inet4_range', 'inet6_range']) {
								if (legacyFakeIP[key] !== undefined && server[key] === undefined) server[key] = legacyFakeIP[key];
							}
						}
					}
					migratedServers.push(server);
				}
				dns.servers = migratedServers;
			}

			if (legacyFakeIP && !hasFakeIPServer && legacyFakeIP.enabled !== false) {
				const fakeIPServer = { type: 'fakeip', tag: 'fakeip' };
				for (const rule of Array.isArray(dns.rules) ? dns.rules : []) {
					const serverTag = 获取DNS规则服务器(rule);
					if (serverTag && serverTag.toLowerCase().includes('fakeip')) {
						fakeIPServer.tag = serverTag;
						break;
					}
				}
				for (const key of ['inet4_range', 'inet6_range']) {
					if (legacyFakeIP[key] !== undefined) fakeIPServer[key] = legacyFakeIP[key];
				}
				if (Array.isArray(dns.servers)) dns.servers.push(fakeIPServer);
				else dns.servers = [fakeIPServer];
			}

			if (Array.isArray(dns.rules)) {
				const migratedRules = [];
				for (const rule of dns.rules) {
					const serverTag = 获取DNS规则服务器(rule);
					const outbound = 数组化(rule?.outbound);
					const DNS路由选项字段 = new Set(['outbound', 'server', 'action', 'strategy', 'disable_cache', 'rewrite_ttl', 'client_subnet', 'timeout']);
					const isOutboundAnyDNSRule = rule && typeof rule === 'object' && !Array.isArray(rule) && rule.type !== 'logical'
						&& serverTag && outbound.includes('any') && Object.keys(rule).every(key => DNS路由选项字段.has(key));
					if (isOutboundAnyDNSRule) {
						const route = 确保Route();
						if (route.default_domain_resolver === undefined) {
							const resolver = { server: serverTag };
							for (const key of ['strategy', 'disable_cache', 'rewrite_ttl', 'client_subnet', 'timeout']) {
								if (rule[key] !== undefined) resolver[key] = rule[key];
							}
							route.default_domain_resolver = Object.keys(resolver).length === 1 ? resolver.server : resolver;
						}
						continue;
					}
					migratedRules.push(迁移DNS规则(rule, rcodeServerMap));
				}
				dns.rules = migratedRules;
			}

			delete dns.fakeip;
			delete dns.independent_cache;
		}

		if (config?.route && typeof config.route === 'object') {
			delete config.route.geoip;
			delete config.route.geosite;
		}
		if (config?.ntp?.detour === 'DIRECT') delete config.ntp.detour;

		if (Array.isArray(config.outbounds)) {
			const outboundTags = new Set(config.outbounds.map(outbound => outbound?.tag).filter(Boolean));
			const 引用REJECT = value => value === 'REJECT' || (value && typeof value === 'object' && (Array.isArray(value) ? value.some(引用REJECT) : Object.values(value).some(引用REJECT)));
			if (!outboundTags.has('REJECT') && 引用REJECT({ outbounds: config.outbounds, route: config.route })) config.outbounds.push({ type: 'block', tag: 'REJECT' });
		}

		// --- UUID 匹配节点的 TLS 热补丁 (utls & ech) ---
		if (uuid) {
			config.outbounds?.forEach(outbound => {
				// 仅处理包含 uuid 或 password 且匹配的节点
				if ((outbound.uuid && outbound.uuid === uuid) || (outbound.password && outbound.password === uuid)) {
					// 确保 tls 对象存在
					if (!outbound.tls) {
						outbound.tls = { enabled: true };
					}

					// 添加/更新 utls 配置
					if (fingerprint) {
						outbound.tls.utls = {
							enabled: true,
							fingerprint: fingerprint
						};
					}

					// 如果提供了 ech_config，添加/更新 ech 配置
					if (ECH启用) {
						outbound.tls.ech = {
							enabled: true,
							query_server_name: ECH_SNI,// 等待 1.13.0+ 版本上线
							//config: `-----BEGIN ECH CONFIGS-----\n${ech_config}\n-----END ECH CONFIGS-----`
						};
					}
				}
			});
		}

		return JSON.stringify(config, null, 2);
	} catch (e) {
		console.error("Singbox热补丁执行失败:", e);
		return JSON.stringify(JSON.parse(sb_json_text), null, 2);
	}
}

const 免费家宽节点源地址 = 'https://www.vpngate.net/api/iphone/';
const 免费家宽缓存时长 = 30 * 60 * 1000;
const 免费家宽最大节点数 = 48;
const 免费家宽最大前置数 = 4;

function 免费家宽YAML值(value) {
	return JSON.stringify(String(value ?? ''));
}

function 拆分免费家宽CSV行(line) {
	const fields = [];
	let field = '';
	let quoted = false;
	for (let index = 0; index < line.length; index++) {
		const char = line[index];
		if (char === '"') {
			if (quoted && line[index + 1] === '"') {
				field += '"';
				index++;
			} else {
				quoted = !quoted;
			}
		} else if (char === ',' && !quoted) {
			fields.push(field.trim());
			field = '';
		} else {
			field += char;
		}
	}
	fields.push(field.trim());
	return fields;
}

function 解码免费家宽Base64(value) {
	let encoded = String(value || '').trim().replace(/^"|"$/g, '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	if (!encoded || encoded.length > 120000) return '';
	encoded += '='.repeat((4 - encoded.length % 4) % 4);
	try {
		const binary = atob(encoded);
		const bytes = new Uint8Array(binary.length);
		for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
		return new TextDecoder().decode(bytes);
	} catch (_) {
		return '';
	}
}

function 取免费家宽OpenVPN指令(configText, key) {
	const match = configText.match(new RegExp('^[ \\t]*' + key + '[ \\t]+(.+?)[ \\t]*$', 'mi'));
	return match ? match[1].trim() : '';
}

function 取免费家宽OpenVPN块(configText, key) {
	const match = configText.match(new RegExp('<' + key + '>([\\s\\S]*?)<\\/' + key + '>', 'i'));
	return match ? match[1].trim() : '';
}

function 清理免费家宽PEM(value) {
	const lines = String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	if (lines.length < 3) return '';
	if (!/^-----BEGIN [A-Za-z0-9][A-Za-z0-9 -]*-----$/.test(lines[0])) return '';
	if (!/^-----END [A-Za-z0-9][A-Za-z0-9 -]*-----$/.test(lines[lines.length - 1])) return '';
	const body = lines.slice(1, -1).filter(line => /^[A-Za-z0-9+/=]+$/.test(line));
	if (!body.length) return '';
	const pem = [lines[0], ...body, lines[lines.length - 1]].join('\n');
	return pem.length <= 30000 ? pem : '';
}

function 是有效免费家宽主机(首选主机) {
	if (!首选主机 || 首选主机.length > 253 || /[\r\n/:]/.test(首选主机)) return false;
	if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(首选主机)) {
		return 首选主机.split('.').every(part => Number(part) >= 0 && Number(part) <= 255);
	}
	return /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(首选主机);
}

function 解析免费家宽清单(csvText) {
	const candidates = [];
	for (const rawLine of String(csvText || '').split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('*') || line.startsWith('#')) continue;
		const fields = 拆分免费家宽CSV行(line);
		if (fields.length < 15) continue;

		const publicHost = String(fields[0] || '').trim();
		const publicIP = String(fields[1] || '').trim();
		// VPN Gate 自营 public-vpn 节点不代表志愿者家庭宽带，剔除它们。
		if (publicHost.toLowerCase().startsWith('public-vpn-') || publicIP.startsWith('219.100.37.')) continue;

		const configText = 解码免费家宽Base64(fields[fields.length - 1]);
		if (!configText) continue;
		const proto = (取免费家宽OpenVPN指令(configText, 'proto') || 'tcp').toLowerCase();
		if (!proto.startsWith('tcp')) continue;
		const remote = 取免费家宽OpenVPN指令(configText, 'remote').split(/\s+/);
		const server = remote[0] || '';
		const port = Number(remote[1]);
		if (!是有效免费家宽主机(server) || !Number.isInteger(port) || port < 1 || port > 65535) continue;

		const ca = 清理免费家宽PEM(取免费家宽OpenVPN块(configText, 'ca'));
		if (!ca) continue;
		const cert = 清理免费家宽PEM(取免费家宽OpenVPN块(configText, 'cert'));
		const key = 清理免费家宽PEM(取免费家宽OpenVPN块(configText, 'key'));
		const tlsAuth = 清理免费家宽PEM(取免费家宽OpenVPN块(configText, 'tls-auth'));
		const country = String(fields[6] || 'XX').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'XX';
		const speed = Number(String(fields[4] || '').replace(/[^\d.]/g, '')) || 0;
		const safeCipher = (取免费家宽OpenVPN指令(configText, 'cipher') || 'AES-128-CBC').replace(/[^A-Za-z0-9_-]/g, '');
		const safeAuth = (取免费家宽OpenVPN指令(configText, 'auth') || 'SHA1').replace(/[^A-Za-z0-9_-]/g, '');
		const keyDirection = (取免费家宽OpenVPN指令(configText, 'key-direction') || '').replace(/[^01]/g, '');
		candidates.push({
			country,
			server,
			port,
			speed,
			cipher: safeCipher || 'AES-128-CBC',
			auth: safeAuth || 'SHA1',
			ca,
			cert,
			key,
			tlsAuth,
			keyDirection,
		});
	}

	candidates.sort((left, right) => right.speed - left.speed);
	const nodes = [];
	const seen = new Set();
	for (const candidate of candidates) {
		const identity = `${candidate.server}:${candidate.port}`;
		if (seen.has(identity)) continue;
		seen.add(identity);
		nodes.push(candidate);
		if (nodes.length >= 免费家宽最大节点数) break;
	}
	return nodes;
}

async function 获取免费家宽节点() {
	const now = Date.now();
	if (免费家宽节点缓存 && now < 免费家宽节点缓存到期时间) return 免费家宽节点缓存;
	const 接收响应 = await fetch(免费家宽节点源地址, {
		headers: {
			'Accept': 'text/plain',
			'User-Agent': 'forkedg/家宽链式'
		},
		cf: { cacheTtl: 1800, cacheEverything: true }
	});
	if (!接收响应.ok) throw new Error(`VPN Gate 节点源返回 HTTP ${接收响应.status}`);
	const csvText = await 接收响应.text();
	if (csvText.length > 12 * 1024 * 1024) throw new Error('VPN Gate 节点清单过大');
	const nodes = 解析免费家宽清单(csvText);
	if (!nodes.length) throw new Error('没有解析出可用的 TCP OpenVPN 节点');
	免费家宽节点缓存 = nodes;
	免费家宽节点缓存到期时间 = now + 免费家宽缓存时长;
	return nodes;
}

function 获取免费家宽前置主机(运行配置, requestHost) {
	const 主机候选集合 = [requestHost, ...(Array.isArray(运行配置.HOSTS) ? 运行配置.HOSTS : [])]
		.map(首选主机 => String(首选主机 || '').trim().toLowerCase())
		.filter(首选主机 => 是有效免费家宽主机(首选主机));
	const uniqueHosts = [...new Set(主机候选集合)].slice(0, 免费家宽最大前置数);
	if (!uniqueHosts.length) throw new Error('没有可用的 CF 前置域名');
	const uuid = String(运行配置.UUID || '').trim();
	if (!uuid) throw new Error('当前配置缺少 UUID');
	const basePath = String(运行配置.完整节点路径 || 运行配置.PATH || '/').trim() || '/';
	const path = 运行配置.随机路径 ? 随机路径(basePath) : basePath;
	const echEnabled = 运行配置.ECH === true;
	const echSNI = String(运行配置.ECHConfig?.SNI || '').trim();
	return uniqueHosts.map((首选主机, index) => ({
		name: `⚡ CF前置-${String(index + 1).padStart(2, '0')}`,
		host: 首选主机,
		uuid,
		path,
		echEnabled,
		echSNI,
		skipCertVerify: 运行配置.跳过证书验证 === true,
	}));
}

function 追加免费家宽证书(lines, field, value, anchors) {
	if (!value) return;
	const key = `${field}:${value}`;
	if (anchors.has(key)) {
		lines.push(`    ${field}: *${anchors.get(key)}`);
		return;
	}
	const anchor = `forkedg${field}${anchors.size + 1}`;
	anchors.set(key, anchor);
	lines.push(`    ${field}: &${anchor} |-`);
	for (const pemLine of value.split('\n')) lines.push(`      ${pemLine}`);
}

function 生成免费家宽前置YAML(lines, frontNode) {
	lines.push(
		`  - name: ${免费家宽YAML值(frontNode.name)}`,
		'    type: vless',
		`    server: ${免费家宽YAML值(frontNode.host)}`,
		'    port: 443',
		`    uuid: ${免费家宽YAML值(frontNode.uuid)}`,
		'    udp: false',
		'    tls: true',
		`    servername: ${免费家宽YAML值(frontNode.host)}`,
		'    client-fingerprint: chrome',
		'    network: ws',
		'    ws-opts:',
		`      path: ${免费家宽YAML值(frontNode.path)}`,
		'      headers:',
		`        Host: ${免费家宽YAML值(frontNode.host)}`,
		`    skip-cert-verify: ${frontNode.skipCertVerify ? 'true' : 'false'}`
	);
	if (frontNode.echEnabled) {
		lines.push('    ech-opts:', '      enable: true');
		if (frontNode.echSNI) lines.push(`      query-server-name: ${免费家宽YAML值(frontNode.echSNI)}`);
	}
}

async function 生成免费家宽订阅(运行配置, requestHost) {
	const frontNodes = 获取免费家宽前置主机(运行配置, requestHost);
	const nodes = await 获取免费家宽节点();
	const 前置组名 = '⚡ CF前置';
	const 家宽自动组名 = '🏠 家宽自动';
	const 家宽手选组名 = '🏠 家宽节点';
	const 主选组名 = '🚀 节点选择';
	const lines = [
		'# forkedg 免费家宽链式订阅',
		'# 落地节点来自 VPN Gate 志愿者共享 OpenVPN 清单，不保证稳定或住宅属性',
		'# 仅支持 mihomo / Clash Meta 1.19.25+，当前链路只承载 TCP',
		'mixed-port: 7890',
		'allow-lan: false',
		'mode: rule',
		'log-level: info',
		'ipv6: false',
		'unified-delay: true',
		'tcp-concurrent: true',
		'dns:',
		'  enable: true',
		'  ipv6: false',
		'  enhanced-mode: fake-ip',
		'  fake-ip-range: 198.18.0.1/16',
		'  nameserver:',
		'    - https://dns.alidns.com/dns-query',
		'    - https://1.1.1.1/dns-query',
		'',
		'proxies:'
	];
	frontNodes.forEach(frontNode => 生成免费家宽前置YAML(lines, frontNode));
	const anchors = new Map();
	const homeNodeNames = [];
	const nodesByCountry = [];
	for (const [index, node] of nodes.entries()) {
		const name = `🏠 ${node.country}-家宽-${String(index + 1).padStart(2, '0')}`;
		homeNodeNames.push(name);
		nodesByCountry.push({ ...node, name });
		lines.push(
			`  - name: ${免费家宽YAML值(name)}`,
			'    type: openvpn',
			`    server: ${免费家宽YAML值(node.server)}`,
			`    port: ${node.port}`,
			'    proto: tcp',
			'    username: "vpn"',
			'    password: "vpn"',
			`    cipher: ${node.cipher}`,
			`    auth: ${node.auth}`,
			'    udp: false',
			'    handshake-timeout: 30',
			`    dialer-proxy: ${免费家宽YAML值(前置组名)}`,
			'    remote-dns-resolve: true',
			'    dns: [ 8.8.8.8, 1.1.1.1 ]'
		);
		追加免费家宽证书(lines, 'ca', node.ca, anchors);
		追加免费家宽证书(lines, 'cert', node.cert, anchors);
		追加免费家宽证书(lines, 'key', node.key, anchors);
		追加免费家宽证书(lines, 'tls-auth', node.tlsAuth, anchors);
		if (node.keyDirection) lines.push(`    key-direction: ${免费家宽YAML值(node.keyDirection)}`);
	}

	const namesList = names => names.map(name => `      - ${免费家宽YAML值(name)}`);
	const countryNames = nodesByCountry.slice().sort((left, right) => left.country === right.country ? left.name.localeCompare(right.name) : left.country.localeCompare(right.country)).map(node => node.name);
	lines.push('', 'proxy-groups:');
	lines.push(`  - name: ${免费家宽YAML值(前置组名)}`, '    type: url-test', '    url: https://www.gstatic.com/generate_204', '    interval: 300', '    tolerance: 50', '    proxies:', ...namesList(frontNodes.map(node => node.name)));
	lines.push(`  - name: ${免费家宽YAML值(家宽自动组名)}`, '    type: fallback', '    url: https://www.gstatic.com/generate_204', '    interval: 1800', '    lazy: true', '    proxies:', ...namesList(homeNodeNames));
	lines.push(`  - name: ${免费家宽YAML值(家宽手选组名)}`, '    type: select', '    proxies:', ...namesList(countryNames));
	lines.push(`  - name: ${免费家宽YAML值(主选组名)}`, '    type: select', '    proxies:', ...namesList([家宽自动组名, 家宽手选组名, 前置组名, 'DIRECT']));
	lines.push('', 'rules:', '  - GEOIP,LAN,DIRECT,no-resolve', '  - GEOIP,CN,DIRECT,no-resolve', `  - MATCH,${主选组名}`);
	return lines.join('\n') + '\n';
}

function 修补策略客户端订阅(content, 请求地址对象, 运行配置) {
	const 每行内容 = content.includes('\r\n') ? content.split('\r\n') : content.split('\n');
	const 完整节点路径 = 运行配置.随机路径 ? 随机路径(运行配置.完整节点路径) : 运行配置.完整节点路径;
	let 输出内容 = "";
	for (let x of 每行内容) {
		if (x.includes('= tro' + 'jan,') && !x.includes('ws=true') && !x.includes('ws-path=')) {
			const 首选主机 = x.split("sni=")[1].split(",")[0];
			const 备改内容 = `sni=${首选主机}, skip-cert-verify=${运行配置.跳过证书验证}`;
			const 正确内容 = `sni=${首选主机}, skip-cert-verify=${运行配置.跳过证书验证}, ws=true, ws-path=${完整节点路径.replace(/,/g, '%2C')}, ws-headers=Host:"${首选主机}"`;
			输出内容 += x.replace(new RegExp(备改内容, 'g'), 正确内容).replace("[", "").replace("]", "") + '\n';
		} else {
			输出内容 += x + '\n';
		}
	}

	输出内容 = `#!MANAGED-CONFIG ${请求地址对象} interval=${运行配置.优选订阅生成.SUBUpdateTime * 60 * 60} strict=false` + 输出内容.substring(输出内容.indexOf('\n'));
	return 输出内容;
}

async function 请求日志记录(环境绑定, 传入请求, 访问IP, 请求类型 = "Get_SUB", 运行配置, 是否写入KV日志 = true) {
	try {
		const 当前时间 = new Date();
		const 日志内容 = { TYPE: 请求类型, IP: 访问IP, ASN: `AS${传入请求.cf.asn || '0'} ${传入请求.cf.asOrganization || 'Unknown'}`, CC: `${传入请求.cf.country || 'N/A'} ${传入请求.cf.city || 'N/A'}`, URL: 传入请求.url, UA: 传入请求.headers.get('User-Agent') || 'Unknown', TIME: 当前时间.getTime() };
		if (运行配置.TG.启用) {
			try {
				const TG_TXT = await 环境绑定.KV.get('tg.json');
				const TG_JSON = JSON.parse(TG_TXT);
				if (TG_JSON?.BotToken && TG_JSON?.ChatID) {
					const 请求时间 = new Date(日志内容.TIME).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
					const 请求URL = new URL(日志内容.URL);
					const cpu = 运行配置.CF.Usage?.cpu;
					const ms = (value) => Number.isFinite(value) ? `${(value / 1000).toFixed(2)} ms` : '暂无数据';
					const cpuText = cpu?.workers && cpu?.pages
						? `⏱ <b>近24小时 CPU 分位峰值（P50/P99）：</b>Workers ${ms(cpu.workers.p50PeakUs)}/${ms(cpu.workers.p99PeakUs)}；Pages ${ms(cpu.pages.p50PeakUs)}/${ms(cpu.pages.p99PeakUs)}\n` +
							`⚠️ <b>资源超限估算（含 CPU、启动等限制）：</b>Workers ${Number.isFinite(cpu.workers.exceededResources) ? cpu.workers.exceededResources : 0}，Pages ${Number.isFinite(cpu.pages.exceededResources) ? cpu.pages.exceededResources : 0}\n`
						: '';
					const msg = `<b>#${运行配置.优选订阅生成.SUBNAME} 日志通知</b>\n\n` +
						`📌 <b>类型：</b>#${日志内容.TYPE}\n` +
						`🌐 <b>IP：</b><code>${日志内容.IP}</code>\n` +
						`📍 <b>位置：</b>${日志内容.CC}\n` +
						`🏢 <b>ASN：</b>${日志内容.ASN}\n` +
						`🔗 <b>域名：</b><code>${请求URL.host}</code>\n` +
						`🔍 <b>路径：</b><code>${请求URL.pathname + 请求URL.search}</code>\n` +
						`🤖 <b>UA：</b><code>${日志内容.UA}</code>\n` +
						`📅 <b>时间：</b>${请求时间}\n` + cpuText;
					await fetch(`https://api.telegram.org/bot${TG_JSON.BotToken}/sendMessage?chat_id=${TG_JSON.ChatID}&parse_mode=HTML&text=${encodeURIComponent(msg)}`, {
						method: 'GET',
						headers: {
							'Accept': 'text/html,application/xhtml+xml,application/xml;',
							'Accept-Encoding': 'gzip, deflate, br',
							'User-Agent': 日志内容.UA || 'Unknown',
						}
					});
				}
			} catch (异常对象) { console.error(`读取tg.json出错: ${异常对象.message}`) }
		}
		是否写入KV日志 = ['1', 'true'].includes(环境绑定.OFF_LOG) ? false : 是否写入KV日志;
		if (!是否写入KV日志) return;
		let 日志数组 = [];
		const 现有日志 = await 环境绑定.KV.get('log.json'), KV容量限制 = 4;//MB
		if (现有日志) {
			try {
				日志数组 = JSON.parse(现有日志);
				if (!Array.isArray(日志数组)) { 日志数组 = [日志内容] }
				else if (请求类型 !== "Get_SUB") {
					const 三十分钟前时间戳 = 当前时间.getTime() - 30 * 60 * 1000;
					if (日志数组.some(输出调试信息 => 输出调试信息.TYPE !== "Get_SUB" && 输出调试信息.IP === 访问IP && 输出调试信息.URL === 传入请求.url && 输出调试信息.UA === (传入请求.headers.get('User-Agent') || 'Unknown') && 输出调试信息.TIME >= 三十分钟前时间戳)) return;
					日志数组.push(日志内容);
					while (JSON.stringify(日志数组, null, 2).length > KV容量限制 * 1024 * 1024 && 日志数组.length > 0) 日志数组.shift();
				} else {
					日志数组.push(日志内容);
					while (JSON.stringify(日志数组, null, 2).length > KV容量限制 * 1024 * 1024 && 日志数组.length > 0) 日志数组.shift();
				}
			} catch (e) { 日志数组 = [日志内容] }
		} else { 日志数组 = [日志内容] }
		await 环境绑定.KV.put('log.json', JSON.stringify(日志数组, null, 2));
	} catch (异常对象) { console.error(`日志记录失败: ${异常对象.message}`) }
}

function 掩码敏感信息(文本, 前缀长度 = 3, 后缀长度 = 2) {
	if (!文本 || typeof 文本 !== 'string') return 文本;
	if (文本.length <= 前缀长度 + 后缀长度) return 文本; // 如果长度太短，直接返回

	const 前缀 = 文本.slice(0, 前缀长度);
	const 后缀 = 文本.slice(-后缀长度);
	const 星号数量 = 文本.length - 前缀长度 - 后缀长度;

	return `${前缀}${'*'.repeat(星号数量)}${后缀}`;
}

async function 计算双重摘要(文本) {
	const 编码器 = new TextEncoder();

	const 第一次哈希 = await crypto.subtle.digest('MD5', 编码器.encode(文本));
	const 第一次哈希数组 = Array.from(new Uint8Array(第一次哈希));
	const 第一次十六进制 = 第一次哈希数组.map(字节 => 字节.toString(16).padStart(2, '0')).join('');

	const 第二次哈希 = await crypto.subtle.digest('MD5', 编码器.encode(第一次十六进制.slice(7, 27)));
	const 第二次哈希数组 = Array.from(new Uint8Array(第二次哈希));
	const 第二次十六进制 = 第二次哈希数组.map(字节 => 字节.toString(16).padStart(2, '0')).join('');

	return 第二次十六进制.toLowerCase();
}

function 随机路径(完整节点路径 = "/") {
	const 常用路径目录 = ["about", "account", "acg", "act", "activity", "ad", "ads", "ajax", "album", "albums", "anime", "api", "app", "apps", "archive", "archives", "article", "articles", "ask", "auth", "avatar", "bbs", "bd", "blog", "blogs", "book", "books", "bt", "buy", "cart", "category", "categories", "cb", "channel", "channels", "chat", "china", "city", "class", "classify", "clip", "clips", "club", "cn", "code", "collect", "collection", "comic", "comics", "community", "company", "config", "contact", "content", "course", "courses", "cp", "data", "detail", "details", "dh", "directory", "discount", "discuss", "dl", "dload", "doc", "docs", "document", "documents", "doujin", "download", "downloads", "drama", "edu", "en", "ep", "episode", "episodes", "event", "events", "f", "faq", "favorite", "favourites", "favs", "feedback", "file", "files", "film", "films", "forum", "forums", "friend", "friends", "game", "games", "gif", "go", "go.html", "go.php", "group", "groups", "help", "home", "hot", "htm", "html", "image", "images", "img", "index", "info", "intro", "item", "items", "ja", "jp", "jump", "jump.html", "jump.php", "jumping", "knowledge", "lang", "lesson", "lessons", "lib", "library", "link", "links", "list", "live", "lives", "m", "mag", "magnet", "mall", "manhua", "map", "member", "members", "message", "messages", "mobile", "movie", "movies", "music", "my", "new", "news", "note", "novel", "novels", "online", "order", "out", "out.html", "out.php", "outbound", "p", "page", "pages", "pay", "payment", "pdf", "photo", "photos", "pic", "pics", "picture", "pictures", "play", "player", "playlist", "post", "posts", "product", "products", "program", "programs", "project", "qa", "question", "rank", "ranking", "read", "readme", "redirect", "redirect.html", "redirect.php", "reg", "register", "res", "resource", "retrieve", "sale", "search", "season", "seasons", "section", "seller", "series", "service", "services", "setting", "settings", "share", "shop", "show", "shows", "site", "soft", "sort", "source", "special", "star", "stars", "static", "stock", "store", "stream", "streaming", "streams", "student", "study", "tag", "tags", "task", "teacher", "team", "tech", "temp", "test", "thread", "tool", "tools", "topic", "topics", "torrent", "trade", "travel", "tv", "txt", "type", "u", "upload", "uploads", "url", "urls", "user", "users", "v", "version", "videos", "view", "vip", "vod", "watch", "web", "wenku", "wiki", "work", "www", "zh", "zh-cn", "zh-tw", "zip"];
	const 随机数 = Math.floor(Math.random() * 3 + 1);
	const 随机路径 = 常用路径目录.sort(() => 0.5 - Math.random()).slice(0, 随机数).join('/');
	if (完整节点路径 === "/") return `/${随机路径}`;
	else return `/${随机路径 + 完整节点路径.replace('/?', '?')}`;
}

function 替换星号为随机字符(内容) {
	if (typeof 内容 !== 'string' || !内容.includes('*')) return 内容;
	const 字符集 = 'abcdefghijklmnopqrstuvwxyz0123456789';
	return 内容.replace(/\*/g, () => {
		let s = '';
		for (let i = 0; i < Math.floor(Math.random() * 14) + 3; i++) s += 字符集[Math.floor(Math.random() * 字符集.length)];
		return s;
	});
}

const DoH缓存 = {};
const DoH缓存最大条目 = 256;
const DoH记录类型映射 = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28, SRV: 33, HTTPS: 65 };
async function DoH查询(域名, 记录类型, DoH解析服务 = "https://cloudflare-dns.com/dns-query") {
	const 规范化域名 = String(域名 || '').trim().toLowerCase().replace(/\.$/, '');
	const 规范化记录类型 = String(记录类型 || '').trim().toUpperCase();
	const 缓存键 = `${规范化域名}:${规范化记录类型}`;
	const qtype = DoH记录类型映射[规范化记录类型] || 1;
	const 当前时间戳 = Date.now();
	const 现缓存项 = DoH缓存[缓存键];
	if (现缓存项 && 当前时间戳 < 现缓存项.过期时间) {
		输出调试信息(`[DoH查询] 命中缓存 ${域名} ${记录类型} via ${DoH解析服务}`);
		return 现缓存项.data.map(data => ({ type: qtype, data }));
	}
	const 开始时间 = performance.now();
	输出调试信息(`[DoH查询] 开始查询 ${域名} ${记录类型} via ${DoH解析服务}`);
	try {
		// 记录类型字符串转数值
		// 编码域名为 DNS wire format labels
		const 编码域名 = (name) => {
			const parts = name.endsWith('.') ? name.slice(0, -1).split('.') : name.split('.');
			const bufs = [];
			for (const label of parts) {
				const enc = new TextEncoder().encode(label);
				bufs.push(new Uint8Array([enc.length]), enc);
			}
			bufs.push(new Uint8Array([0]));
			const total = bufs.reduce((s, b) => s + b.length, 0);
			const result = new Uint8Array(total);
			let off = 0;
			for (const b of bufs) { result.set(b, off); off += b.length }
			return result;
		};

		// 构建 DNS 查询报文
		const qname = 编码域名(规范化域名);
		const query = new Uint8Array(12 + qname.length + 4);
		const qview = new DataView(query.buffer);
		qview.setUint16(0, crypto.getRandomValues(new Uint16Array(1))[0]); // ID (random per RFC 1035)
		qview.setUint16(2, 0x0100);  // Flags: RD=1 (递归查询)
		qview.setUint16(4, 1);       // QDCOUNT
		query.set(qname, 12);
		qview.setUint16(12 + qname.length, qtype);
		qview.setUint16(12 + qname.length + 2, 1); // QCLASS = IN

		// 通过 POST 发送 dns-message 请求
		输出调试信息(`[DoH查询] 发送查询报文 ${域名} via ${DoH解析服务} (type=${qtype}, ${query.length}字节)`);
		const 接收响应 = await fetch(DoH解析服务, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/dns-message',
				'Accept': 'application/dns-message',
			},
			body: query,
		});
		if (!接收响应.ok) {
			console.warn(`[DoH查询] 请求失败 ${域名} ${记录类型} via ${DoH解析服务} 响应代码:${接收响应.status}`);
			return [];
		}

		// 解析 DNS 响应报文
		const buf = new Uint8Array(await 接收响应.arrayBuffer());
		const dv = new DataView(buf.buffer);
		const qdcount = dv.getUint16(4);
		const ancount = dv.getUint16(6);
		输出调试信息(`[DoH查询] 收到响应 ${域名} ${记录类型} via ${DoH解析服务} (${buf.length}字节, ${ancount}条应答)`);

		// 解析域名（处理指针压缩）
		const 解析域名 = (pos) => {
			const labels = [];
			let p = pos, jumped = false, endPos = -1, safe = 128;
			while (p < buf.length && safe-- > 0) {
				const len = buf[p];
				if (len === 0) { if (!jumped) endPos = p + 1; break }
				if ((len & 0xC0) === 0xC0) {
					if (!jumped) endPos = p + 2;
					p = ((len & 0x3F) << 8) | buf[p + 1];
					jumped = true;
					continue;
				}
				labels.push(new TextDecoder().decode(buf.slice(p + 1, p + 1 + len)));
				p += len + 1;
			}
			if (endPos === -1) endPos = p + 1;
			return [labels.join('.'), endPos];
		};

		// 跳过 Question Section
		let offset = 12;
		for (let i = 0; i < qdcount; i++) {
			const [, end] = 解析域名(offset);
			offset = /** @type {number} */ (end) + 4; // +4 跳过 QTYPE + QCLASS
		}

		// 解析 Answer Section
		const answers = [];
		for (let i = 0; i < ancount && offset < buf.length; i++) {
			const [name, nameEnd] = 解析域名(offset);
			offset = /** @type {number} */ (nameEnd);
			const type = dv.getUint16(offset); offset += 2;
			offset += 2; // CLASS
			const ttl = dv.getUint32(offset); offset += 4;
			const rdlen = dv.getUint16(offset); offset += 2;
			const rdata = buf.slice(offset, offset + rdlen);
			offset += rdlen;

			let data;
			if (type === 1 && rdlen === 4) {
				// A 记录
				data = `${rdata[0]}.${rdata[1]}.${rdata[2]}.${rdata[3]}`;
			} else if (type === 28 && rdlen === 16) {
				// AAAA 记录
				const segs = [];
				for (let j = 0; j < 16; j += 2) segs.push(((rdata[j] << 8) | rdata[j + 1]).toString(16));
				data = segs.join(':');
			} else if (type === 16) {
				// TXT 记录 (长度前缀字符串)
				let tOff = 0;
				const parts = [];
				while (tOff < rdlen) {
					const tLen = rdata[tOff++];
					parts.push(new TextDecoder().decode(rdata.slice(tOff, tOff + tLen)));
					tOff += tLen;
				}
				data = parts.join('');
			} else if (type === 5) {
				// CNAME 记录
				const [cname] = 解析域名(offset - rdlen);
				data = cname;
			} else {
				data = Array.from(rdata).map(b => b.toString(16).padStart(2, '0')).join('');
			}
			answers.push({ name, type, TTL: ttl, data, rdata });
		}
		const 耗时 = (performance.now() - 开始时间).toFixed(2);
		输出调试信息(`[DoH查询] 查询完成 ${域名} ${记录类型} via ${DoH解析服务} ${耗时}ms 共${answers.length}条结果${answers.length > 0 ? '\n' + answers.map((a, i) => `  ${i + 1}. ${a.name} type=${a.type} TTL=${a.TTL} data=${a.data}`).join('\n') : ''}`);
		// DoH 缓存至少保留 5 分钟，响应 TTL 更长时尊重响应 TTL；空响应使用 5 分钟负缓存
		const 相关记录 = answers.filter(answer => answer.type === qtype);
		const 最小TTL = 相关记录.length > 0 ? Math.min(...相关记录.map(a => a.TTL)) : 0;
		const 缓存TTL = Math.max(最小TTL, 5 * 60);
		const 缓存过期时间 = Date.now() + 缓存TTL * 1000;
		const 缓存数据 = 相关记录.map(answer => answer.data);
		if (缓存数据.length > 0 || answers.length === 0) {
			if (Object.keys(DoH缓存).length >= DoH缓存最大条目) {
				const 清理时间戳 = Date.now();
				for (const [缓存条目键, 缓存条目] of Object.entries(DoH缓存)) {
					if (清理时间戳 >= 缓存条目.过期时间) delete DoH缓存[缓存条目键];
				}
				if (Object.keys(DoH缓存).length >= DoH缓存最大条目) {
					delete DoH缓存[Object.keys(DoH缓存)[0]];
				}
			}
			DoH缓存[缓存键] = { data: 缓存数据, 过期时间: 缓存过期时间 };
			输出调试信息(`[DoH查询] 写入缓存 ${域名} ${记录类型} TTL=${缓存TTL}s${缓存数据.length === 0 ? '（空结果）' : ''}`);
		}
		return answers;
	} catch (异常对象) {
		const 耗时 = (performance.now() - 开始时间).toFixed(2);
		console.error(`[DoH查询] 查询失败 ${域名} ${记录类型} via ${DoH解析服务} ${耗时}ms:`, 异常对象);
		return [];
	}
}

async function 读取config_JSON(环境绑定, hostname, 用户凭据标识, 请求客户端标识 = "Mozilla/5.0", 重置配置 = false) {
	const _p = 特征码字典[0];
	const 首选主机 = hostname, Ali_DoH = "https://dns.alidns.com/dns-query", ECH_SNI = "cloudflare-ech.com", 占位符 = '{{IP:PORT}}', 初始化开始时间 = performance.now(), 默认配置JSON = {
		TIME: new Date().toISOString(),
		HOST: 首选主机,
		HOSTS: [hostname],
		UUID: 用户凭据标识,
		_forkedgetunnelDefaultsVersion: 2,
		PATH: "/",
		ALPN: "",
		协议类型: "v" + "le" + "ss",
		传输协议: "ws",
		gRPC模式: "gun",
		gRPCUserAgent: 请求客户端标识,
		跳过证书验证: false,
		启用0RTT: false,
		TLS分片: null,
		随机路径: false,
		ECH: true,
		ECHConfig: {
			DNS: Ali_DoH,
			SNI: ECH_SNI,
		},
		SS: {
			加密方式: "aes-128-gcm",
			TLS: true,
		},
		Fingerprint: "chrome",
		优选订阅生成: {
			local: true, // true: 基于本地的优选地址  false: 优选订阅生成器
			本地IP库: {
				随机IP: true, // 当 随机IP 为true时生效，启用随机IP的数量，否则使用KV内的ADD.txt
				随机数量: 16,
				指定端口: -1,
			},
			SUB: null,
			SUBNAME: "forkedg",
			SUBUpdateTime: 3, // 订阅更新时间（小时）
			TOKEN: await 计算双重摘要(hostname + 用户凭据标识),
		},
		订阅转换配置: {
			SUBAPI: `https://SUBAPI.${特征码字典[1]}ssss.net`,
			SUBCONFIG: `https://raw.githubusercontent.com/${特征码字典[1]}/ACL4SSR/refs/heads/main/Clash/config/ACL4SSR_Online_Mini_MultiMode_CF.ini`,
			SUBEMOJI: false,
			免费家宽: false, // 仅生成 Clash/Mihomo 家宽链式订阅
			SUBLIST: false, //仅输出节点信息
			UDP: false, // 启用 UDP
			XUDP: false, // 启用 XUDP
			TLS13: false, // 启用 TLS 1.3
			APPEND_TYPE: false, // 插入节点类型
			SORT: false, // 基础节点排序
			EXPAND: true, // 展开规则全文
		},
		反代: {
			[_p]: "proxyip.cmliussss.net",
			SOCKS5: {
				启用: null,
				全局: false,
				账号: '',
				白名单: 中转域名白名单,
			},
			路径模板: {
				[_p]: "proxyip=" + 占位符,
				SOCKS5: {
					全局: "socks5://" + 占位符,
					标准: "socks5=" + 占位符
				},
				HTTP: {
					全局: "http://" + 占位符,
					标准: "http=" + 占位符
				},
				HTTPS: {
					全局: "https://" + 占位符,
					标准: "https=" + 占位符
				},
				TURN: {
					全局: "turn://" + 占位符,
					标准: "turn=" + 占位符
				},
				SSTP: {
					全局: "sstp://" + 占位符,
					标准: "sstp=" + 占位符
				},
			},
		},
		TG: {
			启用: false,
			BotToken: null,
			ChatID: null,
		},
		CF: {
			Email: null,
			GlobalAPIKey: null,
			AccountID: null,
			APIToken: null,
			UsageAPI: null,
			Usage: {
				success: false,
				pages: 0,
				workers: 0,
				total: 0,
				max: 100000,
				cpu: null,
			},
		}
	};

	try {
		let configJSON = await 环境绑定.KV.get('config.json');
		if (!configJSON || 重置配置 == true) {
			await 环境绑定.KV.put('config.json', JSON.stringify(默认配置JSON, null, 2));
			运行配置 = 默认配置JSON;
		} else {
			运行配置 = JSON.parse(configJSON);
		}
	} catch (异常对象) {
		if (异常对象?.存储接口错误) throw 异常对象;
		console.error(`读取config_JSON出错: ${异常对象.message}`);
		运行配置 = 默认配置JSON;
	}

	// 仅迁移仍保留原项目三项默认值的旧配置，避免覆盖已经自定义过的配置。
	// 迁移完成后用版本标记保留用户后续手动关闭 ECH 或修改 PROXYIP 的选择。
	const 订阅生成配置 = 运行配置.优选订阅生成 || (运行配置.优选订阅生成 = {});
	const 反代配置 = 运行配置.反代 || (运行配置.反代 = {});
	const 仍为原始默认配置 = !运行配置._forkedgetunnelDefaultsVersion &&
		(!订阅生成配置.SUBNAME || 订阅生成配置.SUBNAME === 'edgetunnel') &&
		(运行配置.ECH === undefined || 运行配置.ECH === false) &&
		(!反代配置[_p] || 反代配置[_p] === 'auto');
	if (仍为原始默认配置) {
		订阅生成配置.SUBNAME = 'forkedg';
		运行配置.ECH = true;
		反代配置[_p] = 'proxyip.cmliussss.net';
		运行配置._forkedgetunnelDefaultsVersion = 2;
		try {
			await 环境绑定.KV.put('config.json', JSON.stringify(运行配置, null, 2));
		} catch (异常对象) {
			if (异常对象?.存储接口错误) throw 异常对象;
			console.warn('写入 forkedg 默认配置迁移失败:', 异常对象?.message || 异常对象);
		}
	}
	if (运行配置._forkedgetunnelDefaultsVersion === 1 && 订阅生成配置.SUBNAME === 'forkedgetunnel') {
		订阅生成配置.SUBNAME = 'forkedg';
		运行配置._forkedgetunnelDefaultsVersion = 2;
		try {
			await 环境绑定.KV.put('config.json', JSON.stringify(运行配置, null, 2));
		} catch (异常对象) {
			if (异常对象?.存储接口错误) throw 异常对象;
			console.warn('写入 forkedg 订阅名称迁移失败:', 异常对象?.message || 异常对象);
		}
	}
	if (!订阅生成配置.SUBNAME) 订阅生成配置.SUBNAME = 'forkedg';
	if (!反代配置[_p]) 反代配置[_p] = 'proxyip.cmliussss.net';

	if (!运行配置.订阅转换配置.SUBLIST) 运行配置.订阅转换配置.SUBLIST = false;
	if (!运行配置.订阅转换配置.UDP) 运行配置.订阅转换配置.UDP = false;
	if (!运行配置.订阅转换配置.XUDP) 运行配置.订阅转换配置.XUDP = false;
	if (!运行配置.订阅转换配置.TLS13) 运行配置.订阅转换配置.TLS13 = false;
	if (!运行配置.订阅转换配置.APPEND_TYPE) 运行配置.订阅转换配置.APPEND_TYPE = false;
	if (!运行配置.订阅转换配置.SORT) 运行配置.订阅转换配置.SORT = false;
	if (typeof 运行配置.订阅转换配置.EXPAND !== 'boolean') 运行配置.订阅转换配置.EXPAND = true;
	if (typeof 运行配置.订阅转换配置.免费家宽 !== 'boolean') 运行配置.订阅转换配置.免费家宽 = false;
	if (!运行配置.gRPCUserAgent) 运行配置.gRPCUserAgent = 请求客户端标识;
	运行配置.HOST = 首选主机;
	if (!运行配置.HOSTS) 运行配置.HOSTS = [hostname];
	if (环境绑定.HOST) 运行配置.HOSTS = (await 整理成数组(环境绑定.HOST)).map(h => h.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0]);
	运行配置.UUID = 用户凭据标识;
	if (!运行配置.随机路径) 运行配置.随机路径 = false;
	if (!运行配置.启用0RTT) 运行配置.启用0RTT = false;

	if (环境绑定.PATH) 运行配置.PATH = 环境绑定.PATH.startsWith('/') ? 环境绑定.PATH : '/' + 环境绑定.PATH;
	else if (!运行配置.PATH) 运行配置.PATH = '/';
	if (!运行配置.ALPN) 运行配置.ALPN = "";

	if (!运行配置.gRPC模式) 运行配置.gRPC模式 = 'gun';
	if (!运行配置.SS) 运行配置.SS = { 加密方式: "aes-128-gcm", TLS: false };

	if (!运行配置.反代.路径模板?.[_p]) {
		运行配置.反代.路径模板 = {
			[_p]: "proxyip=" + 占位符,
			SOCKS5: {
				全局: "socks5://" + 占位符,
				标准: "socks5=" + 占位符
			},
			HTTP: {
				全局: "http://" + 占位符,
				标准: "http=" + 占位符
			},
			HTTPS: {
				全局: "https://" + 占位符,
				标准: "https=" + 占位符
			},
			TURN: {
				全局: "turn://" + 占位符,
				标准: "turn=" + 占位符
			},
			SSTP: {
				全局: "sstp://" + 占位符,
				标准: "sstp=" + 占位符
			},
		};
	}
	if (!运行配置.反代.路径模板.HTTPS) 运行配置.反代.路径模板.HTTPS = { 全局: "https://" + 占位符, 标准: "https=" + 占位符 };
	if (!运行配置.反代.路径模板.TURN) 运行配置.反代.路径模板.TURN = { 全局: "turn://" + 占位符, 标准: "turn=" + 占位符 };
	if (!运行配置.反代.路径模板.SSTP) 运行配置.反代.路径模板.SSTP = { 全局: "sstp://" + 占位符, 标准: "sstp=" + 占位符 };

	const 代理配置 = 运行配置.反代.路径模板[运行配置.反代.SOCKS5.启用?.toUpperCase()];

	let 路径反代参数 = '';
	if (代理配置 && 运行配置.反代.SOCKS5.账号) 路径反代参数 = (运行配置.反代.SOCKS5.全局 ? 代理配置.全局 : 代理配置.标准).replace(占位符, 运行配置.反代.SOCKS5.账号);
	else if (运行配置.反代[_p] !== 'auto') 路径反代参数 = 运行配置.反代.路径模板[_p].replace(占位符, 运行配置.反代[_p]);

	let 反代查询参数 = '';
	if (路径反代参数.includes('?')) {
		const [反代路径部分, 反代查询部分] = 路径反代参数.split('?');
		路径反代参数 = 反代路径部分;
		反代查询参数 = 反代查询部分;
	}

	运行配置.PATH = 运行配置.PATH.replace(路径反代参数, '').replace('//', '/');
	const normalizedPath = 运行配置.PATH === '/' ? '' : 运行配置.PATH.replace(/\/+(?=\?|$)/, '').replace(/\/+$/, '');
	const [路径部分, ...查询数组] = normalizedPath.split('?');
	const 查询部分 = 查询数组.length ? '?' + 查询数组.join('?') : '';
	const 最终查询部分 = 反代查询参数 ? (查询部分 ? 查询部分 + '&' + 反代查询参数 : '?' + 反代查询参数) : 查询部分;
	运行配置.完整节点路径 = (路径部分 || '/') + (路径部分 && 路径反代参数 ? '/' : '') + 路径反代参数 + 最终查询部分 + (运行配置.启用0RTT ? (最终查询部分 ? '&' : '?') + 'ed=2560' : '');

	if (!运行配置.TLS分片 && 运行配置.TLS分片 !== null) 运行配置.TLS分片 = null;
	const TLS分片参数 = 运行配置.TLS分片 == 'Shadowrocket' ? `&fragment=${encodeURIComponent('1,40-60,30-50,tlshello')}` : 运行配置.TLS分片 == 'Happ' ? `&fragment=${encodeURIComponent('3,1,tlshello')}` : '';
	if (!运行配置.Fingerprint) 运行配置.Fingerprint = "chrome";
	if (typeof 运行配置.ECH !== 'boolean') 运行配置.ECH = true;
	if (!运行配置.ECHConfig) 运行配置.ECHConfig = { DNS: Ali_DoH, SNI: ECH_SNI };
	const ECHLINK参数 = 运行配置.ECH ? `&ech=${encodeURIComponent((运行配置.ECHConfig.SNI ? 运行配置.ECHConfig.SNI + '+' : '') + 运行配置.ECHConfig.DNS)}` : '';
	const { type: 传输协议, 路径字段名, 域名字段名 } = 获取传输协议配置(运行配置);
	const 传输路径参数值 = 获取传输路径参数值(运行配置, 运行配置.完整节点路径);
	运行配置.LINK = 运行配置.协议类型 === 'ss'
		? `${运行配置.协议类型}://${btoa(运行配置.SS.加密方式 + ':' + 用户凭据标识)}@${首选主机}:${运行配置.SS.TLS ? '443' : '80'}?plugin=v2${encodeURIComponent(`ray-plugin;mode=websocket;host=${首选主机};path=${((运行配置.完整节点路径.includes('?') ? 运行配置.完整节点路径.replace('?', '?enc=' + 运行配置.SS.加密方式 + '&') : (运行配置.完整节点路径 + '?enc=' + 运行配置.SS.加密方式)) + (运行配置.SS.TLS ? ';tls' : ''))};mux=0`) + ECHLINK参数}#${encodeURIComponent(运行配置.优选订阅生成.SUBNAME)}`
		: `${运行配置.协议类型}://${用户凭据标识}@${首选主机}:443?security=tls&type=${传输协议 + ECHLINK参数}&${域名字段名}=${首选主机}&fp=${运行配置.Fingerprint}&sni=${首选主机}&${路径字段名}=${encodeURIComponent(传输路径参数值) + TLS分片参数}&encryption=none#${encodeURIComponent(运行配置.优选订阅生成.SUBNAME)}`;
	运行配置.优选订阅生成.TOKEN = await 计算双重摘要(hostname + 用户凭据标识);

	const 初始化TG_JSON = { BotToken: null, ChatID: null };
	运行配置.TG = { 启用: 运行配置.TG.启用 ? 运行配置.TG.启用 : false, ...初始化TG_JSON };
	try {
		const TG_TXT = await 环境绑定.KV.get('tg.json');
		if (!TG_TXT) {
			await 环境绑定.KV.put('tg.json', JSON.stringify(初始化TG_JSON, null, 2));
		} else {
			const TG_JSON = JSON.parse(TG_TXT);
			运行配置.TG.ChatID = TG_JSON.ChatID ? TG_JSON.ChatID : null;
			运行配置.TG.BotToken = TG_JSON.BotToken ? 掩码敏感信息(TG_JSON.BotToken) : null;
		}
	} catch (异常对象) {
		if (异常对象?.存储接口错误) throw 异常对象;
		console.error(`读取tg.json出错: ${异常对象.message}`);
	}

	const 初始化CF_JSON = { Email: null, GlobalAPIKey: null, AccountID: null, APIToken: null, UsageAPI: null };
	运行配置.CF = { ...初始化CF_JSON, Usage: { success: false, pages: 0, workers: 0, total: 0, max: 100000, cpu: null } };
	try {
		const CF_TXT = await 环境绑定.KV.get('cf.json');
		if (!CF_TXT) {
			await 环境绑定.KV.put('cf.json', JSON.stringify(初始化CF_JSON, null, 2));
		} else {
			const CF_JSON = JSON.parse(CF_TXT);
			if (CF_JSON.UsageAPI) {
				try {
					const 接收响应 = await fetch(CF_JSON.UsageAPI);
					const Usage = await 接收响应.json();
					运行配置.CF.Usage = Usage;
				} catch (失败原因) {
					console.error(`请求 CF_JSON.UsageAPI 失败: ${失败原因.message}`);
				}
			} else {
				运行配置.CF.Email = CF_JSON.Email ? CF_JSON.Email : null;
				运行配置.CF.GlobalAPIKey = CF_JSON.GlobalAPIKey ? 掩码敏感信息(CF_JSON.GlobalAPIKey) : null;
				运行配置.CF.AccountID = CF_JSON.AccountID ? 掩码敏感信息(CF_JSON.AccountID) : null;
				运行配置.CF.APIToken = CF_JSON.APIToken ? 掩码敏感信息(CF_JSON.APIToken) : null;
				运行配置.CF.UsageAPI = null;
				const Usage = await 查询平台使用量(CF_JSON.Email, CF_JSON.GlobalAPIKey, CF_JSON.AccountID, CF_JSON.APIToken);
				运行配置.CF.Usage = Usage;
			}
		}
	} catch (异常对象) {
		if (异常对象?.存储接口错误) throw 异常对象;
		console.error(`读取cf.json出错: ${异常对象.message}`);
	}

	运行配置.加载时间 = (performance.now() - 初始化开始时间).toFixed(2) + 'ms';
	return 运行配置;
}

function 识别运营商(传入请求) {
	const cf = 传入请求?.cf;
	const ASN运营商映射 = {
		'4134': 'ct',
		'4809': 'ct',
		'4811': 'ct',
		'4812': 'ct',
		'4815': 'ct',
		'4837': 'cu',
		'4814': 'cu',
		'9929': 'cu',
		'17623': 'cu',
		'17816': 'cu',
		'9808': 'cmcc',
		'24400': 'cmcc',
		'56040': 'cmcc',
		'56041': 'cmcc',
		'56044': 'cmcc',
	};
	const 运营商关键词映射 = [
		{ code: 'ct', pattern: /chinanet|chinatelecom|china telecom|cn2|shtel/ },
		{ code: 'cmcc', pattern: /cmi|cmnet|chinamobile|china mobile|cmcc|mobile communications/ },
		{ code: 'cu', pattern: /china169|china unicom|chinaunicom|cucc|cncgroup|cuii|netcom/ },
	];
	if (String(cf?.country || '').toLowerCase() !== 'cn') return 'cf';
	const 组织名称 = String(cf?.asOrganization || '').toLowerCase();
	const 命中运营商 = 运营商关键词映射.find(({ pattern }) => pattern.test(组织名称))?.code;
	return 命中运营商 || ASN运营商映射[String(cf?.asn || '')] || 'cf';
}

async function 生成随机IP(传入请求, count = 16, 指定端口 = -1) {
	const 请求地址对象 = new URL(传入请求.url);
	const 查询参数运营商 = String(请求地址对象.searchParams.get('cnIspCode') || '').toLowerCase();
	const 运营商文件标识 = ['ct', 'cu', 'cmcc', 'cf'].includes(查询参数运营商) ? 查询参数运营商 : 识别运营商(传入请求);
	const 运营商名称映射 = {
		cmcc: 'CF移动优选',
		cu: 'CF联通优选',
		ct: 'CF电信优选',
		cf: 'CF官方优选',
	};
	const cidr_url = 运营商文件标识 === 'cf' ? `https://raw.githubusercontent.com/${特征码字典[1]}/${特征码字典[1]}/main/CF-CIDR.txt` : `https://raw.githubusercontent.com/${特征码字典[1]}/${特征码字典[1]}/main/CF-CIDR/${运营商文件标识}.txt`;
	const cfname = 运营商名称映射[运营商文件标识] || 'CF官方优选';
	const cfport = [443, 2053, 2083, 2087, 2096, 8443];
	let cidrList = [];
	try { const res = await fetch(cidr_url); cidrList = res.ok ? await 整理成数组(await res.text()) : ['104.16.0.0/13'] } catch { cidrList = ['104.16.0.0/13'] }

	const 从网段生成随机地址 = (cidr) => {
		const [baseIP, prefixLength] = cidr.split('/'), prefix = parseInt(prefixLength), hostBits = 32 - prefix;
		const ipInt = baseIP.split('.').reduce((a, p, i) => a | (parseInt(p) << (24 - i * 8)), 0);
		const randomOffset = Math.floor(Math.random() * Math.pow(2, hostBits));
		const mask = (0xFFFFFFFF << hostBits) >>> 0, randomIP = (((ipInt & mask) >>> 0) + randomOffset) >>> 0;
		return [(randomIP >>> 24) & 0xFF, (randomIP >>> 16) & 0xFF, (randomIP >>> 8) & 0xFF, randomIP & 0xFF].join('.');
	};
	const randomIPs = Array.from({ length: count }, (_, index) => {
		const ip = 从网段生成随机地址(cidrList[Math.floor(Math.random() * cidrList.length)]);
		const 目标端口 = 指定端口 === -1
			? cfport[Math.floor(Math.random() * cfport.length)]
			: 指定端口;
		return `${ip}:${目标端口}#${cfname}${index + 1}`;
	});
	return [randomIPs, randomIPs.join('\n')];
}

async function 整理成数组(内容) {
	var 替换后的内容 = 内容.replace(/[	"'\r\n]+/g, ',').replace(/,+/g, ',');
	if (替换后的内容.charAt(0) == ',') 替换后的内容 = 替换后的内容.slice(1);
	if (替换后的内容.charAt(替换后的内容.length - 1) == ',') 替换后的内容 = 替换后的内容.slice(0, 替换后的内容.length - 1);
	const 地址数组 = 替换后的内容.split(',');
	return 地址数组;
}

async function 获取优选订阅生成器数据(优选订阅生成器HOST, uid = "000000") {
	let 优选IP = [], 其他节点LINK = '', 格式化HOST = 优选订阅生成器HOST.replace(/^sub:\/\//i, 'https://').split('#')[0].split('?')[0];
	if (!/^https?:\/\//i.test(格式化HOST)) 格式化HOST = `https://${格式化HOST}`;

	try {
		const 请求地址对象 = new URL(格式化HOST);
		格式化HOST = 请求地址对象.origin;
	} catch (异常对象) {
		优选IP.push(`127.0.0.1:1234#${优选订阅生成器HOST}优选订阅生成器格式化异常:${异常对象.message}`);
		return [优选IP, 其他节点LINK];
	}

	const 优选订阅生成器URL = `${格式化HOST}/sub?host=example.com&uuid=00000000-0000-4000-8000-000000000000`;

	try {
		const 接收响应 = await fetch(优选订阅生成器URL, {
			headers: { 'User-Agent': 汇聚请求标识 + ' Uid/0x' + uid + ' Version/' + 数字版本号 }
		});

		if (!接收响应.ok) {
			优选IP.push(`127.0.0.1:1234#${优选订阅生成器HOST}优选订阅生成器异常:${接收响应.statusText}`);
			return [优选IP, 其他节点LINK];
		}

		const 优选订阅生成器返回订阅内容 = atob(await 接收响应.text());
		const 订阅行列表 = 优选订阅生成器返回订阅内容.includes('\r\n')
			? 优选订阅生成器返回订阅内容.split('\r\n')
			: 优选订阅生成器返回订阅内容.split('\n');

		for (const 行内容 of 订阅行列表) {
			if (!行内容.trim()) continue; // 跳过空行
			if (行内容.includes('00000000-0000-4000-8000-000000000000') && 行内容.includes('example.com')) {
				// 这是优选IP行，提取 域名:端口#备注
				const 地址匹配 = 行内容.match(/:\/\/[^@]+@([^?]+)/);
				if (地址匹配) {
					let 地址端口 = 地址匹配[1], 备注 = ''; // 域名:端口 或 IP:端口
					const 备注匹配 = 行内容.match(/#(.+)$/);
					if (备注匹配) 备注 = '#' + decodeURIComponent(备注匹配[1]);
					优选IP.push(地址端口 + 备注);
				}
			} else {
				其他节点LINK += 行内容 + '\n';
			}
		}
	} catch (异常对象) {
		优选IP.push(`127.0.0.1:1234#${优选订阅生成器HOST}优选订阅生成器异常:${异常对象.message}`);
	}

	return [优选IP, 其他节点LINK];
}

async function 请求优选API(urls, 默认端口 = '443', uid = "000000", 超时时间 = 3000) {
	if (!urls?.length) return [[], [], [], []];
	const results = new Set(), 反代IP池 = new Set();
	let 订阅链接响应的明文LINK内容 = '', 需要订阅转换订阅URLs = [];
	await Promise.allSettled(urls.map(async (请求地址对象) => {
		// 检查URL是否包含备注名
		const hashIndex = 请求地址对象.indexOf('#');
		const urlWithoutHash = hashIndex > -1 ? 请求地址对象.substring(0, hashIndex) : 请求地址对象;
		const API备注名 = hashIndex > -1 ? decodeURIComponent(请求地址对象.substring(hashIndex + 1)) : null;
		const 优选IP作为反代IP = 请求地址对象.toLowerCase().includes('proxyip=true');
		if (urlWithoutHash.toLowerCase().startsWith('sub://')) {
			try {
				const [优选IP, 其他节点LINK] = await 获取优选订阅生成器数据(urlWithoutHash, uid);
				// 处理第一个数组 - 优选IP
				if (API备注名) {
					for (const ip of 优选IP) {
						const 处理后IP = ip.includes('#')
							? `${ip} [${API备注名}]`
							: `${ip}#[${API备注名}]`;
						results.add(处理后IP);
						if (优选IP作为反代IP) 反代IP池.add(ip.split('#')[0]);
					}
				} else {
					for (const ip of 优选IP) {
						results.add(ip);
						if (优选IP作为反代IP) 反代IP池.add(ip.split('#')[0]);
					}
				}
				// 处理第二个数组 - 其他节点LINK
				if (其他节点LINK && typeof 其他节点LINK === 'string' && API备注名) {
					const 处理后LINK内容 = 其他节点LINK.replace(/([a-z][a-z0-9+\-.]*:\/\/[^\r\n]*?)(\r?\n|$)/gi, (match, link, lineEnd) => {
						const 完整链接 = link.includes('#')
							? `${link}${encodeURIComponent(` [${API备注名}]`)}`
							: `${link}${encodeURIComponent(`#[${API备注名}]`)}`;
						return `${完整链接}${lineEnd}`;
					});
					订阅链接响应的明文LINK内容 += 处理后LINK内容;
				} else if (其他节点LINK && typeof 其他节点LINK === 'string') {
					订阅链接响应的明文LINK内容 += 其他节点LINK;
				}
			} catch (e) { }
			return;
		}

		try {
			const 局部流控制器 = new AbortController();
			const timeoutId = setTimeout(() => 局部流控制器.abort(), 超时时间);
			const 接收响应 = await fetch(urlWithoutHash, { signal: 局部流控制器.signal, headers: { 'User-Agent': 汇聚请求标识 + ' Uid/0x' + uid + ' Version/' + 数字版本号 } });
			clearTimeout(timeoutId);
			let text = '';
			try {
				const buffer = await 接收响应.arrayBuffer();
				const 内容类型值 = (接收响应.headers.get('content-type') || '').toLowerCase();
				const charset = 内容类型值.match(/charset=([^\s;]+)/i)?.[1]?.toLowerCase() || '';

				// 根据 Content-Type 响应头判断编码优先级
				let decoders = ['utf-8', 'gb2312']; // 默认优先 UTF-8
				if (charset.includes('gb') || charset.includes('gbk') || charset.includes('gb2312')) {
					decoders = ['gb2312', 'utf-8']; // 如果明确指定 GB 系编码，优先尝试 GB2312
				}

				// 尝试多种编码解码
				let decodeSuccess = false;
				for (const 局部文本解码器 of decoders) {
					try {
						const decoded = new TextDecoder(局部文本解码器).decode(buffer);
						// 验证解码结果的有效性
						if (decoded && decoded.length > 0 && !decoded.includes('\ufffd')) {
							text = decoded;
							decodeSuccess = true;
							break;
						} else if (decoded && decoded.length > 0) {
							// 如果有替换字符 (U+FFFD)，说明编码不匹配，继续尝试下一个编码
							continue;
						}
					} catch (e) {
						// 该编码解码失败，尝试下一个
						continue;
					}
				}

				// 如果所有编码都失败或无效，尝试 response.text()
				if (!decodeSuccess) {
					text = await 接收响应.text();
				}

				// 如果返回的是空或无效数据，返回
				if (!text || text.trim().length === 0) {
					return;
				}
			} catch (e) {
				console.error('Failed to decode response:', e);
				return;
			}

			// 预处理订阅内容
			/*
			if (text.includes('proxies:') || (text.includes('outbounds"') && text.includes('inbounds"'))) {// Clash Singbox 配置
				需要订阅转换订阅URLs.add(url);
				return;
			}
			*/

			let 预处理订阅明文内容 = text;
			const cleanText = typeof text === 'string' ? text.replace(/\s/g, '') : '';
			if (cleanText.length > 0 && cleanText.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(cleanText)) {
				try {
					const bytes = new Uint8Array(atob(cleanText).split('').map(c => c.charCodeAt(0)));
					预处理订阅明文内容 = new TextDecoder('utf-8').decode(bytes);
				} catch { }
			}
			if (预处理订阅明文内容.split('#')[0].includes('://')) {
				// 处理LINK内容
				if (API备注名) {
					const 处理后LINK内容 = 预处理订阅明文内容.replace(/([a-z][a-z0-9+\-.]*:\/\/[^\r\n]*?)(\r?\n|$)/gi, (match, link, lineEnd) => {
						const 完整链接 = link.includes('#')
							? `${link}${encodeURIComponent(` [${API备注名}]`)}`
							: `${link}${encodeURIComponent(`#[${API备注名}]`)}`;
						return `${完整链接}${lineEnd}`;
					});
					订阅链接响应的明文LINK内容 += 处理后LINK内容 + '\n';
				} else {
					订阅链接响应的明文LINK内容 += 预处理订阅明文内容 + '\n';
				}
				return;
			}

			const lines = text.trim().split('\n').map(l => l.trim()).filter(l => l);
			const isCSV = lines.length > 1 && lines[0].includes(',');
			const IPV6_PATTERN = /^[^\[\]]*:[^\[\]]*:[^\[\]]/;
			const parsedUrl = new URL(urlWithoutHash);
			if (!isCSV) {
				lines.forEach(line => {
					const lineHashIndex = line.indexOf('#');
					const [hostPart, remark] = lineHashIndex > -1 ? [line.substring(0, lineHashIndex), line.substring(lineHashIndex)] : [line, ''];
					let hasPort = false;
					if (hostPart.startsWith('[')) {
						hasPort = /\]:(\d+)$/.test(hostPart);
					} else {
						const colonIndex = hostPart.lastIndexOf(':');
						hasPort = colonIndex > -1 && /^\d+$/.test(hostPart.substring(colonIndex + 1));
					}
					const port = parsedUrl.searchParams.get('port') || 默认端口;
					const ipItem = hasPort ? line : `${hostPart}:${port}${remark}`;
					// 处理第一个数组 - 优选IP
					if (API备注名) {
						const 处理后IP = ipItem.includes('#')
							? `${ipItem} [${API备注名}]`
							: `${ipItem}#[${API备注名}]`;
						results.add(处理后IP);
					} else {
						results.add(ipItem);
					}
					if (优选IP作为反代IP) 反代IP池.add(ipItem.split('#')[0]);
				});
			} else {
				const 报头集合 = lines[0].split(',').map(h => h.trim());
				const dataLines = lines.slice(1);
				if (报头集合.includes('IP地址') && 报头集合.includes('端口') && 报头集合.includes('数据中心')) {
					const ipIdx = 报头集合.indexOf('IP地址'), portIdx = 报头集合.indexOf('端口');
					const remarkIdx = 报头集合.indexOf('国家') > -1 ? 报头集合.indexOf('国家') :
						报头集合.indexOf('城市') > -1 ? 报头集合.indexOf('城市') : 报头集合.indexOf('数据中心');
					const tlsIdx = 报头集合.indexOf('TLS');
					dataLines.forEach(line => {
						const cols = line.split(',').map(c => c.trim());
						if (tlsIdx !== -1 && cols[tlsIdx]?.toLowerCase() !== 'true') return;
						const wrappedIP = IPV6_PATTERN.test(cols[ipIdx]) ? `[${cols[ipIdx]}]` : cols[ipIdx];
						const ipItem = `${wrappedIP}:${cols[portIdx]}#${cols[remarkIdx]}`;
						// 处理第一个数组 - 优选IP
						if (API备注名) {
							const 处理后IP = `${ipItem} [${API备注名}]`;
							results.add(处理后IP);
						} else {
							results.add(ipItem);
						}
						if (优选IP作为反代IP) 反代IP池.add(`${wrappedIP}:${cols[portIdx]}`);
					});
				} else if (报头集合.some(h => h.includes('IP')) && 报头集合.some(h => h.includes('延迟')) && 报头集合.some(h => h.includes('下载速度'))) {
					const ipIdx = 报头集合.findIndex(h => h.includes('IP'));
					const delayIdx = 报头集合.findIndex(h => h.includes('延迟'));
					const speedIdx = 报头集合.findIndex(h => h.includes('下载速度'));
					const port = parsedUrl.searchParams.get('port') || 默认端口;
					dataLines.forEach(line => {
						const cols = line.split(',').map(c => c.trim());
						const wrappedIP = IPV6_PATTERN.test(cols[ipIdx]) ? `[${cols[ipIdx]}]` : cols[ipIdx];
						const ipItem = `${wrappedIP}:${port}#CF优选 ${cols[delayIdx]}ms ${cols[speedIdx]}MB/s`;
						// 处理第一个数组 - 优选IP
						if (API备注名) {
							const 处理后IP = `${ipItem} [${API备注名}]`;
							results.add(处理后IP);
						} else {
							results.add(ipItem);
						}
						if (优选IP作为反代IP) 反代IP池.add(`${wrappedIP}:${port}`);
					});
				}
			}
		} catch (e) { }
	}));
	// 将LINK内容转换为数组并去重
	const LINK数组 = 订阅链接响应的明文LINK内容.trim() ? [...new Set(订阅链接响应的明文LINK内容.split(/\r?\n/).filter(line => line.trim() !== ''))] : [];
	return [Array.from(results), LINK数组, 需要订阅转换订阅URLs, Array.from(反代IP池)];
}

async function 反代参数获取(请求地址对象, uuid, 默认反代IP = '', 默认反代兜底 = true) {
	const { searchParams } = 请求地址对象;
	let 反代IP = 默认反代IP, 启用SOCKS5反代 = null, 启用SOCKS5全局反代 = false, 我的SOCKS5账号 = '', 解析后中转地址 = {}, 启用反代兜底 = 默认反代兜底;
	const 反代上下文 = { 木马反代地址: null, 反代IP, 代理类型: null, 代理账号: '', 代理全局: false, 代理参数: {}, 反代兜底: 启用反代兜底 };
	let pathname;
	try { pathname = decodeURIComponent(请求地址对象.pathname); }
	catch (_) { return 反代上下文; }
	const pathLower = pathname.toLowerCase();
	const 保存快照 = () => {
		反代上下文.反代IP = 反代IP;
		反代上下文.代理类型 = 启用SOCKS5反代;
		反代上下文.代理账号 = 我的SOCKS5账号;
		反代上下文.代理全局 = 启用SOCKS5全局反代;
		反代上下文.代理参数 = { ...解析后中转地址 };
		反代上下文.反代兜底 = 启用反代兜底;
	};

	const 链式代理路径匹配 = pathname.match(/\/video\/(.+)$/i);
	if (链式代理路径匹配) {
		try {
			const 链式代理明文 = 解码带密钥文本(链式代理路径匹配[1].replace(/\/+$/, ''), uuid);
			const { type, ...链式代理地址 } = JSON.parse(链式代理明文);
			if (!type || !反代协议默认端口[String(type).toLowerCase()]) throw new Error('链式代理类型无效');
			if (!链式代理地址.hostname || !链式代理地址.port) throw new Error('链式代理地址缺少 hostname 或 port');
			我的SOCKS5账号 = '';
			反代IP = '链式代理';
			启用反代兜底 = false;
			启用SOCKS5全局反代 = true;
			启用SOCKS5反代 = String(type).toLowerCase();
			解析后中转地址 = {
				username: 链式代理地址.username,
				password: 链式代理地址.password,
				hostname: 链式代理地址.hostname,
				port: Number(链式代理地址.port)
			};
			if (isNaN(解析后中转地址.port)) throw new Error('链式代理端口无效');
			保存快照();
			return 反代上下文;
		} catch (失败原因) {
			console.error('解析链式代理参数失败:', 失败原因.message);
		}
	}

	我的SOCKS5账号 = searchParams.get('socks5') || searchParams.get('http') || searchParams.get('https') || searchParams.get('turn') || searchParams.get('sstp') || null;
	启用SOCKS5全局反代 = searchParams.has('globalproxy');
	if (searchParams.get('socks5')) 启用SOCKS5反代 = 'socks5';
	else if (searchParams.get('http')) 启用SOCKS5反代 = 'http';
	else if (searchParams.get('https')) 启用SOCKS5反代 = 'https';
	else if (searchParams.get('turn')) 启用SOCKS5反代 = 'turn';
	else if (searchParams.get('sstp')) 启用SOCKS5反代 = 'sstp';

	const 解析代理URL = (值, 强制全局 = true) => {
		const 匹配 = /^(socks5|http|https|turn|sstp):\/\/(.+)$/i.exec(值 || '');
		if (!匹配) return false;
		启用SOCKS5反代 = 匹配[1].toLowerCase();
		我的SOCKS5账号 = 匹配[2].split('/')[0];
		if (强制全局) 启用SOCKS5全局反代 = true;
		return true;
	};

	const 设置反代IP = (值) => {
		反代IP = 值;
		启用SOCKS5反代 = null;
		启用反代兜底 = false;
	};

	const 提取路径值 = (值) => {
		if (!值.includes('://')) {
			const 斜杠索引 = 值.indexOf('/');
			return 斜杠索引 > 0 ? 值.slice(0, 斜杠索引) : 值;
		}
		const 协议拆分 = 值.split('://');
		if (协议拆分.length !== 2) return 值;
		const 斜杠索引 = 协议拆分[1].indexOf('/');
		return 斜杠索引 > 0 ? `${协议拆分[0]}://${协议拆分[1].slice(0, 斜杠索引)}` : 值;
	};

	const 木马路径匹配 = /\/trojan=([^?#\s]+)/i.exec(pathname);
	if (木马路径匹配) {
		try {
			反代上下文.木马反代地址 = 解析木马反代地址(木马路径匹配[1].replace(/\/+$/, ''));
		} catch (失败原因) {
			console.error('解析木马反代地址失败:', 失败原因.message);
			反代上下文.木马反代地址 = null;
		}
	}

	const 查询反代IP = searchParams.get('proxyip');
	if (查询反代IP !== null) {
		if (!解析代理URL(查询反代IP)) {
			设置反代IP(查询反代IP);
			保存快照();
			return 反代上下文;
		}
	} else {
		let 匹配 = /\/(socks5?|http|https|turn|sstp):\/?\/?([^/?#\s]+)/i.exec(pathname);
		if (匹配) {
			const 类型 = 匹配[1].toLowerCase();
			启用SOCKS5反代 = 类型 === 'sock' || 类型 === 'socks' ? 'socks5' : 类型;
			我的SOCKS5账号 = 匹配[2].split('/')[0];
			启用SOCKS5全局反代 = true;
		} else if ((匹配 = /\/(g?s5|socks5|g?http|g?https|g?turn|g?sstp)=([^/?#\s]+)/i.exec(pathname))) {
			const 类型 = 匹配[1].toLowerCase();
			我的SOCKS5账号 = 匹配[2].split('/')[0];
			启用SOCKS5反代 = 类型.includes('sstp') ? 'sstp' : (类型.includes('turn') ? 'turn' : (类型.includes('https') ? 'https' : (类型.includes('http') ? 'http' : 'socks5')));
			if (类型.startsWith('g')) 启用SOCKS5全局反代 = true;
		} else if ((匹配 = /\/(proxyip[.=]|pyip=|ip=)([^?#\s]+)/.exec(pathLower))) {
			const 路径反代值 = 提取路径值(匹配[2]);
			if (!解析代理URL(路径反代值)) {
				设置反代IP(路径反代值);
				保存快照();
				return 反代上下文;
			}
		}
	}

	if (!我的SOCKS5账号) {
		启用SOCKS5反代 = null;
		保存快照();
		return 反代上下文;
	}

	try {
		解析后中转地址 = await 获取SOCKS5账号(我的SOCKS5账号, 获取代理默认端口(启用SOCKS5反代));
		if (searchParams.get('socks5')) 启用SOCKS5反代 = 'socks5';
		else if (searchParams.get('http')) 启用SOCKS5反代 = 'http';
		else if (searchParams.get('https')) 启用SOCKS5反代 = 'https';
		else if (searchParams.get('turn')) 启用SOCKS5反代 = 'turn';
		else if (searchParams.get('sstp')) 启用SOCKS5反代 = 'sstp';
		else 启用SOCKS5反代 = 启用SOCKS5反代 || 'socks5';
	} catch (失败原因) {
		console.error('解析SOCKS5地址失败:', 失败原因.message);
		启用SOCKS5反代 = null;
	}
	保存快照();
	return 反代上下文;
}

const 反代协议默认端口 = { socks5: 1080, http: 80, https: 443, turn: 3478, sstp: 443 };
function 获取代理默认端口(类型) {
	return 反代协议默认端口[String(类型 || '').toLowerCase()] || 80;
}

const SOCKS5账号Base64正则 = /^(?:[A-Z0-9+/]{4})*(?:[A-Z0-9+/]{2}==|[A-Z0-9+/]{3}=)?$/i, IPv6方括号正则 = /^\[.*\]$/;
function 获取SOCKS5账号(address, 默认端口 = 80) {
	address = String(address || '').trim().replace(/^(socks5|http|https|turn|sstp):\/\//i, '').split('#')[0].trim();
	const firstAt = address.lastIndexOf("@");
	if (firstAt !== -1) {
		let auth = address.slice(0, firstAt).replaceAll("%3D", "=");
		if (!auth.includes(":") && SOCKS5账号Base64正则.test(auth)) auth = atob(auth);
		address = `${auth}@${address.slice(firstAt + 1)}`;
	}

	const atIndex = address.lastIndexOf("@");
	const hostPart = (atIndex === -1 ? address : address.slice(atIndex + 1)).split('/')[0];
	const authPart = atIndex === -1 ? "" : address.slice(0, atIndex);
	const [username, password] = authPart ? authPart.split(":") : [];
	if (authPart && !password) throw new Error('无效的 SOCKS 地址格式：认证部分必须是 "username:password" 的形式');

	let hostname = hostPart, port = 默认端口;
	if (hostPart.includes("]:")) {
		const [ipv6Host, ipv6Port = ""] = hostPart.split("]:");
		hostname = ipv6Host + "]";
		port = Number(ipv6Port.replace(/[^\d]/g, ""));
	} else if (!hostPart.startsWith("[")) {
		const parts = hostPart.split(":");
		if (parts.length === 2) {
			hostname = parts[0];
			port = Number(parts[1].replace(/[^\d]/g, ""));
		}
	}

	if (isNaN(port)) throw new Error('无效的 SOCKS 地址格式：端口号必须是数字');
	if (hostname.includes(":") && !IPv6方括号正则.test(hostname)) throw new Error('无效的 SOCKS 地址格式：IPv6 地址必须用方括号括起来，如 [2001:db8::1]');
	return { username, password, hostname, port };
}

async function 查询平台使用量(Email, GlobalAPIKey, AccountID, APIToken) {
	const API = "https://api.cloudflare.com/client/v4";
	const sum = (rows, from) => rows?.reduce((total, row) => {
		const time = Date.parse(row?.dimensions?.datetime);
		return time >= from ? total + Number(row?.sum?.requests || 0) : total;
	}, 0) || 0;
	const cpuStats = (rows) => {
		const peak = (field) => rows?.reduce((value, row) => Number.isFinite(row?.quantiles?.[field]) ? Math.max(value ?? 0, row.quantiles[field]) : value, null) ?? null;
		return {
			exceededResources: rows?.reduce((total, row) => row?.dimensions?.status === 'exceededResources' ? total + Number(row?.sum?.requests || 0) : total, 0) || 0,
			p50PeakUs: peak('cpuTimeP50'),
			p99PeakUs: peak('cpuTimeP99'),
		};
	};
	const cfg = { "Content-Type": "application/json" };

	try {
		if (!AccountID && (!Email || !GlobalAPIKey)) return { success: false, pages: 0, workers: 0, total: 0, max: 100000, cpu: null };

		if (!AccountID) {
			const r = await fetch(`${API}/accounts`, {
				method: "GET",
				headers: { ...cfg, "X-AUTH-EMAIL": Email, "X-AUTH-KEY": GlobalAPIKey }
			});
			if (!r.ok) throw new Error(`账户获取失败: ${r.status}`);
			const d = await r.json();
			if (!d?.result?.length) throw new Error("未找到账户");
			const idx = d.result.findIndex(a => a.name?.toLowerCase().startsWith(Email.toLowerCase()));
			AccountID = d.result[idx >= 0 ? idx : 0]?.id;
		}

		const now = new Date();
		const today = new Date(now);
		today.setUTCHours(0, 0, 0, 0);
		const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
		const hdr = APIToken ? { ...cfg, "Authorization": `Bearer ${APIToken}` } : { ...cfg, "X-AUTH-EMAIL": Email, "X-AUTH-KEY": GlobalAPIKey };

		const res = await fetch(`${API}/graphql`, {
			method: "POST",
			headers: hdr,
			body: JSON.stringify({
				query: `query getBillingMetrics($AccountID: String!, $since: Time!, $until: Time!) {
					viewer { accounts(filter: {accountTag: $AccountID}) {
						pagesFunctionsInvocationsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $since, datetime_leq: $until}) {
							dimensions { datetime status }
							sum { requests }
							quantiles { cpuTimeP50 cpuTimeP99 }
						}
						workersInvocationsAdaptive(limit: 10000, filter: {datetime_geq: $since, datetime_leq: $until}) {
							dimensions { datetime status }
							sum { requests }
							quantiles { cpuTimeP50 cpuTimeP99 }
						}
					} }
				}`,
				variables: {
					AccountID,
					since: since.toISOString(),
					until: now.toISOString(),
				}
			})
		});

		if (!res.ok) throw new Error(`查询失败: ${res.status}`);
		const result = await res.json();
		if (result.errors?.length) throw new Error(result.errors[0].message);

		const acc = result?.data?.viewer?.accounts?.[0];
		if (!acc) throw new Error("未找到账户数据");

		const pagesRows = acc.pagesFunctionsInvocationsAdaptiveGroups || [];
		const workersRows = acc.workersInvocationsAdaptive || [];
		const pages = sum(pagesRows, today.getTime());
		const workers = sum(workersRows, today.getTime());
		const total = pages + workers;
		const max = 100000;
		const cpu = { workers: cpuStats(workersRows), pages: cpuStats(pagesRows) };
		输出调试信息(`统计结果 - Pages: ${pages}, Workers: ${workers}, 总计: ${total}, 上限: 100000, 资源超限估算: Workers ${cpu.workers.exceededResources}, Pages ${cpu.pages.exceededResources}`);
		return { success: true, pages, workers, total, max, cpu };

	} catch (异常对象) {
		console.error('获取使用量错误:', 异常对象.message);
		return { success: false, pages: 0, workers: 0, total: 0, max: 100000, cpu: null };
	}
}

function 计算认证摘要(s) {
	const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
	const r = (n, b) => ((n >>> b) | (n << (32 - b))) >>> 0;
	s = unescape(encodeURIComponent(s));
	const l = s.length * 8; s += String.fromCharCode(0x80);
	while ((s.length * 8) % 512 !== 448) s += String.fromCharCode(0);
	const h = [0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4];
	const hi = Math.floor(l / 0x100000000), lo = l & 0xFFFFFFFF;
	s += String.fromCharCode((hi >>> 24) & 0xFF, (hi >>> 16) & 0xFF, (hi >>> 8) & 0xFF, hi & 0xFF, (lo >>> 24) & 0xFF, (lo >>> 16) & 0xFF, (lo >>> 8) & 0xFF, lo & 0xFF);
	const w = []; for (let i = 0; i < s.length; i += 4)w.push((s.charCodeAt(i) << 24) | (s.charCodeAt(i + 1) << 16) | (s.charCodeAt(i + 2) << 8) | s.charCodeAt(i + 3));
	for (let i = 0; i < w.length; i += 16) {
		const x = new Array(64).fill(0);
		for (let j = 0; j < 16; j++)x[j] = w[i + j];
		for (let j = 16; j < 64; j++) {
			const s0 = r(x[j - 15], 7) ^ r(x[j - 15], 18) ^ (x[j - 15] >>> 3);
			const s1 = r(x[j - 2], 17) ^ r(x[j - 2], 19) ^ (x[j - 2] >>> 10);
			x[j] = (x[j - 16] + s0 + x[j - 7] + s1) >>> 0;
		}
		let [a, b, c, d, e, f, g, h0] = h;
		for (let j = 0; j < 64; j++) {
			const S1 = r(e, 6) ^ r(e, 11) ^ r(e, 25), ch = (e & f) ^ (~e & g), t1 = (h0 + S1 + ch + K[j] + x[j]) >>> 0;
			const S0 = r(a, 2) ^ r(a, 13) ^ r(a, 22), maj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + maj) >>> 0;
			h0 = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
		}
		for (let j = 0; j < 8; j++)h[j] = (h[j] + (j === 0 ? a : j === 1 ? b : j === 2 ? c : j === 3 ? d : j === 4 ? e : j === 5 ? f : j === 6 ? g : h0)) >>> 0;
	}
	let hex = '';
	for (let i = 0; i < 7; i++) {
		for (let j = 24; j >= 0; j -= 8)hex += ((h[i] >>> j) & 0xFF).toString(16).padStart(2, '0');
	}
	return hex;
}

async function 解析地址端口(proxyIP, 目标域名 = 'dash.cloudflare.com', UUID = '00000000-0000-4000-8000-000000000000') {
	proxyIP = proxyIP.toLowerCase();
	function 解析地址端口字符串(str) {
		let 地址 = str, 端口 = 443;
		if (str.includes(']:')) {
			const parts = str.split(']:');
			地址 = parts[0] + ']';
			端口 = parseInt(parts[1], 10) || 端口;
		} else if ((str.match(/:/g) || []).length === 1 && !str.startsWith('[')) {
			const colonIndex = str.lastIndexOf(':');
			地址 = str.slice(0, colonIndex);
			端口 = parseInt(str.slice(colonIndex + 1), 10) || 端口;
		}
		return [地址, 端口];
	}

	function 解析TXT反代记录(txtData) {
		return txtData.flatMap(data => {
			if (data.startsWith('"') && data.endsWith('"')) data = data.slice(1, -1);
			return data.replace(/\\010/g, ',').replace(/\n/g, ',').split(',').map(s => s.trim()).filter(Boolean);
		}).map(prefix => 解析地址端口字符串(prefix));
	}

	const 反代IP数组 = await 整理成数组(proxyIP);
	let 所有反代数组 = [];
	const ipv4Regex = /^(25[0-5]|2[0-4]\d|[01]?\d\d?)\.(25[0-5]|2[0-4]\d|[01]?\d\d?)\.(25[0-5]|2[0-4]\d|[01]?\d\d?)\.(25[0-5]|2[0-4]\d|[01]?\d\d?)$/;
	const ipv6Regex = /^\[?(?:[a-fA-F0-9]{0,4}:){1,7}[a-fA-F0-9]{0,4}\]?$/;

	// 遍历数组中的每个IP元素进行处理
	for (const singleProxyIP of 反代IP数组) {
		let [地址, 端口] = 解析地址端口字符串(singleProxyIP);

		if (singleProxyIP.includes('.tp')) {
			const tpMatch = singleProxyIP.match(/\.tp(\d+)/);
			if (tpMatch) 端口 = parseInt(tpMatch[1], 10);
		}

		// 判断是否是域名（非IP地址）
		if (ipv4Regex.test(地址) || ipv6Regex.test(地址)) {
			输出调试信息(`[反代解析] ${地址} 为IP地址，直接使用`);
			所有反代数组.push([地址, 端口]);
			continue;
		}

		const [txtRecords, aRecords] = await Promise.all([
			DoH查询(地址, 'TXT'),
			DoH查询(地址, 'A')
		]);

		const txtData = txtRecords.filter(r => r.type === 16).map(r => (r.data));
		const txtAddresses = 解析TXT反代记录(txtData);
		if (txtAddresses.length > 0) {
			输出调试信息(`[反代解析] ${地址} 使用TXT记录，共${txtAddresses.length}个结果`);
			所有反代数组.push(...txtAddresses);
			continue;
		}

		const ipv4List = aRecords.filter(r => r.type === 1).map(r => r.data);
		if (ipv4List.length > 0) {
			输出调试信息(`[反代解析] ${地址} 未获取到TXT记录，使用A记录，共${ipv4List.length}个结果`);
			所有反代数组.push(...ipv4List.map(ip => [ip, 端口]));
			continue;
		}

		const aaaaRecords = await DoH查询(地址, 'AAAA');
		const ipv6List = aaaaRecords.filter(r => r.type === 28).map(r => `[${r.data}]`);
		if (ipv6List.length > 0) {
			输出调试信息(`[反代解析] ${地址} 未获取到TXT和A记录，使用AAAA记录，共${ipv6List.length}个结果`);
			所有反代数组.push(...ipv6List.map(ip => [ip, 端口]));
		} else {
			输出调试信息(`[反代解析] ${地址} 未获取到TXT、A和AAAA记录，保留原域名`);
			所有反代数组.push([地址, 端口]);
		}
	}
	const 排序后数组 = 所有反代数组.sort((a, b) => a[0].localeCompare(b[0]));
	const 目标根域名 = 目标域名.includes('.') ? 目标域名.split('.').slice(-2).join('.') : 目标域名;
	let 随机种子 = [...(目标根域名 + UUID)].reduce((a, c) => a + c.charCodeAt(0), 0);
	输出调试信息(`[反代解析] 随机种子: ${随机种子}\n目标站点: ${目标根域名}`)
	const 洗牌后 = [...排序后数组].sort(() => (随机种子 = (随机种子 * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5);
	const 解析结果 = 洗牌后.slice(0, 8);
	输出调试信息(`[反代解析] 解析完成 总数: ${解析结果.length}个\n${解析结果.map(([ip, port], index) => `${index + 1}. ${ip}:${port}`).join('\n')}`);
	return 解析结果;
}

//////////////////////////////////////////////////////HTML伪装页面///////////////////////////////////////////////
async function 生成默认欢迎页面() {
	return `
	<!DOCTYPE html>
	<html>
	<head>
	<title>Welcome to nginx!</title>
	<style>
		body {
			width: 35em;
			margin: 0 auto;
			font-family: Tahoma, Verdana, Arial, sans-serif;
		}
	</style>
	</head>
	<body>
	<h1>Welcome to nginx!</h1>
	<p>If you see this page, the nginx web server is successfully installed and
	working. Further configuration is required.</p>

	<p>For online documentation and support please refer to
	<a href="http://nginx.org/">nginx.org</a>.<br/>
	Commercial support is available at
	<a href="http://nginx.com/">nginx.com</a>.</p>

	<p><em>Thank you for using nginx.</em></p>
	</body>
	</html>
	`
}

async function 生成备用错误页面(首选主机, 访问IP) {
	const now = new Date();
	const 格式化时间戳 = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') + ' ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0');
	const 随机字符串 = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join('');

	return `<!DOCTYPE html>
<!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]-->
<!--[if IE 7]>    <html class="no-js ie7 oldie" lang="en-US"> <![endif]-->
<!--[if IE 8]>    <html class="no-js ie8 oldie" lang="en-US"> <![endif]-->
<!--[if gt IE 8]><!--> <html class="no-js" lang="en-US"> <!--<![endif]-->
<head>
<title>Worker threw exception | ${首选主机} | Cloudflare</title>
<meta charset="UTF-8" />
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
<meta http-equiv="X-UA-Compatible" content="IE=Edge" />
<meta name="robots" content="noindex, nofollow" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<link rel="stylesheet" id="cf_styles-css" href="/cdn-cgi/styles/cf.errors.css" />
<!--[if lt IE 9]><link rel="stylesheet" id='cf_styles-ie-css' href="/cdn-cgi/styles/cf.errors.ie.css" /><![endif]-->
<style>body{margin:0;padding:0}</style>


<!--[if gte IE 10]><!-->
<script>
  if (!navigator.cookieEnabled) {
    window.addEventListener('DOMContentLoaded', function () {
      var cookieEl = document.getElementById('cookie-alert');
      cookieEl.style.display = 'block';
    })
  }
</script>
<!--<![endif]-->

</head>
<body>
    <div id="cf-wrapper">
        <div class="cf-alert cf-alert-error cf-cookie-error" id="cookie-alert" data-translate="enable_cookies">Please enable cookies.</div>
        <div id="cf-error-details" class="cf-error-details-wrapper">
            <div class="cf-wrapper cf-header cf-error-overview">
                <h1>
                    <span class="cf-error-type" data-translate="error">Error</span>
                    <span class="cf-error-code">1101</span>
                    <small class="heading-ray-id">Ray ID: ${随机字符串} &bull; ${格式化时间戳} UTC</small>
                </h1>
                <h2 class="cf-subheadline" data-translate="error_desc">Worker threw exception</h2>
            </div><!-- /.header -->

            <section></section><!-- spacer -->

            <div class="cf-section cf-wrapper">
                <div class="cf-columns two">
                    <div class="cf-column">
                        <h2 data-translate="what_happened">What happened?</h2>
                            <p>You've requested a page on a website (${首选主机}) that is on the <a href="https://www.cloudflare.com/5xx-error-landing?utm_source=error_100x" target="_blank">Cloudflare</a> network. An unknown error occurred while rendering the page.</p>
                    </div>

                    <div class="cf-column">
                        <h2 data-translate="what_can_i_do">What can I do?</h2>
                            <p><strong>If you are the owner of this website:</strong><br />refer to <a href="https://developers.cloudflare.com/workers/observability/errors/" target="_blank">Workers - Errors and Exceptions</a> and check Workers Logs for ${首选主机}.</p>
                    </div>

                </div>
            </div><!-- /.section -->

            <div class="cf-error-footer cf-wrapper w-240 lg:w-full py-10 sm:py-4 sm:px-8 mx-auto text-center sm:text-left border-solid border-0 border-t border-gray-300">
    <p class="text-13">
      <span class="cf-footer-item sm:block sm:mb-1">Cloudflare Ray ID: <strong class="font-semibold"> ${随机字符串}</strong></span>
      <span class="cf-footer-separator sm:hidden">&bull;</span>
      <span id="cf-footer-item-ip" class="cf-footer-item hidden sm:block sm:mb-1">
        Your IP:
        <button type="button" id="cf-footer-ip-reveal" class="cf-footer-ip-reveal-btn">Click to reveal</button>
        <span class="hidden" id="cf-footer-ip">${访问IP}</span>
        <span class="cf-footer-separator sm:hidden">&bull;</span>
      </span>
      <span class="cf-footer-item sm:block sm:mb-1"><span>Performance &amp; security by</span> <a rel="noopener noreferrer" href="https://www.cloudflare.com/5xx-error-landing" id="brand_link" target="_blank">Cloudflare</a></span>

    </p>
    <script>(function(){function d(){var b=a.getElementById("cf-footer-item-ip"),c=a.getElementById("cf-footer-ip-reveal");b&&"classList"in b&&(b.classList.remove("hidden"),c.addEventListener("click",function(){c.classList.add("hidden");a.getElementById("cf-footer-ip").classList.remove("hidden")}))}var a=document;document.addEventListener&&a.addEventListener("DOMContentLoaded",d)})();</script>
  </div><!-- /.error-footer -->

        </div><!-- /#cf-error-details -->
    </div><!-- /#cf-wrapper -->

     <script>
    window._cf_translation = {};


  </script>
</body>
</html>`;
}
