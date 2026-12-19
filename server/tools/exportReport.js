'use strict';
/**
 * 导出报告到本地：把 Agent 的 Markdown 结论渲染成一个自包含 HTML 文件，
 * 存到 data/exports/ 下，通过 /exports/<file> 提供下载/打开链接。
 */
const fs = require('fs');
const path = require('path');

const OUT_DIR = process.env.EXPORT_DIR || path.join(__dirname, '..', '..', 'data', 'exports');

const schema = {
  type: 'function',
  function: {
    name: 'exportReport',
    description: '把本次对话得出的薪酬结论导出为可下载、可打印的本地 HTML 报告。用户说「导出」「生成报告」「存一份」「下载」时必须调用本工具，不要让用户自己复制。markdown 传完整报告内容（含标题、关键数字、风险点）。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '报告标题，如「杭州 22K offer 到手测算」' },
        markdown: { type: 'string', description: '报告正文，Markdown 格式，可含标题、列表、表格' }
      },
      required: ['title', 'markdown']
    }
  }
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
  ));
}

function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

// 轻量 Markdown → HTML：覆盖报告常用的标题/列表/表格/代码/引用
function mdToHtml(src) {
  const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
  let out = '';
  let list = null;
  let table = null;
  let i = 0;

  const closeList = () => {
    if (list) { out += list === 'ul' ? '</ul>' : '</ol>'; list = null; }
  };
  const flushTable = () => {
    if (!table) return;
    const rows = table;
    table = null;
    let body = rows.slice();
    let head = '';
    if (body.length > 1 && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(body[1])) {
      head = body.shift();
      body.shift();
    }
    const cells = (line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    out += '<table>';
    if (head) out += '<thead><tr>' + cells(head).map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead>';
    out += '<tbody>' + body.map(r => '<tr>' + cells(r).map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody>';
    out += '</table>';
  };

  while (i < lines.length) {
    const raw = lines[i];
    const t = raw.trim();

    // 代码块
    if (/^```/.test(t)) {
      closeList(); flushTable();
      const lang = t.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { buf.push(lines[i]); i++; }
      i++;
      out += '<pre' + (lang ? ' data-lang="' + esc(lang) + '"' : '') + '><code>' + esc(buf.join('\n')) + '</code></pre>';
      continue;
    }

    if (!t) { closeList(); flushTable(); i++; continue; }

    if (/^\|.*\|$/.test(t)) { closeList(); (table = table || []).push(t); i++; continue; }
    flushTable();

    let m;
    if ((m = t.match(/^(#{1,6})\s+(.+)$/))) {
      closeList();
      const lvl = Math.min(6, m[1].length + 1); // h1 留给报告标题，正文从 h2 起
      out += '<h' + lvl + '>' + inline(m[2]) + '</h' + lvl + '>';
      i++; continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(t)) { closeList(); out += '<hr>'; i++; continue; }
    if ((m = raw.match(/^\s*[-*+]\s+(.+)$/))) {
      if (list !== 'ul') { closeList(); out += '<ul>'; list = 'ul'; }
      out += '<li>' + inline(m[1]) + '</li>'; i++; continue;
    }
    if ((m = raw.match(/^\s*(\d+)[.)]\s+(.+)$/))) {
      if (list !== 'ol') { closeList(); out += '<ol>'; list = 'ol'; }
      out += '<li>' + inline(m[2]) + '</li>'; i++; continue;
    }
    if ((m = t.match(/^&gt;\s*(.+)$/)) || (m = t.match(/^>\s*(.+)$/))) {
      closeList(); out += '<blockquote>' + inline(m[1]) + '</blockquote>'; i++; continue;
    }

    closeList();
    out += '<p>' + inline(t) + '</p>';
    i++;
  }
  closeList();
  flushTable();
  return out;
}

function pageTemplate(title, body, stamp) {
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
  '<title>' + esc(title) + '</title>\n' +
  '<style>\n' +
  ':root{--ink:#16181d;--ink2:#3d4450;--muted:#6b7280;--line:#e5e7eb;--accent:#1f6feb;--bg:#fff;}\n' +
  '*{box-sizing:border-box;}\n' +
  'body{margin:0;padding:56px 24px 72px;background:#f6f7f9;color:var(--ink);' +
  'font:15px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}\n' +
  '.sheet{max-width:760px;margin:0 auto;background:var(--bg);padding:48px 56px 56px;border-radius:14px;' +
  'box-shadow:0 1px 2px rgba(16,21,26,.06),0 18px 44px -28px rgba(16,21,26,.28);}\n' +
  '.brand{display:flex;align-items:center;gap:8px;font-size:11px;letter-spacing:.16em;' +
  'text-transform:uppercase;color:var(--muted);font-weight:700;margin-bottom:18px;}\n' +
  '.brand i{width:8px;height:8px;border-radius:50%;background:var(--accent);display:inline-block;}\n' +
  'h1{font-size:26px;line-height:1.35;margin:0 0 6px;letter-spacing:-.01em;}\n' +
  '.stamp{font-size:12px;color:var(--muted);margin:0 0 30px;}\n' +
  'h2{font-size:18px;margin:32px 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line);}\n' +
  'h3{font-size:15.5px;margin:24px 0 8px;}\n' +
  'p{margin:10px 0;color:var(--ink2);}\n' +
  'ul,ol{margin:10px 0;padding-left:22px;color:var(--ink2);}\n' +
  'li{margin:5px 0;}\n' +
  'strong{color:var(--ink);font-weight:650;}\n' +
  'code{background:#f1f3f5;border-radius:4px;padding:1px 5px;font-size:13px;' +
  'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}\n' +
  'pre{background:#f6f7f9;border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow:auto;}\n' +
  'pre code{background:none;padding:0;font-size:12.5px;}\n' +
  'blockquote{margin:12px 0;padding:8px 14px;border-left:3px solid var(--line);color:var(--muted);}\n' +
  'hr{border:0;border-top:1px solid var(--line);margin:26px 0;}\n' +
  'table{width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;}\n' +
  'th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;}\n' +
  'th{background:#f6f7f9;font-weight:650;color:var(--ink);}\n' +
  'a{color:var(--accent);text-decoration:none;}\n' +
  '.foot{margin-top:36px;padding-top:14px;border-top:1px solid var(--line);font-size:11.5px;color:var(--muted);}\n' +
  '@media print{body{background:#fff;padding:0;}.sheet{box-shadow:none;border-radius:0;padding:0;max-width:none;}}\n' +
  '</style>\n</head>\n<body>\n<div class="sheet">\n' +
  '<div class="brand"><i></i>薪事通 · 薪酬测算报告</div>\n' +
  '<h1>' + esc(title) + '</h1>\n' +
  '<p class="stamp">生成时间 ' + esc(stamp) + '</p>\n' +
  body + '\n' +
  '<div class="foot">本报告由薪事通 Agent 自动生成，结果仅供参考，不构成法律或税务意见。</div>\n' +
  '</div>\n</body>\n</html>\n';
}

function slugify(title) {
  const base = String(title || 'report')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/[^\w\u4e00-\u9fa5-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return (base || 'report').slice(0, 40);
}

function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes());
}

function run(args) {
  const title = String(args.title || '薪酬测算报告').trim();
  let markdown = String(args.markdown || '').trim();
  if (!markdown) return { error: 'markdown 不能为空，请把报告正文一起传入' };
  // 正文自带的第一个 H1 与报告标题重复，去掉
  markdown = markdown.replace(/^#\s+[^\n]*\n?/, '').trim();

  const stamp = stampNow();
  const html = pageTemplate(title, mdToHtml(markdown), stamp);
  const fname = slugify(title) + '-' + Date.now() + '.html';

  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, fname), html, 'utf8');
  } catch (e) {
    return { error: '写入报告失败：' + (e && e.message || e) };
  }

  return {
    ok: true,
    title,
    file: fname,
    url: '/exports/' + encodeURIComponent(fname),
    bytes: Buffer.byteLength(html, 'utf8'),
    note: '报告已生成，点击链接即可在线查看或打印为 PDF。'
  };
}

module.exports = { schema, run };
