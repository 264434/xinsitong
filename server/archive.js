'use strict';
/**
 * 压缩前存档：滚动摘要会就地压掉旧消息，压掉的原文必须先落盘。
 * 目的：日后要追「当时到底说了什么」时，还能查到，而不是只剩摘要。
 */
const fs = require('fs');
const path = require('path');

const DIR = process.env.ARCHIVE_DIR || path.join(__dirname, '..', 'data', 'archives');

function ensureDir() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {}
}

function validId(id) {
  return /^[A-Za-z0-9_-]{4,64}$/.test(String(id || ''));
}

/**
 * 存档一次压缩现场
 * @param {string} threadId
 * @param {object} payload { dropped, messages, memoResult? }
 * @returns {string|null} 文件路径；失败返回 null（绝不影响主流程）
 */
function save(threadId, payload) {
  try {
    if (!validId(threadId)) return null;
    ensureDir();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(DIR, threadId + '__' + stamp + '.json');
    fs.writeFileSync(file, JSON.stringify(Object.assign({ threadId, at: new Date().toISOString() }, payload || {})), 'utf8');
    return file;
  } catch (e) {
    return null;
  }
}

/** 列出某个会话的存档（时间倒序） */
function list(threadId) {
  try {
    return fs.readdirSync(DIR)
      .filter(f => f.startsWith(threadId + '__') && f.endsWith('.json'))
      .sort()
      .reverse();
  } catch (e) {
    return [];
  }
}

/** 读一份存档 */
function read(fileName) {
  try {
    if (!/^[A-Za-z0-9_-]{4,64}__[A-Za-z0-9_-]+\.json$/.test(String(fileName))) return null;
    return JSON.parse(fs.readFileSync(path.join(DIR, fileName), 'utf8'));
  } catch (e) {
    return null;
  }
}

/** 清理超过 N 天的存档（默认 30 天） */
function prune(days) {
  const maxAge = (Number(days) || 30) * 24 * 3600 * 1000;
  const now = Date.now();
  let removed = 0;
  try {
    for (const f of fs.readdirSync(DIR)) {
      const p = path.join(DIR, f);
      try {
        if (now - fs.statSync(p).mtimeMs > maxAge) { fs.unlinkSync(p); removed++; }
      } catch (e) {}
    }
  } catch (e) {}
  return removed;
}

module.exports = { DIR, save, list, read, prune };
