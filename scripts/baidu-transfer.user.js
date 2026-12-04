// ==UserScript==
// @name         百度网盘文件转存助手（修复+选择性转存版）
// @namespace    https://github.com/hyx00000000007
// @version      2.1.0
// @description  修复 Wrong password 报错；支持在网盘主页和分享页面直接选择部分文件夹/文件突破 500 数量限制递归转存，并保持原有目录层级。
// @author       shimmer,Teng(samisold),modified
// @license      BSD
// @match        *://pan.baidu.com/disk/home*
// @match        *://yun.baidu.com/disk/home*
// @match        *://pan.baidu.com/disk/main*
// @match        *://yun.baidu.com/disk/main*
// @match        *://pan.baidu.com/s/*
// @match        *://yun.baidu.com/s/*
// @match        *://pan.baidu.com/share/init*
// @match        *://yun.baidu.com/share/init*
// @require      https://unpkg.com/jquery@3.7.0/dist/jquery.min.js
// @connect      baidu.com
// @connect      baidupcs.com
// @icon         data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==
// @grant        none
// @updateURL    https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/baidu-transfer.user.js
// @downloadURL  https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/baidu-transfer.user.js
// ==/UserScript==

(function () {
    'use strict';

    // ==================== 核心转存类 ====================
    window.BaiduTransfer = function (rootPath, logger) {
        this.ROOT_URL = location.origin;
        this.bdstoken = null;
        this.shareId = null;
        this.shareRoot = null;
        this.userId = null;
        this.randsk = null;
        this.rootItems = [];
        this.rootPath = this.normalizePath(rootPath || "");
        this.log = logger || function (msg) { console.log(msg); };
        this.isCancelled = false;
    };

    BaiduTransfer.prototype = {
        normalizePath: function (p) {
            if (!p || p === '/') return '';
            p = p.trim();
            if (!p.startsWith('/')) p = '/' + p;
            if (p.endsWith('/')) p = p.slice(0, -1);
            return p;
        },

        getParentDir: function (path) {
            if (!path || path === '/') return '/';
            var trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
            var idx = trimmed.lastIndexOf('/');
            return idx <= 0 ? '/' : trimmed.slice(0, idx);
        },

        getRelativePath: function (fullPath, shareRoot) {
            if (!shareRoot || shareRoot === '/') {
                return fullPath.startsWith('/') ? fullPath : '/' + fullPath;
            }
            var normalizedRoot = shareRoot.endsWith('/') ? shareRoot.slice(0, -1) : shareRoot;
            if (fullPath === normalizedRoot) {
                return '/';
            }
            if (fullPath.startsWith(normalizedRoot + '/')) {
                return fullPath.slice(normalizedRoot.length);
            }
            return fullPath;
        },

        // 括号配对提取 JSON，替代脆弱的 indexOf('});')
        extractJsonObject: function (text, startTag) {
            var startIdx = text.indexOf(startTag);
            if (startIdx === -1) return null;
            var braceStart = text.indexOf('{', startIdx + startTag.length);
            if (braceStart === -1) return null;

            var depth = 0;
            var inString = false;
            var escape = false;
            for (var i = braceStart; i < text.length; i++) {
                var ch = text[i];
                if (escape) {
                    escape = false;
                    continue;
                }
                if (ch === '\\' && inString) {
                    escape = true;
                    continue;
                }
                if (ch === '"') {
                    inString = !inString;
                    continue;
                }
                if (!inString) {
                    if (ch === '{') depth++;
                    else if (ch === '}') {
                        depth--;
                        if (depth === 0) {
                            return JSON.parse(text.slice(braceStart, i + 1));
                        }
                    }
                }
            }
            return null;
        },

        request: async function (path, method, params, data, checkErrno) {
            if (this.isCancelled) throw new Error("用户已取消转存");
            var url = this.ROOT_URL + path + (params ? ('?' + params) : '');
            var response = await $.ajax({
                url: url,
                type: method,
                headers: { 'X-Requested-With': 'XMLHttpRequest' },
                data: data,
                xhrFields: { withCredentials: true }
            });
            if (checkErrno && response && typeof response === 'object' && response.errno && response.errno !== 0) {
                var err = new Error(response.show_msg || response.errmsg || ("接口返回错误码: " + response.errno));
                err.errno = response.errno;
                throw err;
            }
            return response;
        },

        createDirectory: async function (dirPath) {
            var cleanPath = this.normalizePath(dirPath);
            if (!cleanPath) return;

            try {
                await this.listDir(cleanPath);
                return;
            } catch (error) {
                if (error.errno !== -9) {
                    throw error;
                }
            }
            // 逐级确保父目录存在
            var parent = this.getParentDir(cleanPath);
            if (parent && parent !== '/') {
                await this.createDirectory(parent);
            }
            var path = "/api/create";
            var params = "a=commit&bdstoken=" + encodeURIComponent(this.bdstoken || '');
            var data = "path=" + encodeURIComponent(cleanPath) + "&isdir=1&block_list=[]";
            await this.request(path, "POST", params, data, true);
            this.log("📁 创建目录: " + cleanPath);
        },

        listDir: async function (dirPath) {
            var path = "/api/list";
            var params = "order=time&desc=1&showempty=0&page=1&num=10&dir=" + encodeURIComponent(dirPath) + "&bdstoken=" + encodeURIComponent(this.bdstoken || '');
            return await this.request(path, "GET", params, null, true);
        },

        transfer: async function (userId, shareId, fsidList, transferPath, retryCount) {
            retryCount = retryCount || 0;
            if (this.isCancelled) throw new Error("用户已取消转存");

            var dest = this.normalizePath(transferPath) || "/";
            var path = "/share/transfer";
            var params = `shareid=${shareId}&from=${userId}&ondup=newcopy&channel=chunlei&web=1&app_id=250528&clienttype=0&bdstoken=${encodeURIComponent(this.bdstoken || '')}`;
            var data = `fsidlist=${encodeURIComponent("[" + fsidList.join(",") + "]")}&path=${encodeURIComponent(dest)}`;
            var response = await this.request(path, "POST", params, data, false);
            var errno = response.errno;

            if (errno === 0) {
                // 主动节流：每次成功后休眠 1.5 秒，避免触发官方软限流
                await new Promise(resolve => setTimeout(resolve, 1500));
                return;
            }

            if (errno === 2) {
                throw new Error("API参数错误 (errno=2)，请检查目标路径或登录状态");
            } else if (errno === 12) {
                var limit = response.target_file_nums_limit;
                var count = response.target_file_nums;
                var msg = response.show_msg || "";
                if ((limit && count) || msg.includes('数量') || msg.includes('上限') || msg.includes('超过')) {
                    var limitErr = new Error(`TransferLimitExceededException: limit=${limit || 500} count=${count || '未知'}`);
                    limitErr.isLimitExceeded = true;
                    throw limitErr;
                }
                throw new Error(msg || "转存失败 (errno=12)");
            } else if (errno === 4 || errno === 1504 || errno === 111) {
                // 分级容错：errno=4 先退避重试 2 次，仍失败则抛出降级信号交给上层拆分目录
                var maxRetry = (errno === 4) ? 2 : 5;
                if (retryCount < maxRetry) {
                    var waitMs = errno === 111 ? 8000 : (3000 * (retryCount + 1));
                    this.log(`⏳ 接口超时/限流 (errno=${errno})，${waitMs / 1000}秒后第 ${retryCount + 1} 次重试...`);
                    await new Promise(resolve => setTimeout(resolve, waitMs));
                    return await this.transfer(userId, shareId, fsidList, transferPath, retryCount + 1);
                }
                if (errno === 4) {
                    this.log(`⚠️ 多次请求超时 (errno=4)，判定为目录过重，尝试拆分下钻...`);
                    var timeoutSplitErr = new Error("TransferLimitExceededException: timeout_fallback");
                    timeoutSplitErr.isLimitExceeded = true;
                    throw timeoutSplitErr;
                }
                throw new Error(`接口限流/超时重试次数过多 (errno=${errno})`);
            } else if (errno === -6) {
                throw new Error("未登录或登录状态失效，请先登录百度网盘");
            } else {
                throw new Error(`百度网盘接口异常 [${errno}]: ${response.show_msg || response.errmsg || '未知错误'}`);
            }
        },

        getBdstoken: async function () {
            if (this.bdstoken) return this.bdstoken;
            var response = await this.request("/api/gettemplatevariable", "GET", 'fields=["bdstoken"]', null, true);
            this.bdstoken = response.result.bdstoken;
            return this.bdstoken;
        },

        getRandsk: async function (shareKey, pwd) {
            var path = "/share/verify";
            var params = `surl=${shareKey}&t=${Date.now()}&channel=chunlei&web=1&app_id=250528&bdstoken=${encodeURIComponent(this.bdstoken || '')}&clienttype=0`;
            var data = `pwd=${encodeURIComponent(pwd)}&vcode=&vcode_str=`;
            var response = await this.request(path, "POST", params, data, false);

            if (response.errno !== 0) {
                if (response.errno === -9 || response.errno === -12 || response.errno === -62) {
                    throw new Error("提取码错误或需要验证码，请检查密码: " + pwd);
                }
                throw new Error(`提取码验证失败 [${response.errno}]: ${response.err_msg || response.show_msg || ''}`);
            }

            this.randsk = response.randsk;
            if (this.randsk) {
                document.cookie = "BDCLND=" + encodeURIComponent(this.randsk) + "; path=/; domain=.baidu.com";
            }
            return this.randsk;
        },

        parseSharePageData: function (htmlOrObj) {
            var data = null;
            if (typeof htmlOrObj === 'object' && htmlOrObj !== null) {
                data = htmlOrObj;
            } else if (typeof htmlOrObj === 'string') {
                data = this.extractJsonObject(htmlOrObj, 'locals.mset(')
                    || this.extractJsonObject(htmlOrObj, 'yunData.setData(');
            }

            if (!data || !data.shareid || !data.file_list) {
                return null;
            }

            var fileList = data.file_list || [];
            var shareRoot = fileList.length > 0 ? (fileList[0].parent_path || '/') : '/';

            return {
                userId: data.share_uk || data.uk,
                shareId: data.shareid,
                bdstoken: data.bdstoken || this.bdstoken,
                shareRoot: shareRoot,
                items: fileList.map(function (file) {
                    return {
                        id: file.fs_id,
                        name: file.server_filename,
                        path: file.path || ((shareRoot === '/' ? '' : shareRoot) + '/' + file.server_filename),
                        isDirectory: file.isdir === 1,
                        size: file.size || 0
                    };
                })
            };
        },

        // 直接从当前分享页读取，或通过网络请求解析
        initShareData: async function (url, pwd) {
            await this.getBdstoken();
            var parsed = null;

            // 如果当前就在分享页面且没有手动输入其他链接，优先尝试直接读取当前页面数据
            if (!url && location.pathname.startsWith('/s/')) {
                if (window.locals && typeof window.locals.get === 'function') {
                    var pageFileList = window.locals.get('file_list');
                    var pageShareId = window.locals.get('shareid');
                    var pageUk = window.locals.get('share_uk');
                    if (pageShareId && pageFileList) {
                        parsed = this.parseSharePageData({
                            share_uk: pageUk,
                            shareid: pageShareId,
                            bdstoken: window.locals.get('bdstoken') || this.bdstoken,
                            file_list: pageFileList
                        });
                    }
                }
                if (!parsed) {
                    parsed = this.parseSharePageData(document.documentElement.innerHTML);
                }
                if (!parsed) {
                    url = location.href;
                }
            }

            if (!parsed) {
                var shareKey = this.extractShareKey(url);
                if (!shareKey) {
                    throw new Error("无法从链接中解析出分享 Key，请检查链接格式");
                }
                if (pwd) {
                    await this.getRandsk(shareKey, pwd);
                }
                var html = await this.request("/s/1" + shareKey, "GET", null, null, false);
                if (typeof html !== 'string') {
                    throw new Error("获取分享页失败，返回内容异常");
                }
                parsed = this.parseSharePageData(html);
                if (!parsed) {
                    if (html.includes('提取码') || html.includes('share/init') || html.includes('verify-form')) {
                        throw new Error(pwd ? "提取码错误或验证未通过，请重试" : "该分享链接需要提取码，请输入密码");
                    }
                    if (html.includes('分享的文件已经被取消') || html.includes('不存在') || html.includes('失效')) {
                        throw new Error("该分享链接已失效或被取消");
                    }
                    throw new Error("解析分享页数据结构失败（可能是页面未登录或结构已变更）");
                }
            }

            this.userId = parsed.userId;
            this.shareId = parsed.shareId;
            this.bdstoken = parsed.bdstoken || this.bdstoken;
            this.shareRoot = parsed.shareRoot;
            this.rootItems = parsed.items;
            return parsed;
        },

        listShareDir: async function (dirPath) {
            var path = "/share/list";
            var page = 1;
            var limit = 100;
            var result = [];
            while (true) {
                var params = `uk=${this.userId}&shareid=${this.shareId}&order=name&desc=0&showempty=0&page=${page}&num=${limit}&dir=${encodeURIComponent(dirPath)}&web=1&app_id=250528&channel=chunlei&clienttype=0`;
                var response = await this.request(path, "GET", params, null, true);
                var list = response.list || [];
                list.forEach(function (item) {
                    result.push({
                        id: item.fs_id,
                        name: item.server_filename,
                        path: item.path,
                        isDirectory: item.isdir === 1,
                        size: item.size || 0
                    });
                });
                if (list.length < limit) break;
                page++;
            }
            return result;
        },

        transferFiles: async function (fileList, targetPath) {
            if (!fileList || fileList.length === 0) return;
            if (targetPath && targetPath !== '/') {
                await this.createDirectory(targetPath);
            }

            var maxTransferCount = 50;
            for (var i = 0; i < fileList.length; i += maxTransferCount) {
                var batch = fileList.slice(i, i + maxTransferCount);
                var fsidList = batch.map(f => f.id);
                await this.transfer(this.userId, this.shareId, fsidList, targetPath);
                this.log(`✅ 转存文件 (${i + batch.length}/${fileList.length}) 到 ${targetPath || '/'}`);
            }
        },

        transferDirs: async function (dirList, targetPath) {
            if (!dirList || dirList.length === 0) return;
            var cleanTarget = this.normalizePath(targetPath);
            if (cleanTarget) {
                await this.createDirectory(cleanTarget);
            }

            var dirNames = dirList.map(d => d.name).join(', ');
            try {
                await this.transfer(this.userId, this.shareId, dirList.map(d => d.id), cleanTarget || '/');
                this.log(`✅ 整个目录转存成功: ${cleanTarget || ''}/${dirNames}`);
            } catch (error) {
                if (error.isLimitExceeded || (error.message && error.message.includes('TransferLimitExceededException'))) {
                    this.log(`⚠️ 目录 [${dirNames}] 超过数量限制，开始自动拆分递归转存...`);
                    if (dirList.length >= 2) {
                        var mid = Math.floor(dirList.length / 2);
                        await this.transferDirs(dirList.slice(0, mid), cleanTarget);
                        await this.transferDirs(dirList.slice(mid), cleanTarget);
                    } else {
                        var dir = dirList[0];
                        var nextTarget = cleanTarget + '/' + dir.name;
                        var subItems = await this.listShareDir(dir.path);
                        var subDirs = subItems.filter(item => item.isDirectory);
                        var subFiles = subItems.filter(item => !item.isDirectory);

                        if (subDirs.length === 0 && subFiles.length === 0) {
                            await this.createDirectory(nextTarget);
                        }
                        if (subDirs.length > 0) {
                            await this.transferDirs(subDirs, nextTarget);
                        }
                        if (subFiles.length > 0) {
                            await this.transferFiles(subFiles, nextTarget);
                        }
                    }
                } else {
                    throw error;
                }
            }
        },

        // 按选中的条目转存（支持保持原目录层级）
        transferSelected: async function (selectedItems, keepStructure) {
            if (!selectedItems || selectedItems.length === 0) {
                throw new Error("请至少勾选一个文件夹或文件");
            }

            // 按目标父目录分组，减少接口调用次数
            var groups = {};
            var self = this;
            selectedItems.forEach(function (item) {
                var destParent = self.rootPath || '/';
                if (keepStructure) {
                    var itemParentSharePath = self.getParentDir(item.path);
                    var relParent = self.getRelativePath(itemParentSharePath, self.shareRoot);
                    if (relParent && relParent !== '/') {
                        destParent = self.normalizePath((self.rootPath || '') + relParent) || '/';
                    }
                }
                if (!groups[destParent]) {
                    groups[destParent] = { dirs: [], files: [] };
                }
                if (item.isDirectory) {
                    groups[destParent].dirs.push(item);
                } else {
                    groups[destParent].files.push(item);
                }
            });

            var destPaths = Object.keys(groups);
            for (var i = 0; i < destPaths.length; i++) {
                var destPath = destPaths[i];
                var group = groups[destPath];
                if (group.dirs.length > 0) {
                    await this.transferDirs(group.dirs, destPath);
                }
                if (group.files.length > 0) {
                    await this.transferFiles(group.files, destPath);
                }
            }
        },

        extractShareKey: function (url) {
            if (!url) return null;
            var match = url.match(/\/s\/1([a-zA-Z0-9_-]+)/) || url.match(/surl=([a-zA-Z0-9_-]+)/);
            return match ? match[1] : null;
        },

        extractPwdFromText: function (text) {
            if (!text) return '';
            var match = text.match(/[?&]pwd=([a-zA-Z0-9]{4})/i) || text.match(/(?:提取码|密码)[：:\s]*([a-zA-Z0-9]{4})/);
            return match ? match[1] : '';
        }
    };

    // ==================== UI 界面与交互 ====================
    var pathname = location.pathname;
    var isHomePage = pathname.startsWith('/disk/main') || pathname.startsWith('/disk/home');
    var isSharePage = pathname.startsWith('/s/') || pathname.startsWith('/share/init');
    var currentTransfer = null;
    var currentItems = [];
    var pathStack = []; // 面包屑导航栈 [{name, path, items}]
    var selectedMap = {}; // key: item.path, value: item (支持跨目录勾选)

    var style = `
        <style>
            #bt-modal-mask { display:none; position:fixed; inset:0; background:rgba(0,0,0,0.55); z-index:99999; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
            #bt-modal-box { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); width:680px; max-width:92vw; max-height:88vh; display:flex; flex-direction:column; background:#fff; border-radius:10px; box-shadow:0 8px 30px rgba(0,0,0,0.25); overflow:hidden; }
            #bt-modal-header { display:flex; justify-content:space-between; align-items:center; padding:14px 20px; background:#06a7ff; color:#fff; }
            #bt-modal-header h3 { margin:0; font-size:16px; }
            #bt-modal-close { background:none; border:none; color:#fff; font-size:22px; cursor:pointer; line-height:1; }
            #bt-modal-body { padding:16px 20px; overflow-y:auto; flex:1; }
            .bt-row { display:flex; gap:8px; margin-bottom:10px; align-items:center; }
            .bt-input { flex:1; padding:8px 10px; border:1px solid #d9d9d9; border-radius:5px; font-size:13px; box-sizing:border-box; }
            .bt-btn { padding:8px 14px; border:none; border-radius:5px; cursor:pointer; font-size:13px; transition:opacity .2s; }
            .bt-btn:hover { opacity:0.88; }
            .bt-btn:disabled { opacity:0.5; cursor:not-allowed; }
            .bt-btn-primary { background:#06a7ff; color:#fff; }
            .bt-btn-success { background:#28a745; color:#fff; }
            .bt-btn-danger { background:#dc3545; color:#fff; }
            .bt-btn-default { background:#f0f2f5; color:#333; }
            #bt-breadcrumb { font-size:13px; margin:8px 0; padding:6px 10px; background:#f7f9fc; border-radius:5px; display:flex; flex-wrap:wrap; align-items:center; gap:4px; }
            .bt-crumb { color:#06a7ff; cursor:pointer; }
            .bt-crumb:hover { text-decoration:underline; }
            #bt-file-list { border:1px solid #e8e8e8; border-radius:6px; max-height:260px; overflow-y:auto; }
            .bt-item { display:flex; align-items:center; padding:8px 12px; border-bottom:1px solid #f2f2f2; font-size:13px; gap:8px; }
            .bt-item:last-child { border-bottom:none; }
            .bt-item:hover { background:#f5fbff; }
            .bt-item-name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .bt-item-dir { color:#06a7ff; cursor:pointer; font-weight:500; }
            .bt-item-dir:hover { text-decoration:underline; }
            #bt-log-box { margin-top:10px; background:#1e1e1e; color:#d4d4d4; font-family:monospace; font-size:12px; padding:10px; border-radius:6px; height:120px; overflow-y:auto; display:none; line-height:1.5; }
            #bt-float-btn { position:fixed; bottom:24px; left:20px; z-index:99990; padding:10px 18px; font-size:14px; font-weight:600; border:none; background:#06a7ff; color:#fff; border-radius:24px; box-shadow:0 4px 12px rgba(6,167,255,0.4); cursor:pointer; }
            #bt-float-btn:hover { background:#0090e0; }
            #bt-header-btn { display:inline-flex; align-items:center; height:32px; margin-left:16px; padding:0 14px; border:none; border-radius:16px; background:#06a7ff; color:#fff; font-size:13px; font-weight:600; line-height:1; cursor:pointer; vertical-align:middle; white-space:nowrap; box-shadow:none; }
            #bt-header-btn:hover { background:#0090e0; }
            .bt-toolbar-btn { margin-left:10px; padding:6px 14px; background:#ff6b00; color:#fff; border:none; border-radius:16px; font-size:13px; font-weight:600; cursor:pointer; vertical-align:middle; }
            .bt-toolbar-btn:hover { background:#e55d00; }
        </style>
    `;
    $('head').append(style);

    // 悬浮按钮：分享页保留；网盘主页默认隐藏，仅当顶栏按钮挂载失败时降级显示。
    $('body').append(`<button id="bt-float-btn" class="bt-trigger-btn">🚀 转存助手</button>`);
    if (isHomePage) $('#bt-float-btn').hide();

    // 弹窗 HTML
    var modalHtml = `
        <div id="bt-modal-mask">
            <div id="bt-modal-box">
                <div id="bt-modal-header">
                    <h3>百度网盘突破限制转存助手</h3>
                    <button id="bt-modal-close">&times;</button>
                </div>
                <div id="bt-modal-body">
                    <div id="bt-url-section">
                        <div class="bt-row">
                            <input type="text" id="bt-url-input" class="bt-input" placeholder="粘贴分享链接（支持带提取码的完整文本）">
                            <input type="text" id="bt-pwd-input" class="bt-input" style="max-width:110px;" placeholder="提取码(选填)">
                            <button id="bt-parse-btn" class="bt-btn bt-btn-primary">解析目录</button>
                        </div>
                    </div>
                    <div class="bt-row">
                        <span style="font-size:13px; color:#555; white-space:nowrap;">保存到我的网盘路径：</span>
                        <input type="text" id="bt-target-path" class="bt-input" placeholder="留空表示根目录 /，例如 /学习资料">
                        <label style="font-size:13px; white-space:nowrap; cursor:pointer;">
                            <input type="checkbox" id="bt-keep-structure" checked> 保持原目录层级
                        </label>
                    </div>

                    <div id="bt-browser-section" style="display:none;">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px;">
                            <div id="bt-breadcrumb" style="flex:1; margin:0 10px 0 0;"></div>
                            <button id="bt-select-all-btn" class="bt-btn bt-btn-default" style="padding:5px 10px;">全选当前页</button>
                        </div>
                        <div id="bt-file-list" style="margin-top:8px;"></div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:12px;">
                            <span id="bt-selected-info" style="font-size:13px; color:#555;">已选择 0 项</span>
                            <div style="display:flex; gap:8px;">
                                <button id="bt-clear-select-btn" class="bt-btn bt-btn-default">清空已选</button>
                                <button id="bt-start-transfer-btn" class="bt-btn bt-btn-success">开始转存已选项</button>
                                <button id="bt-cancel-transfer-btn" class="bt-btn bt-btn-danger" style="display:none;">中止转存</button>
                            </div>
                        </div>
                    </div>

                    <div id="bt-log-box"></div>
                </div>
            </div>
        </div>
    `;
    $('body').append(modalHtml);

    function appendLog(msg) {
        var $log = $('#bt-log-box');
        $log.show();
        var time = new Date().toLocaleTimeString();
        $log.append(`<div>[${time}] ${$('<div>').text(msg).html()}</div>`);
        $log.scrollTop($log[0].scrollHeight);
        console.log('[转存助手]', msg);
    }

    function updateSelectedInfo() {
        var count = Object.keys(selectedMap).length;
        $('#bt-selected-info').text(`已选择 ${count} 项（支持进入子目录继续勾选）`);
    }

    function renderBreadcrumb() {
        var $bc = $('#bt-breadcrumb').empty();
        pathStack.forEach(function (node, idx) {
            if (idx > 0) $bc.append('<span>/</span>');
            var $span = $(`<span class="bt-crumb"></span>`).text(node.name);
            $span.on('click', function () {
                pathStack = pathStack.slice(0, idx + 1);
                renderFileList(node.items);
                renderBreadcrumb();
            });
            $bc.append($span);
        });
    }

    function renderFileList(items) {
        currentItems = items || [];
        var $list = $('#bt-file-list').empty();
        if (currentItems.length === 0) {
            $list.append('<div class="bt-item" style="color:#999; justify-content:center;">该目录为空</div>');
            return;
        }
        currentItems.forEach(function (item) {
            var checked = !!selectedMap[item.path];
            var icon = item.isDirectory ? '📁' : '📄';
            var $row = $('<div class="bt-item"></div>');
            var $cb = $('<input type="checkbox">').prop('checked', checked);
            $cb.on('change', function () {
                if (this.checked) {
                    selectedMap[item.path] = item;
                } else {
                    delete selectedMap[item.path];
                }
                updateSelectedInfo();
            });

            var $name = $('<span class="bt-item-name"></span>').text(icon + ' ' + item.name);
            if (item.isDirectory) {
                $name.addClass('bt-item-dir').attr('title', '点击进入子目录');
                $name.on('click', async function () {
                    $list.html('<div class="bt-item" style="color:#06a7ff; justify-content:center;">正在加载子目录...</div>');
                    try {
                        var subItems = await currentTransfer.listShareDir(item.path);
                        pathStack.push({ name: item.name, path: item.path, items: subItems });
                        renderBreadcrumb();
                        renderFileList(subItems);
                    } catch (err) {
                        appendLog('❌ 加载子目录失败: ' + err.message);
                        renderFileList(currentItems);
                    }
                });
            }
            $row.append($cb, $name);
            $list.append($row);
        });
    }

    async function parseAndShow(url, pwd) {
        $('#bt-log-box').empty().hide();
        selectedMap = {};
        updateSelectedInfo();
        $('#bt-parse-btn').prop('disabled', true).text('解析中...');

        try {
            var targetPath = $('#bt-target-path').val();
            currentTransfer = new BaiduTransfer(targetPath, appendLog);
            await currentTransfer.initShareData(url, pwd);

            pathStack = [{ name: '分享根目录', path: currentTransfer.shareRoot, items: currentTransfer.rootItems }];
            renderBreadcrumb();
            renderFileList(currentTransfer.rootItems);
            $('#bt-browser-section').show();
            appendLog(`✅ 解析成功！共发现 ${currentTransfer.rootItems.length} 个顶级项目，请勾选需要转存的内容。`);
        } catch (err) {
            appendLog('❌ 解析失败: ' + err.message);
            alert('解析失败：' + err.message);
        } finally {
            $('#bt-parse-btn').prop('disabled', false).text('解析目录');
        }
    }

    function openModal() {
        $('#bt-modal-mask').show();
        if (isSharePage) {
            $('#bt-url-input').val(location.href);
            // 分享页直接自动解析当前页面
            if (!currentTransfer) {
                parseAndShow('', '');
            }
        }
    }

    // ==================== 网盘主页：顶栏 Logo 右侧按钮 ====================
    // @match 已限定这些页面只在网盘主页运行；分享页走原有的悬浮按钮 + 操作栏逻辑。
    var HEADER_BTN_ID = 'bt-header-btn';
    var headerMounted = false;

    // 多候选选择器定位"百度网盘"Logo：兼容新版 /disk/main 与旧版 /disk/home。
    // 每个候选都要通过 DOM 特征校验（位于页面顶部 top<80、有实际尺寸），避免命中侧栏同名元素。
    var LOGO_SELECTORS = [
        '.wp-s-header__left',
        '[class*="header-logo"]',
        '[class*="topbar-logo"]',
        '[class*="navbar-logo"]',
        '[class*="logo"]',
        'a[href*="disk"]',
        '[class*="header"] [class*="left"]'
    ];

    function isTopArea(el) {
        if (!el || el.nodeType !== 1) return false;
        var rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top < 80 && rect.left < 400;
    }

    function findLogoNode() {
        for (var i = 0; i < LOGO_SELECTORS.length; i++) {
            var nodes = document.querySelectorAll(LOGO_SELECTORS[i]);
            for (var j = 0; j < nodes.length; j++) {
                var el = nodes[j];
                if (!isTopArea(el)) continue;
                // 特征确认：容器内/自身含"百度网盘"文本或 img alt，或是顶栏左侧带 logo 类名的容器
                var text = (el.textContent || '').trim();
                var alt = el.getAttribute && (el.getAttribute('alt') || '');
                var hasBrand = text.indexOf('百度网盘') >= 0 || alt.indexOf('百度网盘') >= 0;
                var hasLogoClass = /(logo|brand)/i.test(el.className || '');
                if (hasBrand || hasLogoClass) return el;
            }
        }
        return null;
    }

    function mountHeaderButton() {
        // 防重复：先查 ID，再查已经插入过的实例
        if (headerMounted || document.getElementById(HEADER_BTN_ID)) return true;

        var logo = findLogoNode();
        if (!logo) return false;

        var btn = document.createElement('button');
        btn.id = HEADER_BTN_ID;
        btn.className = 'bt-trigger-btn';
        btn.type = 'button';
        btn.textContent = '🚀 转存助手';
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openModal();
        });

        // 插到 Logo 紧邻右侧：优先作为兄弟节点 after，避免污染 Logo 内部结构
        if (logo.nextElementSibling) {
            logo.parentNode.insertBefore(btn, logo.nextElementSibling);
        } else {
            logo.parentNode.appendChild(btn);
        }
        headerMounted = true;
        console.log('[转存助手] 顶栏按钮已挂载到 Logo 右侧');
        return true;
    }

    if (isHomePage) {
        mountHeaderButton();

        // SPA 重渲染保活：轻度节流监听 DOM 变化，路由/目录切换后 Header 重绘时自动重新挂载。
        var mountThrottle = null;
        var headerObserver = new MutationObserver(function () {
            if (headerMounted && document.getElementById(HEADER_BTN_ID)) return;
            if (mountThrottle) return;
            mountThrottle = setTimeout(function () {
                mountThrottle = null;
                mountHeaderButton();
            }, 300);
        });
        headerObserver.observe(document.body, { childList: true, subtree: true });

        // 兜底降级：8 秒内仍定位不到 Logo，恢复左下角悬浮按钮，保证功能永远可用。
        setTimeout(function () {
            if (!document.getElementById(HEADER_BTN_ID)) {
                console.warn('[转存助手] 8 秒内未定位到顶栏 Logo，已降级显示左下角悬浮按钮。');
                $('#bt-float-btn').show();
            }
        }, 8000);
    }

    // 粘贴链接时自动提取密码
    $('#bt-url-input').on('input', function () {
        var val = $(this).val();
        var pwd = BaiduTransfer.prototype.extractPwdFromText(val);
        if (pwd && !$('#bt-pwd-input').val()) {
            $('#bt-pwd-input').val(pwd);
        }
    });

    $('#bt-float-btn').on('click', openModal);
    $('#bt-modal-close').on('click', function () { $('#bt-modal-mask').hide(); });
    $('#bt-modal-mask').on('click', function (e) {
        if (e.target === this) $('#bt-modal-mask').hide();
    });

    $('#bt-parse-btn').on('click', function () {
        var url = $('#bt-url-input').val().trim();
        var pwd = $('#bt-pwd-input').val().trim();
        if (!url && !isSharePage) {
            alert('请输入分享链接');
            return;
        }
        parseAndShow(url, pwd);
    });

    $('#bt-select-all-btn').on('click', function () {
        var allChecked = currentItems.length > 0 && currentItems.every(item => !!selectedMap[item.path]);
        currentItems.forEach(function (item) {
            if (allChecked) {
                delete selectedMap[item.path];
            } else {
                selectedMap[item.path] = item;
            }
        });
        renderFileList(currentItems);
        updateSelectedInfo();
    });

    $('#bt-clear-select-btn').on('click', function () {
        selectedMap = {};
        renderFileList(currentItems);
        updateSelectedInfo();
    });

    $('#bt-start-transfer-btn').on('click', async function () {
        var items = Object.values(selectedMap);
        if (items.length === 0) {
            alert('请先勾选至少一个要转存的文件夹或文件！');
            return;
        }
        if (!currentTransfer) return;

        currentTransfer.rootPath = currentTransfer.normalizePath($('#bt-target-path').val());
        currentTransfer.isCancelled = false;
        var keepStructure = $('#bt-keep-structure').is(':checked');

        $('#bt-start-transfer-btn').prop('disabled', true).text('转存中...');
        $('#bt-cancel-transfer-btn').show();
        $('.bt-trigger-btn').text('⏳ 正在转存...');
        appendLog(`🚀 开始转存 ${items.length} 个选中项，目标根路径: ${currentTransfer.rootPath || '/'}（保持层级: ${keepStructure ? '是' : '否'}）`);

        try {
            await currentTransfer.transferSelected(items, keepStructure);
            appendLog('🎉 全部选中内容转存完成！');
            alert('转存完成！可以前往你的百度网盘查看。');
        } catch (err) {
            appendLog('❌ 转存中止/出错: ' + err.message);
            alert('发生错误：' + err.message);
        } finally {
            $('#bt-start-transfer-btn').prop('disabled', false).text('开始转存已选项');
            $('#bt-cancel-transfer-btn').hide();
            $('.bt-trigger-btn').text('🚀 转存助手');
        }
    });

    $('#bt-cancel-transfer-btn').on('click', function () {
        if (currentTransfer) {
            currentTransfer.isCancelled = true;
            appendLog('🛑 正在中止转存任务...');
        }
    });

    // 在分享页面操作栏插入快捷按钮
    if (isSharePage) {
        var injectTimer = setInterval(function () {
            if ($('#bt-inline-share-btn').length > 0) {
                clearInterval(injectTimer);
                return;
            }
            var $saveBtn = $('a[title="保存到网盘"], .g-button:contains("保存到网盘"), button:contains("保存到网盘")').first();
            if ($saveBtn.length > 0) {
                var $inlineBtn = $('<button id="bt-inline-share-btn" class="bt-toolbar-btn bt-trigger-btn">🚀 突破限制/选择性转存</button>');
                $inlineBtn.on('click', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    openModal();
                });
                $saveBtn.after($inlineBtn);
                clearInterval(injectTimer);
            }
        }, 1000);
        // 15 秒后停止轮询（即便页面改版未找到按钮，左下角悬浮按钮依然可用）
        setTimeout(function () { clearInterval(injectTimer); }, 15000);
    }
})();