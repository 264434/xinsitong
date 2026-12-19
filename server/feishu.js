'use strict';
/**
 * 飞书文档最小客户端（零依赖，用内置 fetch）
 * - 取 tenant_access_token
 * - 在指定文件夹下创建 docx
 * - 按 Markdown 行写入文本 / 标题 / 列表块
 * 凭证来自 .env：FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_FOLDER_TOKEN
 */

const BASE = process.env.FEISHU_BASE_URL || 'https://open.feishu.cn';

function credentials() {
  const appId = process.env.FEISHU_APP_ID || process.env.LARK_APP_ID || '';
  const appSecret = process.env.FEISHU_APP_SECRET || process.env.LARK_APP_SECRET || '';
  const folder = process.env.FEISHU_FOLDER_TOKEN || '';
  return { appId, appSecret, folder };
}

function parseError(data, fallback) {
  if (data && data.msg) return data.msg + '（code ' + data.code + '）';
  return fallback || '飞书接口返回未知错误';
}

async function post(pathname, body, token) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {})
  });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw new Error(parseError(data, 'HTTP ' + res.status));
  if (data && typeof data.code === 'number' && data.code !== 0) {
    throw new Error(parseError(data));
  }
  return data || {};
}

async function getToken(appId, appSecret) {
  const data = await post('/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: appId,
    app_secret: appSecret
  });
  const token = data.tenant_access_token || (data.data && data.data.tenant_access_token);
  if (!token) throw new Error('未取到 tenant_access_token，请检查 App ID / Secret');
  return token;
}

/* ---------------- Markdown → 飞书块 ---------------- */

const T = {
  text: 2, h1: 3, h2: 4, h3: 5, bullet: 12, ordered: 13, quote: 15
};
const KEY = { 2: 'text', 3: 'heading1', 4: 'heading2', 5: 'heading3', 12: 'bullet', 13: 'ordered', 15: 'quote' };

function textBlock(blockType, content) {
  return {
    block_type: blockType,
    [KEY[blockType]]: { elements: [{ text_run: { content: String(content).slice(0, 1800) } }] }
  };
}

function strip(s) {
  return String(s)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1（$2）')
    .trim();
}

function toBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let inCode = false;

  for (const raw of lines) {
    const t = raw.trim();

    if (/^```/.test(t)) { inCode = !inCode; continue; }

    if (inCode) {
      if (t) blocks.push(textBlock(T.text, t));
      continue;
    }
    if (!t) continue;

    let m;
    if ((m = t.match(/^(#{1,6})\s+(.+)$/))) {
      const lvl = m[1].length;
      blocks.push(textBlock(lvl === 1 ? T.h1 : lvl === 2 ? T.h2 : T.h3, strip(m[2])));
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(t)) continue;
    if (/^\|.*\|$/.test(t)) {
      // 表格不建块，压成一行文本保留信息
      if (/^\|?\s*:?-{2,}/.test(t)) continue;
      const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => strip(c)).filter(Boolean);
      if (cells.length) blocks.push(textBlock(T.text, cells.join(' · ')));
      continue;
    }
    if ((m = raw.match(/^\s*[-*+]\s+(.+)$/))) { blocks.push(textBlock(T.bullet, strip(m[1]))); continue; }
    if ((m = raw.match(/^\s*\d+[.)]\s+(.+)$/))) { blocks.push(textBlock(T.ordered, strip(m[1]))); continue; }
    if ((m = t.match(/^>\s*(.+)$/))) { blocks.push(textBlock(T.quote, strip(m[1]))); continue; }

    blocks.push(textBlock(T.text, strip(t)));
  }
  return blocks;
}

/**
 * 创建飞书文档并写入内容
 * @returns {Promise<{ok:true, title, documentId, url, blocks}>}
 */
async function createDoc(title, markdown) {
  if (typeof fetch !== 'function') {
    throw new Error('当前 Node 版本不支持 fetch，请升级到 Node 18+');
  }
  const { appId, appSecret, folder } = credentials();
  if (!appId || !appSecret) {
    const err = new Error('未配置飞书应用，请在 .env 填写 FEISHU_APP_ID / FEISHU_APP_SECRET');
    err.code = 'NO_CREDENTIALS';
    throw err;
  }

  const token = await getToken(appId, appSecret);

  const body = { title: String(title || '薪事通薪酬报告').slice(0, 200) };
  if (folder) body.folder_token = folder;
  const created = await post('/open-apis/docx/v1/documents', body, token);

  const doc = (created.data && created.data.document) || {};
  const documentId = doc.document_id || (created.data && created.data.document_id);
  if (!documentId) throw new Error('文档已提交但未返回 document_id');

  const blocks = toBlocks(markdown);
  // 飞书单次最多 50 个块，分批插入；index 递增保证顺序
  let index = 0;
  for (let i = 0; i < blocks.length; i += 50) {
    const chunk = blocks.slice(i, i + 50);
    await post(
      '/open-apis/docx/v1/documents/' + documentId + '/blocks/' + documentId + '/children',
      { children: chunk, index },
      token
    );
    index += chunk.length;
  }

  return {
    ok: true,
    title: body.title,
    documentId,
    url: 'https://feishu.cn/docx/' + documentId,
    blocks: blocks.length
  };
}

module.exports = { createDoc, toBlocks, credentials };
