'use strict';
/**
 * 大输出卸载：工具结果太长时不销毁，落文件，上下文只留「id + 预览 + 长度」。
 * 与「截断」的区别：截断丢信息，卸载可以回读。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = process.env.OFFLOAD_DIR || path.join(__dirname, '..', 'data', 'offload');
const PREVIEW_CHARS = 300;

function ensureDir() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {}
}

function validId(id) {
  return /^of_[a-f0-9]{8,32}$/.test(String(id || ''));
}

/** 内容哈希做 id：同样内容重复卸载只占一份 */
function idOf(text) {
  return 'of_' + crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 16);
}

/**
 * 卸载一段文本
 * @returns {{id:string, chars:number, preview:string}|null} 写盘失败返回 null（调用方退化截断）
 */
function put(content, meta) {
  try {
    const text = String(content == null ? '' : content);
    ensureDir();
    const id = idOf(text);
    const file = path.join(DIR, id + '.json');
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify({
        id,
        chars: text.length,
        at: new Date().toISOString(),
        meta: meta || {},
        text
      }), 'utf8');
    }
    return { id, chars: text.length, preview: text.slice(0, PREVIEW_CHARS) };
  } catch (e) {
    return null;
  }
}

/**
 * 分片回读
 * @param {string} id
 * @param {number} offset 起始字符（默认 0）
 * @param {number} limit  最多返回字符数（默认 4000，上限 20000）
 */
function get(id, offset, limit) {
  if (!validId(id)) return { error: 'id 不合法（应形如 of_xxxxxxxx）' };
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.min(20000, Math.max(1, Number(limit) || 4000));
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, id + '.json'), 'utf8'));
    const text = String(j.text || '');
    const slice = text.slice(off, off + lim);
    return {
      id,
      total: text.length,
      offset: off,
      next: off + slice.length < text.length ? off + slice.length : null,
      text: slice
    };
  } catch (e) {
    return { error: '没有找到这段被卸载的内容：' + id };
  }
}

/** 清理超过 N 天的卸载文件（默认 3 天） */
function prune(days) {
  const maxAge = (Number(days) || 3) * 24 * 3600 * 1000;
  const now = Date.now();
  let removed = 0;
  try {
    for (const f of fs.readdirSync(DIR)) {
      if (!f.endsWith('.json')) continue;
      const p = path.join(DIR, f);
      try {
        if (now - fs.statSync(p).mtimeMs > maxAge) { fs.unlinkSync(p); removed++; }
      } catch (e) {}
    }
  } catch (e) {}
  return removed;
}

module.exports = { DIR, PREVIEW_CHARS, put, get, prune, idOf, validId };
