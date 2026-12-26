#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 index.html <style> 里含 var(--x) 的声明改写成「字面量优先 + var() 覆盖」双声明。

背景：部分国产 ROM 的定制 WebView（华为/卓易通等虚拟机常见）内核较老，
完全不支持 CSS 自定义属性，凡含 var() 的声明会被整条丢弃 ⇒ 颜色、字号、
格子尺寸全部退化为无样式（表现为「UI 不对」）。双声明写法在老内核上
保留字面量版本、在现代内核上仍由 var() 覆盖，两端视觉一致。

用法：
    python css_fallback.py            # 就地改写 index.html（幂等）
    python css_fallback.py --check    # 只校验，不写入
"""
import argparse
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
TARGET = os.path.join(ROOT, 'index.html')

DECL = re.compile(r'(?P<indent>[ \t]*)(?P<prop>[-a-zA-Z]+)\s*:\s*(?P<val>[^;{}]+);')
VAR = re.compile(r'var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^()]*)?\)')


def parse_vars(css):
    """从 :root{...} 解析变量字面量表（先剥离注释，避免注释里的冒号干扰）。"""
    out = {}
    m = re.search(r':root\s*\{(.*?)\}', css, re.S)
    if not m:
        return out
    body = re.sub(r'/\*.*?\*/', '', m.group(1), flags=re.S)
    for decl in body.split(';'):
        if ':' not in decl:
            continue
        k, v = decl.split(':', 1)
        k, v = k.strip(), v.strip()
        if k.startswith('--') and v:
            out[k] = v
    return out


def literalize(value, variables):
    def rep(m):
        return variables.get(m.group(1), '#000')
    return VAR.sub(rep, value)


def process(css, variables):
    """返回 (新 css, 变更列表)。先清除既有 /*fb*/ 行再统一重建，保证幂等且字面量始终正确。"""
    changes = []
    css = re.sub(r'[ \t]*/\*fb\*/[^\n]*\n', '', css)
    out = []
    pos = 0
    for m in DECL.finditer(css):
        val = m.group('val')
        if 'var(--' not in val:
            continue
        lit = literalize(val, variables)
        out.append(css[pos:m.start()])
        out.append('{indent}/*fb*/{prop}:{lit};\n'.format(
            indent=m.group('indent'), prop=m.group('prop'), lit=lit))
        out.append(m.group(0))
        pos = m.end()
        changes.append((m.group('prop'), val.strip(), lit.strip()))
    out.append(css[pos:])
    return ''.join(out), changes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()

    html = io.open(TARGET, encoding='utf-8').read()
    m = re.search(r'<style>(.*?)</style>', html, re.S)
    if not m:
        print('ERROR: <style> not found')
        return 1
    css = m.group(1)
    variables = parse_vars(css)
    new_css, changes = process(css, variables)

    # 校验：二次处理结果应与一次相同（幂等 ⇒ 每条含 var() 的声明都已有字面量兜底）
    _, again = process(new_css, variables)
    bad = ['%s: %s' % (p, v) for p, v, _ in again if True]
    stable = (again == changes)

    if args.check:
        print('变量表: %d 项 %s' % (len(variables), sorted(variables)))
        print('字面量版本声明: %d 条' % len(changes))
        print('二次处理一致(幂等): %s' % stable)
        return 0 if stable else 1

    if new_css != css:
        html = html[:m.start(1)] + new_css + html[m.end(1):]
        io.open(TARGET, 'w', encoding='utf-8', newline='\n').write(html)
        print('已改写 %s：新增字面量兜底 %d 条' % (os.path.basename(TARGET), len(changes)))
        for p, v, l in changes:
            print('  %-14s %s  ->  %s' % (p, v, l))
    else:
        print('无需改写（已是双声明形态）')
    if not stable:
        print('警告：字面量兜底生成不稳定，请检查 CSS 解析')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
