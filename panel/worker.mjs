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
import {
	解析请求地址, 读取用户标识, 整理成数组, 获取本机标识, 初始化网络配置, 用户标识格式正则,
	计算双重摘要, 获取SOCKS5账号, 获取代理默认端口, 获取访问IP
} from '../shared/runtime.mjs';
import {
	处理公开页面请求
} from './public.mjs';
import {
	获取配置存储, 查询平台使用量, 读取config_JSON, 请求日志记录,
	生成随机IP, 数字版本号
} from './config.mjs';
import {
	请求优选API, 处理订阅请求
} from './subscriptions.mjs';
import {
	创建请求TCP连接器, 建立认证中转连接, 建立中继出口连接, 建立封装流出口连接, 是数字主机地址,
	建立加密中转连接, 建立隧道中转连接, 安全层客户端, 拼接字节数据
} from '../shared/network.mjs';

const 管理静态页面地址 = 'https://edt-pages.github.io';

// 登录检查完成后由私有服务读取对应资源，保留自定义 EDT_PAGES_URL。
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
	if (环境绑定.仅本地资源 === true) return new Response('本地管理资源不可用，请检查应用安装目录。', { status: 503 });
	return fetch(管理页面地址 + 远程路径 + search);
}

export default {
	async fetch(传入请求, 环境绑定, 执行上下文) {
		try { return await 处理入口请求(传入请求, 环境绑定, 执行上下文); }
		catch (错误) {
			if (!错误?.存储接口错误) throw 错误;
			return new Response(JSON.stringify({ error: 错误.message }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
		}
	}
};

async function 处理入口请求(传入请求, 环境绑定, 执行上下文) {
	const 请求地址对象 = 解析请求地址(传入请求);
	const 请求客户端标识 = 传入请求.headers.get('User-Agent') || 'null';
	const 访问IP = 获取访问IP(传入请求);
	// 公开首页是无效传输的唯一回退。无需登录、存储或订阅配置。
	if (传入请求.method === 'GET' && 请求地址对象.pathname === '/' && !请求地址对象.search &&
		传入请求.headers.get('X-Forkedg-Public-Page') === '1') {
		return 处理公开页面请求(传入请求, 环境绑定, 请求地址对象, 请求客户端标识, 访问IP, true);
	}
	const { 管理员密码, 加密秘钥, 环境用户标识, 用户凭据标识 } = await 读取用户标识(环境绑定);
	const 主机候选集合 = 环境绑定.HOST ? (await 整理成数组(环境绑定.HOST)).map(h => h.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0]) : [请求地址对象.hostname];
	const 首选主机 = 主机候选集合[0];
	const 访问路径 = 请求地址对象.pathname.slice(1).toLowerCase();
	const [本机标识头] = 获取本机标识(用户凭据标识);
	await 初始化网络配置(环境绑定);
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
	} else {
		const 页面响应 = await 处理面板与订阅请求(传入请求, 环境绑定, 执行上下文, {
			请求地址对象, 访问路径, 请求客户端标识, 首选主机, 访问IP, 本机标识头,
			管理员密码, 加密秘钥, 环境用户标识, 用户凭据标识
		});
		if (页面响应) return 页面响应;
	}
	return 处理公开页面请求(传入请求, 环境绑定, 请求地址对象, 请求客户端标识, 访问IP, false);
}

// 面板资源、认证、管理 API 与订阅保留原有同源路径，未匹配时交给公开页面处理。
async function 处理面板与订阅请求(传入请求, 环境绑定, 执行上下文, 请求上下文) {
	const { 请求地址对象, 访问路径, 请求客户端标识, 首选主机, 访问IP, 本机标识头,
		管理员密码, 加密秘钥, 环境用户标识, 用户凭据标识 } = 请求上下文;
	const 自定义管理页面地址 = String(环境绑定.EDT_PAGES_URL || '').trim().replace(/\/+$/, '');
	const 管理页面地址 = 自定义管理页面地址 || 管理静态页面地址;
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

			let 运行配置 = await 读取config_JSON(环境绑定, 首选主机, 用户凭据标识, 请求客户端标识);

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
		} else if (访问路径 === 'sub') {
			return 处理订阅请求(传入请求, 环境绑定, 执行上下文, 请求上下文);
		} else if (访问路径 === 'cdn-cgi/trace') {//面板登录页需要的网络位置探测文件
			return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/cdn-cgi/trace', '/cdn-cgi/trace', 请求地址对象.search);
		} else if (访问路径 === 'locations') {//反代locations列表
			const 请求会话字段 = 传入请求.headers.get('Cookie') || '';
			const 认证会话值 = 请求会话字段.split(';').find(c => c.trim().startsWith('auth='))?.split('=')[1];
			if (认证会话值 && 认证会话值 == await 计算双重摘要(请求客户端标识 + 加密秘钥 + 管理员密码)) return fetch(new Request('https://speed.cloudflare.com/locations', { headers: { 'Referer': 'https://speed.cloudflare.com/' } }));
		} else if (访问路径 === 'robots.txt') return new Response('User-agent: *\nDisallow: /', { status: 200, headers: { 'Content-Type': 'text/plain; charset=UTF-8' } });
	} else if (!环境用户标识) return 获取管理页面资源(传入请求, 环境绑定, 管理页面地址, '/noKV/index.html', '/noKV').then(r => { const 报头集合 = new Headers(r.headers); 报头集合.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'); 报头集合.set('Pragma', 'no-cache'); 报头集合.set('Expires', '0'); return new Response(r.body, { status: 404, statusText: r.statusText, headers: 报头集合 }) });
	return null;
}
