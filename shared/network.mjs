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
	输出调试信息
} from './runtime.mjs';

function 有效数据长度(data) {
	if (!data) return 0;
	if (typeof data.byteLength === 'number') return data.byteLength;
	if (typeof data.length === 'number') return data.length;
	return 0;
}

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

export {
	创建请求TCP连接器, 建立认证中转连接, 建立中继出口连接, 建立封装流出口连接, 是数字主机地址,
	建立加密中转连接, 建立隧道中转连接, 安全层客户端, 拼接字节数据, 有效数据长度,
	数据转Uint8Array, 移除地址方括号, 等待任务并限制时长, DoH查询,
	是四段地址
};
