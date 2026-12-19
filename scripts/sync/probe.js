'use strict';
/**
 * 抓取 + 规范化 + 指纹
 * 目的：先判断「页面有没有变」，没变就一次 LLM 都不调。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RAW_DIR = path.join(__dirname, '..', '..', 'data', 'raw');

/** 去标签/脚本/样式，压缩空白；改版造成的空白与装饰差异不影响指纹 */
function normalize(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

/** 只保留含数字的句子：参数变更必然带数字，导航/栏目标题变化不带 */
function numericLines(text) {
  return String(text || '')
    .split(/[。；;！!\n]/)
    .map(s => s.trim())
    .filter(s => s.length > 4 && /\d/.test(s));
}

function fingerprint(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 32);
}

/** 抓页面 → { ok, text, hash, error } */
async function probe(url, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || 8000;
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  if (!/^https?:\/\//.test(String(url || ''))) return { ok: false, error: '非 http(s) 链接' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'xinsitong-harness/1.0 (policy param sync; contact: local)',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    const html = await res.text();
    const text = normalize(html);
    return { ok: true, text, hash: fingerprint(numericLines(text).join('|')) };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

/** 快照落盘，便于事后对比与人工复核 */
function saveSnapshot(cityKey, text) {
  const dir = path.join(RAW_DIR, cityKey);
  fs.mkdirSync(dir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, day + '.txt');
  fs.writeFileSync(file, text);
  return file;
}

module.exports = { normalize, numericLines, fingerprint, probe, saveSnapshot, RAW_DIR };
