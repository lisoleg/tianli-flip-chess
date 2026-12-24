#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 index.html + tl_engine.js 合成自包含单文件 tl_flip_chess_web.html"""
import io, os, sys

base = os.path.dirname(os.path.abspath(__file__))
html = io.open(os.path.join(base, "index.html"), encoding="utf-8").read()
js   = io.open(os.path.join(base, "tl_engine.js"), encoding="utf-8").read()

tag = '<script src="tl_engine.js"></script>'
if tag not in html:
    print("ERROR: script tag not found"); sys.exit(1)

out = html.replace(tag, "<script>\n" + js + "\n</script>")
io.open(os.path.join(base, "tl_flip_chess_web.html"), "w", encoding="utf-8", newline="\n").write(out)
print("written tl_flip_chess_web.html: %d bytes" % len(out))
