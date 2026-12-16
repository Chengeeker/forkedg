/*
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
	获取本机标识, 输出调试信息, 反代配置键, 计算双重摘要, 上游作者, 中转域名白名单,
	整理成数组, 识别运营商
} from '../shared/runtime.mjs';

// 保持原有版本接口和订阅转换器请求标识。
export const 数字版本号 = 20261008222327;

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

async function 读取config_JSON(环境绑定, hostname, 用户凭据标识, 请求客户端标识 = "Mozilla/5.0", 重置配置 = false) {
	// 多次 KV 读取期间其它请求也会执行，配置只归当前请求所有。
	let 运行配置;
	const _p = 反代配置键;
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
			SUBAPI: `https://SUBAPI.${上游作者}ssss.net`,
			SUBCONFIG: `https://raw.githubusercontent.com/${上游作者}/ACL4SSR/refs/heads/main/Clash/config/ACL4SSR_Online_Mini_MultiMode_CF.ini`,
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
	const cidr_url = 运营商文件标识 === 'cf' ? `https://raw.githubusercontent.com/${上游作者}/${上游作者}/main/CF-CIDR.txt` : `https://raw.githubusercontent.com/${上游作者}/${上游作者}/main/CF-CIDR/${运营商文件标识}.txt`;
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

export {
	编码带密钥文本, 读取config_JSON, 请求日志记录, 生成随机IP, 替换星号为随机字符,
	获取传输协议配置, 随机路径, 获取传输路径参数值, 获取配置存储,
	查询平台使用量
};
