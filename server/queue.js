/**
 * 简易并发队列
 * - 限制同时执行的任务数（concurrency）
 * - 限制队列最大长度（maxQueue），超出直接拒绝
 * - 任务入队时回调 onWait（用于告诉前端排队位置）
 */
'use strict';

function createQueue({ concurrency = 5, maxQueue = 50 } = {}) {
  const queue = [];
  let active = 0;

  function drain() {
    while (active < concurrency && queue.length) {
      const job = queue.shift();
      active++;
      // 通知前端：你已开始执行（不再排队）
      job.onStart && job.onStart(queue.length);
      Promise.resolve()
        .then(() => job.fn())
        .catch(err => { job.onError && job.onError(err); })
        .finally(() => {
          active--;
          job.onFinally && job.onFinally();
          drain();
        });
    }
  }

  return {
    /**
     * @param {Function} fn 实际要执行的 async 函数
     * @param {Function} onWait 排队时回调（position）
     * @param {Function} onStart 开始执行时回调
     * @param {Function} onError 异常回调
     * @param {Function} onFinally 完成回调
     * @returns {boolean} 是否入队成功
     */
    submit(fn, { onWait, onStart, onError, onFinally } = {}) {
      if (queue.length >= maxQueue) return false;
      queue.push({ fn, onStart, onError, onFinally });
      // 通知前端排队位置（在它之前还有多少人）
      onWait && onWait(queue.length - 1);
      drain();
      return true;
    },
    stats() {
      return { active, waiting: queue.length, concurrency, maxQueue };
    }
  };
}

module.exports = { createQueue };
