# Tampermonkey 脚本集中管理仓库

集中存放个人油猴脚本。通过 GitHub Actions 自动校验元数据，并在打 tag 时生成批量导入包上传到 Release，实现：

- **新电脑一键安装**：从 URL 导入 GitHub Release 上的 zip，一次性装入全部脚本。
- **日常自动更新**：脚本头部写入 `@updateURL` / `@downloadURL`，修改代码并递增 `@version` 后 push，其他电脑上的油猴会自动拉取更新。

zip 包只作为 Release 附件分发，不提交到仓库；仓库 `main` 分支只存放脚本源码。

仓库地址：<https://github.com/Zekhi2/tampermonkey-scripts>（Public）

---

## 新电脑：批量导入全部脚本

1. 打开 Tampermonkey 管理面板 → **实用工具 (Utilities)** → **从 URL 导入 (Import from URL)**。
2. 粘贴下面的固定链接并确认导入。点代码块**右上角的复制按钮**即可一键复制：

```text
https://github.com/Zekhi2/tampermonkey-scripts/releases/latest/download/tampermonkey-bundle.zip
```

   `releases/latest/download` 永远指向**最新发布版本**的 zip，不用手改版本号。它会先跳转到 GitHub 的附件下载地址，属于正常行为。

3. 导入完成后，面板中会出现下方列出的全部脚本。

也可以打开 [Releases 页面](https://github.com/Zekhi2/tampermonkey-scripts/releases)，下载对应版本附件的 `tampermonkey-bundle.zip` 手动导入。zip 内 `.user.js` 平铺在根目录，不含子目录。

压缩包内 `.user.js` 文件平铺在根目录，不含 `scripts/` 子目录，兼容各版本油猴的批量导入解析。

---

## 当前脚本清单

| 脚本名称                                           | 版本      | 单脚本一键安装 Raw 链接                                                                                                         |
| -------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Notion 字体自定义（正文 / 标题 / 代码 + 字号行距） | 1.0.0     | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/notion-font-customizer.user.js)               |
| 百度网盘文件转存助手（修复+选择性转存版）          | 2.1.0     | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/baidu-transfer.user.js)                       |
| 迅雷云盘直链                                       | 0.0.6-mod | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/xunlei-direct-link.user.js)                   |
| YouTube 沉浸式翻译字幕拖动                         | 2.0.0     | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/youtube-immersive-translate-captions.user.js) |

对应源码文件：

```text
scripts/
├── notion-font-customizer.user.js
├── baidu-transfer.user.js
├── xunlei-direct-link.user.js
└── youtube-immersive-translate-captions.user.js
```

### 各脚本一句话说明

- **Notion 字体自定义**：正文 / 标题 / 代码块可分别设置字体、字号、行高与字间距，浮动面板实时预览，设置本地保存。
- **百度网盘文件转存助手**：修复 `Wrong password`，支持在网盘主页与分享页勾选部分文件 / 文件夹递归转存，突破 500 个数量限制并保留原目录层级。
- **迅雷云盘直链**：获取直链、原名下载、全部下载，支持 Aria2。
- **YouTube 沉浸式翻译字幕拖动**：拖动沉浸式翻译的字幕窗口并记住位置，YouTube 单页导航后自动恢复。

---

## 更新日志

### v2.1.0（2026-12-04）

- 新增 `youtube-immersive-translate-captions.user.js`：拖动并记住沉浸式翻译字幕位置，兼容 YouTube 单页导航。
- `baidu-transfer.user.js` 版本号统一为 `2.1.0`（功能与 v2.0.1 发布版一致，仅对齐仓库版本号）。
- README 重新整理脚本清单，补充每个脚本的一句话说明与本更新日志。

### v2.0.1

- 百度网盘转存入口迁移至网盘主页顶栏 Logo 右侧，并联动状态文本。

### v1.0.0

- 仓库初始化：Notion 字体自定义、百度网盘转存助手、迅雷云盘直链。

---

## 日常修改规范

1. 编辑 `scripts/` 下对应的 `.user.js` 文件。
2. **务必递增头部的 `@version`**（例如 `1.0.0` → `1.0.1`）。油猴依赖版本号判断是否有更新，版本不变则不会拉取。
3. 保持 `@updateURL` 与 `@downloadURL` 指向自身 Raw 地址，两者必须一致：
   ```js
   // @updateURL    https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/<文件名>.user.js
   // @downloadURL  https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/<文件名>.user.js
   ```
4. `git add` → `git commit` → `git push origin main`（推送到 `main` 分支）。
5. 各台电脑上的油猴会按自身检查周期自动更新；也可在面板中手动点击「检查更新」。这一步不需要重新打包 zip——zip 只在"新电脑首次批量导入"时使用，导入后脚本自身会持续更新。

## 发布版本（Release）

在 `main` 上完成修改后，打一个 `v*` 格式的 tag 并推送，即可自动生成对应的 Release：

```bash
git tag -a v2.1.0 -m "v2.1.0: 新增 YouTube 字幕拖动脚本"
git push origin v2.1.0
```

tag 名与仓库版本号保持一致（当前为 `v2.1.0`），每次发布递增。`.github/workflows/release.yml` 会在 tag 推送时校验脚本、临时生成 bundle，并创建 Release、把 `tampermonkey-bundle.zip` 作为附件上传。生成物只上传 Release，不写入仓库。也可以在 Actions 页面手动运行该工作流，用于补发或更新已有 tag 的附件。

本地复现打包与校验（零第三方依赖，Python 3 即可）：

```bash
python tools/pack_bundle.py
```

脚本会检查油猴头部、`@name` / `@version` / `@updateURL` / `@downloadURL`、更新地址是否为自身 Raw 链接，并扫描硬编码 Cookie / Token / 密码；通过后输出 `dist/tampermonkey-bundle.zip`（本地产物，已被 `.gitignore` 忽略，不会提交）。

---

## 安全边界

本仓库为 **Public**，Raw 链接公开可访问，因此：

- **绝对不要**把账号密码、Cookie、私有 Token、API Key 等写进脚本源码或提交历史。
- 个人配置（如 Aria2 RPC 地址、密钥、下载目录）请通过油猴面板在浏览器本地填写，使用 `GM_setValue` / `GM_getValue` 保存。
- `tools/pack_bundle.py` 会在打包前扫描常见敏感字面量；若校验失败，zip 不会生成 / 更新，请先清理代码再提交。
