'use strict';
/**
 * 把「派生字段」替换成官方值（只动指定字段，其余保持）
 *
 * 输入：scripts/data/derived-patch-2026.json
 *   { patches: [ { cityKey|name, field:'medical'|'housingFund', min, max, effectiveFrom, url, note } ] }
 *
 * 行为：
 *  - 旧值写入 history[n].previousValues，可审计可回退
 *  - 从 derivedFields 移除已补字段；fieldNotes 删除对应说明
 *  - 派生字段与待核项全部清空后，confidence 升为 official
 *  - 幂等：已经是指定值且无派生标记时跳过
 */
const fs = require('fs');
const path = require('path');

const PATCH = process.argv[2] || path.join(__dirname, 'data', 'derived-patch-2026.json');
const DIR = path.join(__dirname, '..', 'data', 'cities');

const patch = JSON.parse(fs.readFileSync(path.resolve(PATCH), 'utf8'));
const docs = {};
for (const f of fs.readdirSync(DIR)) {
  if (!f.endsWith('.json')) continue;
  const d = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  docs[d.cityKey] = d;
}
const short = n => String(n || '').replace(/(市|地区|自治州|盟)$/, '');
const byName = name => Object.values(docs).find(d => d.name === name || short(d.name) === short(name))
  || Object.values(docs).find(d => short(d.name).startsWith(name));

const ITEM = { medical: 'medical', housingFund: 'housingFund' };
const NOTE_KEYS = {
  medical: ['medical'],
  housingFund: ['housingFundMin', 'housingFundMax']
};

let applied = 0;
const skipped = [];
for (const p of patch.patches || []) {
  const doc = p.cityKey ? docs[p.cityKey] : byName(p.name);
  if (!doc) { skipped.push((p.cityKey || p.name) + ' 找不到城市'); continue; }
  const cur = doc.history && doc.history[0];
  if (!cur) { skipped.push(doc.cityKey + ' 无 history'); continue; }
  const item = ITEM[p.field];
  if (!item) { skipped.push(doc.cityKey + ' 未知字段 ' + p.field); continue; }
  if (!cur.bases[item]) cur.bases[item] = { min: null, max: null };

  const b = cur.bases[item];
  if (b.min === p.min && b.max === p.max && !(cur.fieldNotes || {})[p.field]) {
    skipped.push(doc.cityKey + ' 已是目标值');
    continue;
  }

  cur.previousValues = Object.assign({}, cur.previousValues, {
    [`${item}.min`]: b.min === undefined ? null : b.min,
    [`${item}.max`]: b.max === undefined ? null : b.max
  });
  b.min = p.min === undefined ? b.min : p.min;
  b.max = p.max === undefined ? b.max : p.max;

  // 清派生标记：只有 min/max 都拿到官方值才完全清掉
  const stillPartial = (b.min == null || b.max == null) && (p.max == null || p.min == null);
  cur.derivedFields = (cur.derivedFields || []).filter(x => x !== item);
  for (const k of NOTE_KEYS[p.field]) delete (cur.fieldNotes || {})[k];
  cur.fieldNotes = cur.fieldNotes || {};
  if (stillPartial) {
    cur.derivedFields.push(item === 'medical' ? 'medicalMax' : 'housingFundMax');
    cur.fieldNotes[item === 'medical' ? 'medicalMax' : 'housingFundMax'] =
      (p.note || '上限官方未公布') + '（派生）';
  }
  if (p.note) cur.fieldNotes[item + 'Source'] = p.note;

  cur.sources = (cur.sources || []).concat([{
    publisher: p.publisher || '官方通告',
    url: p.url || '',
    retrievedAt: patch.checkedAt || new Date().toISOString().slice(0, 10)
  }]);
  if (p.effectiveFrom && !cur.effectiveApprox) cur.effectiveFrom = p.effectiveFrom;

  const leftDerived = (cur.derivedFields || []).length;
  const leftNotes = Object.keys(cur.fieldNotes || {}).filter(k => !k.endsWith('Source')).length;
  if (!leftDerived && !leftNotes) cur.confidence = 'official';

  fs.writeFileSync(path.join(DIR, doc.cityKey + '.json'), JSON.stringify(doc, null, 2) + '\n');
  applied++;
}

console.log(`[patch-derived] 应用 ${applied} 条，跳过 ${skipped.length} 条`);
for (const s of skipped) console.log('  - ' + s);
