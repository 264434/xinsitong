/* 薪事通 · 交互与渲染 */

(function () {
  'use strict';

  var E = window.SalaryEngine;
  var R = window.PolicyRules;
  var C = window.SalaryCases;

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    calc: null,
    probation: null,
    bonus: null,
    overtime: null,
    severance: null,
    touched: { probation: false, bonus: false, overtime: false, severance: false },
    view: 'calc'
  };

  var FONT_CITIES = ['beijing', 'shanghai', 'guangzhou', 'shenzhen', 'foshan', 'hangzhou', 'nanjing'];
  var CITY_ORDER = ['beijing', 'shanghai', 'tianjin', 'chongqing',
    'guangzhou', 'shenzhen', 'foshan', 'dongguan', 'zhuhai', 'zhongshan',
    'hangzhou', 'ningbo', 'wenzhou',
    'nanjing', 'suzhou', 'wuxi', 'changzhou',
    'hefei', 'wuhan', 'chengdu', 'xian', 'changsha', 'zhengzhou', 'fuzhou', 'xiamen', 'qingdao', 'dalian'];
  // 预建 key→city 映射，renderCitySelect 里 O(1) 查找
  var _CITY_KEY_OF = {};
  Object.keys(E.CITIES).forEach(function (k) { _CITY_KEY_OF[E.CITIES[k]] = k; });

  function fmt(n) {
    return (Number(n) || 0).toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('zh-CN');
  }

  function pct(n) {
    return (Number(n) || 0).toFixed(1) + '%';
  }

  /* ---------- 依据与风险 ---------- */

  function ruleHtml(ruleId) {
    var rule = R.get(ruleId);
    if (!rule) return '';
    return '<details><summary>政策依据</summary><div class="rule">' +
      '<b>' + rule.name + '</b> ' + rule.clause + '<br>' +
      rule.excerpt + '<br>' +
      '<span class="src">生效：' + rule.effective + ' · 来源：' + rule.source + '</span>' +
      '</div></details>';
  }

  function riskHtml(k) {
    var tag = k.level === 'high' ? '重点' : (k.level === 'warn' ? '注意' : '提示');
    return '<div class="risk ' + k.level + '">' +
      '<div class="t"><span class="tag">' + tag + '</span>' + k.title + '</div>' +
      '<div class="d">' + k.detail + '</div>' +
      (k.impact > 0 ? '<span class="impact">年影响约 ¥' + fmt(k.impact) + '</span>' : '') +
      ruleHtml(k.ruleId) +
      '</div>';
  }

  function sortRisks(list) {
    var order = { high: 0, warn: 1, info: 2 };
    return list.slice().sort(function (a, b) {
      return (order[a.level] || 9) - (order[b.level] || 9);
    });
  }

  function allRisks() {
    var out = [];
    if (state.calc) out = out.concat(state.calc.risks);
    if (state.probation) out = out.concat(state.probation.checks);
    if (state.bonus) out = out.concat(state.bonus.alerts);
    return sortRisks(out);
  }

  /* ---------- 算一算 ---------- */

  function readCalcInput() {
    var input = {
      cityKey: $('city').value,
      grossMonthly: $('gross').value,
      hfRate: Number($('hfRate').value),
      specialDeductionMonthly: $('special').value
    };
    if (!$('autoBase').checked) input.socialBase = $('socialBase').value;
    return input;
  }

  function chartSvg(months) {
    var W = 336, H = 100, base = 80;
    var max = 0;
    months.forEach(function (m) { if (m.tax > max) max = m.tax; });
    if (max <= 0) max = 1;

    var bars = '';
    months.forEach(function (m, i) {
      var h = Math.max(2, m.tax / max * (base - 12));
      var x = 12 + i * 26.5;
      bars += '<rect class="bar" x="' + x + '" y="' + (base - h).toFixed(1) +
        '" width="15" height="' + h.toFixed(1) + '" rx="2"></rect>';
      if (i === 0 || i === 5 || i === 11) {
        bars += '<text x="' + (x + 7.5) + '" y="' + (base + 13) + '" text-anchor="middle">第' +
          m.month + '月</text>';
      }
    });

    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="全年个税逐月变化">' +
      '<line class="axis" x1="8" y1="' + base + '" x2="' + (W - 8) + '" y2="' + base + '"></line>' +
      bars + '</svg>';
  }

  function renderCalc() {
    var r = E.compute(readCalcInput());
    state.calc = r;
    var s = r.summary;

    $('netFirst').textContent = fmt(s.firstMonthNet);
    $('netAvg').textContent = '¥' + fmt(s.avgNet);
    $('taxYear').textContent = '¥' + fmt(s.yearTax);
    $('costYear').textContent = '¥' + fmt(s.employerCostYear);
    $('grossEcho').textContent = fmt(r.input.gross);

    var netPct = s.yearGross > 0 ? s.yearNet / s.yearGross * 100 : 0;
    var perPct = s.yearGross > 0 ? s.yearPersonal / s.yearGross * 100 : 0;
    var taxPct = s.yearGross > 0 ? s.yearTax / s.yearGross * 100 : 0;
    $('barNet').style.width = netPct.toFixed(1) + '%';
    $('barPersonal').style.width = perPct.toFixed(1) + '%';
    $('barTax').style.width = taxPct.toFixed(1) + '%';
    $('pctNet').textContent = pct(netPct);
    $('pctPersonal').textContent = pct(perPct);
    $('pctTax').textContent = pct(taxPct);

    $('mBurden').textContent = pct(s.taxBurden);
    $('mAccount').textContent = '¥' + fmtInt(s.accountYear);
    $('mGross').textContent = '¥' + fmtInt(s.yearGross);

    var rows = [
      ['养老保险', r.personal.pension, r.employer.pension],
      ['医疗保险', r.personal.medical, r.employer.medical],
      ['失业保险', r.personal.unemployment, r.employer.unemployment],
      ['工伤保险', 0, r.employer.injury],
      ['生育保险', 0, r.employer.maternity],
      ['住房公积金', r.personal.housingFund, r.employer.housingFund]
    ];
    $('detailBody').innerHTML = rows.map(function (row) {
      return '<tr><td>' + row[0] + '</td><td>' + fmt(row[1]) +
        '</td><td class="muted">' + fmt(row[2]) + '</td></tr>';
    }).join('');
    $('personalTotal').textContent = fmt(r.personalTotal);
    $('employerTotal').textContent = fmt(r.employerTotal);

    $('chartBox').innerHTML = chartSvg(r.months);

    var ms = r.months;
    $('monthBody').innerHTML = [ms[0], ms[5], ms[11]].map(function (m) {
      return '<tr><td>第 ' + m.month + ' 月</td><td>' + fmt(m.tax) +
        '</td><td>' + fmt(m.net) + '</td></tr>';
    }).join('');

    var high = r.risks.filter(function (k) { return k.level === 'high'; }).length;
    $('calcRiskHint').textContent = r.risks.length
      ? '本次测算发现 ' + r.risks.length + ' 项需要留意的地方，其中重点 ' + high + ' 项。'
      : '没有发现明显问题，这份 offer 的缴费口径是规范的。';

    // 首月实发数字滚动动画
    animateCounter($('netFirst'), s.firstMonthNet);
  }

  /* ---------- 数字从 0 滚到目标值 ---------- */
  function animateCounter(el, target) {
    if (!el) return;
    var prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) { el.textContent = fmt(target); return; }

    var start = performance.now();
    var duration = 900;
    var from = 0;
    var isRunning = el._animId;
    if (isRunning) cancelAnimationFrame(isRunning);

    function tick(now) {
      var p = Math.min(1, (now - start) / duration);
      var eased = 1 - Math.pow(1 - p, 3); // ease-out cubic
      var cur = from + (target - from) * eased;
      el.textContent = fmt(cur);
      if (p < 1) {
        el._animId = requestAnimationFrame(tick);
      } else {
        el._animId = null;
      }
    }
    el._animId = requestAnimationFrame(tick);
  }

  /* ---------- 比一比 ---------- */

  function renderProbation() {
    var res = E.compareProbation({
      cityKey: $('city').value,
      grossMonthly: $('pWage').value,
      probationMonths: $('pMonths').value,
      probationRate: Number($('pRate').value),
      contractYears: Number($('pContract').value)
    });
    state.probation = res;

    var html = '<div class="compare">' +
      '<div class="col"><div class="k">试用期月工资</div><div class="v">¥' + fmt(res.probationMonthly) +
      '</div><div class="sub">' + res.months + ' 个月合计 ¥' + fmt(res.totalProbation) + '</div></div>' +
      '<div class="col"><div class="k">转正后同期收入</div><div class="v">¥' + fmt(res.totalRegular) +
      '</div><div class="sub">差额 ¥' + fmt(res.diff) + '</div></div>' +
      '</div>';

    if (res.checks.length) {
      html += res.checks.map(riskHtml).join('');
    } else {
      html += '<div class="verdict">试用期工资比例与期限符合规定。</div>';
    }
    $('probationResult').innerHTML = html;
  }

  function renderBonus() {
    var res = E.compareBonus({
      cityKey: $('city').value,
      grossMonthly: $('bWage').value,
      annualBonus: $('bBonus').value,
      specialDeductionMonthly: $('bSpecial').value,
      hfRate: Number($('hfRate').value)
    });
    state.bonus = res;

    var sepBetter = res.better === 'separate';
    var html = '<div class="compare">' +
      '<div class="col' + (sepBetter ? ' best' : '') + '">' +
      '<div class="k">单独计税</div><div class="v">¥' + fmt(res.separate.net) + '</div>' +
      '<div class="sub">税额 ¥' + fmt(res.separate.tax) + '</div></div>' +
      '<div class="col' + (!sepBetter ? ' best' : '') + '">' +
      '<div class="k">并入综合所得</div><div class="v">¥' + fmt(res.combined.net) + '</div>' +
      '<div class="sub">税额 ¥' + fmt(res.combined.tax) + '</div></div>' +
      '</div>';

    html += '<div class="verdict">建议选择' + (sepBetter ? '单独计税' : '并入综合所得') +
      '，到手多 ¥' + fmt(res.diff) + '。</div>';
    html += res.alerts.map(riskHtml).join('');
    html += '<p class="hint" style="margin-top:10px">单独计税政策依据：财政部 税务总局公告 2023 年第 30 号，执行至 ' +
      res.policyUntil + '。</p>';

    $('bonusResult').innerHTML = html;
  }

  function renderOvertime() {
    var res = E.calcOvertime({
      monthlyWage: $('oWage').value,
      weekdayHours: $('oWeekday').value,
      restDayHours: $('oRest').value,
      holidayHours: $('oHoliday').value
    });
    state.overtime = res;

    var html = '<table style="margin-top:14px">' +
      '<thead><tr><th>类型</th><th>倍数</th><th>应得</th></tr></thead><tbody>' +
      '<tr><td>工作日延长</td><td class="muted">1.5×</td><td>' + fmt(res.weekdayPay) + '</td></tr>' +
      '<tr><td>休息日</td><td class="muted">2×</td><td>' + fmt(res.restDayPay) + '</td></tr>' +
      '<tr><td>法定节假日</td><td class="muted">3×</td><td>' + fmt(res.holidayPay) + '</td></tr>' +
      '</tbody><tfoot><tr><td>合计</td><td class="muted">时薪 ¥' + fmt(res.hourly) + '</td><td>¥' +
      fmt(res.total) + '</td></tr></tfoot></table>';

    html += '<div class="verdict' + (res.total > 0 ? ' warn' : '') + '">' +
      (res.total > 0
        ? '若这几个月加班都没拿到钱，一年少拿约 ¥' + fmt(res.yearGap) + '。'
        : '填写加班小时数后，这里会给出应得金额。') +
      '</div>';

    html += ruleHtml(res.ruleId);
    $('overtimeResult').innerHTML = html;
  }

  /* ---------- 查风险 ---------- */

  function renderRisk() {
    var list = allRisks();
    var high = list.filter(function (k) { return k.level === 'high'; }).length;
    var warn = list.filter(function (k) { return k.level === 'warn'; }).length;
    var impact = list.reduce(function (s, k) { return s + (Number(k.impact) || 0); }, 0);

    $('riskSummary').textContent = list.length
      ? '共 ' + list.length + ' 项，其中重点 ' + high + ' 项、注意 ' + warn + ' 项，合计年影响约 ¥' + fmt(impact) + '。'
      : '当前参数下没有发现明显问题。';

    $('riskListAll').innerHTML = list.length
      ? list.map(riskHtml).join('')
      : '<div class="verdict">暂未发现风险，可以调整参数再试。</div>';

    var sev = E.calcSeverance({
      cityKey: $('city').value,
      monthlyWage: $('sWage').value,
      years: $('sYears').value,
      type: $('sType').value
    });
    state.severance = sev;

    var html = '<div class="hero" style="margin-top:16px">' +
      '<div class="label">应得补偿</div>' +
      '<div class="amount"><small>¥</small>' + fmt(sev.amount) + '</div>' +
      '<div class="meta"><div><span>补偿月数</span><b>' + sev.months + ' 个月</b></div>' +
      '<div><span>计算基数</span><b>¥' + fmt(sev.baseWage) + '</b></div></div>' +
      '</div>';
    html += '<p class="hint">' + sev.note + '</p>';
    html += ruleHtml(sev.ruleId);
    $('severanceResult').innerHTML = html;
  }

  /* ---------- 报告 ---------- */

  function reportTable(r) {
    var rows = [
      ['养老保险', r.personal.pension, r.employer.pension],
      ['医疗保险', r.personal.medical, r.employer.medical],
      ['失业保险', r.personal.unemployment, r.employer.unemployment],
      ['工伤保险', 0, r.employer.injury],
      ['生育保险', 0, r.employer.maternity],
      ['住房公积金', r.personal.housingFund, r.employer.housingFund]
    ];
    return '<table><thead><tr><th>项目</th><th>个人</th><th>单位</th></tr></thead><tbody>' +
      rows.map(function (row) {
        return '<tr><td>' + row[0] + '</td><td>' + fmt(row[1]) +
          '</td><td class="muted">' + fmt(row[2]) + '</td></tr>';
      }).join('') +
      '</tbody><tfoot><tr><td>合计</td><td>' + fmt(r.personalTotal) + '</td><td>' +
      fmt(r.employerTotal) + '</td></tr></tfoot></table>';
  }

  function extraSection() {
    var items = [];
    if (state.touched.probation && state.probation) {
      items.push('试用期：月工资 ¥' + fmt(state.probation.probationMonthly) +
        '，与转正后同期相比少 ¥' + fmt(state.probation.diff) + '。');
    }
    if (state.touched.bonus && state.bonus && state.bonus.bonus > 0) {
      items.push('年终奖 ¥' + fmt(state.bonus.bonus) + '：建议' +
        (state.bonus.better === 'separate' ? '单独计税' : '并入综合所得') +
        '，税额 ¥' + fmt(state.bonus.better === 'separate' ? state.bonus.separate.tax : state.bonus.combined.tax) + '。');
    }
    if (state.touched.overtime && state.overtime && state.overtime.total > 0) {
      items.push('加班费：按当前小时数，月应得 ¥' + fmt(state.overtime.total) +
        '，全年约 ¥' + fmt(state.overtime.yearGap) + '。');
    }
    if (state.touched.severance && state.severance && state.severance.amount > 0) {
      items.push('离职补偿：按 ' + state.severance.type + ' 计算为 ¥' + fmt(state.severance.amount) + '。');
    }
    if (!items.length) return '';
    return '<div class="report-section"><h3>补充测算</h3>' +
      items.map(function (t) { return '<p>· ' + t + '</p>'; }).join('') + '</div>';
  }

  function renderReport() {
    if (!state.calc) {
      $('reportBody').innerHTML = '<div class="card"><div class="empty">先到「算一算」填一个数字，报告会自动生成。</div></div>';
      return;
    }

    var r = state.calc;
    var s = r.summary;
    var risks = allRisks();
    var impact = risks.reduce(function (sum, k) { return sum + (Number(k.impact) || 0); }, 0);

    var html = '<div class="report-sheet">' +
      '<div class="report-head">' +
      '<h2>入职前财务体检报告</h2>' +
      '<div class="meta">' + r.city.name + ' · 月薪 ¥' + fmt(r.input.gross) +
      ' · 生成时间 ' + new Date().toLocaleString('zh-CN') +
      ' · 参数版本 ' + r.paramVersion + '</div></div>';

    html += '<div class="report-section"><h3>结论摘要</h3>' +
      '<div class="summary-line">按当前参数测算，你的首月实发约 <b>¥' + fmt(s.firstMonthNet) +
      '</b>，全年平均每月 ¥' + fmt(s.avgNet) + '。共发现 <b>' + risks.length +
      '</b> 项需要留意的风险，合计年影响约 <b>¥' + fmt(impact) + '</b>。</div></div>';

    html += '<div class="report-section"><h3>薪资结构</h3>' +
      '<p class="muted">应发 ¥' + fmt(r.input.gross) + '，个人扣除合计 ¥' + fmt(r.personalTotal) +
      '，单位另缴 ¥' + fmt(r.employerTotal) + '。</p>' + reportTable(r) + '</div>';

    html += '<div class="report-section"><h3>年度视图</h3>' +
      '<table><tbody>' +
      '<tr><td>全年应发</td><td>¥' + fmt(s.yearGross) + '</td></tr>' +
      '<tr><td>全年个税</td><td>¥' + fmt(s.yearTax) + '</td></tr>' +
      '<tr><td>全年实发</td><td>¥' + fmt(s.yearNet) + '</td></tr>' +
      '<tr><td>实际税负率</td><td>' + pct(s.taxBurden) + '</td></tr>' +
      '<tr><td>个人账户年累计</td><td>¥' + fmt(s.accountYear) + '</td></tr>' +
      '<tr><td>单位年用工成本</td><td>¥' + fmt(s.employerCostYear) + '</td></tr>' +
      '</tbody></table>' + chartSvg(r.months) + '</div>';

    html += '<div class="report-section"><h3>风险清单</h3>' +
      (risks.length ? risks.map(riskHtml).join('') : '<p>当前参数下未发现明显风险。</p>') +
      '</div>';

    html += extraSection();

    html += '<div class="report-foot">本报告由薪事通基于 ' + r.paramVersion +
      ' 参数生成，所有计算在本地完成，不收集任何个人信息。结果仅供个人测算参考，不构成法律或税务意见；' +
      '涉及具体争议请以当地社保、公积金、税务部门公布口径为准。</div>';

    html += '</div>';
    $('reportBody').innerHTML = html;
  }

  /* ---------- 报告 → Markdown + 飞书 ---------- */

  function buildMarkdownReport() {
    var r = currentResult();
    if (!r) return '';
    var s = r.summary;
    var risks = allRisks();

    var md = '# 入职前财务体检报告\n\n';
    md += '**' + r.city.name + ' · 月薪 ¥' + fmt(r.input.gross) + '**\n';
    md += '生成时间 ' + new Date().toLocaleString('zh-CN') + '  ·  参数版本 ' + r.paramVersion + '\n\n';

    md += '## 结论摘要\n\n';
    var impact = risks.reduce(function (sum, k) { return sum + (Number(k.impact) || 0); }, 0);
    md += '- 首月实发约 **¥' + fmt(s.firstMonthNet) + '**\n';
    md += '- 全年平均每月 ¥' + fmt(s.avgNet) + '\n';
    md += '- 共发现 **' + risks.length + '** 项风险，合计年影响约 ¥' + fmt(impact) + '\n\n';

    md += '## 薪资结构\n\n';
    md += '| 项目 | 金额 |\n|---|---|\n';
    md += '| 应发月薪 | ¥' + fmt(r.input.gross) + ' |\n';
    md += '| 个人扣除合计 | ¥' + fmt(r.personalTotal) + ' |\n';
    ['pension', 'medical', 'unemployment', 'housingFund'].forEach(function (k) {
      if (r.personal[k]) md += '| 个人·' + ({pension:'养老',medical:'医疗',unemployment:'失业',housingFund:'公积金'}[k]) + ' | ¥' + fmt(r.personal[k]) + ' |\n';
    });
    md += '| 单位代缴合计 | ¥' + fmt(r.employerTotal) + ' |\n\n';

    md += '## 年度视图\n\n';
    md += '- 全年应发：¥' + fmt(s.yearGross) + '\n';
    md += '- 全年个税：¥' + fmt(s.yearTax) + '\n';
    md += '- 全年实发：¥' + fmt(s.yearNet) + '\n';
    md += '- 实际税负率：' + pct(s.taxBurden) + '\n';
    md += '- 个人账户年累计：¥' + fmt(s.accountYear) + '\n';
    md += '- 单位年用工成本：¥' + fmt(s.employerCostYear) + '\n\n';

    if (risks.length) {
      md += '## 风险清单\n\n';
      risks.forEach(function (rk) {
        md += '### [' + rk.level.toUpperCase() + '] ' + rk.title + '\n\n';
        md += rk.detail + '\n\n';
        if (rk.impact) md += '年影响约 **¥' + fmt(rk.impact) + '**\n\n';
      });
    } else {
      md += '## 风险清单\n\n当前参数下未发现明显风险。\n\n';
    }

    md += '---\n';
    md += '*本报告由薪事通基于 ' + r.paramVersion + ' 生成，所有计算在本地完成，不收集任何个人信息。结果仅供个人测算参考。*\n';

    return md;
  }

  function copyAndOpenFeishu(md) {
    var done = function () {
      // 同时下载 .md 作为兜底
      var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '薪事通-财务体检报告-' + new Date().toISOString().slice(0,10) + '.md';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      // 打开飞书新建文档页
      var w = window.open('https://www.feishu.cn/docx/create', '_blank');
      if (!w) w = window.open('https://docs.feishu.cn/docx/create', '_blank');
      setTimeout(function () {
        alert('报告已复制到剪贴板，同时已下载 .md 文件。\n\n请在飞书新建文档页面粘贴即可。');
      }, 600);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(md).then(done, function () { fallbackCopy(md, done); });
    } else {
      fallbackCopy(md, done);
    }
  }

  function fallbackCopy(text, onDone) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    onDone();
  }

  /* ---------- 视图切换 ---------- */

  function switchView(name) {
    state.view = name;
    var tabs = document.querySelectorAll('.tab');
    Array.prototype.forEach.call(tabs, function (t) {
      t.setAttribute('aria-selected', t.dataset.view === name ? 'true' : 'false');
    });
    var views = document.querySelectorAll('.view');
    Array.prototype.forEach.call(views, function (v) {
      v.classList.toggle('active', v.id === 'view-' + name);
    });
    if (name === 'report') renderReport();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- 案例 ---------- */

  function applyCase(c) {
    var i = c.input;
    $('city').value = i.cityKey;
    $('gross').value = i.grossMonthly;
    $('hfRate').value = String(i.hfRate);
    $('special').value = i.specialDeductionMonthly || 0;

    if (i.socialBase === '' || i.socialBase == null) {
      $('autoBase').checked = true;
      $('socialBase').disabled = true;
      $('socialBase').value = '';
    } else {
      $('autoBase').checked = false;
      $('socialBase').disabled = false;
      $('socialBase').value = i.socialBase;
    }

    if (i.probationMonths) {
      state.touched.probation = true;
      $('pWage').value = i.grossMonthly;
      $('pMonths').value = String(i.probationMonths);
      $('pRate').value = String(i.probationRate);
      $('pContract').value = String(i.contractYears);
    }
    if (i.annualBonus) {
      state.touched.bonus = true;
      $('bWage').value = i.grossMonthly;
      $('bBonus').value = i.annualBonus;
      $('bSpecial').value = i.specialDeductionMonthly || 0;
    }

    Array.prototype.forEach.call(document.querySelectorAll('#specialChips .chip'), function (ch) {
      ch.setAttribute('aria-pressed', String(Number(ch.dataset.v) === Number($('special').value)));
    });

    renderAll();
    switchView('calc');
  }

  function renderCases() {
    var list = C.list();
    $('caseList').innerHTML = list.map(function (c) {
      var head = '<div class="card-head">' +
        '<span class="badge">' + c.tag + '</span>' +
        (c.real ? '<span class="real-badge">真实案例</span>' : '') +
        '</div>';
      var foot = '<div class="card-foot">' +
        '<span>点击载入相同条件</span>' +
        '<span class="arrow">立即体验 →</span>' +
        '</div>';
      return '<button class="case-item" type="button" data-case="' + c.id + '">' +
        head +
        '<span class="body"><span class="tt">' + c.title + '</span>' +
        '<span class="dd">' + c.desc + '</span></span>' +
        foot + '</button>';
    }).join('');
  }

  /* ---------- 初始化 ---------- */

  function renderAll() {
    renderCalc();
    renderProbation();
    renderBonus();
    renderOvertime();
    renderRisk();
    if (state.view === 'report') renderReport();
  }

  /* ---------- 城市选择器：按省份 optgroup 分组 ---------- */
  function renderCitySelect() {
    var sel = $('city');
    // 清空
    while (sel.firstChild) sel.removeChild(sel.firstChild);

    // 先插热门（FONT_CITIES）
    var hot = document.createElement('optgroup');
    hot.label = '🔥 毕业生高频城市';
    FONT_CITIES.forEach(function (key) {
      var c = E.CITIES[key];
      if (!c) return;
      var o = document.createElement('option');
      o.value = key;
      o.textContent = c.name;
      if (c.tier === 'A') o.dataset.tier = 'A';
      hot.appendChild(o);
    });
    sel.appendChild(hot);

    // 按省份分组剩余城市（存 key，避免用对象当 map 键导致 value 全部错乱）
    var groups = {};
    CITY_ORDER.forEach(function (key) {
      if (FONT_CITIES.indexOf(key) !== -1) return;
      var c = E.CITIES[key];
      if (!c) return;
      if (!groups[c.province]) groups[c.province] = [];
      groups[c.province].push(key);
    });
    Object.keys(groups).sort().forEach(function (prov) {
      var g = document.createElement('optgroup');
      g.label = prov;
      groups[prov].forEach(function (key) {
        var c = E.CITIES[key];
        var o = document.createElement('option');
        o.value = key;
        o.textContent = c.name;
        if (c.tier === 'A') o.dataset.tier = 'A';
        g.appendChild(o);
      });
      sel.appendChild(g);
    });
  }

  /* ---------- 教育面板：去算一算跳转 ---------- */
  function goCalcAndFill(fields) {
    switchView('calc');
    // 延迟一帧，等 renderCalc 执行完再填
    setTimeout(function () {
      if (fields.city) $('city').value = fields.city;
      if (fields.gross) $('gross').value = fields.gross;
      if (fields.hfRate) $('hfRate').value = fields.hfRate;
      if (fields.baseOverride) $('socialBase').value = fields.baseOverride;
      state.touched.socialBase = true;
      renderAll();
      // 滚动到算一算视图顶部
      document.getElementById('view-calc').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }

  /* 开场页带入的 province / city 参数：进入即切到该区域的薪水口径 */
  function applyCityFromQuery() {
    var q;
    try { q = new URLSearchParams(location.search); } catch (e) { return; }
    var province = q.get('province') || '';
    var cityName = q.get('city') || '';
    if (!province && !cityName) return;

    /* 34 个省级行政区 → 薪事通可选城市（无独立参数的省份按就近城市参考） */
    var PROV_CITY = {
      '北京': '北京', '天津': '天津', '上海': '上海', '重庆': '重庆',
      '广东': '广州', '浙江': '杭州', '江苏': '南京', '四川': '成都',
      '安徽': '合肥', '山东': '青岛', '河南': '郑州', '湖北': '武汉',
      '湖南': '长沙', '福建': '福州', '辽宁': '大连', '陕西': '西安',
      '河北': '北京', '山西': '北京', '内蒙古': '北京',
      '吉林': '大连', '黑龙江': '大连',
      '江西': '杭州',
      '广西': '广州', '海南': '广州',
      '贵州': '重庆', '云南': '成都', '西藏': '成都',
      '甘肃': '西安', '青海': '西安', '宁夏': '西安', '新疆': '西安',
      '香港': '深圳', '澳门': '珠海', '台湾': '厦门'
    };
    var DIRECT_PROV = {
      '北京': 1, '天津': 1, '上海': 1, '重庆': 1, '广东': 1, '浙江': 1, '江苏': 1, '四川': 1,
      '安徽': 1, '山东': 1, '河南': 1, '湖北': 1, '湖南': 1, '福建': 1, '辽宁': 1, '陕西': 1
    };

    var hit = null;
    var targetCity = PROV_CITY[province] || cityName;
    if (targetCity) {
      Object.keys(E.CITIES).forEach(function (k) {
        if (hit) return;
        if (E.CITIES[k].name === targetCity) hit = k;
      });
    }
    if (!hit && cityName) {
      Object.keys(E.CITIES).forEach(function (k) {
        if (hit) return;
        if (E.CITIES[k].name === cityName) hit = k;
      });
    }
    if (!hit && province) {
      Object.keys(E.CITIES).forEach(function (k) {
        if (hit) return;
        if (E.CITIES[k].province === province) hit = k;
      });
    }

    if (!hit) {
      showCityNotice(province + ' 暂未收录本地参数，已保留当前城市，可手动切换。');
      return;
    }

    $('city').value = hit;
    /* 公积金默认比例按数值匹配选项（0.10 与 "0.1" 写法不同，直接赋字符串会匹配不到） */
    var rateSel = $('hfRate');
    var wantRate = E.CITIES[hit].hfDefault;
    var bestIdx = -1, bestDiff = Infinity;
    for (var oi = 0; oi < rateSel.options.length; oi++) {
      var ov = parseFloat(rateSel.options[oi].value);
      if (!isFinite(ov)) continue;
      var diff = Math.abs(ov - wantRate);
      if (diff < bestDiff) { bestDiff = diff; bestIdx = oi; }
    }
    if (bestIdx >= 0) rateSel.selectedIndex = bestIdx;
    renderAll();
    if (province && !DIRECT_PROV[province]) {
      showCityNotice(province + ' 暂无独立参数，先按 ' + E.CITIES[hit].name + ' 口径参考，可在城市里改选。');
    } else {
      showCityNotice('已切换到 ' + E.CITIES[hit].name + (province ? ' · ' + province : '') + ' 口径');
    }
    setTimeout(function () {
      var v = document.getElementById('view-calc');
      if (v && v.scrollIntoView) v.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 160);
  }

  function showCityNotice(text) {
    var el = document.getElementById('cityNotice');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cityNotice';
      el.style.cssText = 'position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:9999;padding:9px 16px;border-radius:999px;background:rgba(15,118,110,.94);color:#fff;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.35);transition:opacity .3s ease;max-width:88vw;text-align:center';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(showCityNotice._t);
    showCityNotice._t = setTimeout(function () { el.style.opacity = '0'; }, 3200);
  }

  function init() {
    // 城市选择器：按省份 optgroup 分组 + 搜索
    renderCitySelect();
    $('city').value = 'shanghai';
    $('hfRate').value = String(E.CITIES.shanghai.hfDefault);
    applyCityFromQuery();
    $('versionChip').textContent = '参数版本 ' + E.PARAM_VERSION;

    renderCases();

    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () { switchView(t.dataset.view); });
    });

    // ============ 教育面板 ============
    var eduToggle = $('eduToggle'), eduCards = $('eduCards');
    eduToggle.addEventListener('click', function () {
      var open = eduCards.hasAttribute('hidden');
      if (open) {
        eduCards.removeAttribute('hidden');
        // 强制 reflow，让 transition 从 0 开始播放
        eduCards.offsetHeight;
        eduCards.classList.add('is-open');
        eduToggle.setAttribute('aria-expanded', 'true');
        eduToggle.textContent = '收起概念 ×';
      } else {
        eduCards.classList.remove('is-open');
        eduToggle.setAttribute('aria-expanded', 'false');
        eduToggle.textContent = '我要了解 →';
        // 等 transition 结束再加回 hidden（让收起动画能播完）
        setTimeout(function () {
          eduCards.setAttribute('hidden', '');
        }, 320);
      }
    });

    document.querySelectorAll('.edu-go').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.dataset.sevCity) {
          // 离职补偿场景 → 强切查风险 tab + 填字段
          switchView('risk');
          // 确保 tab DOM 状态同步
          document.querySelectorAll('.tab').forEach(function (t) {
            t.setAttribute('aria-selected', t.dataset.view === 'risk' ? 'true' : 'false');
          });
          // 立即填
          if ($('city')) $('city').value = btn.dataset.sevCity;
          if ($('sWage')) $('sWage').value = btn.dataset.sevWage;
          if ($('sYears')) $('sYears').value = btn.dataset.sevYears;
          state.cityKey = btn.dataset.sevCity;
          renderAll();
          return;
        }
        // 普通算一算场景
        switchView('calc');
        document.querySelectorAll('.tab').forEach(function (t) {
          t.setAttribute('aria-selected', t.dataset.view === 'calc' ? 'true' : 'false');
        });
        // 立即填（不延迟）
        if (btn.dataset.city && $('city')) $('city').value = btn.dataset.city;
        if (btn.dataset.gross && $('gross')) $('gross').value = btn.dataset.gross;
        if (btn.dataset.hfRate && $('hfRate')) $('hfRate').value = btn.dataset.hfRate;
        if (btn.dataset.baseOverride) {
          // 先取消 autoBase 复选框，再填 socialBase（disabled 会自动被 app.js 事件 handler 启用）
          if ($('autoBase')) $('autoBase').checked = false;
          if ($('socialBase')) $('socialBase').value = btn.dataset.baseOverride;
          state.touched.socialBase = true;
        }
        if (btn.dataset.special && $('special')) $('special').value = btn.dataset.special;
        if (btn.dataset.probation) state.touched.probationMonths = Number(btn.dataset.probation);
        if (btn.dataset.pRate) state.touched.probationPct = Number(btn.dataset.pRate);
        if (btn.dataset.bonus) state.touched.bonus = Number(btn.dataset.bonus);
        renderAll();
        document.getElementById('view-calc').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    $('goRisk').addEventListener('click', function () { switchView('risk'); });
    $('backCalc').addEventListener('click', function () { switchView('calc'); });
    $('printBtn').addEventListener('click', function () {
      renderReport();
      window.print();
    });

    $('feishuBtn').addEventListener('click', function () {
      var md = buildMarkdownReport();
      if (!md) { alert('请先在「算一算」填好数据再导出。'); return; }
      copyAndOpenFeishu(md);
    });

    $('city').addEventListener('change', function () {
      $('hfRate').value = String(E.CITIES[$('city').value].hfDefault);
      renderAll();
    });

    $('autoBase').addEventListener('change', function () {
      $('socialBase').disabled = $('autoBase').checked;
      if (!$('autoBase').checked && !$('socialBase').value) {
        $('socialBase').value = $('gross').value;
      }
      renderAll();
    });

    $('specialChips').addEventListener('click', function (e) {
      var btn = e.target.closest('.chip');
      if (!btn) return;
      Array.prototype.forEach.call(this.querySelectorAll('.chip'), function (c) {
        c.setAttribute('aria-pressed', c === btn ? 'true' : 'false');
      });
      $('special').value = btn.dataset.v;
      renderAll();
    });

    $('caseList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-case]');
      if (!btn) return;
      var c = C.get(btn.dataset.case);
      if (c) applyCase(c);
    });

    var touchGroups = {
      probation: ['pWage', 'pMonths', 'pRate', 'pContract'],
      bonus: ['bWage', 'bBonus', 'bSpecial'],
      overtime: ['oWage', 'oWeekday', 'oRest', 'oHoliday'],
      severance: ['sWage', 'sYears', 'sType']
    };
    Object.keys(touchGroups).forEach(function (key) {
      touchGroups[key].forEach(function (id) {
        var el = $(id);
        if (!el) return;
        el.addEventListener('input', function () { state.touched[key] = true; });
        el.addEventListener('change', function () { state.touched[key] = true; });
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('input, select'), function (el) {
      if (el.id === 'city' || el.id === 'autoBase') return;
      el.addEventListener('input', renderAll);
      el.addEventListener('change', renderAll);
    });

    renderAll();
  }

  // ---- 暴露给 harness 桥接层 ----
  window.__xinsitong = {
    renderAll: renderAll,
    switchView: switchView,
    state: state
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
