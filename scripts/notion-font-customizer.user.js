// ==UserScript==
// @name         Notion 字体自定义（正文 / 标题 / 代码 + 字号行距）
// @namespace    https://example.com/notion-font-customizer
// @version      1.0.0
// @description  自定义 Notion 页面字体：正文、标题、代码块可分别设置（内置常用字体 + 自定义字体名），支持字号缩放、行高与字间距调节；浮动面板实时预览，设置自动保存，适配 notion.so 与 notion.site。
// @author       You
// @match        https://*.notion.so/*
// @match        https://*.notion.site/*
// @match        https://*.notion.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-end
// @noframes
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/notion-font-customizer.user.js
// @downloadURL  https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/notion-font-customizer.user.js
// ==/UserScript==

/*
 * 使用说明
 * --------
 * 1. 安装后打开任意 Notion 页面，右下角会出现 "Aa" 悬浮球，点击打开设置面板；
 * 2. 分别为 正文 / 标题 / 代码 选择字体，改动即时生效并自动保存；
 * 3. 选择 "自定义..." 可手动输入本机已安装的任意字体名称；
 * 4. 字号缩放会等比缩放正文与各级标题；行高、字间距默认关闭，勾选后生效；
 * 5. 悬浮球可拖动到任意位置；隐藏后可通过 Tampermonkey 图标菜单重新显示。
 *
 * 实现说明：Notion 把字体写进元素的内联 style，本脚本通过注入 !important
 * 样式表覆盖（纯 CSS、无轮询，对性能无影响）；标题字号是相对单位，因此
 * 覆盖 .notion-page-content 的基准字号即可让标题自动等比缩放。
 */

