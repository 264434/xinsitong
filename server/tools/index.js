'use strict';

const fs = require('fs');
const path = require('path');
const engine = require('../../vendor/xinsitong/engine.js');
// 工具层自己保证真源已同步：否则「城市 key 校验」会误判扩城出来的城市（幂等，重复调用无副作用）
require('../rag/engineSync.js').apply();
const cityMap = require('./cityMap.js');

/**
 * 工具按目录自动发现：新增工具只要在 server/tools/ 放一个导出 { schema, run, level } 的文件即可，
 * 不用改本文件、也不用改 prompt.js（说明从 schema.function.description 自动生成）。
 * 辅助模块（cityMap 等）因为缺少 schema/run，会被自动跳过。
 */
const SKIP_FILES = new Set(['index.js', 'cityMap.js']);

function loadTools(dir) {
  const d = dir || __dirname;
  const list = [];
  let files = [];
  try {
    files = fs.readdirSync(d).filter(f => f.endsWith('.js') && !SKIP_FILES.has(f)).sort();
  } catch (e) {
    return list;
  }
  for (const f of files) {
    let mod;
    try {
      mod = require(path.join(d, f));
    } catch (e) {
      continue; // 辅助模块或坏文件：跳过，不影响其余工具
    }
    if (mod && mod.schema && mod.schema.function && typeof mod.run === 'function') list.push(mod);
  }
  return list;
}

const ALL = loadTools();

/**
 * 工具分级：只读 / 写本地 / 写外部系统。
 * 新增工具必须在这里标级别，漏标 dispatch 直接返回结构化错误（不静默放行）。
 */
const LEVELS = {
  calcSalary: 'readonly',
  calcProbation: 'readonly',
  calcBonus: 'readonly',
  calcOvertime: 'readonly',
  calcSeverance: 'readonly',
  lookupRule: 'readonly',
  lookupParams: 'readonly',
  readOffload: 'readonly',
  askUser: 'readonly',
  exportReport: 'write-local',
  exportToFeishu: 'write-external'
};

/** 写类工具的「一次对话」调用上限：防止模型循环导出 / 反复写偏好 */
const WRITE_LIMIT = { exportReport: 5, exportToFeishu: 3, rememberPref: 5 };
const runCounts = new Map();

/** 每次用户提问开始时清空计数，由 runAgent 调用 */
function beginRun() {
  runCounts.clear();
}

// 纯计算/查询类工具：同参数重复调用直接命中缓存，省掉一次上游往返
const CACHEABLE = new Set(['calcSalary', 'calcProbation', 'calcBonus', 'calcOvertime', 'calcSeverance', 'lookupParams']);
const CACHE_TTL_MS = Number(process.env.TOOL_CACHE_TTL_MS) || 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

function listSchemas() {
  return ALL.map(t => t.schema);
}

/**
 * 工具说明：从每个工具的 schema.function.description 自动生成一行，
 * 供 prompt 拼接使用——新增工具不必再改 prompt.js。
 */
function hintsText(maxLen) {
  const cap = maxLen || 26;
  return ALL.map(t => {
    const f = t.schema.function;
    let desc = String(f.description || '').replace(/\s+/g, ' ').trim();
    if (desc.length > cap) desc = desc.slice(0, cap) + '…';
    return '- ' + f.name + '：' + desc;
  }).join('\n');
}

function levelOf(name) {
  // 优先用工具文件自己声明的 level（新工具只加文件即可），回落到集中配置（兼容既有 11 个）
  const t = ALL.find(x => x.schema.function.name === name);
  if (t && t.level) return t.level;
  return LEVELS[name] || '';
}

/* ---------------- 参数清洗 ---------------- */

// 只清洗「路径语义」的参数；普通文本参数不碰，避免误伤
const PATH_PARAMS = new Set(['path', 'file', 'filename', 'dir', 'dirname', 'filepath', 'targetpath', 'outpath']);
const ABSOLUTE_PATH = /^([A-Za-z]:[\\/]|\\\\|\/)/;
const SENSITIVE = /(^|[\\/])(\.env($|\.)|\.git|keys?|secret|token|credential)/i;

function badArg(param, got, expected, hint) {
  return {
    error: '参数不合法：' + param,
    code: 'BAD_ARG',
    param,
    expected,
    got: String(got).slice(0, 80),
    hint
  };
}

/** @returns {object|null} 有问题返回结构化错误，没问题返回 null */
function sanitize(args) {
  const a = args || {};
  for (const k of Object.keys(a)) {
    if (!PATH_PARAMS.has(String(k).toLowerCase())) continue;
    const v = a[k];
    if (typeof v !== 'string' || !v) continue;
    if (ABSOLUTE_PATH.test(v)) {
      return badArg(k, v, '相对路径（不以盘符、/ 或 \\ 开头）', '去掉绝对路径，改用 data/ 下的相对位置');
    }
    if (v.includes('..')) {
      return badArg(k, v, '不允许 .. 穿越', '改用不含 .. 的路径');
    }
    if (SENSITIVE.test(v)) {
      return badArg(k, v, '不指向 .env / .git / 密钥目录', '不要访问配置与密钥目录');
    }
  }
  return null;
}

