'use strict';
/**
 * 结构化槽位：把「用户已经说清楚的 offer 参数」存成字段，
 * 每轮只注入这份状态，而不是让模型从长历史里重新抠。
 * 数据来源是工具入参（结构化、可信），不依赖模型自觉。
 */
const engine = require('../vendor/xinsitong/engine.js');

const WHITELIST = [
  'cityKey', 'grossMonthly', 'socialBase', 'hfRate', 'specialDeductionMonthly',
  'bonusAmount', 'bonusMonths', 'probationRatio', 'months', 'overtimeHours'
];

const LABEL = {
  cityKey: '城市',
  grossMonthly: '月薪',
  socialBase: '社保基数',
  hfRate: '公积金',
  specialDeductionMonthly: '专项附加扣除',
  bonusAmount: '年终奖',
  bonusMonths: '年终奖月数',
  probationRatio: '试用期折扣',
  months: '年限月数',
  overtimeHours: '加班时长'
};

const MONEY = new Set(['grossMonthly', 'socialBase', 'specialDeductionMonthly', 'bonusAmount']);
const RATE = new Set(['hfRate', 'probationRatio']);

function cityName(key) {
  const c = engine.CITIES && engine.CITIES[key];
  return (c && c.name) || key;
}

function fmtValue(k, v) {
  if (v == null || v === '') return '';
  if (k === 'cityKey') return cityName(String(v));
  if (MONEY.has(k)) return Number(v).toLocaleString('zh-CN') + ' 元';
  if (RATE.has(k)) {
    const n = Number(v);
    return (n <= 1 ? Math.round(n * 100) : n) + '%';
  }
  if (k === 'bonusMonths') return v + ' 个月';
  return String(v);
}

function create() {
  const state = Object.create(null);
  return {
    state,
    /** 从一次工具调用里吸收已知字段 */
    merge(args) {
      if (!args || typeof args !== 'object') return state;
      for (const k of WHITELIST) {
        if (args[k] !== undefined && args[k] !== null && args[k] !== '') state[k] = args[k];
      }
      return state;
    },
    /** 渲染成一段紧凑状态，供 system 尾部注入；空状态返回 '' */
    render() {
      const parts = [];
      for (const k of WHITELIST) {
        if (state[k] === undefined) continue;
        const v = fmtValue(k, state[k]);
        if (v) parts.push(LABEL[k] + '=' + v);
      }
      if (!parts.length) return '';
      return '【已确定参数】' + parts.join('｜') +
        '\n以上为用户已提供的信息，不要再重复追问；若用户给出新值，以新值为准。';
    }
  };
}

module.exports = { create, WHITELIST, LABEL };
