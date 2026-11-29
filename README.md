# Tampermonkey 脚本集中管理仓库

集中存放个人油猴脚本。通过 GitHub Actions 自动校验元数据并生成批量导入包，实现：

- **新电脑一键安装**：从 URL 导入单个 zip，一次性装入全部脚本。
- **日常自动更新**：脚本头部写入 `@updateURL` / `@downloadURL`，修改代码并递增 `@version` 后 push，其他电脑上的油猴会自动拉取更新。

仓库地址：<https://github.com/Zekhi2/tampermonkey-scripts>（Public）

---

## 新电脑：批量导入全部脚本

1. 打开 Tampermonkey 管理面板 → **实用工具 (Utilities)** → **从 URL 导入 (Import from URL)**。
2. 粘贴下面的固定 Raw 链接并确认导入。点代码块**右上角的复制按钮**即可一键复制：

```text
https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/dist/tampermonkey-bundle.zip
```

   ⚠️ 必须是 `raw.githubusercontent.com` 开头的 Raw 链接。**不要**粘贴浏览器地址栏里的 `github.com/.../tree/main/scripts` 这类网页目录链接——那是 HTML 页面，油猴会报 `Invalid Userscript!`。

3. 导入完成后，面板中会出现下方列出的全部脚本。

也可以在 GitHub 网页上自己拿到这个链接：打开 [`dist/tampermonkey-bundle.zip`](https://github.com/Zekhi2/tampermonkey-scripts/blob/main/dist/tampermonkey-bundle.zip) 文件页，点右上角的 **Raw** 按钮（或复制图标里的 **Copy raw file**），得到的就是同一条 Raw 链接。

也可以从 [Releases 页面](https://github.com/Zekhi2/tampermonkey-scripts/releases) 下载对应版本（如 `v1.0.0`）的 `tampermonkey-bundle.zip` 附件手动导入。

压缩包内 `.user.js` 文件平铺在根目录，不含 `scripts/` 子目录，兼容各版本油猴的批量导入解析。

---

## 当前脚本清单

| 脚本名称                              | 版本        | 单脚本一键安装 Raw 链接                                                                                                  |
| --------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------- |
| Notion 字体自定义（正文 / 标题 / 代码 + 字号行距） | 1.0.0     | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/notion-font-customizer.user.js) |
| 百度网盘文件转存助手（修复+选择性转存版）             | 2.0.0     | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/baidu-transfer.user.js)         |
| 迅雷云盘直链                            | 0.0.6-mod | [安装](https://raw.githubusercontent.com/Zekhi2/tampermonkey-scripts/main/scripts/xunlei-direct-link.user.js)     |

对应源码文件：

```text
scripts/
├── notion-font-customizer.user.js
├── baidu-transfer.user.js
└── xunlei-direct-link.user.js
```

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
5. 等待 GitHub Actions（`.github/workflows/build-bundle.yml`）运行完成：它会校验元数据、重建 `dist/tampermonkey-bundle.zip`，如有变化自动提交回 `main`（提交信息带 `[skip ci]`，不会再次触发工作流）。
6. 各台电脑上的油猴会按自身检查周期自动更新；也可在面板中手动点击「检查更新」。

## 发布版本（Release）

在 `main` 上完成修改后，打一个 `v*` 格式的 tag 并推送，即可自动生成对应的 Release：

```bash
git tag -a v1.0.1 -m "v1.0.1: 更新说明"
git push origin v1.0.1
```

`.github/workflows/release.yml` 会在 tag 推送时校验脚本、重建 bundle，并创建 Release、把 `tampermonkey-bundle.zip` 作为附件上传。也可以在 Actions 页面手动运行该工作流，用于补发或更新已有 tag 的附件。

本地复现打包与校验（零第三方依赖，Python 3 即可）：

```bash
python tools/pack_bundle.py
```

脚本会检查油猴头部、`@name` / `@version` / `@updateURL` / `@downloadURL`、更新地址是否为自身 Raw 链接，并扫描硬编码 Cookie / Token / 密码；通过后输出 `dist/tampermonkey-bundle.zip`。

---

## 安全边界

本仓库为 **Public**，Raw 链接公开可访问，因此：

- **绝对不要**把账号密码、Cookie、私有 Token、API Key 等写进脚本源码或提交历史。
- 个人配置（如 Aria2 RPC 地址、密钥、下载目录）请通过油猴面板在浏览器本地填写，使用 `GM_setValue` / `GM_getValue` 保存。
- `tools/pack_bundle.py` 会在打包前扫描常见敏感字面量；若校验失败，zip 不会生成 / 更新，请先清理代码再提交。
