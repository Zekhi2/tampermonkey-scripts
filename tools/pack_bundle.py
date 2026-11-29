#!/usr/bin/env python3
"""校验 scripts/*.user.js 并打包为 Tampermonkey 可批量导入的 zip。

零第三方依赖，仅使用 Python 标准库，可在本地与 GitHub Actions 中直接运行：
    python tools/pack_bundle.py

规则：
  1. 每个脚本必须有合法的 ==UserScript== 头部，且含 @name / @version /
     @updateURL / @downloadURL。
  2. @updateURL 与 @downloadURL 必须一致，并指向自身位于
     raw.githubusercontent.com 上的 /scripts/<文件名> 路径。
  3. 扫描明显硬编码的 Cookie / Token / 密码等敏感信息。
  4. 将脚本平铺（不带 scripts/ 目录层级）写入 dist/tampermonkey-bundle.zip。
"""

from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
DIST_DIR = ROOT / "dist"
BUNDLE_PATH = DIST_DIR / "tampermonkey-bundle.zip"

HEADER_START = "// ==UserScript=="
HEADER_END = "// ==/UserScript=="
REQUIRED_FIELDS = ("name", "version", "updateURL", "downloadURL")
VERSION_RE = re.compile(r"^\d+(?:\.\d+)*(?:[-+][0-9A-Za-z._-]+)?$")
META_RE = re.compile(r"^//\s*@(\S+)\s+(.+?)\s*$")

# 敏感信息特征：只匹配足够长的字面量，避免误伤 UI 文案或动态变量。
SENSITIVE_PATTERNS = [
    ("硬编码 Cookie", re.compile(r"""(?i)\bcookie\s*[:=]\s*["'][^"']{24,}["']""")),
    ("Authorization 头", re.compile(r"""(?i)authorization\s*[:=]\s*["'][^"']{16,}["']""")),
    ("Bearer Token", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/-]{24,}")),
    (
        "硬编码密钥/口令",
        re.compile(
            r"""(?i)\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\s*[:=]\s*["'][^"']{24,}["']"""
        ),
    ),
    ("私钥", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")),
    ("GitHub Token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    ("AWS Access Key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
]


def parse_header(text: str) -> tuple[dict[str, str], list[str]]:
    """解析油猴头部，返回 (字段字典, 错误列表)。"""
    errors: list[str] = []
    lines = text.splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if line.strip() == HEADER_START)
    except StopIteration:
        return {}, ["缺少合法的 // ==UserScript== 头部"]

    end = None
    for i in range(start + 1, len(lines)):
        if lines[i].strip() == HEADER_END:
            end = i
            break
    if end is None:
        return {}, ["缺少合法的 // ==/UserScript== 结束标记"]

    fields: dict[str, str] = {}
    for line in lines[start + 1 : end]:
        match = META_RE.match(line.strip())
        if match:
            fields.setdefault(match.group(1), match.group(2).strip())
    return fields, errors


def check_script(path: Path) -> list[str]:
    """校验单个脚本，返回错误列表（空列表表示通过）。"""
    text = path.read_text(encoding="utf-8")
    fields, errors = parse_header(text)

    for field in REQUIRED_FIELDS:
        value = fields.get(field, "")
        if not value:
            errors.append(f"缺少或非空的 @{field}")

    version = fields.get("version", "")
    if version and not VERSION_RE.match(version):
        errors.append(f"@version 格式不合法：{version!r}（建议使用 1.0.0 形式）")

    update_url = fields.get("updateURL", "")
    download_url = fields.get("downloadURL", "")
    expected_suffix = f"/scripts/{path.name}"
    for field, url in (("updateURL", update_url), ("downloadURL", download_url)):
        if url and not (
            url.startswith("https://raw.githubusercontent.com/")
            and url.endswith(expected_suffix)
        ):
            errors.append(
                f"@{field} 应指向 https://raw.githubusercontent.com/<用户>/<仓库>/main{expected_suffix}"
            )
    if update_url and download_url and update_url != download_url:
        errors.append("@updateURL 与 @downloadURL 不一致")

    for line_no, line in enumerate(text.splitlines(), start=1):
        for label, pattern in SENSITIVE_PATTERNS:
            if pattern.search(line):
                errors.append(f"第 {line_no} 行疑似{label}，公开仓库中请勿硬编码凭据")

    return errors


def build_bundle(scripts: list[Path]) -> None:
    """将脚本平铺写入 zip，固定所有跨平台可变字段，保证字节级可复现。

    三项关键处理（缺一会导致 Windows 本地与 Linux CI 产物不一致，进而让
    Actions 每次都误判 zip 有变化并产生无意义提交）：
      1. 固定时间戳为 1980-01-01；
      2. 固定 create_system=3（Unix），不随运行平台取默认值；
      3. 打包内容统一使用 LF 换行，不受 Windows CRLF 影响。
    """
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(BUNDLE_PATH, "w", zipfile.ZIP_DEFLATED) as bundle:
        for path in scripts:
            info = zipfile.ZipInfo(path.name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            data = path.read_bytes().replace(b"\r\n", b"\n")
            with bundle.open(info, "w") as target:
                target.write(data)


def main() -> int:
    scripts = sorted(SCRIPTS_DIR.glob("*.user.js"))
    if not scripts:
        print(f"错误：{SCRIPTS_DIR} 下没有找到 .user.js 脚本", file=sys.stderr)
        return 1

    failed = False
    for path in scripts:
        errors = check_script(path)
        if errors:
            failed = True
            print(f"[FAIL] {path.name}")
            for error in errors:
                print(f"       - {error}")
        else:
            fields, _ = parse_header(path.read_text(encoding="utf-8"))
            print(
                f"[ OK ] {path.name}  @name={fields['name']}  @version={fields['version']}"
            )

    if failed:
        print("校验未通过，未生成 zip。", file=sys.stderr)
        return 1

    build_bundle(scripts)
    with zipfile.ZipFile(BUNDLE_PATH) as bundle:
        names = bundle.namelist()
    print(f"\n已生成 {BUNDLE_PATH.relative_to(ROOT)}，包含 {len(names)} 个脚本：")
    for name in names:
        print(f"  - {name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