(function () {
  'use strict';

  /* ==================== 设置存取 ==================== */

  const STORE_KEY = 'notion-font-customizer:settings:v1';

  const DEFAULTS = {
    bodyFont: '',        // 正文字体栈；'' = 跟随 Notion 默认
    headingFont: '',     // 标题字体栈；'' = 跟随正文
    codeFont: '',        // 代码字体栈；'' = 保持 Notion 默认
    customBody: '',      // 正文自定义字体名（用于回显）
    customHeading: '',   // 标题自定义字体名
    customCode: '',      // 代码自定义字体名
    scale: 1,            // 字号缩放 0.8 - 1.5
    lhOn: false,         // 是否启用自定义行高
    lh: 1.5,             // 行高
    lsOn: false,         // 是否启用自定义字间距
    ls: 0,               // 字间距 px
    showBall: true,      // 是否显示悬浮球
    ballPos: null        // 悬浮球位置 {left, top}
  };

  function num(v, min, max, fallback) {
    v = parseFloat(v);
    if (isNaN(v)) return fallback;
    return Math.min(max, Math.max(min, v));
  }

  function str(v) {
    return typeof v === 'string' ? v.slice(0, 300) : '';
  }

  function loadSettings() {
    let raw = null;
    try { if (typeof GM_getValue === 'function') raw = GM_getValue(STORE_KEY); } catch (e) { /* ignore */ }
    if (raw === null || raw === undefined) {
      try { raw = localStorage.getItem(STORE_KEY); } catch (e) { /* ignore */ }
    }
    if (raw === null || raw === undefined) return {};
    try { raw = (typeof raw === 'string') ? JSON.parse(raw) : raw; } catch (e) { return {}; }
    if (!raw || typeof raw !== 'object') return {};

    // 逐字段校验，防止旧版本/手改数据出错
    return {
      bodyFont: str(raw.bodyFont),
      headingFont: str(raw.headingFont),
      codeFont: str(raw.codeFont),
      customBody: str(raw.customBody),
      customHeading: str(raw.customHeading),
      customCode: str(raw.customCode),
      scale: num(raw.scale, 0.8, 1.5, 1),
      lhOn: !!raw.lhOn,
      lh: num(raw.lh, 1.1, 2.2, 1.5),
      lsOn: !!raw.lsOn,
      ls: num(raw.ls, -0.5, 2, 0),
      showBall: raw.showBall === undefined ? true : !!raw.showBall,
      ballPos: (raw.ballPos && typeof raw.ballPos === 'object' &&
                isFinite(raw.ballPos.left) && isFinite(raw.ballPos.top))
        ? { left: raw.ballPos.left, top: raw.ballPos.top } : null
    };
  }

  function saveSettings() {
    const data = JSON.stringify(settings);
    try { if (typeof GM_setValue === 'function') { GM_setValue(STORE_KEY, data); return; } } catch (e) { /* ignore */ }
    try { localStorage.setItem(STORE_KEY, data); } catch (e) { /* ignore */ }
  }

  let settings = Object.assign({}, DEFAULTS, loadSettings());

  /* ==================== 内置字体表 ==================== */
  // [显示名, CSS 字体栈, 用于检测是否安装的首选 family]

  const SANS_FONTS = [
    ['微软雅黑 (Windows)', '"Microsoft YaHei", "微软雅黑", "PingFang SC", sans-serif', 'Microsoft YaHei'],
    ['苹方 (macOS)', '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif', 'PingFang SC'],
    ['黑体', '"SimHei", "黑体", "PingFang SC", "Microsoft YaHei", sans-serif', 'SimHei'],
    ['思源黑体', '"Source Han Sans SC", "思源黑体", "Source Han Sans CN", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif', 'Source Han Sans SC'],
    ['HarmonyOS Sans', '"HarmonyOS Sans SC", "HarmonyOS Sans", "Microsoft YaHei", sans-serif', 'HarmonyOS Sans SC'],
    ['Inter', 'Inter, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif', 'Inter'],
    ['Segoe UI (Windows)', '"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif', 'Segoe UI'],
    ['冬青黑体 (macOS)', '"Hiragino Sans GB", "PingFang SC", "Microsoft YaHei", sans-serif', 'Hiragino Sans GB']
  ];

  const SERIF_FONTS = [
    ['宋体', '"SimSun", "宋体", "Songti SC", serif', 'SimSun'],
    ['思源宋体', '"Source Han Serif SC", "思源宋体", "Source Han Serif CN", "Noto Serif CJK SC", serif', 'Source Han Serif SC'],
    ['楷体', '"KaiTi", "楷体", "Kaiti SC", "STKaiti", "Microsoft YaHei", serif', 'KaiTi'],
    ['仿宋', '"FangSong", "仿宋", "STFangsong", "Microsoft YaHei", serif', 'FangSong'],
    ['霞鹜文楷', '"LXGW WenKai", "霞鹜文楷", "LXGW WenKai Lite", "Microsoft YaHei", serif', 'LXGW WenKai'],
    ['Times New Roman', '"Times New Roman", "Songti SC", "SimSun", serif', 'Times New Roman'],
    ['Georgia', 'Georgia, "Times New Roman", "Songti SC", serif', 'Georgia']
  ];

  const MONO_FONTS = [
    ['Consolas (Windows)', 'Consolas, "Courier New", monospace', 'Consolas'],
    ['Menlo (macOS)', 'Menlo, Consolas, "Courier New", monospace', 'Menlo'],
    ['JetBrains Mono', '"JetBrains Mono", Consolas, Menlo, monospace', 'JetBrains Mono'],
    ['Cascadia Code', '"Cascadia Code", "Cascadia Mono", Consolas, Menlo, monospace', 'Cascadia Code'],
    ['思源等宽', '"Source Han Mono SC", "思源等宽", "Noto Sans Mono CJK SC", Consolas, monospace', 'Source Han Mono SC'],
    ['更纱等宽 (Sarasa)', '"Sarasa Mono SC", "Sarasa Term SC", Consolas, Menlo, monospace', 'Sarasa Mono SC'],
    ['Courier New', '"Courier New", monospace', 'Courier New']
  ];

  const CUSTOM_VALUE = '__custom__';

  /* ==================== 核心：生成覆盖 CSS ==================== */

  let styleEl = null;

  function buildCSS(s) {
    const rules = [];

    // 正文字体：
    // - .notion-page-content 本身（段落靠继承拿到字体）
    // - 内容区里带内联 font-family 的元素（标题叶子等），排除代码块 / pre / code / 公式
    // - 页面大标题（位于 .notion-page-content 之外的 notion-page-block）
    // 注意：复杂排除链必须包在 :where() 里（零优先级），否则 :not() 的参数会
    // 累积优先级，把后面标题 / 代码规则的 !important 也压掉（已实测踩坑）。
    if (s.bodyFont) {
      rules.push(
        '.notion-page-content,' +
        '.notion-page-content :where([style*="font-family"]' +
        ':not(code):not(pre)' +
        ':not(.notion-code-block):not(.notion-code-block *)' +
        ':not(.katex):not(.katex *)),' +
        '.notion-selectable.notion-page-block,' +
        '.notion-selectable.notion-page-block :where([style*="font-family"])' +
        '{font-family:' + s.bodyFont + ' !important}'
      );
    }

    // 标题字体：当前 Notion 的 H1/H2/H3 渲染为 h2/h3/h4（页面大标题为 h1），
    // 另保留块类名选择器兜底；标题内的行内代码同样被排除，交给代码规则。
    if (s.headingFont) {
      rules.push(
        '.notion-page-content h2,' +
        '.notion-page-content h3,' +
        '.notion-page-content h4,' +
        '.notion-selectable.notion-page-block h1,' +
        '.notion-page-content :where(.notion-header-block, .notion-sub_header-block,' +
        ' .notion-sub_sub_header-block) :where([style*="font-family"]' +
        ':not(code):not(pre)' +
        ':not(.notion-code-block):not(.notion-code-block *)' +
        ':not(.katex):not(.katex *))' +
        '{font-family:' + s.headingFont + ' !important}'
      );
    }

    // 代码字体：代码块 .notion-code-block、pre、行内 code 元素。
    if (s.codeFont) {
      rules.push(
        '.notion-page-content .notion-code-block,' +
        '.notion-page-content .notion-code-block *,' +
        '.notion-page-content pre,' +
        '.notion-page-content pre *,' +
        '.notion-page-content code,' +
        '.notion-page-content code *' +
        '{font-family:' + s.codeFont + ' !important}'
      );
    }

    // 字号缩放：覆盖 .notion-page-content 的基准字号（默认 16px）。
    // 各级标题使用 em 相对单位，会随基准自动等比缩放。
    if (Math.abs(s.scale - 1) > 0.001) {
      rules.push(
        '.notion-page-content{font-size:calc(16px * ' + Number(s.scale.toFixed(2)) + ') !important}'
      );
    }

    // 行高
    if (s.lhOn) {
      rules.push(
        '.notion-page-content,' +
        '.notion-page-content *{line-height:' + Number(s.lh.toFixed(2)) + ' !important}'
      );
    }

    // 字间距
    if (s.lsOn) {
      rules.push(
        '.notion-page-content,' +
        '.notion-page-content *{letter-spacing:' + Number(s.ls.toFixed(2)) + 'px !important}'
      );
    }

    return rules.join('\n');
  }

  function applyCSS() {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'nfc-style';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = buildCSS(settings);
  }

  /* ==================== 工具函数 ==================== */

  function el(id) { return document.getElementById(id); }

  function toast(msg) {
    let t = el('nfc-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'nfc-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.setAttribute('data-show', '1');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { t.removeAttribute('data-show'); }, 2600);
  }

  function fontNameOf(stack) {
    if (!stack) return '';
    const m = stack.match(/^"([^"]+)"/);
    return m ? m[1] : stack.split(',')[0].trim();
  }

  /* ==================== 界面样式 ==================== */

  const UI_CSS = [
    '#nfc-ball{position:fixed;right:20px;bottom:20px;width:40px;height:40px;border-radius:50%;',
    'z-index:2147483000;display:flex;align-items:center;justify-content:center;cursor:pointer;',
    'font-family:Georgia,"Times New Roman",serif;font-weight:700;font-size:15px;user-select:none;',
    'background:rgba(255,255,255,.9);color:#37352f;border:1px solid rgba(15,15,15,.08);',
    'box-shadow:0 2px 10px rgba(15,15,15,.12);transition:transform .15s,box-shadow .15s;}',
    '#nfc-ball:hover{transform:scale(1.08);box-shadow:0 4px 14px rgba(15,15,15,.18);}',
    '#nfc-ball[data-theme="dark"]{background:rgba(37,37,37,.92);color:rgba(255,255,255,.87);',
    'border-color:rgba(255,255,255,.094);}',
    '#nfc-ball.nfc-dragging{transition:none;cursor:grabbing;}',

    '#nfc-panel{position:fixed;right:20px;bottom:72px;width:308px;max-height:calc(100vh - 110px);',
    'overflow-y:auto;z-index:2147483001;border-radius:10px;display:none;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;',
    'background:#fff;color:#37352f;border:1px solid rgba(15,15,15,.06);',
    'box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 12px;',
    'font-size:13px;line-height:1.45;}',
    '#nfc-panel.nfc-open{display:block;}',
    '#nfc-panel[data-theme="dark"]{background:#252525;color:rgba(255,255,255,.87);',
    'border-color:rgba(255,255,255,.074);box-shadow:rgba(0,0,0,.4) 0 6px 18px;}',
    '#nfc-panel *{box-sizing:border-box;}',

    '#nfc-panel .nfc-head{display:flex;align-items:center;justify-content:space-between;',
    'padding:11px 14px 9px;position:sticky;top:0;background:inherit;z-index:2;',
    'border-bottom:1px solid rgba(15,15,15,.05);}',
    '#nfc-panel[data-theme="dark"] .nfc-head{border-bottom-color:rgba(255,255,255,.074);}',
    '#nfc-panel .nfc-title{font-weight:600;font-size:13.5px;display:flex;align-items:center;gap:7px;}',
    '#nfc-panel .nfc-title .nfc-glyph{font-family:Georgia,serif;font-weight:700;font-size:15px;',
    'color:rgb(35,131,226);}',
    '#nfc-close{border:none;background:none;cursor:pointer;font-size:16px;line-height:1;',
    'color:rgba(55,53,47,.45);padding:3px 5px;border-radius:4px;font-family:inherit;}',
    '#nfc-close:hover{background:rgba(55,53,47,.06);color:rgba(55,53,47,.8);}',
    '#nfc-panel[data-theme="dark"] #nfc-close{color:rgba(255,255,255,.4);}',
    '#nfc-panel[data-theme="dark"] #nfc-close:hover{background:rgba(255,255,255,.08);color:rgba(255,255,255,.8);}',

    '#nfc-panel .nfc-body{padding:10px 14px 13px;}',
    '#nfc-panel .nfc-sec{margin:7px 0 3px;font-size:11.5px;font-weight:600;',
    'color:rgba(55,53,47,.5);letter-spacing:.02em;}',
    '#nfc-panel[data-theme="dark"] .nfc-sec{color:rgba(255,255,255,.44);}',
    '#nfc-panel .nfc-row{margin:7px 0;}',
    '#nfc-panel .nfc-row>label{display:block;margin-bottom:4px;color:inherit;font-size:12.5px;}',
    '#nfc-panel .nfc-row>label .nfc-sub{color:rgba(55,53,47,.4);font-weight:400;}',
    '#nfc-panel[data-theme="dark"] .nfc-row>label .nfc-sub{color:rgba(255,255,255,.35);}',

    '#nfc-panel select{width:100%;height:30px;padding:0 8px;font-size:12.5px;font-family:inherit;',
    'border-radius:5px;border:1px solid rgba(15,15,15,.12);background:#fff;color:#37352f;',
    'cursor:pointer;appearance:auto;}',
    '#nfc-panel select:focus{outline:none;border-color:rgb(35,131,226);',
    'box-shadow:0 0 0 2px rgba(35,131,226,.15);}',
    '#nfc-panel[data-theme="dark"] select{background:#313131;color:rgba(255,255,255,.87);',
    'border-color:rgba(255,255,255,.11);}',
    '#nfc-panel option{background:#fff;color:#37352f;}',
    '#nfc-panel[data-theme="dark"] option{background:#313131;color:rgba(255,255,255,.87);}',

    '#nfc-custom-row{display:none;margin:6px 0 8px;gap:6px;align-items:center;}',
    '#nfc-custom-row.nfc-show{display:flex;}',
    '#nfc-custom-row input{flex:1;height:30px;min-width:0;padding:0 9px;font-size:12.5px;',
    'font-family:inherit;border-radius:5px;border:1px solid rgba(15,15,15,.12);background:#fff;',
    'color:#37352f;}',
    '#nfc-panel[data-theme="dark"] #nfc-custom-row input{background:#313131;',
    'color:rgba(255,255,255,.87);border-color:rgba(255,255,255,.11);}',
    '#nfc-custom-row input:focus{outline:none;border-color:rgb(35,131,226);}',
    '#nfc-custom-row button{height:30px;padding:0 12px;font-size:12.5px;font-family:inherit;',
    'border-radius:5px;border:1px solid rgba(15,15,15,.12);background:#f7f6f3;color:#37352f;',
    'cursor:pointer;white-space:nowrap;}',
    '#nfc-custom-row button:hover{background:#efeeeb;}',
    '#nfc-panel[data-theme="dark"] #nfc-custom-row button{background:#313131;',
    'color:rgba(255,255,255,.87);border-color:rgba(255,255,255,.11);}',
    '#nfc-panel[data-theme="dark"] #nfc-custom-row button:hover{background:#3a3a3a;}',

    '#nfc-panel .nfc-slider-row{display:flex;align-items:center;gap:10px;margin:6px 0 10px;}',
    '#nfc-panel .nfc-slider-row input[type="range"]{flex:1;height:16px;accent-color:rgb(35,131,226);',
    'cursor:pointer;margin:0;padding:0;}',
    '#nfc-panel .nfc-slider-val{min-width:44px;text-align:right;font-size:12px;',
    'color:rgba(55,53,47,.65);font-variant-numeric:tabular-nums;}',
    '#nfc-panel[data-theme="dark"] .nfc-slider-val{color:rgba(255,255,255,.55);}',
    '#nfc-panel .nfc-mini-btn{border:none;background:none;cursor:pointer;font-size:11.5px;',
    'font-family:inherit;color:rgb(35,131,226);padding:2px 4px;border-radius:4px;}',
    '#nfc-panel .nfc-mini-btn:hover{background:rgba(35,131,226,.08);}',
    '#nfc-panel .nfc-check-row{display:flex;align-items:center;gap:7px;margin:8px 0 4px;}',
    '#nfc-panel .nfc-check-row input[type="checkbox"]{accent-color:rgb(35,131,226);width:14px;',
    'height:14px;cursor:pointer;margin:0;flex-shrink:0;}',
    '#nfc-panel .nfc-check-row label{cursor:pointer;font-size:12.5px;}',
    '#nfc-panel .nfc-dep{margin:4px 0 6px 21px;transition:opacity .15s;}',
    '#nfc-panel .nfc-dep.nfc-off{opacity:.4;pointer-events:none;}',

    '#nfc-panel .nfc-foot{display:flex;gap:8px;justify-content:space-between;align-items:center;',
    'padding:10px 14px 12px;border-top:1px solid rgba(15,15,15,.05);margin-top:9px;}',
    '#nfc-panel[data-theme="dark"] .nfc-foot{border-top-color:rgba(255,255,255,.074);}',
    '#nfc-panel .nfc-foot button{flex:1;height:29px;font-size:12.5px;font-family:inherit;',
    'border-radius:5px;cursor:pointer;background:#f7f6f3;color:#37352f;',
    'border:1px solid rgba(15,15,15,.1);}',
    '#nfc-panel .nfc-foot button:hover{background:#efeeeb;}',
    '#nfc-panel[data-theme="dark"] .nfc-foot button{background:#313131;',
    'color:rgba(255,255,255,.87);border-color:rgba(255,255,255,.11);}',
    '#nfc-panel[data-theme="dark"] .nfc-foot button:hover{background:#3a3a3a;}',

    '#nfc-toast{position:fixed;left:50%;bottom:36px;transform:translateX(-50%) translateY(12px);',
    'z-index:2147483600;background:#37352f;color:#fff;font-size:12.5px;padding:8px 16px;',
    'border-radius:6px;opacity:0;pointer-events:none;transition:opacity .25s,transform .25s;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;}',
    '#nfc-toast[data-show]{opacity:1;transform:translateX(-50%) translateY(0);}',

    '@media print{#nfc-ball,#nfc-panel,#nfc-toast{display:none !important;}}'
  ].join('');

  function injectUICSS() {
    const s = document.createElement('style');
    s.id = 'nfc-ui-style';
    s.textContent = UI_CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  /* ==================== 界面结构 ==================== */

  function buildOptions(groups, firstLabel) {
    let html = '<option value="">' + firstLabel + '</option>';
    groups.forEach(function (g) {
      html += '<optgroup label="' + g.label + '">';
      g.fonts.forEach(function (f) {
        html += '<option value="' + escapeAttr(f[1]) + '" data-fam="' + escapeAttr(f[2]) + '">' +
                escapeHTML(f[0]) + '</option>';
      });
      html += '</optgroup>';
    });
    html += '<option value="' + CUSTOM_VALUE + '">自定义...</option>';
    return html;
  }

  function escapeHTML(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escapeAttr(s) { return escapeHTML(s); }

  function buildUI() {
    if (el('nfc-panel')) return; // 防重复注入

    injectUICSS();

    // 悬浮球
    const ball = document.createElement('div');
    ball.id = 'nfc-ball';
    ball.title = 'Notion 字体设置（可拖动）';
    ball.textContent = 'Aa';
    ball.setAttribute('role', 'button');
    ball.setAttribute('tabindex', '0');
    document.body.appendChild(ball);

    // 面板
    const panel = document.createElement('div');
    panel.id = 'nfc-panel';
    panel.innerHTML = [
      '<div class="nfc-head">',
      '  <div class="nfc-title"><span class="nfc-glyph">Aa</span>Notion 字体设置</div>',
      '  <button id="nfc-close" title="关闭">✕</button>',
      '</div>',
      '<div class="nfc-body">',
      '  <div class="nfc-sec">字体</div>',
      '  <div class="nfc-row">',
      '    <label>正文字体 <span class="nfc-sub">段落、列表等</span></label>',
      '    <select id="nfc-body-sel">' + buildOptions(textGroups(), '跟随 Notion 默认') + '</select>',
      '  </div>',
      '  <div class="nfc-row">',
      '    <label>标题字体 <span class="nfc-sub">H1 - H3 与页面大标题</span></label>',
      '    <select id="nfc-head-sel">' + buildOptions(textGroups(), '跟随正文') + '</select>',
      '  </div>',
      '  <div class="nfc-row">',
      '    <label>代码字体 <span class="nfc-sub">代码块与行内代码</span></label>',
      '    <select id="nfc-code-sel">' + buildOptions(monoGroups(), '保持 Notion 默认') + '</select>',
      '  </div>',
      '  <div id="nfc-custom-row">',
      '    <input id="nfc-custom-input" type="text" placeholder="输入本机字体名，如：霞鹜文楷">',
      '    <button id="nfc-custom-apply">应用</button>',
      '  </div>',
      '  <div class="nfc-sec" style="margin-top:13px;">排版</div>',
      '  <div class="nfc-row">',
      '    <label>字号缩放 <span class="nfc-sub">标题自动等比缩放</span></label>',
      '    <div class="nfc-slider-row">',
      '      <input id="nfc-scale" type="range" min="0.8" max="1.5" step="0.05">',
      '      <span class="nfc-slider-val" id="nfc-scale-val">100%</span>',
      '      <button class="nfc-mini-btn" id="nfc-scale-reset">重置</button>',
      '    </div>',
      '  </div>',
      '  <div class="nfc-row">',
      '    <div class="nfc-check-row">',
      '      <input type="checkbox" id="nfc-lh-on">',
      '      <label for="nfc-lh-on">自定义行高</label>',
      '    </div>',
      '    <div class="nfc-dep" id="nfc-lh-dep">',
      '      <div class="nfc-slider-row" style="margin:2px 0 0;">',
      '        <input id="nfc-lh" type="range" min="1.1" max="2.2" step="0.05">',
      '        <span class="nfc-slider-val" id="nfc-lh-val">1.50</span>',
      '      </div>',
      '    </div>',
      '  </div>',
      '  <div class="nfc-row">',
      '    <div class="nfc-check-row">',
      '      <input type="checkbox" id="nfc-ls-on">',
      '      <label for="nfc-ls-on">自定义字间距</label>',
      '    </div>',
      '    <div class="nfc-dep" id="nfc-ls-dep">',
      '      <div class="nfc-slider-row" style="margin:2px 0 0;">',
      '        <input id="nfc-ls" type="range" min="-0.5" max="2" step="0.05">',
      '        <span class="nfc-slider-val" id="nfc-ls-val">0px</span>',
      '      </div>',
      '    </div>',
      '  </div>',
      '</div>',
      '<div class="nfc-foot">',
      '  <button id="nfc-reset">恢复默认</button>',
      '  <button id="nfc-hideball">隐藏悬浮球</button>',
      '</div>'
    ].join('');
    document.body.appendChild(panel);

    wireEvents();
    syncUI();
    restoreBallPos();
    applyBallVisibility();
    syncTheme();
  }

  function textGroups() {
    return [
      { label: '无衬线（黑体类）', fonts: SANS_FONTS },
      { label: '衬线（宋体 / 楷体类）', fonts: SERIF_FONTS }
    ];
  }
  function monoGroups() {
    return [{ label: '等宽（代码）', fonts: MONO_FONTS }];
  }

  /* ==================== 事件绑定 ==================== */

  let customTarget = 'bodyFont'; // 当前自定义输入针对哪个下拉

  function wireEvents() {
    const ball = el('nfc-ball');
    const panel = el('nfc-panel');

    // ---- 悬浮球：点击开面板 / 拖动换位 ----
    let drag = null;
    ball.addEventListener('pointerdown', function (e) {
      drag = { sx: e.clientX, sy: e.clientY, moved: false };
      ball.setPointerCapture(e.pointerId);
    });
    ball.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) {
        drag.moved = true;
        ball.classList.add('nfc-dragging');
        const x = Math.min(Math.max(e.clientX - 20, 4), window.innerWidth - 44);
        const y = Math.min(Math.max(e.clientY - 20, 4), window.innerHeight - 44);
        ball.style.left = x + 'px';
        ball.style.top = y + 'px';
        ball.style.right = 'auto';
        ball.style.bottom = 'auto';
      }
    });
    ball.addEventListener('pointerup', function () {
      if (!drag) return;
      const wasDrag = drag.moved;
      drag = null;
      ball.classList.remove('nfc-dragging');
      if (wasDrag) {
        settings.ballPos = { left: parseInt(ball.style.left, 10), top: parseInt(ball.style.top, 10) };
        saveSettings();
      } else {
        togglePanel();
      }
    });
    ball.addEventListener('pointercancel', function () { drag = null; ball.classList.remove('nfc-dragging'); });
    // 键盘可达性：Enter / 空格 也能打开面板
    ball.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePanel(); }
    });

    el('nfc-close').addEventListener('click', closePanel);

    // ---- 三个字体下拉 ----
    bindFontSelect('nfc-body-sel', 'bodyFont', 'customBody');
    bindFontSelect('nfc-head-sel', 'headingFont', 'customHeading');
    bindFontSelect('nfc-code-sel', 'codeFont', 'customCode');

    // ---- 自定义字体输入 ----
    el('nfc-custom-apply').addEventListener('click', applyCustomFont);
    el('nfc-custom-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') applyCustomFont();
    });

    // ---- 字号缩放 ----
    const scale = el('nfc-scale');
    scale.addEventListener('input', function () {
      settings.scale = parseFloat(scale.value);
      el('nfc-scale-val').textContent = Math.round(settings.scale * 100) + '%';
      applyCSS(); saveSoon();
    });
    el('nfc-scale-reset').addEventListener('click', function () {
      settings.scale = 1;
      applyCSS(); saveSettings(); syncUI();
    });

    // ---- 行高 ----
    const lhOn = el('nfc-lh-on'), lh = el('nfc-lh');
    lhOn.addEventListener('change', function () {
      settings.lhOn = lhOn.checked;
      applyCSS(); saveSettings(); syncUI();
    });
    lh.addEventListener('input', function () {
      settings.lh = parseFloat(lh.value);
      el('nfc-lh-val').textContent = settings.lh.toFixed(2);
      applyCSS(); saveSoon();
    });

    // ---- 字间距 ----
    const lsOn = el('nfc-ls-on'), ls = el('nfc-ls');
    lsOn.addEventListener('change', function () {
      settings.lsOn = lsOn.checked;
      applyCSS(); saveSettings(); syncUI();
    });
    ls.addEventListener('input', function () {
      settings.ls = parseFloat(ls.value);
      el('nfc-ls-val').textContent = (settings.ls > 0 ? '+' : '') + settings.ls.toFixed(2) + 'px';
      applyCSS(); saveSoon();
    });

    // ---- 底部按钮 ----
    el('nfc-reset').addEventListener('click', function () {
      settings = Object.assign({}, DEFAULTS, { showBall: settings.showBall, ballPos: settings.ballPos });
      applyCSS(); saveSettings(); syncUI();
      toast('已恢复默认设置');
    });
    el('nfc-hideball').addEventListener('click', function () {
      settings.showBall = false;
      saveSettings(); applyBallVisibility(); closePanel();
      toast('悬浮球已隐藏，可从油猴菜单重新显示');
    });

    // ---- Esc 关闭 / 点击面板外关闭 ----
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panel.classList.contains('nfc-open')) closePanel();
    });
    document.addEventListener('mousedown', function (e) {
      if (!panel.classList.contains('nfc-open')) return;
      if (panel.contains(e.target) || ball.contains(e.target)) return;
      closePanel();
    }, true);
  }

  function bindFontSelect(selId, key, customKey) {
    const sel = el(selId);
    sel.addEventListener('change', function () {
      if (sel.value === CUSTOM_VALUE) {
        customTarget = key;
        showCustomRow(key, customKey);
        return;
      }
      hideCustomRow();
      settings[key] = sel.value;
      if (sel.value) { settings[customKey] = ''; } // 选了预设则清掉自定义名
      applyCSS(); saveSettings();
    });
  }

  function showCustomRow(key, customKey) {
    const row = el('nfc-custom-row');
    const input = el('nfc-custom-input');
    row.classList.add('nfc-show');
    input.value = settings[customKey] || '';
    input.placeholder = key === 'codeFont'
      ? '输入等宽字体名，如：JetBrains Mono'
      : '输入本机字体名，如：霞鹜文楷';
    row.dataset.target = key;
    row.dataset.customKey = customKey;
    input.focus();
  }

  function hideCustomRow() {
    el('nfc-custom-row').classList.remove('nfc-show');
  }

  function applyCustomFont() {
    const row = el('nfc-custom-row');
    const key = row.dataset.target || 'bodyFont';
    const customKey = row.dataset.customKey || 'customBody';
    const name = el('nfc-custom-input').value.trim().replace(/["\\]/g, '');
    if (!name) { toast('请先输入字体名称'); return; }

    const stack = (key === 'codeFont')
      ? '"' + name + '", Consolas, Menlo, monospace'
      : '"' + name + '", "Microsoft YaHei", "PingFang SC", sans-serif';

    settings[key] = stack;
    settings[customKey] = name;
    applyCSS(); saveSettings(); syncUI();
    toast('已应用字体：' + name);
  }

  /* ==================== UI 同步 ==================== */

  function setSelect(selId, key, customKey, allStacks) {
    const sel = el(selId);
    const val = settings[key];
    if (!val) { sel.value = ''; return; }
    if (allStacks.indexOf(val) !== -1) { sel.value = val; return; }
    // 自定义字体：让"自定义..."选项显示字体名
    sel.value = CUSTOM_VALUE;
    const opt = sel.querySelector('option[value="' + CUSTOM_VALUE + '"]');
    if (opt) opt.textContent = '自定义：' + (settings[customKey] || fontNameOf(val));
  }

  function syncUI() {
    const textStacks = [];
    textGroups().forEach(function (g) { g.fonts.forEach(function (f) { textStacks.push(f[1]); }); });
    const monoStacks = [];
    monoGroups().forEach(function (g) { g.fonts.forEach(function (f) { monoStacks.push(f[1]); }); });

    setSelect('nfc-body-sel', 'bodyFont', 'customBody', textStacks);
    setSelect('nfc-head-sel', 'headingFont', 'customHeading', textStacks);
    setSelect('nfc-code-sel', 'codeFont', 'customCode', monoStacks);

    if (el('nfc-body-sel').value !== CUSTOM_VALUE &&
        el('nfc-head-sel').value !== CUSTOM_VALUE &&
        el('nfc-code-sel').value !== CUSTOM_VALUE) {
      hideCustomRow();
    }

    el('nfc-scale').value = settings.scale;
    el('nfc-scale-val').textContent = Math.round(settings.scale * 100) + '%';

    el('nfc-lh-on').checked = settings.lhOn;
    el('nfc-lh').value = settings.lh;
    el('nfc-lh-val').textContent = settings.lh.toFixed(2);
    el('nfc-lh-dep').classList.toggle('nfc-off', !settings.lhOn);

    el('nfc-ls-on').checked = settings.lsOn;
    el('nfc-ls').value = settings.ls;
    el('nfc-ls-val').textContent = (settings.ls > 0 ? '+' : '') + settings.ls.toFixed(2) + 'px';
    el('nfc-ls-dep').classList.toggle('nfc-off', !settings.lsOn);
  }

  let saveTimer = null;
  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 300);
  }

  function openPanel() {
    el('nfc-panel').classList.add('nfc-open');
    syncUI();
    syncTheme();
    refreshFontAvailability();
  }
  function closePanel() {
    el('nfc-panel').classList.remove('nfc-open');
  }
  function togglePanel() {
    if (el('nfc-panel').classList.contains('nfc-open')) closePanel();
    else openPanel();
  }

  /* ==================== 悬浮球位置 / 显隐 ==================== */

  function restoreBallPos() {
    const ball = el('nfc-ball');
    if (settings.ballPos) {
      const x = Math.min(Math.max(settings.ballPos.left, 4), Math.max(4, window.innerWidth - 44));
      const y = Math.min(Math.max(settings.ballPos.top, 4), Math.max(4, window.innerHeight - 44));
      ball.style.left = x + 'px';
      ball.style.top = y + 'px';
      ball.style.right = 'auto';
      ball.style.bottom = 'auto';
    }
  }

  function applyBallVisibility() {
    const ball = el('nfc-ball');
    if (!ball) return;
    ball.style.display = settings.showBall ? 'flex' : 'none';
  }

  /* ==================== 明暗主题跟随 ==================== */

  function syncTheme() {
    const dark = !!(document.querySelector('.notion-dark-theme') ||
                    (document.body && document.body.classList.contains('dark')));
    const panel = el('nfc-panel');
    const ball = el('nfc-ball');
    if (panel) panel.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (ball) ball.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  /* ==================== 字体可用性检测 ==================== */

  function refreshFontAvailability() {
    if (!document.fonts || !document.fonts.check) return;
    const opts = document.querySelectorAll('#nfc-panel option[data-fam]');
    if (!opts.length) return;
    opts.forEach(function (opt) {
      let ok = true;
      try { ok = document.fonts.check('16px "' + opt.dataset.fam + '"'); } catch (e) { ok = true; }
      const base = opt.textContent.replace(/（未检测到）$/, '');
      if (!ok) opt.textContent = base + '（未检测到）';
      else opt.textContent = base;
    });
  }

  /* ==================== 油猴菜单 ==================== */

  function registerMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand('打开 / 关闭字体设置面板', function () { togglePanel(); });
    GM_registerMenuCommand('显示 / 隐藏悬浮球', function () {
      settings.showBall = !settings.showBall;
      saveSettings(); applyBallVisibility();
      toast(settings.showBall ? '悬浮球已显示' : '悬浮球已隐藏');
      if (settings.showBall && el('nfc-ball')) el('nfc-ball').style.display = 'flex';
    });
    GM_registerMenuCommand('重置全部字体设置', function () {
      settings = Object.assign({}, DEFAULTS, { showBall: settings.showBall, ballPos: settings.ballPos });
      applyCSS(); saveSettings(); syncUI();
      toast('已恢复默认设置');
    });
  }

  /* ==================== 启动 ==================== */

  function init() {
    if (document.getElementById('nfc-panel')) return;
    applyCSS();
    buildUI();
    registerMenu();

    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(refreshFontAvailability).catch(function () {});
    }
    setTimeout(refreshFontAvailability, 1500);
    setInterval(syncTheme, 3000); // 跟随 Notion 明暗主题切换
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 调试 / 高级用法接口
  window.NotionFontCustomizer = {
    update: function (patch) {
      Object.keys(patch || {}).forEach(function (k) {
        if (k in DEFAULTS) settings[k] = patch[k];
      });
      applyCSS(); saveSettings(); if (el('nfc-panel')) syncUI();
    },
    getSettings: function () { return JSON.parse(JSON.stringify(settings)); }
  };
})();
