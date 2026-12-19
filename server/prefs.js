'use strict';
/**
 * 用户偏好：单用户、单文件（data/prefs.json）。
 * 只解决一件事：同一用户反复被问「按最低基数还是实际工资」。
 * 偏好只进「动态尾部」，绝不进静态前缀（否则上游缓存失效）。
 */

const fs = require('fs');
const path = require('path');

const DIR = process.env.PREFS_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'prefs.json');

const LABELS = {
  socialBaseMode: { min: '按最低基数缴社保', actual: '按实际工资缴社保', max: '按封顶上限缴社保' },
  style: { concise: '回答简洁（先结论后数字）', detailed: '回答详细（补充计算过程）' }
};

const ALLOWED = {
  socialBaseMode: ['min', 'actual', 'max'],
  style: ['concise', 'detailed'],
  housingFundRate: 'rate',
  city: 'string'
};

function load() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? j : {};
  } catch (e) {
    return {};
  }
}

function validate(patch) {
  if (!patch || typeof patch !== 'object') return '偏好内容必须是对象';
  for (const k of Object.keys(patch)) {
    const rule = ALLOWED[k];
    if (!rule) return '不支持的偏好项：' + k + '（可用：' + Object.keys(ALLOWED).join(' / ') + '）';
    const v = patch[k];
    if (Array.isArray(rule)) {
      if (!rule.includes(v)) return k + ' 只能是 ' + rule.join(' / ') + '，收到 ' + JSON.stringify(v);
    } else if (rule === 'rate') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 0.24) return k + ' 应是 0~0.24 之间的小数（如 0.05 表示 5%）';
      patch[k] = n;
    } else if (typeof v !== 'string' || !v.trim()) {
      return k + ' 应是非空字符串';
    }
  }
  return '';
}

function save(patch) {
  const bad = validate(patch);
  if (bad) return { error: bad, code: 'BAD_PREF' };
  const next = Object.assign(load(), patch, { updatedAt: new Date().toISOString() });
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, FILE); // 原子替换，避免写一半被读到
  } catch (e) {
    return { error: '偏好写入失败：' + (e.message || e), code: 'PREF_IO' };
  }
  return { ok: true, saved: patch, prefs: next };
}

/** 给模型的动态提示；没有偏好时返回空串（不占 token） */
function hint() {
  const p = load();
  const parts = [];
  if (p.socialBaseMode && LABELS.socialBaseMode[p.socialBaseMode]) {
    parts.push('默认' + LABELS.socialBaseMode[p.socialBaseMode] + '（用户明确说了别的档位才改）');
  }
  if (typeof p.housingFundRate === 'number') {
    parts.push('公积金默认比例 ' + Math.round(p.housingFundRate * 1000) / 10 + '%');
  }
  if (p.style && LABELS.style[p.style]) parts.push(LABELS.style[p.style]);
  if (p.city) parts.push('常用城市 ' + p.city);
  if (!parts.length) return '';
  return '【用户偏好】' + parts.join('；') + '。';
}

function reset() {
  try { fs.unlinkSync(FILE); } catch (e) {}
}

module.exports = { load, save, hint, reset, validate, FILE, DIR, ALLOWED };