/** 数值参数兜底：负数/NaN 一律拒绝（评测里的错误路径用例靠这条守住口径） */
function sanitizeNumbers(args) {
  const a = args || {};
  for (const k of Object.keys(a)) {
    const v = a[k];
    if (typeof v !== 'number') continue;
    if (!Number.isFinite(v) || v < 0) {
      return badArg(k, v, '非负有限数', '金额、年限、比例都不接受负数；先和用户确认数值再算');
    }
  }
  return null;
}

/* ---------------- 城市 key 自愈 ---------------- */

/**
 * cityKey 自愈：模型有时传中文名或别名，而计算引擎只认真源 key。
 * 这里在工具层直接纠正，省掉「工具报错 → 模型再查一次 → 重算」的额外往返。
 */
function fixCityKey(args) {
  if (!args || !args.cityKey) return args;
  if (engine.CITIES[args.cityKey]) return args;
  const candidates = [args.cityKey, args.city].filter(Boolean);
  for (const c of candidates) {
    const k = cityMap.resolveCityKey(String(c));
    if (k && engine.CITIES[k]) return Object.assign({}, args, { cityKey: k, cityFixedFrom: String(c) });
  }
  // 中文长名（如「阿坝藏族羌族自治州」）再走一次参数索引
  try {
    const idx = require('../rag/paramsIndex.js');
    for (const c of candidates) {
      const hit = idx.findCity(String(c));
      if (hit && engine.CITIES[hit]) return Object.assign({}, args, { cityKey: hit, cityFixedFrom: String(c) });
    }
  } catch (e) {}
  return args;
}

function cacheKey(name, args) {
  const keys = Object.keys(args || {}).sort();
  const norm = {};
  for (const k of keys) norm[k] = args[k];
  return name + '|' + JSON.stringify(norm);
}

/**
 * 执行类准入闸门：execute 级工具（跑命令/跑用户脚本）必须有沙箱才允许调用。
 * 本项目没有沙箱，所以这条闸门的意义是：将来谁加了执行类工具，也不会静默生效。
 */
function guardLevel(name, level) {
  if (level !== 'execute') return null;
  if (process.env.SANDBOX_ENABLED === '1') return null;
  return {
    error: '该工具需要沙箱执行，当前未启用',
    code: 'TOOL_BLOCKED',
    param: 'tool',
    expected: 'SANDBOX_ENABLED=1 且已部署容器沙箱',
    got: name,
    hint: '改用只读/写本地工具；执行类能力需先有沙箱（L3 容器）再开放'
  };
}

/** 写类工具限额：返回结构化错误或 null（顺带计数） */
function guardWrite(name) {
  if (!WRITE_LIMIT[name]) return null;
  const used = runCounts.get(name) || 0;
  if (used >= WRITE_LIMIT[name]) {
    return {
      error: `本次对话已调用 ${name} ${used} 次，达到上限`,
      code: 'TOOL_LIMIT',
      param: 'tool',
      expected: `≤ ${WRITE_LIMIT[name]} 次`,
      got: used,
      hint: '直接用已有结果回答，不要再重复导出'
    };
  }
  runCounts.set(name, used + 1);
  return null;
}

function dispatch(name, args) {
  const t = ALL.find(x => x.schema.function.name === name);
  if (!t) throw new Error('未知 tool: ' + name);

  // 1) 分级：漏标级别一律拒绝，不静默放行（工具文件自带 level 或用集中配置）
  const level = levelOf(name);
  if (!level) {
    return {
      error: '工具未标注级别：' + name,
      code: 'NO_LEVEL',
      param: 'tool',
      expected: 'readonly | write-local | write-external（写在工具文件的 level 字段）',
      got: name,
      hint: '在这个工具文件里补 level 字段后再用'
    };
  }

  // 2) 执行类闸门：没有沙箱一律拒绝
  const blocked = guardLevel(name, level);
  if (blocked) return blocked;

  // 3) 写类工具的单次对话上限
  const limitErr = guardWrite(name);
  if (limitErr) return limitErr;

  // 4) 参数清洗：路径穿越/绝对路径/敏感目录
  const bad = sanitize(args);
  if (bad) return bad;

  const badNum = sanitizeNumbers(args);
  if (badNum) return badNum;

  const a = fixCityKey(args || {});

  // 4) 城市 key 仍不认识：给结构化错误 + 明确下一步，避免模型原地重试
  if (a.cityKey && !engine.CITIES[a.cityKey]) {
    return {
      error: '未知城市：' + a.cityKey,
      code: 'BAD_CITY',
      param: 'cityKey',
      expected: '真源城市 key，如 shenzhen / cn530100',
      got: String(a.cityKey),
      hint: '先用 lookupParams 查这个城市，拿到真源 key 后再算；不要自己拼拼音'
    };
  }

  const cacheable = CACHEABLE.has(name);
  const key = cacheable ? cacheKey(name, a) : '';

  if (cacheable) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return Object.assign({}, hit.result, { cached: true });
    }
  }

  const result = t.run(a);
  if (cacheable && result && !result.error) {
    cache.set(key, { at: Date.now(), result });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  return result;
}

function cacheStats() {
  return { size: cache.size, ttlMs: CACHE_TTL_MS };
}

function clearCache() {
  cache.clear();
}

module.exports = {
  listSchemas, hintsText, loadTools, dispatch, ALL, CACHEABLE, cacheStats, clearCache, fixCityKey,
  LEVELS, levelOf, guardLevel, WRITE_LIMIT, beginRun, sanitize, sanitizeNumbers, guardWrite
};
