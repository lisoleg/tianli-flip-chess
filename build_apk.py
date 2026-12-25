#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把自包含单文件 tl_flip_chess_web.html 打包成 Android APK。

设计约束（针对本机环境）：
  * 机器上没有 Gradle、没有独立 JDK，但有 Android SDK build-tools 36 与
    Android Studio 自带 JBR ⇒ 走「SDK 直连构建」，全程零网络下载。
  * 流程：生成图标 → aapt2 compile → aapt2 link(+assets) → javac → d8
          → 合 classes.dex → zipalign → apksigner（debug 签名）
  * 只产 debug 包：release 签名需要私钥，不在本仓库内。

用法：
    python build_apk.py                     # 默认参数
    python build_apk.py --sdk <路径> --jdk <路径> --out dist/
"""
import argparse
import io
import os
import shutil
import struct
import subprocess
import sys
import zipfile
import zlib

ROOT = os.path.dirname(os.path.abspath(__file__))
APP_ID = "com.tianli.flipchess"
MIN_SDK, TARGET_SDK = 24, 36
VERSION_CODE, VERSION_NAME = 1, "1.0"

DEFAULT_SDK = r"C:\Users\1\AppData\Local\Android\Sdk"
DEFAULT_JDK = r"D:\Program Files\Android\Android Studio\jbr"


def log(msg):
    print("[apk] " + msg, flush=True)


def run(cmd, cwd=None):
    """执行外部命令；失败时抛出带 stdout/stderr 的异常。"""
    log("> " + " ".join(str(c) for c in cmd))
    p = subprocess.run([str(c) for c in cmd], cwd=cwd, capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    if p.returncode != 0:
        raise RuntimeError("命令失败 (%d): %s\nSTDOUT:\n%s\nSTDERR:\n%s" % (
            p.returncode, " ".join(str(c) for c in cmd), p.stdout[-4000:], p.stderr[-4000:]))
    return p.stdout


# ── 图标（纯 zlib 手写 PNG，避免引入 Pillow 依赖）────────────────────────
def _png(w, h, rows):
    raw = b"".join(b"\x00" + bytes(r) for r in rows)

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data +
                struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) +
            chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def make_icon(path, size=192):
    """棋盘格底 + 中央红棋：与游戏 UI 同色系。"""
    bg = (0x14, 0x16, 0x1B)
    yellow = (0xE8, 0xB6, 0x4C)
    blue = (0x3E, 0x7B, 0xD6)
    red = (0xD9, 0x48, 0x3B)
    white = (0xF2, 0xF4, 0xF8)

    cells, pad = 4, size // 12
    cell = (size - 2 * pad) // cells
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            c = bg
            gx, gy = (x - pad) // cell, (y - pad) // cell
            if 0 <= gx < cells and 0 <= gx < cells and 0 <= gy < cells:
                inside = (pad + gx * cell <= x < pad + (gx + 1) * cell and
                          pad + gy * cell <= y < pad + (gy + 1) * cell)
                if inside:
                    c = yellow if (gx + gy) % 2 == 0 else blue
            # 中央棋子（红）+ 高光
            dx, dy = x - size / 2.0, y - size / 2.0
            r = size * 0.22
            if dx * dx + dy * dy <= r * r:
                c = red
            if (dx + r * 0.35) ** 2 + (dy + r * 0.35) ** 2 <= (r * 0.28) ** 2:
                c = white
            row += bytes(c)
        rows.append(row)
    with open(path, "wb") as f:
        f.write(_png(size, size, rows))


# ── 构建 ────────────────────────────────────────────────────────────────
def build(sdk, jdk, outdir):
    bt = os.path.join(sdk, "build-tools", "36.0.0")
    platform = os.path.join(sdk, "platforms", "android-37.0")
    android_jar = os.path.join(platform, "android.jar")
    for p in (bt, platform, android_jar, jdk):
        if not os.path.exists(p):
            raise SystemExit("缺少路径: %s" % p)

    aapt2 = os.path.join(bt, "aapt2.exe")
    d8_jar = os.path.join(bt, "lib", "d8.jar")
    apksigner_jar = os.path.join(bt, "lib", "apksigner.jar")
    zipalign = os.path.join(bt, "zipalign.exe")
    java = os.path.join(jdk, "bin", "java.exe")
    javac = os.path.join(jdk, "bin", "javac.exe")
    keytool = os.path.join(jdk, "bin", "keytool.exe")

    proj = os.path.join(ROOT, "android")
    build_dir = os.path.join(proj, "build")
    if os.path.isdir(build_dir):
        shutil.rmtree(build_dir)
    assets = os.path.join(proj, "assets")
    classes_dir = os.path.join(build_dir, "classes")
    dex_dir = os.path.join(build_dir, "dex")
    os.makedirs(classes_dir, exist_ok=True)
    os.makedirs(dex_dir, exist_ok=True)
    os.makedirs(assets, exist_ok=True)

    # 1) 资源与资产（图标按各密度生成，避免高密度屏被拉伸模糊）
    for folder, px in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        icon = os.path.join(proj, "res", "mipmap-" + folder, "ic_launcher.png")
        os.makedirs(os.path.dirname(icon), exist_ok=True)
        make_icon(icon, px)
    legacy = os.path.join(proj, "res", "drawable", "ic_launcher.png")
    if os.path.exists(legacy):
        os.remove(legacy)
    src_html = os.path.join(ROOT, "tl_flip_chess_web.html")
    if not os.path.exists(src_html):
        raise SystemExit("缺少 %s（先跑 build_single.py）" % src_html)
    shutil.copyfile(src_html, os.path.join(assets, "index.html"))
    log("资产就位: assets/index.html (%d 字节)" % os.path.getsize(os.path.join(assets, "index.html")))

    # 2) aapt2 compile
    res_zip = os.path.join(build_dir, "res.zip")
    run([aapt2, "compile", "--dir", os.path.join(proj, "res"), "-o", res_zip])

    # 3) aapt2 link（把 assets 一并打进 APK）
    base_apk = os.path.join(build_dir, "base.apk")
    run([aapt2, "link", "-o", base_apk,
         "-I", android_jar,
         "--manifest", os.path.join(proj, "AndroidManifest.xml"),
         "-A", assets,
         "--min-sdk-version", MIN_SDK, "--target-sdk-version", TARGET_SDK,
         "--version-code", VERSION_CODE, "--version-name", VERSION_NAME,
         res_zip])

    # 4) javac
    java_srcs = []
    for dirpath, _dirs, files in os.walk(os.path.join(proj, "src")):
        java_srcs += [os.path.join(dirpath, f) for f in files if f.endswith(".java")]
    run([javac, "--release", "17", "-nowarn", "-encoding", "UTF-8",
         "-cp", android_jar, "-d", classes_dir] + java_srcs)

    # 5) d8
    class_files = []
    for dirpath, _dirs, files in os.walk(classes_dir):
        class_files += [os.path.join(dirpath, f) for f in files if f.endswith(".class")]
    run([java, "-cp", d8_jar, "com.android.tools.r8.D8",
         "--lib", android_jar, "--min-api", MIN_SDK, "--output", dex_dir] + class_files)

    # 6) 合入 classes.dex
    unsigned = os.path.join(build_dir, "unsigned.apk")
    dex = os.path.join(dex_dir, "classes.dex")
    with zipfile.ZipFile(base_apk) as zin, zipfile.ZipFile(unsigned, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            zout.writestr(item, zin.read(item.filename))
        zout.write(dex, "classes.dex")

    # 7) 对齐
    aligned = os.path.join(build_dir, "aligned.apk")
    run([zipalign, "-p", "-f", "4", unsigned, aligned])

    # 8) 签名（debug keystore，缺失则生成）
    #    keystore 放在工程目录而非 build/ ：build/ 每次构建都会清空，
    #    放这里才能保证**重复构建签名一致**（否则每次重建都要卸载重装）。
    ks = os.path.join(proj, "debug.keystore")
    if not os.path.exists(ks):
        run([keytool, "-genkeypair", "-keystore", ks, "-storepass", "android",
             "-keypass", "android", "-alias", "androiddebugkey",
             "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
             "-dname", "CN=Android Debug,O=Android,C=US"])
    else:
        log("复用已有 debug keystore: %s" % ks)

    os.makedirs(outdir, exist_ok=True)
    apk = os.path.join(outdir, "tianli-flip-chess-%s-debug.apk" % VERSION_NAME)
    run([java, "-jar", apksigner_jar, "sign",
         "--ks", ks, "--ks-pass", "pass:android", "--key-pass", "pass:android",
         "--ks-key-alias", "androiddebugkey",
         "--min-sdk-version", str(MIN_SDK),
         "--out", apk, aligned])
    run([java, "-jar", apksigner_jar, "verify", "--print-certs", apk])

    # 9) badging 摘要
    badging = os.path.join(bt, "aapt2.exe")
    try:
        out = run([badging, "dump", "badging", apk])
        for line in out.splitlines():
            if line.startswith(("package:", "application-label:", "sdkVersion:", "targetSdkVersion:", "launchable-activity:")):
                print("    " + line)
    except Exception as exc:  # badging 失败不影响产物
        log("badging 摘要跳过: %s" % exc)

    log("APK 就绪: %s (%.1f KB)" % (apk, os.path.getsize(apk) / 1024.0))
    return apk


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sdk", default=os.environ.get("ANDROID_SDK", DEFAULT_SDK))
    ap.add_argument("--jdk", default=os.environ.get("JAVA_HOME", DEFAULT_JDK))
    ap.add_argument("--out", default=os.path.join(ROOT, "dist"))
    args = ap.parse_args()
    build(args.sdk, args.jdk, args.out)


if __name__ == "__main__":
    main()
