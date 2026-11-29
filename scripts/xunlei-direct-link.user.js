// ==UserScript==
// @name         迅雷云盘直链
// @namespace    https://pan.xunlei.com/
// @license      MIT
// @icon         https://pan.xunlei.com/icon.png
// @author       xndeye
// @version      0.0.6-mod
// @description  迅雷云盘直链获取（修改版：原名下载、全部下载、Aria2 连接增强、解除文件夹禁用外观）
// @match        https://pan.xunlei.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @connect      127.0.0.1
// @connect      localhost
// @connect      *
// @updateURL    https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/xunlei-direct-link.user.js
// @downloadURL  https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/xunlei-direct-link.user.js
// ==/UserScript==

(() => {
  "use strict";
  const API = "https://api-pan.xunlei.com/drive/v1/files";
  const STORAGE_KEY = "xld-aria2";
  const DOWNLOAD_MENU = 'button[class*="FileMenu__download--"]';
  const SETTINGS_MENU = ".client-download>a";
  const MENU_SELECTOR = `${DOWNLOAD_MENU},${SETTINGS_MENU}`;
  const DEFAULTS = {
    rpc: "http://127.0.0.1:16800/jsonrpc",
    secret: "",
    user: "",
    pass: "",
    dir: "",
  };
  const FIELDS = {
    rpc: "RPC 地址",
    secret: "RPC Secret",
    user: "HTTP 用户名",
    pass: "HTTP 密码",
    dir: "下载目录",
  };
  const KEEP_FULL_PATH = true; // true: 目录结构从网盘根目录开始完整保留；false: 只保留所选项之下的结构
  const MAX_CONCURRENT = 4;
  const RPC_BATCH_SIZE = 50;
  const BROWSER_DL_POOL = 3;
  const encoder = new TextEncoder();
  let panel = null;
  let previousFocus = null;
  let loading = false;
  let idmSequence = 1;
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  const escapeHtml = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const errorText = (error) =>
    error instanceof Error ? error.message : String(error);
  const safeName = (s) => String(s).replace(/[\\/:*?"<>|]/g, "_").trim();
  const button = (text, primary = false) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `xld-button${primary ? " xld-primary" : ""}`;
    el.textContent = text;
    return el;
  };
  function settingsValue() {
    const stored = GM_getValue(STORAGE_KEY, {}) || {};
    return Object.fromEntries(
      Object.entries(DEFAULTS).map(([key, value]) => [
        key,
        typeof stored[key] === "string" ? stored[key] : value,
      ]),
    );
  }
  function request(url, options = {}) {
    return new Promise((resolve, reject) =>
      GM_xmlhttpRequest({
        method: "GET",
        timeout: 15000,
        ...options,
        url,
        onload: (response) => {
          const body = parse(response.responseText);
          if (response.status >= 200 && response.status < 300) resolve(body);
          else
            reject(
              Error(
                `HTTP ${response.status}: ${String(typeof body === "string" ? body : JSON.stringify(body)).slice(0, 160)}`,
              ),
            );
        },
        onerror: (response) => {
          const err = Error(
            `网络请求失败${response?.error ? `（${response.error}）` : ""}`,
          );
          err.network = true;
          reject(err);
        },
        ontimeout: () => reject(Error("请求超时")),
        onabort: () => reject(Error("请求已取消")),
      }),
    );
  }
  function authHeaders() {
    let credentials, captcha;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^(credentials|captcha)/.test(key)) continue;
      const value = parse(localStorage.getItem(key));
      if (!credentials && key.startsWith("credentials") && value?.access_token)
        credentials = value;
      if (!captcha && key.startsWith("captcha") && value?.token)
        captcha = value;
    }
    if (!credentials) throw Error("未读取到迅雷登录凭证，请登录后刷新页面");
    const headers = {
      Authorization: `${credentials.token_type || "Bearer"} ${credentials.access_token}`,
      Accept: "application/json, text/plain, */*",
    };
    const device = (localStorage.getItem("deviceid") || "").match(
      /[a-f\d]{32}/i,
    );
    if (captcha) headers["X-Captcha-Token"] = captcha.token;
    if (device) headers["X-Device-Id"] = device[0];
    return headers;
  }
  function createDriveApi() {
    const headers = authHeaders();
    const get = (url) => request(url, { headers });
    return {
      detail: (id) => get(`${API}/${encodeURIComponent(id)}`),
      async children(folder) {
        const files = [];
        let page = "";
        do {
          const query = new URLSearchParams({
            limit: "100",
            parent_id: folder.id,
            with_audit: "true",
            filters: JSON.stringify({
              phase: { eq: folder.phase || "PHASE_TYPE_COMPLETE" },
              trashed: { eq: !!folder.trashed },
            }),
          });
          if (page) query.set("page_token", page);
          const result = await get(`${API}?${query}`);
          if (!Array.isArray(result?.files)) throw Error("文件夹列表响应无效");
          files.push(...result.files);
          page = result.next_page_token || "";
        } while (page);
        return files;
      },
    };
  }
  function downloadUrl(file) {
    const media = Array.isArray(file.medias)
      ? file.medias.filter((item) => item?.link?.url && !item.need_more_quota)
      : [];
    const candidates = [
      file.web_content_link,
      media.find((item) => item.category === "category_origin")?.link.url,
      ...media.map((item) => item.link.url),
      file.links?.primary?.url,
    ];
    for (const candidate of candidates) {
      if (typeof candidate !== "string") continue;
      try {
        if (/^https?:$/.test(new URL(candidate).protocol)) return candidate;
      } catch {}
    }
    return "";
  }
  const CHECKED_CLASS = /(?<![a-z])(checked|selected)(?![a-z])/i;
  function isRowSelected(row) {
    if (row.querySelector('input[type="checkbox"]:checked')) return true;
    if (row.querySelector('[role="checkbox"][aria-checked="true"]'))
      return true;
    if (row.getAttribute("aria-selected") === "true") return true;
    if (row.getAttribute("aria-checked") === "true") return true;
    return CHECKED_CLASS.test(String(row.className || ""));
  }
  function selectedIds() {
    return [
      ...new Set(
        [...document.querySelectorAll("[data-file-id]")]
          .filter(isRowSelected)
          .map((row) => row.getAttribute("data-file-id"))
          .filter(Boolean),
      ),
    ];
  }
  async function collect(ids) {
    const drive = createDriveApi();
    // 沿 parent_id 向上回溯到网盘根目录，得到所选项所在的完整路径
    const pathCache = new Map();
    const ancestorPath = async (folderId, depth = 0) => {
      if (!folderId || depth > 32) return "";
      if (pathCache.has(folderId)) return pathCache.get(folderId);
      let result = "";
      try {
        const folder = await drive.detail(folderId);
        const up = await ancestorPath(folder?.parent_id, depth + 1);
        result = [up, folder?.name].filter(Boolean).join("/");
      } catch (error) {
        console.warn("[迅雷云盘直链] 获取上级目录失败", error);
      }
      pathCache.set(folderId, result);
      return result;
    };
    const tasks = ids.map((id) => ({
      file: { id },
      path: "",
      complete: false,
    }));
    const seen = new Set();
    const files = [];
    for (let offset = 0; offset < tasks.length;) {
      const batch = tasks.slice(offset, offset + MAX_CONCURRENT);
      offset += batch.length;
      const entries = await Promise.all(
        batch.map(async ({ file: initial, path, complete }) => {
          if (!initial?.id || seen.has(initial.id)) return null;
          seen.add(initial.id);
          let file = complete ? initial : await drive.detail(initial.id);
          if (!file?.id) throw Error("文件详情响应无效");
          if (!complete && KEEP_FULL_PATH)
            path = await ancestorPath(file.parent_id);
          if (file.kind === "drive#folder") {
            const next = [path, file.name || file.id].filter(Boolean).join("/");
            for (const child of await drive.children(file)) {
              tasks.push({ file: child, path: next, complete: true });
            }
            return null;
          }
          let url = downloadUrl(file);
          if (!url && complete) {
            file = await drive.detail(file.id);
            if (!file?.id) throw Error("文件详情响应无效");
            url = downloadUrl(file);
          }
          return {
            name: file.name || file.id,
            size: Number(file.size) || 0,
            path,
            url,
          };
        }),
      );
      files.push(...entries.filter(Boolean));
    }
    return files;
  }

  /* ---------- Aria2 ---------- */
  const tokenParams = (config) =>
    config.secret ? [`token:${config.secret}`] : [];

  function rpcCandidates(href) {
    const url = new URL(href);
    const hosts = [url.hostname];
    if (url.hostname === "127.0.0.1") hosts.push("localhost");
    else if (url.hostname === "localhost") hosts.push("127.0.0.1");
    return hosts.map((h) => {
      const u = new URL(url.href);
      u.hostname = h;
      return u.href;
    });
  }

  async function rpc(config, payload) {
    let url;
    try {
      url = new URL(config.rpc);
    } catch {
      throw Error("请输入有效的 RPC 地址");
    }
    if (!/^https?:$/.test(url.protocol))
      throw Error("RPC 地址必须使用 HTTP 或 HTTPS");
    const headers = { "Content-Type": "application/json" };
    if (config.user || config.pass) {
      const bytes = encoder.encode(`${config.user}:${config.pass}`);
      headers.Authorization =
        "Basic " +
        btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
    }
    const candidates = rpcCandidates(url.href);
    let lastError;
    for (const href of candidates) {
      try {
        return await request(href, {
          method: "POST",
          headers,
          data: JSON.stringify(payload),
        });
      } catch (e) {
        lastError = e;
        if (!e.network) throw e;
      }
    }
    throw Error(
      `无法连接 aria2（已尝试 ${candidates.join("、")}）。请确认：aria2 已启动并开启 RPC、端口正确（aria2 默认 6800，Motrix 默认 16800）、脚本管理器未拒绝 @connect。`,
    );
  }

  async function sendAria(files) {
    const config = settingsValue();
    const tasks = files.map((file, index) => {
      const options = { out: safeName(file.name) };
      const relPath = (file.path ? file.path.split("/") : [])
        .map(safeName)
        .filter(Boolean)
        .join("/");
      const dir = [config.dir, relPath]
        .filter(Boolean)
        .join("/")
        .replace(/\\/g, "/");
      if (dir) options.dir = dir;
      return {
        jsonrpc: "2.0",
        id: String(index),
        method: "aria2.addUri",
        params: [...tokenParams(config), [file.url], options],
      };
    });
    let ok = 0;
    let firstError = "";
    for (let start = 0; start < tasks.length; start += RPC_BATCH_SIZE) {
      const batch = tasks.slice(start, start + RPC_BATCH_SIZE);
      const responses = await rpc(config, batch);
      if (!Array.isArray(responses))
        throw Error(responses?.error?.message || "Aria2 批量响应无效");
      const byId = new Map(responses.map((item) => [String(item?.id), item]));
      for (const task of batch) {
        const response = byId.get(task.id);
        if (!response?.error && typeof response?.result === "string") ok++;
        else firstError ||= response?.error?.message || "无响应";
      }
    }
    return { ok, fail: files.length - ok, firstError };
  }

  /* ---------- IDM ---------- */
  function sendOneIDM(file) {
    const sequence = idmSequence++;
    const ext = file.name.includes(".")
      ? file.name.slice(file.name.lastIndexOf(".") + 1)
      : "";
    const headers = {
      "User-Agent": navigator.userAgent,
      Origin: location.origin,
      Referer: `${location.origin}/`,
    };
    const headerText =
      Object.entries(headers)
        .map(([key, value]) => `${key}: ${value}`)
        .join("\n") + "\n";
    const field = (key, value) => {
      const text = String(value ?? "");
      return `${key}=${encoder.encode(text).length}:${text}`;
    };
    const data = `MSG#${sequence}#13#1#10241:${sequence + 1000}:0:${Date.now()}:0:1:2:${file.size}:0,${[field(4, ext), field(6, file.url), field(7, location.origin), field(11, headerText), field(100, file.name), field(122, 4)].join(",")};`;
    return new Promise((resolve, reject) =>
      GM_xmlhttpRequest({
        url: `http://127.0.0.1:1001/client/1?seq=${sequence}`,
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        data,
        withCredentials: true,
        timeout: 5000,
        onload: (response) =>
          String(response.responseText || response.response || "").endsWith(
            `${sequence}:3;`,
          )
            ? resolve()
            : reject(Error("IDM 未接受下载任务")),
        onerror: () => reject(Error("无法连接 IDM，请确认 IDM 已启动")),
        ontimeout: () => reject(Error("连接 IDM 超时")),
      }),
    );
  }
  async function sendIDM(files) {
    let ok = 0,
      fail = 0,
      firstError = "";
    for (const file of files) {
      try {
        await sendOneIDM(file);
        ok++;
      } catch (error) {
        fail++;
        firstError ||= errorText(error);
      }
    }
    return { ok, fail, firstError };
  }

  /* ---------- 浏览器直接下载（GM_download，原名保存） ---------- */
  function downloadOne(file) {
    const segments = (file.path ? file.path.split("/") : [])
      .map(safeName)
      .filter(Boolean);
    const name = [...segments, safeName(file.name)].join("/");
    return new Promise((resolve, reject) =>
      GM_download({
        url: file.url,
        name,
        saveAs: false,
        onload: () => resolve(),
        onerror: (e) =>
          reject(
            Error(
              e?.error === "not_whitelisted"
                ? `扩展名不在白名单：${file.name}（请在脚本管理器设置里添加）`
                : `下载失败：${e?.error || "未知错误"}${e?.details ? ` ${e.details}` : ""}`,
            ),
          ),
        ontimeout: () => reject(Error("下载超时")),
      }),
    );
  }
  async function downloadMany(files, onProgress) {
    let ok = 0,
      fail = 0,
      firstError = "";
    let cursor = 0;
    const worker = async () => {
      while (cursor < files.length) {
        const file = files[cursor++];
        try {
          await downloadOne(file);
          ok++;
        } catch (error) {
          fail++;
          firstError ||= errorText(error);
        }
        onProgress?.(ok + fail, files.length);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(BROWSER_DL_POOL, files.length) }, worker),
    );
    return { ok, fail, firstError };
  }

  /* ---------- UI ---------- */
  function closeDialog(restoreFocus = true) {
    panel?.remove();
    panel = null;
    if (restoreFocus) {
      if (previousFocus?.isConnected) previousFocus.focus();
      previousFocus = null;
    }
  }
  function dialog(title, wide = false) {
    if (!panel) previousFocus = document.activeElement;
    closeDialog(false);
    const root = document.createElement("div");
    root.className = "xld-overlay";
    root.innerHTML = `<section class="xld-dialog${wide ? " xld-wide" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
           <header><h2>${escapeHtml(title)}</h2><button type="button" class="xld-close" aria-label="关闭面板">×</button></header>
           <main></main><footer></footer><p class="xld-status" data-status role="status"></p>
       </section>`;
    root.querySelector(".xld-close").onclick = () => closeDialog();
    root.onclick = (event) => {
      if (event.target === root) closeDialog();
    };
    document.body.append(root);
    panel = root;
    root.querySelector(".xld-close").focus();
    return {
      root,
      body: root.querySelector("main"),
      footer: root.querySelector("footer"),
    };
  }
  function status(root, message) {
    if (root.isConnected)
      root.querySelector("[data-status]").textContent = message;
  }
  function showSettings() {
    const config = settingsValue();
    const { root, body, footer } = dialog("脚本设置");
    body.innerHTML = `<div class="xld-form">${Object.entries(FIELDS)
      .map(
        ([key, label]) => `
           <label>${label}<input name="${key}" type="${key === "secret" || key === "pass" ? "password" : "text"}"
               value="${escapeHtml(config[key])}"></label>`,
      )
      .join("")}</div>
           <p class="xld-help">Secret 使用 aria2 RPC token；用户名和密码使用 HTTP Basic Auth。Motrix 默认 RPC 为 http://127.0.0.1:16800/jsonrpc。</p>`;
    const read = () =>
      Object.fromEntries(
        Object.keys(FIELDS).map((key) => {
          const value = body.querySelector(`[name="${key}"]`).value;
          return [
            key,
            key === "secret" || key === "pass" ? value : value.trim(),
          ];
        }),
      );
    const test = button("测试连接");
    const cancel = button("取消");
    const save = button("保存", true);
    footer.append(test, cancel, save);
    cancel.onclick = () => closeDialog();
    save.onclick = () => {
      GM_setValue(STORAGE_KEY, read());
      closeDialog();
    };
    test.onclick = async () => {
      test.disabled = true;
      status(root, "正在测试连接…");
      try {
        const config = read();
        const response = await rpc(config, {
          jsonrpc: "2.0",
          id: "test",
          method: "aria2.getVersion",
          params: tokenParams(config),
        });
        if (response?.error || !response?.result?.version)
          throw Error(response?.error?.message || "Aria2 响应无效");
        status(root, `连接成功 · aria2 ${response.result.version}`);
      } catch (error) {
        status(root, errorText(error));
      } finally {
        test.disabled = false;
      }
    };
  }
  function showResults(files) {
    const { root, body, footer } = dialog("直链下载", true);
    const available = files.filter((file) => file.url).length;
    body.innerHTML = `<p class="xld-summary">${files.length} 文件 · ${available} 可用 · <span data-count></span></p>
           <label class="xld-all"><input type="checkbox" data-all>全选</label>
           <div class="xld-list">${
             files
               .map(
                 (file, index) => `
               <div class="xld-row${file.url ? "" : " xld-unavailable"}">
                   <label class="xld-select"><input type="checkbox" data-item="${index}" aria-label="选择 ${escapeHtml(file.name)}"
                       ${file.url ? "checked" : "disabled"}><span class="xld-file">
                       <b title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</b>
                       <small title="${escapeHtml(file.path || "/")}">${escapeHtml(file.path || "/")}</small>
                   </span></label>
                   ${
                     file.url
                       ? `<a class="xld-state xld-download" href="#" data-idx="${index}">下载</a>`
                       : '<span class="xld-state">无直链</span>'
                   }
               </div>`,
               )
               .join("") || '<p class="xld-empty">没有文件</p>'
           }</div>`;
    const inputs = [...body.querySelectorAll("[data-item]:not(:disabled)")];
    const selectAll = body.querySelector("[data-all]");
    const count = body.querySelector("[data-count]");
    const copy = button("复制选中");
    const dl = button("全部下载", true);
    const aria = button("发送到 Aria2", true);
    const idm = button("发送到 IDM", true);
    const actions = [copy, dl, aria, idm];
    footer.append(...actions);
    let checked = inputs.length;
    let working = false;
    const selected = () =>
      inputs
        .filter((input) => input.checked)
        .map((input) => files[+input.dataset.item]);
    const update = () => {
      count.textContent = `已选 ${checked}`;
      dl.textContent =
        checked === inputs.length ? "全部下载" : `下载选中 (${checked})`;
      selectAll.checked = checked > 0 && checked === inputs.length;
      selectAll.indeterminate = checked > 0 && checked < inputs.length;
      selectAll.disabled = !inputs.length || working;
      for (const input of inputs) input.disabled = working;
      for (const action of actions) action.disabled = !checked || working;
    };
    const perform = async (task) => {
      if (working || !checked) return;
      const picked = selected();
      working = true;
      update();
      try {
        await task(picked);
      } catch (error) {
        status(root, errorText(error));
      } finally {
        working = false;
        update();
      }
    };
    body.onchange = (event) => {
      if (event.target === selectAll) {
        for (const input of inputs) input.checked = selectAll.checked;
        checked = selectAll.checked ? inputs.length : 0;
      } else if (event.target.matches("[data-item]")) {
        checked += event.target.checked ? 1 : -1;
      }
      update();
    };
    body.onclick = (event) => {
      const a = event.target.closest(".xld-download");
      if (!a) return;
      event.preventDefault();
      const file = files[+a.dataset.idx];
      status(root, `开始下载：${file.name}`);
      downloadOne(file)
        .then(() => status(root, `已完成：${file.name}`))
        .catch((e) => status(root, errorText(e)));
    };
    copy.onclick = () =>
      perform(async (picked) => {
        const text = picked.map((file) => file.url).join("\n");
        try {
          await navigator.clipboard.writeText(text);
          status(root, `已复制 ${picked.length} 条直链`);
        } catch {
          prompt("复制以下直链：", text);
        }
      });
    dl.onclick = () =>
      perform(async (picked) => {
        status(root, `下载中 0/${picked.length}`);
        const r = await downloadMany(picked, (done, total) =>
          status(root, `下载中 ${done}/${total}`),
        );
        status(
          root,
          r.fail
            ? `成功 ${r.ok}，失败 ${r.fail}；${r.firstError}`
            : `已完成 ${r.ok} 个`,
        );
      });
    aria.onclick = () =>
      perform(async (picked) => {
        status(root, "正在发送到 Aria2…");
        const result = await sendAria(picked);
        status(
          root,
          result.fail
            ? `成功 ${result.ok}，失败 ${result.fail}；${result.firstError}`
            : `已发送 ${result.ok} 个任务`,
        );
      });
    idm.onclick = () =>
      perform(async (picked) => {
        const result = await sendIDM(picked);
        status(
          root,
          result.fail
            ? `成功 ${result.ok}，失败 ${result.fail}；${result.firstError}`
            : `已发送 ${result.ok} 个任务到 IDM`,
        );
      });
    update();
  }
  async function openDownloads() {
    if (loading) return;
    const ids = selectedIds();
    const { root } = dialog("直链下载");
    if (!ids.length) {
      status(root, "请先勾选文件或文件夹");
      return;
    }
    loading = true;
    status(root, `已识别 ${ids.length} 个选中项，正在获取直链…`);
    try {
      const files = await collect(ids);
      if (panel === root) showResults(files);
    } catch (error) {
      console.error("[迅雷云盘直链]", error);
      if (panel === root) status(root, errorText(error));
    } finally {
      loading = false;
    }
  }
  function decorateMenu(entry) {
    if (!(entry instanceof Element) || !entry.matches(MENU_SELECTOR)) return;
    const download = entry.matches(DOWNLOAD_MENU);
    entry.dataset.xldAction = download ? "download" : "settings";

    // 强制解除官方原生的禁用限制与属性
    if ("disabled" in entry && entry.disabled) entry.disabled = false;
    if (entry.hasAttribute("disabled")) entry.removeAttribute("disabled");
    if (entry.getAttribute("aria-disabled") === "true")
      entry.setAttribute("aria-disabled", "false");

    // 如果官方带有“文件夹不支持下载”的悬停提示，替换为直链下载
    if (download && entry.hasAttribute("title") && /文件夹|不支持/.test(entry.getAttribute("title"))) {
      entry.setAttribute("title", "直链下载");
    }

    const container = download ? entry.querySelector("span") || entry : entry;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const label = download ? "直链下载" : "脚本设置";
    for (let node; (node = walker.nextNode());) {
      const original = node.nodeValue.trim();
      if (!original) continue;
      if (original !== label)
        node.nodeValue = node.nodeValue.replace(original, label);
      break;
    }
  }
  function decorateTree(node) {
    if (!(node instanceof Element) || panel?.contains(node)) return;
    if (node.matches(MENU_SELECTOR)) decorateMenu(node);
    node.querySelectorAll(MENU_SELECTOR).forEach(decorateMenu);
  }
  function handleMenuClick(event) {
    const entry = event
      .composedPath()
      .find((node) => node instanceof Element && node.matches(MENU_SELECTOR));
    if (!entry) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (entry.matches(DOWNLOAD_MENU)) openDownloads();
    else showSettings();
  }
  function trapDialogKeys(event) {
    if (!panel) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeDialog();
      return;
    }
    if (event.key !== "Tab") return;
    const nodes = [
      ...panel.querySelectorAll(
        "button:not(:disabled),input:not(:disabled),a[href]",
      ),
    ].filter((node) => node.getClientRects().length);
    if (!nodes.length) return;
    const first = nodes[0],
      last = nodes[nodes.length - 1];
    const outside = !panel.contains(document.activeElement);
    if (event.shiftKey && (outside || document.activeElement === first)) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (outside || document.activeElement === last)
    ) {
      event.preventDefault();
      first.focus();
    }
  }
  const observer = new MutationObserver((records) => {
    const changed = new Set();
    for (const record of records) {
      const target =
        record.target instanceof Element
          ? record.target
          : record.target.parentElement;
      if (!target || panel?.contains(target)) continue;
      if (record.type === "childList") {
        const menu = target.closest(MENU_SELECTOR);
        if (menu) changed.add(menu);
        for (const node of record.addedNodes)
          if (node instanceof Element) changed.add(node);
      } else if (record.type === "characterData") {
        const menu = target.closest(MENU_SELECTOR);
        if (menu) changed.add(menu);
      } else if (target.matches(MENU_SELECTOR)) changed.add(target);
    }
    changed.forEach(decorateTree);
  });

  // 注入增强 CSS：覆盖官方在选中文件夹时的禁用伪类、置灰类名与 cursor: not-allowed 叉号光标
  GM_addStyle(
    `[data-xld-action],
[data-xld-action] * {
  cursor: pointer !important;
  pointer-events: auto !important;
}
[data-xld-action="download"],
button[class*="FileMenu__download--"] {
  pointer-events: auto !important;
  cursor: pointer !important;
  opacity: 1 !important;
  filter: none !important;
}
[data-xld-action="download"]:disabled,
[data-xld-action="download"][aria-disabled="true"],
[data-xld-action="download"][class*="disabled"],
[data-xld-action="download"][class*="Disabled"],
button[class*="FileMenu__download--"]:disabled,
button[class*="FileMenu__download--"][aria-disabled="true"],
button[class*="FileMenu__download--"][class*="disabled"],
button[class*="FileMenu__download--"][class*="Disabled"] {
  cursor: pointer !important;
  pointer-events: auto !important;
  opacity: 1 !important;
  filter: none !important;
  color: var(--color-default, #4d4d4d) !important;
}
[data-xld-action="download"][class*="disabled"] *,
[data-xld-action="download"]:disabled *,
button[class*="FileMenu__download--"][class*="disabled"] *,
button[class*="FileMenu__download--"]:disabled * {
  cursor: pointer !important;
  pointer-events: auto !important;
  color: var(--color-default, #4d4d4d) !important;
  fill: currentColor !important;
}
[data-xld-action="download"]:hover,
[data-xld-action="download"]:hover *,
button[class*="FileMenu__download--"]:hover,
button[class*="FileMenu__download--"]:hover * {
  color: var(--color-primary, #3f85ff) !important;
  fill: var(--color-primary, #3f85ff) !important;
  cursor: pointer !important;
}
.xld-overlay{position:fixed;inset:0;z-index:2147483645;display:flex;align-items:center;justify-content:center;padding:16px;background:#0006;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--color-default,#4d4d4d)}.xld-overlay *{box-sizing:border-box}.xld-overlay .xld-dialog{display:flex;flex-direction:column;width:440px;max-width:100%;max-height:90vh;overflow:hidden;border-radius:4px;background:var(--dialog-background,#fff);box-shadow:0 0 20px #0003}.xld-overlay .xld-wide{width:760px}.xld-overlay header{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid var(--color-border,#eee)}.xld-overlay h2{margin:0;font-size:15px;font-weight:600;color:var(--color-title,#1a1a1a)}.xld-overlay .xld-close{width:28px;height:28px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--color-secondary,#b3b3b3);font:24px/1 sans-serif;cursor:pointer}.xld-overlay .xld-close:hover{background:var(--color-item-hover,#ecf3ff);color:var(--color-default,#4d4d4d)}.xld-overlay main{min-height:0;padding:16px 20px;overflow:auto}.xld-overlay footer{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:10px;padding:12px 20px;border-top:1px solid var(--color-border,#eee)}.xld-overlay .xld-button{min-width:70px;height:32px;margin:0;padding:0 12px;border:1px solid var(--color-border,#eee);border-radius:4px;background:var(--background-area,#fff);color:var(--color-default,#4d4d4d);font:inherit;line-height:30px;cursor:pointer}.xld-overlay .xld-button:hover{border-color:var(--color-primary,#3f85ff);color:var(--color-primary,#3f85ff)}.xld-overlay .xld-primary{background:var(--color-primary,#3f85ff);border-color:var(--color-primary,#3f85ff);color:#fff}.xld-overlay .xld-primary:hover{background:var(--color-primary-hover,#619bff);color:#fff}.xld-overlay .xld-button:disabled{opacity:.45;cursor:default}.xld-overlay .xld-status{margin:0;padding:0 20px 14px;overflow-wrap:anywhere;color:var(--color-auxiliary,#727272)}.xld-overlay .xld-status:empty{display:none}.xld-overlay .xld-form{display:grid;gap:12px}.xld-overlay .xld-form label{display:grid;gap:5px}.xld-overlay .xld-form input{width:100%;height:32px;padding:0 10px;border:1px solid var(--color-border-form,#ccc);border-radius:4px;background:var(--background-area,#fff);color:var(--color-default,#4d4d4d);font:inherit}.xld-overlay .xld-form input:focus{border-color:var(--color-primary,#3f85ff);outline:1px solid var(--color-primary,#3f85ff)}.xld-overlay .xld-help{margin:12px 0 0;font-size:12px;color:var(--color-auxiliary,#727272)}.xld-overlay .xld-summary{margin:0 0 10px}.xld-overlay .xld-all{display:flex;align-items:center;gap:8px;margin-bottom:10px;cursor:pointer}.xld-overlay input[type=checkbox]{appearance:auto;-webkit-appearance:checkbox;position:static;flex:0 0 16px;width:16px;height:16px;margin:0;padding:0;accent-color:var(--color-primary,#3f85ff);cursor:pointer}.xld-overlay input[type=checkbox]::before,.xld-overlay input[type=checkbox]::after{content:none}.xld-overlay .xld-list{max-height:50vh;overflow:auto;border:1px solid var(--color-border,#eee);border-radius:4px}.xld-overlay .xld-row{display:flex;align-items:center;gap:12px;min-height:60px;padding:10px 12px;border-bottom:1px solid var(--color-border,#eee)}.xld-overlay .xld-row:last-child{border-bottom:0}.xld-overlay .xld-row:hover{background:var(--color-item-hover,#ecf3ff)}.xld-overlay .xld-select{display:flex;align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer}.xld-overlay .xld-file{flex:1;min-width:0}.xld-overlay .xld-file b,.xld-overlay .xld-file small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.xld-overlay .xld-file b{font-weight:400;color:var(--color-title,#1a1a1a)}.xld-overlay .xld-file small{margin-top:3px;font-size:12px;color:var(--color-auxiliary,#727272)}.xld-overlay .xld-state{flex-shrink:0;font-size:12px;color:var(--color-primary,#3f85ff)}.xld-overlay .xld-download{text-decoration:none;cursor:pointer}.xld-overlay .xld-download:hover{text-decoration:underline}.xld-overlay .xld-unavailable{opacity:.5}.xld-overlay .xld-unavailable .xld-select{cursor:default}.xld-overlay .xld-unavailable .xld-state{color:var(--color-auxiliary,#727272)}.xld-overlay .xld-empty{margin:16px;text-align:center}@media(max-width:480px){.xld-overlay{padding:10px}.xld-overlay header,.xld-overlay main,.xld-overlay footer{padding:12px}.xld-overlay .xld-status{padding:0 12px 12px}}`,
  );
  document.addEventListener("click", handleMenuClick, true);
  document.addEventListener("keydown", trapDialogKeys, true);
  decorateTree(document.body);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "disabled", "aria-disabled"],
  });
})();