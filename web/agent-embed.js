/**
 * 一行接入：把「顶部 AI 入口 + 右侧聊天栏」注入到任意薪事通页面
 *
 * 用法（放在薪事通 index.html 的 </body> 前）：
 *   <script src="http://127.0.0.1:3000/agent-embed.js"></script>
 *
 * 说明：脚本从自己的 src 推断服务地址，因此也支持部署到其它主机；
 * 页面若是直接双击打开（file://），请求会带上 Origin: null，服务端已允许跨域。
 */
(function () {
  'use strict';
  if (window.__XST_AGENT_EMBEDDED) return;
  window.__XST_AGENT_EMBEDDED = true;

  var selfScript = document.currentScript;
  var base = window.__XST_AGENT_BASE ||
    (selfScript && selfScript.src ? new URL(selfScript.src).origin : 'http://127.0.0.1:3000');
  window.__AGENT_API_BASE = base;

  var HERO_HTML = '' +
    '<section class="ai-hero no-print" id="aiHero">' +
      '<div class="ai-hero-glow" aria-hidden="true"></div>' +
      '<form class="ai-hero-form" id="aiHeroForm" autocomplete="off">' +
        '<div class="ai-hero-label">' +
          '<span class="ai-dot" aria-hidden="true"></span>' +
          '<span>AI 薪资助手</span>' +
          '<span class="ai-hero-sub">一句话说清 offer，剩下交给它</span>' +
        '</div>' +
        '<div class="ai-hero-row">' +
          '<input id="aiHeroInput" type="text" maxlength="200" placeholder="比如：深圳 22K 按最低基数缴社保，到手多少？">' +
          '<button class="btn ai-hero-btn" type="submit">问 AI →</button>' +
        '</div>' +
        '<div class="ai-hero-chips">' +
          '<button type="button" class="ai-hero-chip" data-q="深圳 22K 按最低基数缴社保，到手多少">深圳 22K 低基数</button>' +
          '<button type="button" class="ai-hero-chip" data-q="北京 15K，公积金按 12% 交，到手多少">北京 15K 高公积金</button>' +
          '<button type="button" class="ai-hero-chip" data-q="试用期 8K 转正 10K，试用期工资合法吗">试用期工资合法吗</button>' +
          '<button type="button" class="ai-hero-chip" data-q="杭州被裁，月薪 18K 工作 3 年，经济补偿金多少">被裁能拿多少补偿</button>' +
        '</div>' +
      '</form>' +
    '</section>';

  var ASIDE_HTML = '' +
    '<aside class="agent-panel no-print">' +
      '<div class="agent-head">' +
        '<div class="eyebrow">AI</div>' +
        '<h2>直接描述你的 offer</h2>' +
      '</div>' +
      '<div id="chat" class="agent-chat"></div>' +
      '<form id="composer" class="agent-composer">' +
        '<div class="composer-box">' +
          '<textarea id="input" rows="1" placeholder="问薪事通：深圳 22K 按最低基数缴社保，到手多少"></textarea>' +
          '<div class="composer-tools">' +
            '<button type="button" class="mode-pill" id="modePill" data-mode="chat" aria-label="切换 Chat / Agent 模式">' +
              '<span class="mode-ico" aria-hidden="true">💬</span><span class="mode-name">Chat</span><span class="mode-caret" aria-hidden="true">⌄</span>' +
            '</button>' +
            '<button class="send-btn" type="submit" aria-label="发送" title="发送">↑</button>' +
          '</div>' +
        '</div>' +
      '</form>' +
    '</aside>';

  function loadScript(src, onload) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = onload || null;
    s.onerror = function () {
      console.warn('[agent-embed] 加载失败：' + src + '（服务端是否已启动？）');
    };
    document.body.appendChild(s);
  }

  function inject() {
    // 顶部入口：插在 header 后面，尽量留在 .wrap 内以继承宽度
    if (!document.getElementById('aiHero')) {
      var header = document.querySelector('header');
      var holder = document.createElement('div');
      holder.innerHTML = HERO_HTML;
      var hero = holder.firstElementChild;
      if (header && header.parentNode) header.parentNode.insertBefore(hero, header.nextSibling);
      else document.body.insertBefore(hero, document.body.firstChild);
    }

    // 右侧聊天栏
    if (!document.querySelector('.agent-panel')) {
      var box = document.createElement('div');
      box.innerHTML = ASIDE_HTML;
      document.body.appendChild(box.firstElementChild);
    }

    if (!document.querySelector('link[href$="chat-panel.css"]')) {
      var css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = base + '/chat-panel.css';
      document.head.appendChild(css);
    }

    loadScript(base + '/bridge.js', function () {
      loadScript(base + '/chat.js');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject);
  } else {
    inject();
  }
})();
