'use strict';
/**
 * 故障表：把技术异常翻译成用户能看懂的中文，并标注「能不能续跑」。
 * 纪律：用户界面永远不出现 terminated / socket hang up / 堆栈原文。
 *       自己抛的错误本来就是中文（如「尚未配置 API Key」），原样保留，只补 code。
 */

const TABLE = [
  {
    code: 'MAX_ROUNDS',
    user: '推理轮数已达上限，请把问题拆小一点再问',
    retryable: false,
    test: (e) => e && e.code === 'MAX_ROUNDS'
  },
  {
    code: 'QUEUE_FULL',
    user: '服务器繁忙，请稍后再试',
    retryable: true,
    test: (e) => e && e.code === 'QUEUE_FULL'
  },
  {
    code: 'EMPTY_ANSWER',
    user: '模型这次没给出有效回答，可以点「继续上次回答」重试',
    retryable: true,
    test: (e) => e && e.code === 'EMPTY_ANSWER'
  },
  {
    code: 'RATE_LIMIT',
    user: '模型当前繁忙，已自动切换线路，请稍等',
    retryable: true,
    test: (e, m) => e && e.status === 429
  },
  {
    code: 'AUTH',
    user: 'API Key 无效或已过期，请在页面上重新配置',
    retryable: false,
    test: (e) => e && (e.status === 401 || e.status === 403)
  },
  {
    code: 'BAD_REQUEST',
    user: '请求参数有问题，请换个说法再试',
    retryable: false,
    test: (e) => e && e.status === 400
  },
  {
    code: 'CANCEL',
    user: '已取消',
    retryable: false,
    test: (e) => e && e.status === 499
  },
  {
    code: 'TIMEOUT',
    user: '模型响应超时，可以点「继续上次回答」接着跑',
    retryable: true,
    test: (e) => e && e.status === 504
  },
  {
    code: 'UPSTREAM_DOWN',
    user: '模型服务暂时不可用，可以点「继续上次回答」接着跑',
    retryable: true,
    test: (e, m) => (e && e.status >= 500) ||
      /terminated|socket hang up|ECONNRESET|fetch failed|stream/i.test(m)
  },
  {
    code: 'UNKNOWN',
    user: '出了一点问题，请重试一次',
    retryable: true,
    test: () => true
  }
];

function pick(err, raw) {
  for (const row of TABLE) {
    try {
      if (row.test(err, raw)) return row;
    } catch (e) { /* 判据本身出错就当不匹配 */ }
  }
  return TABLE[TABLE.length - 1];
}

// 技术原文特征：命中就不许出现在用户界面，哪怕整句里夹着中文
const TECH = /terminated|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|undici|aborted|stream|stack|at \S+ \(/i;

/**
 * @returns {{code:string, message:string, retryable:boolean}}
 */
function toUserText(err) {
  const raw = String((err && err.message) || err || '').trim();
  const row = pick(err, raw);
  // 自己写的中文错误更具体，保留；英文或夹带技术原文的一律替换
  const friendly = !TECH.test(raw) && /[\u4e00-\u9fff]/.test(raw);
  return {
    code: row.code,
    message: friendly ? raw.slice(0, 200) : row.user,
    retryable: row.retryable
  };
}

/** 故障表本身，供文档/自检读取 */
function list() {
  return TABLE.map(r => ({ code: r.code, user: r.user, retryable: r.retryable }));
}

module.exports = { toUserText, list };
