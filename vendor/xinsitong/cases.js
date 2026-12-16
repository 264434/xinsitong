/**
 * 薪事通 · 脱敏真实 offer 案例库
 * 数据来源：2026 届校招真实 offer 脱敏整理（已隐去公司名、个人信息）。
 * 如需替换为你自己的真实 offer，只需按相同字段追加或覆盖。
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SalaryCases = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CASES = [
    {
      id: 'offer-sz-low-base',
      title: '深圳硬件大厂 · 22K · HR 按最低基数缴社保',
      tag: '低基数',
      real: true,
      desc: '月薪 22000、公积金 5%、年终奖 3 万，合同 3 年试用期 6 个月满额。公司以 2700（深圳最低工资）申报缴费基数，所有险种和公积金都低于实际工资。',
      input: {
        cityKey: 'shenzhen',
        grossMonthly: 22000,
        socialBase: 2700,
        hfRate: 0.05,
        specialDeductionMonthly: 0,
        annualBonus: 30000,
        probationMonths: 6,
        probationRate: 1.0,
        contractYears: 3
      },
      expect: {
        yearNet: 233240.45,
        personalTotal: 716.62,
        highRisks: ['social-insurance-law-60']
      }
    },
    {
      id: 'offer-gz-probation-bonus',
      title: '广州互联网中厂 · 13K · 试用期打八折 + 年终奖临界',
      tag: '试用期+年终奖',
      real: true,
      desc: '月薪 13000、公积金 5%、年终奖 36001 元（刚过单独计税 36000 临界点）。合同 3 年试用期 6 个月打 80% 发放，社保按实际工资缴。',
      input: {
        cityKey: 'guangzhou',
        grossMonthly: 13000,
        socialBase: '',
        hfRate: 0.05,
        specialDeductionMonthly: 0,
        annualBonus: 36001,
        probationMonths: 6,
        probationRate: 0.8,
        contractYears: 3
      },
      expect: {
        yearNet: 127579.2,
        personalTotal: 1976,
        bonusSeparateSaves: 210
      }
    },
    {
      id: 'offer-sh-salary-cap',
      title: '上海咨询 · 25K · 社保封顶 + 高公积金',
      tag: '高薪封顶',
      real: true,
      desc: '月薪 25000、公积金 7%、年终奖 8 万，合同 3 年试用期 3 个月满额。月薪超过上海五险基数上限 37731，个人部分已封顶；公积金按工资缴。',
      input: {
        cityKey: 'shanghai',
        grossMonthly: 25000,
        socialBase: '',
        hfRate: 0.07,
        specialDeductionMonthly: 0,
        annualBonus: 80000,
        probationMonths: 3,
        probationRate: 1.0,
        contractYears: 3
      },
      expect: {
        yearNet: 226920,
        personalTotal: 4375,
        bonusSeparateSaves: 8210
      }
    }
  ];

  function list() {
    return CASES;
  }

  function get(id) {
    for (var i = 0; i < CASES.length; i++) {
      if (CASES[i].id === id) return CASES[i];
    }
    return null;
  }

  return {
    list: list,
    get: get
  };
});
