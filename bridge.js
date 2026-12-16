/**
 * Bridge：把 Agent tool 调用的 args / result 回写到薪事通原 UI 的 input 字段，
 * 然后触发原 renderAll() 刷新所有 tab。
 *
 * 约定：本文件不依赖任何框架，直接操作 DOM；所有函数都防御式编程，
 * 找不到元素时静默跳过（避免破坏原页面）。
 */
'use strict';

function setVal(id, v) {
  const el = document.getElementById(id);
  if (!el || v == null) return;
  el.value = v;
  // 原版 app.js 靠 input/change 事件触发 renderAll，直接赋值不会重算
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function setChecked(id, v) {
  const el = document.getElementById(id);
  if (!el) return;
  el.checked = !!v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function refresh() {
  if (window.__xinsitong && typeof window.__xinsitong.renderAll === 'function') {
    window.__xinsitong.renderAll();
  }
}

function switchView(name) {
  if (window.__xinsitong && typeof window.__xinsitong.switchView === 'function') {
    window.__xinsitong.switchView(name);
  } else {
    const tab = document.querySelector('.tab[data-view="' + name + '"]');
    if (tab) tab.click();
  }
}

/**
 * calcSalary → 算一算 tab
 */
function applyCalc(args) {
  if (!args) return;
  if (args.cityKey) setVal('city', args.cityKey);
  if (args.grossMonthly != null) setVal('gross', args.grossMonthly);
  if (args.hfRate != null) setVal('hfRate', args.hfRate);
  if (args.specialDeductionMonthly != null) setVal('special', args.specialDeductionMonthly);
  if (args.socialBase != null && args.socialBase !== '') {
    setChecked('autoBase', false);
    setVal('socialBase', args.socialBase);
  } else {
    setChecked('autoBase', true);
  }
  switchView('calc');
  refresh();
}

/**
 * calcProbation → 比一比 tab（试用期）
 */
function applyProbation(args) {
  if (!args) return;
  if (args.cityKey) setVal('city', args.cityKey); // 城市跟随算一算
  if (args.grossMonthly != null) setVal('pWage', args.grossMonthly);
  if (args.probationMonths != null) setVal('pMonths', args.probationMonths);
  if (args.probationRate != null) setVal('pRate', args.probationRate);
  if (args.contractYears != null) setVal('pContract', args.contractYears);
  switchView('compare');
  refresh();
}

/**
 * calcBonus → 比一比 tab（年终奖）
 */
function applyBonus(args) {
  if (!args) return;
  if (args.cityKey) setVal('city', args.cityKey);
  if (args.grossMonthly != null) setVal('bWage', args.grossMonthly);
  if (args.annualBonus != null) setVal('bBonus', args.annualBonus);
  if (args.specialDeductionMonthly != null) setVal('bSpecial', args.specialDeductionMonthly);
  switchView('compare');
  refresh();
}

/**
 * calcOvertime → 比一比 tab（加班费）
 */
function applyOvertime(args) {
  if (!args) return;
  if (args.monthlyWage != null) setVal('oWage', args.monthlyWage);
  if (args.weekdayHours != null) setVal('oWeekday', args.weekdayHours);
  if (args.restDayHours != null) setVal('oRest', args.restDayHours);
  if (args.holidayHours != null) setVal('oHoliday', args.holidayHours);
  switchView('compare');
  refresh();
}

/**
 * calcSeverance → 查风险 tab（离职补偿）
 */
function applySeverance(args) {
  if (!args) return;
  if (args.cityKey) setVal('city', args.cityKey);
  if (args.monthlyWage != null) setVal('sWage', args.monthlyWage);
  if (args.years != null) setVal('sYears', args.years);
  if (args.type) setVal('sType', args.type);
  switchView('risk');
  refresh();
}

/**
 * 总入口：按 tool name 分发
 */
function applyFromTool(name, args) {
  switch (name) {
    case 'calcSalary':     return applyCalc(args);
    case 'calcProbation':  return applyProbation(args);
    case 'calcBonus':      return applyBonus(args);
    case 'calcOvertime':   return applyOvertime(args);
    case 'calcSeverance':  return applySeverance(args);
    default: return; // lookupRule 等不需要回写 UI
  }
}

window.__bridge = {
  applyFromTool,
  applyCalc,
  applyProbation,
  applyBonus,
  applyOvertime,
  applySeverance,
  switchView,
  refresh
};
