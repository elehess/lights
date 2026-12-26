#!/usr/bin/env python3
"""Builds docs/ (GitHub Pages): the phone page with a demo instead of the Mac and a window that explains how to connect.
Made from pixel/remote.html, so both always look the same."""
import os, shutil, hashlib
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); W = os.path.join(R, "build", "web"); D = os.path.join(R, "docs")
s = open(os.path.join(R, "pixel", "remote.html"), encoding="utf-8").read()


def put(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a)
    s = s.replace(a, b)


put('<link rel="apple-touch-icon" href="/remote/icon.png">', '<link rel="apple-touch-icon" href="icon.png">')
put('<link rel="icon" href="/remote/icon.png">', '<link rel="icon" href="icon.png">')
put('<link rel="manifest" href="/remote/manifest.json">', '<link rel="manifest" href="manifest.json">\n<meta name="description" content="Lights: Fernbedienung für dein Licht, mit Demo.">')
put('</style>', open(os.path.join(W, "connect.css"), encoding="utf-8").read() + '</style>')
put('<script src="/remote/wave.js"></script>', open(os.path.join(W, "connect.html"), encoding="utf-8").read() + '<script src="wave.js"></script>')
put('<script src="/remote/demo.js"></script>', '<script src="demo.js"></script>\n<script src="connect.js"></script>')
os.makedirs(D, exist_ok=True)
open(os.path.join(D, "index.html"), "w", encoding="utf-8").write(s)
shutil.copy(os.path.join(R, "pixel", "wave.js"), D); shutil.copy(os.path.join(R, "pixel", "demo.js"), D); shutil.copy(os.path.join(W, "connect.js"), D); shutil.copy(os.path.join(W, "manifest.json"), D)
shutil.copy(os.path.join(R, "pixel", "remote-icon.png"), os.path.join(D, "icon.png"))
h = hashlib.sha1(b"".join(open(os.path.join(D, f), "rb").read() for f in ("index.html", "wave.js", "demo.js", "connect.js", "icon.png"))).hexdigest()[:10]
open(os.path.join(D, "sw.js"), "w").write(open(os.path.join(W, "sw.js")).read().replace("VERSION", h))
open(os.path.join(D, ".nojekyll"), "w").close()
print("docs/ built", h)
