#!/usr/bin/env python3
"""Writes the two update packages and their list:  build/manifest.py <payload folder> <version> <build>
   lights-update-<v>.zip        everything (older versions know only this one)
   lights-update-<v>-small.zip  without the big scene files
   lights-update-<v>.json       build number, checksums and the fingerprint of the scene; server.py picks the right package with it"""
import hashlib, json, os, subprocess, sys

src, ver, build = sys.argv[1], sys.argv[2], int(sys.argv[3])
out = os.path.abspath("dist")


def scene_hash(folder):                     # the same as scene_hash in server.py
    h = hashlib.sha256()
    for n in sorted(os.listdir(folder)):
        if n.startswith(".") or n.endswith(".new"):
            continue
        with open(os.path.join(folder, n), "rb") as fh:
            h.update(n.encode() + b"\0" + hashlib.sha256(fh.read()).digest())
    return h.hexdigest()


def pack(name, *extra):
    p = os.path.join(out, name)
    if os.path.exists(p):
        os.remove(p)
    subprocess.run(["zip", "-qr", "-X", p, ".", "-x", "*.DS_Store", *extra], cwd=src, check=True)
    with open(p, "rb") as fh:
        return {"name": name, "size": os.path.getsize(p), "sha256": hashlib.sha256(fh.read()).hexdigest()}


m = {"version": ver, "build": build, "scene": scene_hash(os.path.join(src, "pixel", "scene")),
     "full": pack(f"lights-update-{ver}.zip"), "small": pack(f"lights-update-{ver}-small.zip", "pixel/scene/*")}
with open(os.path.join(out, f"lights-update-{ver}.json"), "w") as fh:
    json.dump(m, fh, indent=1)
print(f"packages: {m['full']['size'] / 1e6:.1f} MB, small {m['small']['size'] / 1e6:.2f} MB, build {build}")
