/**
 * 政策知识库关键词倒排索引
 * rules.js 只有 9 条，每条都很短，不引向量库，用 n-gram + 字符倒排即可。
 */
'use strict';

const policy = require('../../vendor/xinsitong/rules.js');

// 每条政策的关键词（人工标注比自动切词稳）
const KEYWORDS = {
  'social-insurance-law-60': ['社保', '社会保险', '缴费基数', '低基数', '足额', '缴纳', '五险一金'],
  'housing-fund-16':         ['公积金', '住房公积金', '缴存比例', '5%', '下限'],
  'labor-contract-19':       ['试用期', '合同期限', '试用期长度', '法定上限', '几个月'],
  'labor-contract-20':        ['试用期工资', '80%', '百分之八十', '最低工资', '八折'],
  'labor-law-44':             ['加班费', '加班', '1.5', '2倍', '3倍', '工作日加班', '休息日加班', '法定节假日加班'],
  'labor-contract-47':        ['离职补偿', '经济补偿', 'N', 'N+1', '工作年限', '社平工资三倍', '封顶'],
  'labor-contract-87':        ['违法解除', '2N', '赔偿金', '辞退'],
  'tax-law-6':                ['个税', '个人所得税', '专项附加扣除', '应纳税所得额', '起征点', '6万'],
  'bonus-2023-30':            ['年终奖', '单独计税', '并入综合所得', '临界点', '36000', '144000', '300000']
};

function searchByKeyword(kw) {
  if (!kw) return [];
  const k = String(kw).trim().toLowerCase();
  if (!k) return [];
  const hits = new Set();
  for (const [ruleId, words] of Object.entries(KEYWORDS)) {
    for (const w of words) {
      const wl = w.toLowerCase();
      if (wl && (k.includes(wl) || wl.includes(k))) {
        hits.add(ruleId);
        break;
      }
    }
  }
  return Array.from(hits);
}

function getRule(ruleId) {
  return policy.get(ruleId);
}

function listAll() {
  return policy.RULES;
}

module.exports = { searchByKeyword, getRule, listAll, KEYWORDS };
