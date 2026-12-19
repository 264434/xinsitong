/**
 * 调用目标链装配层
 * 把 .env 读成一条按优先级排列的目标数组，其它模块不关心环境变量细节
 */
'use strict';

const DEFAULT_FALLBACKS = 'glm-4-flash,glm-4.6';

/**
 * @param {object} env 一般传 process.env
 * @returns {Array<{provider:string, baseURL:string, apiKey:string, model:string}>}
 */
function buildTargets(env = process.env) {
  const targets = [];
  const zhipuKey = env.ZHIPU_API_KEY || env.LLM_API_KEY || '';

  if (zhipuKey) {
    const baseURL = env.LLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4';
    const mainModel = env.LLM_MODEL || 'glm-4.5-flash';
    targets.push({ provider: 'zhipu', baseURL, apiKey: zhipuKey, model: mainModel });

    const fallbackRaw = env.LLM_MODEL_FALLBACKS === undefined ? DEFAULT_FALLBACKS : env.LLM_MODEL_FALLBACKS;
    const seen = new Set([mainModel]);
    fallbackRaw.split(',').map(s => s.trim()).filter(Boolean).forEach(model => {
      if (seen.has(model)) return;
      seen.add(model);
      targets.push({ provider: 'zhipu', baseURL, apiKey: zhipuKey, model });
    });
  }

  if (env.SILICONFLOW_API_KEY) {
    targets.push({
      provider: 'siliconflow',
      baseURL: env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1',
      apiKey: env.SILICONFLOW_API_KEY,
      model: env.SILICONFLOW_MODEL || 'Qwen/Qwen2.5-7B-Instruct'
    });
  }

  return targets;
}

/** 打印用：provider:model → provider:model，绝不包含 Key */
function summarize(targets) {
  return targets.map(t => `${t.provider}:${t.model}`).join(' → ');
}

module.exports = { buildTargets, summarize };
