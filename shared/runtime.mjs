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

let 中转域名白名单缓存 = null, 调试日志打印 = false;
let 中转域名白名单 = ['*tapecontent.net', '*cloudatacdn.com', '*loadshare.org', '*cdn-centaurus.com', 'scholar.google.com'];

let 用户标识派生缓存 = null;

const 反代配置键 = 'PROXYIP', 上游作者 = 'cmliu', 备用域名编号 = '090227';

const 用户标识格式正则 = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

export function 获取访问IP(传入请求) {
	const headers = 传入请求.headers;
	return headers.get('CF-Connecting-IP') || headers.get('True-Client-IP') || headers.get('X-Real-IP') ||
		headers.get('X-Forwarded-For') || headers.get('Fly-Client-IP') || headers.get('X-Appengine-Remote-Addr') ||
		headers.get('X-Cluster-Client-IP') || '未知IP';
}

function 解析请求地址(传入请求) {
	let 请求URL文本 = 传入请求.url.replace(/%5[Cc]/g, '').replace(/\\/g, '');
	const 请求URL锚点索引 = 请求URL文本.indexOf('#');
	const 请求URL主体部分 = 请求URL锚点索引 === -1 ? 请求URL文本 : 请求URL文本.slice(0, 请求URL锚点索引);
	if (!请求URL主体部分.includes('?') && /%3f/i.test(请求URL主体部分)) {
		const 请求URL锚点部分 = 请求URL锚点索引 === -1 ? '' : 请求URL文本.slice(请求URL锚点索引);
		请求URL文本 = 请求URL主体部分.replace(/%3f/i, '?') + 请求URL锚点部分;
	}
	return new URL(请求URL文本);
}

async function 读取用户标识(环境绑定) {
	const 管理员密码 = 环境绑定.ADMIN || 环境绑定.admin || 环境绑定.PASSWORD || 环境绑定.password || 环境绑定.pswd || 环境绑定.TOKEN || 环境绑定.KEY || 环境绑定.UUID || 环境绑定.uuid;
	const 加密秘钥 = 环境绑定.KEY || '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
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
	return { 管理员密码, 加密秘钥, 环境用户标识, 用户凭据标识 };
}

async function 初始化网络配置(环境绑定) {
	调试日志打印 = ['1', 'true'].includes(环境绑定.DEBUG) || 调试日志打印;
	if (中转域名白名单缓存 === null) {
		if (环境绑定.GO2SOCKS5) 中转域名白名单 = [...new Set(中转域名白名单.concat(await 整理成数组(环境绑定.GO2SOCKS5)))];
		中转域名白名单缓存 = 中转域名白名单;
	} else 中转域名白名单 = 中转域名白名单缓存;
}

function 获取本机标识(目标用户凭据) {
	return [目标用户凭据.slice(1, 7), '_' + 目标用户凭据.slice(25, 31)];
}

function 输出调试信息(...args) {
	if (调试日志打印) console.log(...args);
}

// Workers supports MD5 in Web Crypto. The desktop adapter supplies the Node equivalent.
export let 旧版摘要 = data => crypto.subtle.digest('MD5', data);
export function 注册桌面摘要(digest) {
	旧版摘要 = digest;
}

async function 计算双重摘要(文本) {
	const 编码器 = new TextEncoder();

	const 第一次哈希 = await 旧版摘要(编码器.encode(文本));
	const 第一次哈希数组 = Array.from(new Uint8Array(第一次哈希));
	const 第一次十六进制 = 第一次哈希数组.map(字节 => 字节.toString(16).padStart(2, '0')).join('');

	const 第二次哈希 = await 旧版摘要(编码器.encode(第一次十六进制.slice(7, 27)));
	const 第二次哈希数组 = Array.from(new Uint8Array(第二次哈希));
	const 第二次十六进制 = 第二次哈希数组.map(字节 => 字节.toString(16).padStart(2, '0')).join('');

	return 第二次十六进制.toLowerCase();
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

async function 整理成数组(内容) {
	var 替换后的内容 = 内容.replace(/[	"'\r\n]+/g, ',').replace(/,+/g, ',');
	if (替换后的内容.charAt(0) == ',') 替换后的内容 = 替换后的内容.slice(1);
	if (替换后的内容.charAt(替换后的内容.length - 1) == ',') 替换后的内容 = 替换后的内容.slice(0, 替换后的内容.length - 1);
	const 地址数组 = 替换后的内容.split(',');
	return 地址数组;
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

export {
	输出调试信息, 获取本机标识, 反代配置键, 计算双重摘要, 上游作者, 中转域名白名单,
	整理成数组, 识别运营商, 获取SOCKS5账号, 获取代理默认端口, 解析请求地址, 读取用户标识,
	初始化网络配置, 用户标识格式正则, 备用域名编号, 反代协议默认端口
};
