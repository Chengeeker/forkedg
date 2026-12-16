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
	上游作者, 计算双重摘要, 整理成数组, 获取SOCKS5账号, 获取代理默认端口,
	识别运营商
} from '../shared/runtime.mjs';
import {
	编码带密钥文本, 读取config_JSON, 请求日志记录, 生成随机IP, 替换星号为随机字符,
	获取传输协议配置, 随机路径, 获取传输路径参数值, 数字版本号
} from './config.mjs';

let 免费家宽节点缓存 = null, 免费家宽节点缓存到期时间 = 0;

const 汇聚请求标识 = 'v2rayN/edge' + 'tunnel (https://github.com/' + 上游作者 + '/edge' + 'tunnel)';

async function 处理订阅请求(传入请求, 环境绑定, 执行上下文, {
	请求地址对象, 请求客户端标识, 首选主机, 访问IP, 本机标识头, 用户凭据标识
}) {
	const 订阅TOKEN = await 计算双重摘要(首选主机 + 用户凭据标识), 作为优选订阅生成器 = ['1', 'true'].includes(环境绑定.BEST_SUB) && 请求地址对象.searchParams.get('host') === 'example.com' && 请求地址对象.searchParams.get('uuid') === '00000000-0000-4000-8000-000000000000' && 请求客户端标识.toLowerCase().includes('tunnel (https://github.com/' + 上游作者 + '/edge');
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
		const 运行配置 = await 读取config_JSON(环境绑定, 首选主机, 用户凭据标识, 请求客户端标识);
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
			// Reuse this one masked address selection for both local file conversions.
			if (typeof 环境绑定.保留转换输入 === 'function') 环境绑定.保留转换输入(订阅内容);
		} else { // 订阅转换
			const 订阅转换URL = `${运行配置.订阅转换配置.SUBAPI}/sub?target=${订阅类型}&url=${encodeURIComponent(请求地址对象.protocol + '//' + 请求地址对象.host + '/sub?target=mixed&token=' + 今日订阅转换后端专属TOKEN + '&cnIspCode=' + 识别运营商(传入请求) + (请求地址对象.searchParams.has('sub') && 请求地址对象.searchParams.get('sub') != '' ? `&sub=${请求地址对象.searchParams.get('sub')}` : ''))}&config=${encodeURIComponent(运行配置.订阅转换配置.SUBCONFIG)}&emoji=${运行配置.订阅转换配置.SUBEMOJI}&list=${运行配置.订阅转换配置.SUBLIST}&scv=${运行配置.跳过证书验证}&xudp=${运行配置.订阅转换配置.XUDP}&udp=${运行配置.订阅转换配置.UDP}&tls13=${运行配置.订阅转换配置.TLS13}&append_type=${运行配置.订阅转换配置.APPEND_TYPE}&sort=${运行配置.订阅转换配置.SORT}&expand=${运行配置.订阅转换配置.EXPAND}`;
			try {
				const 接收响应 = typeof 环境绑定.本地订阅转换 === 'function'
					? await 环境绑定.本地订阅转换(订阅转换URL)
					: await fetch(订阅转换URL, { headers: { 'User-Agent': 'Subconverter for ' + 订阅类型 + ' edge' + 'tunnel (https://github.com/' + 上游作者 + '/edge' + 'tunnel) Uid/0x' + 本机标识头 + ' Version/' + 数字版本号 } });
				if (接收响应.ok) {
					订阅内容 = await 接收响应.text();
					if (请求地址对象.searchParams.has('surge') || 小写客户端标识.includes('surge')) 订阅内容 = 修补策略客户端订阅(订阅内容, 请求地址对象.protocol + '//' + 请求地址对象.host + '/sub?token=' + 订阅TOKEN + '&surge', 运行配置);
				} else if (typeof 环境绑定.本地订阅转换 === 'function') {
					return new Response('本地订阅转换失败，请检查转换器、规则和节点。', { status: 502 });
				} else return new Response('订阅转换后端异常：' + 接收响应.statusText, { status: 接收响应.status });
			} catch (异常对象) {
				if (typeof 环境绑定.本地订阅转换 === 'function') return new Response('本地订阅转换不可用。', { status: 502 });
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
	return null;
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

export {
	请求优选API, 处理订阅请求
};
