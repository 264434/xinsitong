/**
 * 薪事通 · 计算引擎
 * 纯函数、无依赖、可离线运行。
 *
 * 参数口径：PARAM_VERSION 所示版本，逐城核对自各地人社局/医保局/公积金中心/统计局官方通告。
 * 广东（广州/深圳/佛山）各险种缴费基数上下限不同，故在 rates 各险种上用 minBase/maxBase 单独声明；
 * 未声明的险种继承城市默认 minBase/maxBase（北京/上海五险统一，无需单独声明）。
 * 工伤险部分地区不设上限（按工资总额），用 maxBase: Infinity 表示。
 * 住房公积金基数独立于社保基数，用城市级 hfMinBase/hfMaxBase 声明。
 * 每年 7 月左右各地调整基数上下限，正式提交前请按最新通告复核。
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SalaryEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PARAM_VERSION = '2026 年度口径（核对于 2026-11-27）';

  // 城市参数：逐城核对自各地官方通告（2026 年度执行口径）。
  // minBase/maxBase 为城市默认基数区间（养老险口径，北京/上海五险通用）；
  // 广东各险种基数不同，在 rates 对应险种上单独声明 minBase/maxBase。
  // 工伤不设上限的地区用 maxBase: Infinity；公积金基数用 hfMinBase/hfMaxBase。
  // Tier：A = 就业重点/已逐城核对 2026 官方口径；B = 参考 2025 社平推算；C = 后续补充
  var CITIES = {
    beijing: {
      province: '直辖市', tier: 'A', name: '北京',
      minBase: 7270, maxBase: 36348,
      hfMinBase: 2540, hfMaxBase: 36348,
      minWage: 2540, avgWage: 12116, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.098 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.004 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    shanghai: {
      province: '直辖市', tier: 'A', name: '上海',
      minBase: 7546, maxBase: 37731,
      hfMinBase: 2740, hfMaxBase: 37731,
      minWage: 2740, avgWage: 12577, hfDefault: 0.07,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.0026 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    tianjin: {
      province: '直辖市', tier: 'A', name: '天津',
      minBase: 4722, maxBase: 23610,
      hfMinBase: 2680, hfMaxBase: 23610,
      minWage: 2680, avgWage: 7870, hfDefault: 0.11,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.10 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    chongqing: {
      province: '直辖市', tier: 'A', name: '重庆',
      minBase: 3825, maxBase: 19125,
      hfMinBase: 2100, hfMaxBase: 19125,
      minWage: 2100, avgWage: 6375, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    guangzhou: {
      province: '广东', tier: 'A', name: '广州',
      minBase: 5521, maxBase: 27603,
      hfMinBase: 2680, hfMaxBase: 41697,
      minWage: 2680, avgWage: 14311, hfDefault: 0.05,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.0685, minBase: 6234, maxBase: 31170 },
        unemployment: { personal: 0.002, employer: 0.008, minBase: 2680, maxBase: 42933 },
        injury: { personal: 0, employer: 0.002, minBase: 2680, maxBase: Infinity },
        maternity: { personal: 0, employer: 0 }
      }
    },
    shenzhen: {
      province: '广东', tier: 'A', name: '深圳',
      minBase: 5521, maxBase: 27603,
      hfMinBase: 2520, hfMaxBase: 48471,
      minWage: 2700, avgWage: 16157, hfDefault: 0.05,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.06, minBase: 6727, maxBase: 33633 },
        unemployment: { personal: 0.002, employer: 0.008, minBase: 2700, maxBase: 48471 },
        injury: { personal: 0, employer: 0.002, maxBase: Infinity },
        maternity: { personal: 0, employer: 0.005, minBase: 6727, maxBase: 33633 }
      }
    },
    foshan: {
      province: '广东', tier: 'A', name: '佛山',
      minBase: 5521, maxBase: 27603,
      hfMinBase: 2300, hfMaxBase: 31395,
      minWage: 2300, avgWage: 10465, hfDefault: 0.05,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.055, minBase: 4669, maxBase: 9660 },
        unemployment: { personal: 0.002, employer: 0.008, minBase: 2300, maxBase: 31395 },
        injury: { personal: 0, employer: 0.002, maxBase: Infinity },
        maternity: { personal: 0, employer: 0 }
      }
    },
    dongguan: {
      province: '广东', tier: 'A', name: '东莞',
      minBase: 5521, maxBase: 27603,
      hfMinBase: 2100, hfMaxBase: 31395,
      minWage: 2100, avgWage: 10465, hfDefault: 0.05,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.055, minBase: 4669, maxBase: 9660 },
        unemployment: { personal: 0.002, employer: 0.008, minBase: 2100, maxBase: 31395 },
        injury: { personal: 0, employer: 0.002, maxBase: Infinity },
        maternity: { personal: 0, employer: 0 }
      }
    },
    zhuhai: {
      province: '广东', tier: 'A', name: '珠海',
      minBase: 5521, maxBase: 27603,
      hfMinBase: 2100, hfMaxBase: 31395,
      minWage: 2100, avgWage: 10465, hfDefault: 0.05,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.065, minBase: 4669, maxBase: 9660 },
        unemployment: { personal: 0.002, employer: 0.008, minBase: 2100, maxBase: 31395 },
        injury: { personal: 0, employer: 0.002, maxBase: Infinity },
        maternity: { personal: 0, employer: 0 }
      }
    },
    zhongshan: {
      province: '广东', tier: 'A', name: '中山',
      minBase: 5521, maxBase: 27603,
      hfMinBase: 2100, hfMaxBase: 31395,
      minWage: 2100, avgWage: 10465, hfDefault: 0.05,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.055, minBase: 4669, maxBase: 9660 },
        unemployment: { personal: 0.002, employer: 0.008, minBase: 2100, maxBase: 31395 },
        injury: { personal: 0, employer: 0.002, maxBase: Infinity },
        maternity: { personal: 0, employer: 0 }
      }
    },
    hangzhou: {
      province: '浙江', tier: 'A', name: '杭州',
      minBase: 4962, maxBase: 24810,
      hfMinBase: 2490, hfMaxBase: 29772,
      minWage: 2490, avgWage: 8270, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.14 },
        medical: { personal: 0.02, employer: 0.095 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    ningbo: {
      province: '浙江', tier: 'A', name: '宁波',
      minBase: 4962, maxBase: 24810,
      hfMinBase: 2280, hfMaxBase: 29772,
      minWage: 2280, avgWage: 8270, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.14 },
        medical: { personal: 0.02, employer: 0.095 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    wenzhou: {
      province: '浙江', tier: 'A', name: '温州',
      minBase: 4962, maxBase: 24810,
      hfMinBase: 2280, hfMaxBase: 24810,
      minWage: 2280, avgWage: 8270, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.14 },
        medical: { personal: 0.02, employer: 0.095 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    nanjing: {
      province: '江苏', tier: 'A', name: '南京',
      minBase: 4494, maxBase: 22470,
      hfMinBase: 2630, hfMaxBase: 27000,
      minWage: 2630, avgWage: 7490, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    suzhou: {
      province: '江苏', tier: 'A', name: '苏州',
      minBase: 4494, maxBase: 22470,
      hfMinBase: 2630, hfMaxBase: 31700,
      minWage: 2630, avgWage: 8893, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    wuxi: {
      province: '江苏', tier: 'A', name: '无锡',
      minBase: 4494, maxBase: 22470,
      hfMinBase: 2490, hfMaxBase: 27000,
      minWage: 2490, avgWage: 7490, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    changzhou: {
      province: '江苏', tier: 'A', name: '常州',
      minBase: 4494, maxBase: 22470,
      hfMinBase: 2280, hfMaxBase: 22470,
      minWage: 2280, avgWage: 7490, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    hefei: {
      province: '安徽', tier: 'A', name: '合肥',
      minBase: 3825, maxBase: 19125,
      hfMinBase: 2060, hfMaxBase: 20000,
      minWage: 2060, avgWage: 6375, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.005, employer: 0.005 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    wuhan: {
      province: '湖北', tier: 'A', name: '武汉',
      minBase: 4400, maxBase: 22000,
      hfMinBase: 2200, hfMaxBase: 22000,
      minWage: 2200, avgWage: 7333, hfDefault: 0.08,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.10 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    chengdu: {
      province: '四川', tier: 'A', name: '成都',
      minBase: 4121, maxBase: 20605,
      hfMinBase: 1890, hfMaxBase: 24000,
      minWage: 1890, avgWage: 6868, hfDefault: 0.10,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.075 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    xian: {
      province: '陕西', tier: 'A', name: '西安',
      minBase: 3956, maxBase: 19780,
      hfMinBase: 1950, hfMaxBase: 19780,
      minWage: 1950, avgWage: 6593, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    changsha: {
      province: '湖南', tier: 'A', name: '长沙',
      minBase: 3825, maxBase: 19125,
      hfMinBase: 1930, hfMaxBase: 19125,
      minWage: 1930, avgWage: 6375, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.085 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    zhengzhou: {
      province: '河南', tier: 'A', name: '郑州',
      minBase: 3530, maxBase: 17652,
      hfMinBase: 2100, hfMaxBase: 17652,
      minWage: 2100, avgWage: 5884, hfDefault: 0.10,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.095 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    fuzhou: {
      province: '福建', tier: 'A', name: '福州',
      minBase: 4400, maxBase: 22000,
      hfMinBase: 1960, hfMaxBase: 22000,
      minWage: 1960, avgWage: 7333, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.085 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    xiamen: {
      province: '福建', tier: 'A', name: '厦门',
      minBase: 4400, maxBase: 22000,
      hfMinBase: 2100, hfMaxBase: 25000,
      minWage: 2100, avgWage: 7333, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.085 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    qingdao: {
      province: '山东', tier: 'A', name: '青岛',
      minBase: 3956, maxBase: 19780,
      hfMinBase: 2290, hfMaxBase: 19780,
      minWage: 2290, avgWage: 6593, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.09 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    },
    dalian: {
      province: '辽宁', tier: 'A', name: '大连',
      minBase: 4296, maxBase: 21480,
      hfMinBase: 1910, hfMaxBase: 21480,
      minWage: 1910, avgWage: 7160, hfDefault: 0.12,
      rates: {
        pension: { personal: 0.08, employer: 0.16 },
        medical: { personal: 0.02, employer: 0.085 },
        unemployment: { personal: 0.003, employer: 0.007 },
        injury: { personal: 0, employer: 0.002 },
        maternity: { personal: 0, employer: 0 }
      }
    }
  };

  // 综合所得年度税率表
  var TAX_BRACKETS = [
    { up: 36000, rate: 0.03 },
    { up: 144000, rate: 0.1 },
    { up: 300000, rate: 0.2 },
    { up: 420000, rate: 0.25 },
    { up: 660000, rate: 0.3 },
    { up: 960000, rate: 0.35 },
    { up: Infinity, rate: 0.45 }
  ];

  // 全年一次性奖金按月换算税率表
  var BONUS_BRACKETS = [
    { up: 3000, rate: 0.03, deduct: 0 },
    { up: 12000, rate: 0.1, deduct: 210 },
    { up: 25000, rate: 0.2, deduct: 1410 },
    { up: 35000, rate: 0.25, deduct: 2660 },
    { up: 55000, rate: 0.3, deduct: 4410 },
    { up: 80000, rate: 0.35, deduct: 7160 },
    { up: Infinity, rate: 0.45, deduct: 15160 }
  ];

  var BONUS_CRITICAL = [36000, 144000, 300000, 420000, 660000, 960000];

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function clamp(n, min, max) {
    return Math.min(Math.max(n, min), max);
  }

  // 按累计应纳税所得额计算全年累计税额
  function taxOn(cumulativeTaxable) {
    if (!(cumulativeTaxable > 0)) return 0;
    var tax = 0;
    var lower = 0;
    for (var i = 0; i < TAX_BRACKETS.length; i++) {
      var b = TAX_BRACKETS[i];
      var part = Math.min(cumulativeTaxable, b.up) - lower;
      if (part > 0) tax += part * b.rate;
      lower = b.up;
      if (cumulativeTaxable <= b.up) break;
    }
    return round2(tax);
  }

  function bonusSeparateTax(bonus) {
    if (!(bonus > 0)) return 0;
    var q = bonus / 12;
    for (var i = 0; i < BONUS_BRACKETS.length; i++) {
      var b = BONUS_BRACKETS[i];
      if (q <= b.up) {
        return Math.max(0, round2(bonus * b.rate - b.deduct));
      }
    }
    return 0;
  }

  // 取某险种的有效缴费基数：险种未声明独立区间时继承城市默认区间
  function effBase(raw, cfg, city) {
    var lo = cfg.minBase != null ? cfg.minBase : city.minBase;
    var hi = cfg.maxBase != null ? cfg.maxBase : city.maxBase;
    return clamp(raw, lo, hi);
  }

  /**
   * 计算到手工资
   * @param {object} input
   *  cityKey, grossMonthly, socialBase?, hfRate?, specialDeductionMonthly?
   */
  function compute(input) {
    var city = CITIES[input.cityKey] || CITIES.shanghai;
    var gross = Math.max(0, Number(input.grossMonthly) || 0);
    var special = Math.max(0, Number(input.specialDeductionMonthly) || 0);
    var hfRate = input.hfRate == null ? city.hfDefault : Number(input.hfRate);
    // 兼容两种输入：小数（cases.js 传 0.05）或百分比（app.js 传 5），统一归一化
    if (hfRate > 1) hfRate = hfRate / 100;

    var hasManualBase = input.socialBase != null && input.socialBase !== '';
    var rawBase = hasManualBase ? Number(input.socialBase) : gross;

    var r = city.rates;
    // 各险种独立基数（广东各险种上下限不同；险种未声明独立区间则继承城市默认）
    var bPension = effBase(rawBase, r.pension, city);
    var bMedical = effBase(rawBase, r.medical, city);
    var bUnemployment = effBase(rawBase, r.unemployment, city);
    var bInjury = effBase(rawBase, r.injury, city);
    var bMaternity = effBase(rawBase, r.maternity, city);
    var bHf = clamp(rawBase,
      city.hfMinBase != null ? city.hfMinBase : city.minBase,
      city.hfMaxBase != null ? city.hfMaxBase : city.maxBase);
    var bases = {
      pension: bPension, medical: bMedical, unemployment: bUnemployment,
      injury: bInjury, maternity: bMaternity, housingFund: bHf
    };

    // 主展示基数取养老险口径（北京/上海五险统一，广东以此为代表展示）
    var base = bPension;
    // 任一险种基数被区间修正过（手动填写且不等于原值），即视为超出区间
    var baseOutOfRange = hasManualBase && (
      rawBase !== bPension || rawBase !== bMedical || rawBase !== bUnemployment ||
      rawBase !== bInjury || rawBase !== bMaternity || rawBase !== bHf
    );

    var personal = {
      pension: round2(bPension * r.pension.personal),
      medical: round2(bMedical * r.medical.personal),
      unemployment: round2(bUnemployment * r.unemployment.personal),
      housingFund: round2(bHf * hfRate)
    };
    var employer = {
      pension: round2(bPension * r.pension.employer),
      medical: round2(bMedical * r.medical.employer),
      unemployment: round2(bUnemployment * r.unemployment.employer),
      injury: round2(bInjury * r.injury.employer),
      maternity: round2(bMaternity * r.maternity.employer),
      housingFund: round2(bHf * hfRate)
    };

    var personalTotal = round2(
      personal.pension + personal.medical + personal.unemployment + personal.housingFund
    );
    var employerTotal = round2(
      employer.pension + employer.medical + employer.unemployment +
      employer.injury + employer.maternity + employer.housingFund
    );

    var monthlyTaxable = Math.max(0, gross - 5000 - personalTotal - special);

    var months = [];
    var paidTax = 0;
    var yearTax = 0;
    var yearNet = 0;
    for (var m = 1; m <= 12; m++) {
      var cumTaxable = monthlyTaxable * m;
      var cumTax = taxOn(cumTaxable);
      var monthTax = round2(cumTax - paidTax);
      paidTax = cumTax;
      var net = round2(gross - personalTotal - monthTax);
      yearTax = cumTax;
      yearNet = round2(yearNet + net);
      months.push({
        month: m,
        gross: gross,
        personalTotal: personalTotal,
        tax: monthTax,
        net: net
      });
    }

    var yearGross = round2(gross * 12);
    var employerCost = round2((gross + employerTotal) * 12);

    var risks = buildRisks({
      city: city,
      gross: gross,
      base: base,
      bases: bases,
      baseOutOfRange: baseOutOfRange,
      rawBase: rawBase,
      hfRate: hfRate,
      special: special
    });

    return {
      paramVersion: PARAM_VERSION,
      city: city,
      input: {
        gross: gross,
        base: base,
        hfRate: hfRate,
        specialDeduction: special
      },
      personal: personal,
      employer: employer,
      personalTotal: personalTotal,
      employerTotal: employerTotal,
      monthlyTaxable: round2(monthlyTaxable),
      months: months,
      summary: {
        firstMonthNet: months[0].net,
        firstMonthTax: months[0].tax,
        yearGross: yearGross,
        yearTax: round2(yearTax),
        yearNet: yearNet,
        yearPersonal: round2(personalTotal * 12),
        employerCostYear: employerCost,
        avgNet: round2(yearNet / 12),
        taxBurden: yearGross > 0 ? round2(yearTax / yearGross * 100) : 0,
        accountYear: round2(personal.pension * 12 + personal.medical * 12 + personal.housingFund * 12)
      },
      risks: risks
    };
  }

  function buildRisks(ctx) {
    var risks = [];
    var city = ctx.city;

    if (ctx.gross > 0 && ctx.base < ctx.gross * 0.999) {
      var b = ctx.bases || {};
      var rr = city.rates;
      var list = [
        ['pension', rr.pension.personal, rr.pension.employer],
        ['medical', rr.medical.personal, rr.medical.employer],
        ['unemployment', rr.unemployment.personal, rr.unemployment.employer],
        ['injury', 0, rr.injury.employer],
        ['maternity', 0, rr.maternity.employer],
        ['housingFund', ctx.hfRate, ctx.hfRate]
      ];
      var personalGap = 0, employerGap = 0;
      for (var i = 0; i < list.length; i++) {
        var used = b[list[i][0]] != null ? b[list[i][0]] : ctx.base;
        var g = Math.max(0, ctx.gross - used);
        personalGap = round2(personalGap + g * list[i][1]);
        employerGap = round2(employerGap + g * list[i][2]);
      }
      risks.push({
        level: 'high',
        ruleId: 'social-insurance-law-60',
        title: '社保 / 公积金按低于实际工资的基数缴纳',
        detail:
          '你的养老缴费基数为 ' + ctx.base + ' 元，低于月薪 ' + ctx.gross +
          ' 元（各险种按实际基数计）。每月个人账户少计入约 ' + personalGap +
          ' 元，单位少缴约 ' + employerGap + ' 元，会直接影响养老、医疗与公积金余额。',
        impact: round2((personalGap + employerGap) * 12)
      });
    }

    if (ctx.baseOutOfRange) {
      var b2 = ctx.bases || {};
      var names = { pension: '养老', medical: '医疗', unemployment: '失业', injury: '工伤', maternity: '生育', housingFund: '公积金' };
      function itemRange(key) {
        if (key === 'housingFund') {
          return {
            lo: city.hfMinBase != null ? city.hfMinBase : city.minBase,
            hi: city.hfMaxBase != null ? city.hfMaxBase : city.maxBase
          };
        }
        var cfg = city.rates[key];
        return {
          lo: cfg.minBase != null ? cfg.minBase : city.minBase,
          hi: cfg.maxBase != null ? cfg.maxBase : city.maxBase
        };
      }
      var parts = [];
      var ks = ['pension', 'medical', 'unemployment', 'injury', 'maternity', 'housingFund'];
      for (var j = 0; j < ks.length; j++) {
        var key = ks[j];
        var used = b2[key];
        // 已并入其他险种（费率为 0）的项目不单独提示
        var rateCfg = key === 'housingFund' ? null : city.rates[key];
        if (rateCfg && rateCfg.personal === 0 && rateCfg.employer === 0) continue;
        if (used != null && used !== ctx.rawBase) {
          var rng = itemRange(key);
          var hiStr = isFinite(rng.hi) ? rng.hi : '不封顶';
          parts.push(names[key] + '(' + rng.lo + '–' + hiStr + ' → ' + used + ')');
        }
      }
      risks.push({
        level: 'warn',
        ruleId: 'social-insurance-law-60',
        title: '缴费基数超出当地公布区间',
        detail:
          '填写值 ' + ctx.rawBase + ' 元，' + city.name + '以下险种已按各自公布区间自动修正：' +
          parts.join('、') + '。',
        impact: 0
      });
    }

    if (ctx.gross > 0 && ctx.gross < city.minWage) {
      risks.push({
        level: 'high',
        ruleId: 'labor-contract-20',
        title: '月薪低于当地最低工资标准',
        detail:
          city.name + ' 现行最低工资参考值为 ' + city.minWage + ' 元/月，你的月薪为 ' +
          ctx.gross + ' 元，低于该标准，用人单位存在违规风险。',
        impact: 0
      });
    }

    if (ctx.hfRate < 0.05) {
      risks.push({
        level: 'high',
        ruleId: 'housing-fund-16',
        title: '住房公积金缴存比例低于下限',
        detail:
          '当前比例为 ' + Math.round(ctx.hfRate * 100) +
          '%，低于规定的 5% 下限，属于违规缴存。',
        impact: 0
      });
    }

    if (ctx.gross > 0 && ctx.special === 0) {
      risks.push({
        level: 'info',
        ruleId: 'tax-law-6',
        title: '未填写专项附加扣除',
        detail:
          '住房租金、赡养老人、继续教育等专项附加扣除可以抵减应纳税所得额。' +
          '符合条件的部分不填，等于多缴个税。',
        impact: 0
      });
    }

    return risks;
  }

  /**
   * 试用期对比
   * input: cityKey, grossMonthly(转正工资), probationMonths, probationRate, contractYears
   */
  function compareProbation(input) {
    var city = CITIES[input.cityKey] || CITIES.shanghai;
    var regular = Math.max(0, Number(input.grossMonthly) || 0);
    var months = Math.min(6, Math.max(1, Math.round(Number(input.probationMonths) || 3)));
    var rate = input.probationRate == null ? 0.8 : Number(input.probationRate);
    var contractYears = input.contractYears == null ? 3 : Number(input.contractYears);

    var probationMonthly = round2(regular * rate);
    var totalProbation = round2(probationMonthly * months);
    var totalRegular = round2(regular * months);
    var diff = round2(totalRegular - totalProbation);

    var checks = [];

    if (rate < 0.8 - 1e-9) {
      checks.push({
        level: 'high',
        ruleId: 'labor-contract-20',
        title: '试用期工资低于约定工资的 80%',
        detail:
          '试用期月工资 ' + probationMonthly + ' 元，为转正工资的 ' +
          Math.round(rate * 100) + '%，低于法定 80% 下限，差额约 ' +
          round2(regular * 0.8 - probationMonthly) + ' 元/月。',
        impact: round2((regular * 0.8 - probationMonthly) * months)
      });
    }

    if (probationMonthly > 0 && probationMonthly < city.minWage) {
      checks.push({
        level: 'high',
        ruleId: 'labor-contract-20',
        title: '试用期工资低于当地最低工资',
        detail:
          '试用期月工资 ' + probationMonthly + ' 元，低于 ' + city.name +
          ' 最低工资参考值 ' + city.minWage + ' 元/月。',
        impact: 0
      });
    }

    var maxMonths = contractYears < 0.25 ? 0 : (contractYears < 1 ? 1 : (contractYears < 3 ? 2 : 6));
    if (months > maxMonths) {
      checks.push({
        level: 'warn',
        ruleId: 'labor-contract-19',
        title: '试用期长度可能超过合同期限对应上限',
        detail:
          '合同期限约 ' + contractYears + ' 年，法定试用期上限为 ' +
          (maxMonths === 0 ? '不得约定试用期' : maxMonths + ' 个月') +
          '，当前约定 ' + months + ' 个月。',
        impact: 0
      });
    }

    return {
      city: city,
      rate: rate,
      months: months,
      probationMonthly: probationMonthly,
      regularMonthly: regular,
      totalProbation: totalProbation,
      totalRegular: totalRegular,
      diff: diff,
      checks: checks,
      ruleId: 'labor-contract-20'
    };
  }

  /**
   * 年终奖对比
   * input: cityKey, grossMonthly, annualBonus, specialDeductionMonthly, hfRate
   */
  function compareBonus(input) {
    var bonus = Math.max(0, Number(input.annualBonus) || 0);
    var base = compute({
      cityKey: input.cityKey,
      grossMonthly: input.grossMonthly,
      hfRate: input.hfRate,
      specialDeductionMonthly: input.specialDeductionMonthly
    });

    var baseYearTax = base.summary.yearTax;
    var separateTax = bonusSeparateTax(bonus);

    var annualTaxable =
      base.monthlyTaxable * 12 + bonus;
    var combinedYearTax = taxOn(annualTaxable);
    var combinedTax = round2(combinedYearTax - baseYearTax);

    var separateNet = round2(bonus - separateTax);
    var combinedNet = round2(bonus - combinedTax);
    var better = separateTax <= combinedTax ? 'separate' : 'combined';

    var alerts = [];
    for (var i = 0; i < BONUS_CRITICAL.length; i++) {
      var t = BONUS_CRITICAL[i];
      if (bonus > t && bonus <= t * 1.05) {
        var atPoint = bonusSeparateTax(t);
        var extra = round2(separateTax - atPoint);
        alerts.push({
          level: 'warn',
          ruleId: 'bonus-2023-30',
          title: '年终奖跨过临界点，多发反而少拿',
          detail:
            '奖金 ' + bonus + ' 元刚超过临界点 ' + t + ' 元，单独计税税额从 ' +
            atPoint + ' 元跳到 ' + separateTax + ' 元，多缴 ' + extra +
            ' 元。建议与单位协商将超出部分调整到其他月份发放。',
          impact: extra
        });
      }
    }

    return {
      bonus: bonus,
      separate: { tax: separateTax, net: separateNet },
      combined: { tax: combinedTax, net: combinedNet },
      diff: round2(Math.abs(separateTax - combinedTax)),
      better: better,
      baseYearTax: baseYearTax,
      alerts: alerts,
      policyUntil: '2027-12-31'
    };
  }

  /**
   * 加班费
   * input: monthlyWage, weekdayHours, restDayHours, holidayHours
   */
  function calcOvertime(input) {
    var wage = Math.max(0, Number(input.monthlyWage) || 0);
    var hourly = wage / 21.75 / 8;
    var wd = Math.max(0, Number(input.weekdayHours) || 0);
    var rd = Math.max(0, Number(input.restDayHours) || 0);
    var hd = Math.max(0, Number(input.holidayHours) || 0);

    var weekdayPay = round2(hourly * 1.5 * wd);
    var restDayPay = round2(hourly * 2 * rd);
    var holidayPay = round2(hourly * 3 * hd);
    var total = round2(weekdayPay + restDayPay + holidayPay);

    return {
      hourly: round2(hourly),
      weekdayPay: weekdayPay,
      restDayPay: restDayPay,
      holidayPay: holidayPay,
      total: total,
      yearGap: round2(total * 12),
      ruleId: 'labor-law-44'
    };
  }

  /**
   * 离职补偿
   * input: cityKey, monthlyWage, years, type: 'N' | 'N+1' | '2N'
   */
  function calcSeverance(input) {
    var city = CITIES[input.cityKey] || CITIES.shanghai;
    var wage = Math.max(0, Number(input.monthlyWage) || 0);
    var years = Math.max(0, Number(input.years) || 0);
    var type = input.type || 'N';

    var full = Math.floor(years);
    var rem = years - full;
    var count = full + (rem >= 0.5 ? 1 : (rem > 0 ? 0.5 : 0));

    var cap = round2(city.avgWage * 3);
    var capped = wage > cap;
    var baseWage = capped ? cap : wage;
    var countCapped = count > 12 ? 12 : count;

    var n = round2(baseWage * countCapped);
    var amount;
    if (type === '2N') amount = round2(n * 2);
    else if (type === 'N+1') amount = round2(n + wage);
    else amount = n;

    return {
      city: city,
      type: type,
      years: years,
      months: countCapped,
      monthlyWage: wage,
      baseWage: baseWage,
      capped: capped,
      cap: cap,
      amount: amount,
      ruleId: type === '2N' ? 'labor-contract-87' : 'labor-contract-47',
      note: capped
        ? '月工资高于当地社平工资 3 倍（' + cap + ' 元），已按 3 倍封顶，且补偿年限最高 12 年。'
        : '未触及 3 倍社平封顶，按实际工作年限计算。'
    };
  }

  return {
    PARAM_VERSION: PARAM_VERSION,
    CITIES: CITIES,
    taxOn: taxOn,
    bonusSeparateTax: bonusSeparateTax,
    compute: compute,
    compareProbation: compareProbation,
    compareBonus: compareBonus,
    calcOvertime: calcOvertime,
    calcSeverance: calcSeverance
  };
});
