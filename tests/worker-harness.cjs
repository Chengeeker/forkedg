// GPL-2.0; see ../LICENSE. Adapts the local Worker tests to the shipped entrypoint.
// The obfuscated entrypoint keeps a neutral, opt-in internal test surface because
// several regression tests exercise crypto and stream helpers directly.
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');

const slotByApiName = {
  格式化用户标识: 'a', 编码带密钥文本: 'b', 解码带密钥文本: 'c', 计算认证摘要: 'd',
  获取UUID字节: 'e', 解析魏烈思请求: 'f', 获取SOCKS5账号: 'g', 获取代理默认端口: 'h',
  反代参数获取: 'i', 构造安全层记录: 'j', 安全层记录解析器: 'k', 构造握手消息: 'l',
  握手消息解析器: 'm', 执行流式认证加密: 'n', 执行流式认证解密: 'o', 导入分组认证密钥: 'p',
  执行分组认证加密: 'q', 执行分组认证解密: 'r', 构造中继消息属性: 's', 构造中继消息: 't',
  获取传输协议配置: 'u', 获取本机标识: 'v', 计算双重摘要: 'w', 解码WS早期数据: 'x',
  创建Grain收纳器: 'y', 创建下行Grain发送器: 'z', 桥接下行数据流: 'A', 创建上行写入队列: 'B',
  创建上行Grain合包流: 'C', 失效TCP连接世代: 'D', 获取配置存储: 'E',
  处理WS请求: 'R', 处理gRPC请求: 'G', 处理叉HTTP请求: 'X', 转发字节流: 'F',
};
const writableNames = new Set(['处理WS请求', '处理gRPC请求', '处理叉HTTP请求', '转发字节流']);

function workerScriptSource(file = process.env.WORKER_UNDER_TEST || '_worker.js') {
  let source = fs.readFileSync(file, 'utf8');
  if (source.includes('export default {')) return source.replace('export default {', 'globalThis.worker = {');
  const match = source.match(/export\s*\{\s*([\w$]+)\s+as\s+default\s*\};?\s*$/);
  if (!match) throw new Error('Unrecognized Worker export shape in ' + file);
  return source.slice(0, match.index) + '\nglobalThis.worker=' + match[1] + ';';
}

function workerApi(context) {
  const raw = context.__WT__;
  if (!raw) throw new Error('Worker test surface is not enabled');
  const api = {};
  for (const [name, slot] of Object.entries(slotByApiName)) {
    if (!(slot in raw)) throw new Error('Worker test surface is missing slot ' + slot);
    Object.defineProperty(api, name, writableNames.has(name)
      ? {enumerable: true, get: () => raw[slot], set: value => { raw[slot] = value; }}
      : {enumerable: true, get: () => raw[slot]});
  }
  return api;
}

function evaluateWorker(context, file = process.env.WORKER_UNDER_TEST || '_worker.js', suffix = '') {
  context.__WT_ENABLE__ = true;
  vm.runInContext(workerScriptSource(file) + suffix, context, {filename: file});
  return {worker: context.worker, api: workerApi(context)};
}

module.exports = {workerScriptSource, workerApi, evaluateWorker};
