#!/usr/bin/env python3
"""
Pixel VJ local server
 - serves this folder on http://localhost:8080
 - OS2L bridge: VirtualDJ sends beats / buttons via TCP (port 8765),
   the page receives them via Server-Sent Events on /events
 - announces itself via Bonjour (_os2l._tcp) so VirtualDJ finds it automatically
No dependencies, plain Python 3.
"""
import hashlib, hmac, json, os, queue, re, secrets, shutil, socket, socketserver, subprocess, sys, tempfile, threading, time, zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HTTP_PORT = int(os.environ.get("PORT", 8080))
OS2L_PORT = int(os.environ.get("OS2L_PORT", 8765))
ROOT = os.path.dirname(os.path.abspath(__file__))
# TEST COPY (test.command): own data folder, only this Mac, listens to the beats of the real Lights next to it.
# Everything that would reach outside (updates, sharing, VirtualDJ settings) is switched off.
TEST_DIR = os.environ.get("LIGHTS_TEST_DIR")
clients, clients_lock = [], threading.Lock()
stats = {"os2l_connections": 0, "last_event": None}
import collections
raw_cmds = collections.deque(maxlen=400)     # last deck messages, for /debug/cmds
VDJ_HOME = os.path.expanduser("~/Library/Application Support/VirtualDJ")
HISTORY_DIR = os.path.join(VDJ_HOME, "History")
VDJ_DB = os.path.join(VDJ_HOME, "database.xml")
SETTINGS_FILE = os.path.join(TEST_DIR or os.path.expanduser("~/Library/Application Support/Lights"), "settings.json")


def load_settings():
    try:
        with open(SETTINGS_FILE) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_settings(st):
    os.makedirs(os.path.dirname(SETTINGS_FILE), exist_ok=True)
    tmp = SETTINGS_FILE + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(st, fh, indent=1)
    os.chmod(tmp, 0o600)                      # holds the share key
    os.replace(tmp, SETTINGS_FILE)


SETTINGS = load_settings()
LIBRARY = os.path.realpath(os.path.expanduser(os.environ.get("LIBRARY") or SETTINGS.get("library") or "~/Desktop/Musike"))
LIBRARY_MORE = [str(r) for r in SETTINGS.get("library_more") or []]      # further music folders
# Shows live OUTSIDE this app folder so they survive anything that happens to the app.
SHOWS_DIR = os.path.join(TEST_DIR, "Shows") if TEST_DIR else os.path.expanduser("~/Documents/LIGHTS Shows")
SHOWS = os.path.join(SHOWS_DIR, "shows.json")
AUDIO_EXT = (".mp3", ".wav", ".m4a", ".aif", ".aiff", ".flac", ".ogg")
history = {"items": [], "file": None, "mtime": None}
shows_lock = threading.Lock()


def broadcast(msg: dict):
    data = json.dumps(msg, ensure_ascii=False)
    with clients_lock:
        for q in list(clients):
            try:
                q.put_nowait(data)
            except queue.Full:
                pass


# ---------------------------------------------------------------- VirtualDJ history (what is playing)
def read_history():
    """Newest History/*.m3u: '#EXTVDJ:<time>..<artist>..<title>..' followed by the file path."""
    try:
        files = [os.path.join(HISTORY_DIR, f) for f in os.listdir(HISTORY_DIR) if f.endswith(".m3u")]
        newest = max(files, key=os.path.getmtime)
    except (OSError, ValueError):
        return None, None, []
    mt = os.path.getmtime(newest)
    items, meta = [], None
    with open(newest, encoding="utf-8", errors="ignore") as fh:
        for ln in fh:
            ln = ln.strip()
            if ln.startswith("#EXTVDJ:"):
                tag = lambda k: (re.search(f"<{k}>(.*?)</{k}>", ln) or [None, ""])[1]
                meta = {"artist": tag("artist"), "title": tag("title"), "remix": tag("remix"),
                        "at": int(tag("lastplaytime") or 0), "time": tag("time")}
            elif ln and not ln.startswith("#"):
                items.append({**(meta or {}), "path": ln})
                meta = None
    return newest, mt, items[-12:]


def watch_history():
    """VirtualDJ appends a song once it has played for `historyDelay` seconds."""
    while True:
        f, mt, items = read_history()
        if (f, mt) != (history["file"], history["mtime"]):
            history.update(file=f, mtime=mt, items=items)
            broadcast({"evt": "history", "items": items})
            if items:
                print(f"[SONG] {items[-1].get('artist')} - {items[-1].get('title')}", flush=True)
        time.sleep(1)


# ---------------------------------------------------------------- music library + VirtualDJ beat grid
_db_cache = {"mtime": None, "songs": {}}


def vdj_db():
    """FilePath -> {bpm, spb, phase, key, length, breaks} from VirtualDJ's database.xml (its beat grid)."""
    try:
        mt = os.path.getmtime(VDJ_DB)
    except OSError:
        return {}
    if mt == _db_cache["mtime"]:
        return _db_cache["songs"]
    import xml.etree.ElementTree as ET
    out = {}
    try:
        for s in ET.parse(VDJ_DB).getroot().iter("Song"):
            p = s.get("FilePath", "")
            if not p or p.startswith(("http", "td", "netsearch")) or (os.path.isdir(LIBRARY) and not in_library(p)):
                continue
            d, sc, inf, tg = {}, s.find("Scan"), s.find("Infos"), s.find("Tags")
            if tg is not None:
                d.update(artist=tg.get("Author", ""), title=tg.get("Title", ""), remix=tg.get("Remix", ""))
            if inf is not None and inf.get("SongLength"):
                d["length"] = float(inf.get("SongLength"))
            if sc is not None and sc.get("Bpm"):
                spb = float(sc.get("Bpm"))
                d.update(spb=spb, bpm=round(60 / spb, 2), phase=float(sc.get("Phase") or 0), key=sc.get("Key", ""))
            d["breaks"] = [{"name": poi.get("Name", ""), "pos": float(poi.get("Pos"))}
                           for poi in s.findall("Poi") if poi.get("Type") == "remix" and poi.get("Pos")]
            out[p] = d
    except Exception as e:  # never let a damaged DB take the server down
        print("[DB]", e, flush=True)
    _db_cache.update(mtime=mt, songs=out)
    return out


_BR = {3: (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320), 2: (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)}
_SR = {3: (44100, 48000, 32000), 2: (22050, 24000, 16000), 0: (11025, 12000, 8000)}
_music = {}                                       # path -> (size, mtime, has music); every file is only looked at once


def _mp3_frame(b, i):
    """Length of the MP3 frame that starts at b[i], or 0."""
    if i + 4 > len(b) or b[i] != 0xFF or b[i + 1] & 0xE0 != 0xE0:
        return 0
    ver, lay, br, sr = b[i + 1] >> 3 & 3, b[i + 1] >> 1 & 3, b[i + 2] >> 4, b[i + 2] >> 2 & 3
    if ver == 1 or lay != 1 or br in (0, 15) or sr == 3:
        return 0
    return (144 if ver == 3 else 72) * _BR[3 if ver == 3 else 2][br] * 1000 // _SR[ver][sr] + (b[i + 2] >> 1 & 1)


def has_music(path):
    """False when a file only looks like a song: a failed download with the cover and an error page inside, or nothing at all."""
    try:
        st = os.stat(path)
    except OSError:
        return False
    if getattr(st, "st_flags", 0) & 0x40000000:   # lies in iCloud only: do not fetch it just for this
        return True
    old = _music.get(path)
    if old and old[:2] == (st.st_size, st.st_mtime):
        return old[2]
    ok = False
    try:
        with open(path, "rb") as fh:
            off = 0
            while True:                           # tags with title and cover come first
                fh.seek(off); h = fh.read(10)
                if h[:3] != b"ID3" or len(h) < 10:
                    break
                off += 10 + ((h[6] & 127) << 21 | (h[7] & 127) << 14 | (h[8] & 127) << 7 | h[9] & 127) + (10 if h[5] & 16 else 0)
            if h[:4] in (b"RIFF", b"FORM", b"fLaC", b"OggS") or h[4:8] == b"ftyp" or h[:2] in (b"\xff\xf1", b"\xff\xf9"):
                ok = st.st_size - off > 20000
            else:
                fh.seek(off); b = fh.read(600000); i = b.find(b"\xff")
                while i >= 0 and not ok:
                    n, j = 0, i
                    while n < 4 and (k := _mp3_frame(b, j)):
                        n, j = n + 1, j + k
                    ok = n == 4
                    i = b.find(b"\xff", i + 1)
    except OSError:
        return True                               # not readable is not the same as broken
    _music[path] = (st.st_size, st.st_mtime, ok)
    return ok


def song_file(p):
    """A song inside the music folder, or an error the user can read."""
    real = os.path.realpath(str(p or ""))
    if not in_library(real) or not real.lower().endswith(AUDIO_EXT) or not os.path.isfile(real):
        raise RuntimeError("Die Datei gibt es nicht mehr")
    return real


def to_trash(path):
    """Into the Trash of the Mac, never deleted for good."""
    if os.path.exists("/usr/bin/trash"):
        r = subprocess.run(["/usr/bin/trash", path], capture_output=True)
    else:
        r = subprocess.run(["osascript", "-e", "on run a", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of a) as alias)', "-e", "end run", path], capture_output=True)
    if r.returncode or os.path.exists(path):
        raise RuntimeError("Der Mac hat das nicht erlaubt")


def replace_song(path, name, rfile, n):
    """Puts a new file in the place of a broken one; the old one goes to the Trash."""
    ext = os.path.splitext(name)[1].lower()
    if ext not in AUDIO_EXT or not 0 < n < 1_000_000_000:
        raise RuntimeError("Das ist keine Musikdatei")
    new = path if path.lower().endswith(ext) else os.path.splitext(path)[0] + ext
    if new != path and os.path.exists(new):
        raise RuntimeError("Neben dem Song liegt schon eine Datei mit diesem Namen")
    tmp = os.path.join(os.path.dirname(path), ".lights-" + secrets.token_hex(4) + ext)
    try:
        with open(tmp, "wb") as fh:
            while n > 0:
                b = rfile.read(min(n, 1 << 20))
                if not b:
                    raise RuntimeError("Die Übertragung ist abgebrochen")
                fh.write(b); n -= len(b)
        if not has_music(tmp):
            raise RuntimeError("In dieser Datei ist auch keine Musik")
        to_trash(path); os.replace(tmp, new)
        return new
    finally:
        _music.pop(tmp, None)
        if os.path.exists(tmp):
            os.remove(tmp)


_picking = threading.Lock()


def roots():
    return [LIBRARY] + [r for r in LIBRARY_MORE if r != LIBRARY]


def in_library(p):
    return any(p.startswith(r + os.sep) for r in roots())


def readable(folder):
    try:
        return bool(os.listdir(folder))
    except OSError:
        return False


def song_entry(full, folder, info):
    base = os.path.splitext(os.path.basename(full))[0]
    artist, title = info.get("artist", ""), info.get("title", "")
    if not title:
        artist, _, title = base.partition(" - ") if " - " in base else ("", "", base)
    return {"path": full, "folder": folder, "file": os.path.basename(full), "artist": artist, "title": title,
            "remix": info.get("remix", ""), "bpm": info.get("bpm"), "spb": info.get("spb"),
            "phase": info.get("phase"), "key": info.get("key", ""), "length": info.get("length"),
            "breaks": info.get("breaks", [])}


def library():
    """Songs in all music folders, enriched with VirtualDJ's beat grid. If macOS does not let this app
    read a folder (Desktop/Documents need a permission), the VirtualDJ database alone is enough.
    The first folder shows its subfolders directly, every further one is a folder of its own."""
    db, songs, folders, info = vdj_db(), [], [], []
    main_ok = readable(LIBRARY)
    if not main_ok and db:
        more = tuple(r + os.sep for r in roots()[1:])
        d = library_from_db({p: v for p, v in db.items() if not p.startswith(more)} if more else db)
        root, source = d["root"], "virtualdj"
        songs, folders = d["songs"], d["folders"]
    else:
        root, source = LIBRARY, "folder"
        songs, folders = scan_folder(LIBRARY, "", db)
    info.append({"path": root, "name": os.path.basename(root), "ok": main_ok, "count": len(songs)})
    taken = {f["path"].split(os.sep)[0] for f in folders}
    for r in roots()[1:]:
        top = name = os.path.basename(r); n = 2
        while top in taken:                        # two folders with the same name stay apart
            top, n = f"{name} ({n})", n + 1
        taken.add(top); ok = readable(r)
        if ok:
            s, f = scan_folder(r, top, db)
        else:                                      # locked by macOS, or a drive that is not plugged in
            s, f = library_from_db({p: v for p, v in db.items() if p.startswith(r + os.sep)}, r, top)[:2] if os.path.isdir(r) else ([], [])
        if not any(x["path"] == top for x in f):
            f.insert(0, {"path": top, "name": top, "depth": 0, "count": 0})
        songs += s; folders += f
        info.append({"path": r, "name": name, "ok": ok, "count": len(s)})
    return {"root": root, "folders": folders, "songs": songs, "source": source, "roots": info}


def scan_folder(root, top, db):
    songs, folders = [], []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        rel = os.path.relpath(dirpath, root)
        folder = top if rel == "." else os.path.join(top, rel)
        n = 0
        for fn in sorted(filenames):
            if fn.startswith(".") or not fn.lower().endswith(AUDIO_EXT):
                continue
            full = os.path.join(dirpath, fn)
            songs.append({**song_entry(full, folder, db.get(full, {})), **({} if has_music(full) else {"bad": True})})
            n += 1
        if folder:
            folders.append({"path": folder, "name": os.path.basename(folder), "depth": folder.count(os.sep), "count": n})
    return songs, folders


def library_from_db(db, root=None, top=""):
    main = root is None
    if main:
        root = LIBRARY if os.path.isdir(LIBRARY) or any(p.startswith(LIBRARY + os.sep) for p in db) else os.path.commonpath(list(db)) if db else ""
    songs, counts = [], {}
    here = os.path.isdir(root)
    for full, info in sorted(db.items()):
        if here and full.startswith(root + os.sep) and not os.path.isfile(full):
            continue                              # VirtualDJ still lists songs that were deleted
        rel = os.path.relpath(full, root) if root and full.startswith(root) else os.path.basename(full)
        folder = os.path.join(top, os.path.dirname(rel)).rstrip(os.sep)
        songs.append(song_entry(full, folder, info))
        f = folder
        while f:                                   # every parent folder shows up in the sidebar
            counts[f] = counts.get(f, 0) + (1 if f == folder else 0)
            f = os.path.dirname(f)
    folders = [{"path": f, "name": os.path.basename(f), "depth": f.count(os.sep), "count": n} for f, n in sorted(counts.items())]
    return {"root": root, "folders": folders, "songs": songs} if main else (songs, folders)


def set_roots(l):
    global LIBRARY, LIBRARY_MORE
    LIBRARY, LIBRARY_MORE = l[0], l[1:]
    SETTINGS["library"] = LIBRARY; SETTINGS["library_more"] = LIBRARY_MORE
    _db_cache["mtime"] = None
    save_settings(SETTINGS)


def pick_folder():
    """The normal folder window of the Mac. None when cancelled."""
    r = subprocess.run(["osascript", "-e", "activate", "-e", 'POSIX path of (choose folder with prompt "Ordner mit deiner Musik wählen")'], capture_output=True, text=True)
    return os.path.realpath(r.stdout.rstrip("\n")) if r.returncode == 0 and r.stdout.strip() else None


def add_folder(new):
    if new in ("/", "/Users", "/Volumes", os.path.expanduser("~")):
        raise RuntimeError("Bitte nur den Ordner mit deiner Musik wählen")
    if any(new == r or new.startswith(r + os.sep) for r in roots() if os.path.isdir(r)):
        raise RuntimeError("Dieser Ordner ist schon dabei")
    try:
        os.listdir(new)
    except OSError:
        raise RuntimeError("macOS lässt Lights nicht in diesen Ordner")
    if not any(f.lower().endswith(AUDIO_EXT) and not f.startswith(".") for _, _, fs in os.walk(new) for f in fs):
        raise RuntimeError("In diesem Ordner sind keine Songs")
    # a folder around one that is already there takes its place; so does the first real folder when the preset one does not exist
    l = [new if r.startswith(new + os.sep) or (i == 0 and not os.path.isdir(r) and "library" not in SETTINGS) else r for i, r in enumerate(roots())]
    set_roots(list(dict.fromkeys(l + [new])))


def drop_folder(old):
    l = [r for r in roots() if r != old]
    if len(l) == len(roots()) or not l:
        raise RuntimeError("Ein Ordner muss bleiben")
    set_roots(l)


# ---------------------------------------------------------------- shows (one file, merged per song, with backups)
def load_shows():
    try:
        with open(SHOWS, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_show(path, show):
    with shows_lock:
        data = load_shows()
        if show is None:
            data.pop(path, None)
        else:
            show["updated"] = int(time.time())
            data[path] = show
        os.makedirs(os.path.join(SHOWS_DIR, "Backups"), exist_ok=True)
        if os.path.exists(SHOWS):  # keep the last 50 versions
            stamp = time.strftime("%Y%m%d-%H%M%S")
            bdir = os.path.join(SHOWS_DIR, "Backups")
            with open(SHOWS, "rb") as src, open(os.path.join(bdir, f"shows-{stamp}.json"), "wb") as dst:
                dst.write(src.read())
            for old in sorted(os.listdir(bdir))[:-50]:
                os.remove(os.path.join(bdir, old))
        tmp = SHOWS + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, SHOWS)
        return data


# ---------------------------------------------------------------- first-run setup of VirtualDJ
VDJ_OPTIONS = {"os2l": "yes", "os2lDirectIp": f"127.0.0.1:{OS2L_PORT}"}
VDJ_PADS = ("LIGHTS EFFEKTE.xml", "LIGHTS LOOKS.xml", "LIGHTS SETUP.xml")
VDJ_RENAMED = {"LIGHTS A": "LIGHTS EFFEKTE", "LIGHTS B": "LIGHTS LOOKS"}      # names up to 1.6.0


def vdj_app():
    return next((p for p in ("/Applications/VirtualDJ.app", os.path.expanduser("~/Applications/VirtualDJ.app")) if os.path.isdir(p)), None)


def vdj_running():
    return subprocess.run(["pgrep", "-x", "VirtualDJ"], capture_output=True).returncode == 0


def vdj_settings_text():
    try:
        with open(os.path.join(VDJ_HOME, "settings.xml"), encoding="utf-8", newline="") as fh:
            return fh.read()
    except (OSError, ValueError):
        return None


def vdj_configured(txt):
    return all(re.search(rf"<{k}(?: [^>]*)?>\s*{re.escape(v)}\s*</{k}>", txt or "") for k, v in VDJ_OPTIONS.items())


def vdj_state():
    txt = vdj_settings_text()
    return {"installed": bool(vdj_app()), "started_once": txt is not None, "running": vdj_running(),
            "configured": vdj_configured(txt), "connected": stats["os2l_connections"] > 0,
            "pads": all(any(os.path.isfile(os.path.join(VDJ_HOME, "Pads", q + ".xml")) for q in [p[:-4]] + [o for o, n in VDJ_RENAMED.items() if n == p[:-4]]) for p in VDJ_PADS)}


def vdj_rename_pads():
    """Pages with an old name get the new one, and the buttons they were put on keep them. True when nothing is left to do.
    Only while VirtualDJ is closed: it writes settings.xml when it quits."""
    pads = os.path.join(VDJ_HOME, "Pads")
    old = [o for o in VDJ_RENAMED if os.path.isfile(os.path.join(pads, o + ".xml"))]
    if not old:
        return True
    if vdj_running():
        return False
    import xml.etree.ElementTree as ET
    maps = os.path.join(VDJ_HOME, "Mappers")
    for fn in os.listdir(maps) if os.path.isdir(maps) else []:      # somebody calls a page by name in a mapping of his own: leave everything as it is
        if fn.endswith(".xml"):
            with open(os.path.join(maps, fn), encoding="utf-8", errors="replace") as fh:
                txt = fh.read()
            if any(re.search(rf"{o}(?![A-Za-z])", txt) for o in old):
                return True
    for o in old:
        src, dst = os.path.join(pads, o + ".xml"), os.path.join(pads, VDJ_RENAMED[o] + ".xml")
        if os.path.exists(dst):
            continue                            # both are there: none of them is ours to remove
        with open(src, encoding="utf-8", newline="") as fh:
            page = fh.read()
        new = page.replace(f'<page name="{o}"', f'<page name="{VDJ_RENAMED[o]}"', 1)
        ET.fromstring(new.encode())
        with open(dst + ".new", "w", encoding="utf-8", newline="") as fh:
            fh.write(new)
        os.replace(dst + ".new", dst); os.remove(src)
    txt = vdj_settings_text()
    if txt:
        def names(m):
            return re.sub(r"LIGHTS [AB](?![A-Za-z])", lambda q: VDJ_RENAMED[q[0]], m[0])
        new = re.sub(r"<(padsPages\w+)(?: [^>]*)?>[^<]*</\1>", names, txt)
        if new != txt:
            ET.fromstring(new.encode())
            path = os.path.join(VDJ_HOME, "settings.xml")
            shutil.copy2(path, path + ".vor-umbenennen")
            with open(path + ".new", "w", encoding="utf-8", newline="") as fh:
                fh.write(new)
            os.replace(path + ".new", path)
    return True


def vdj_rename_loop():
    while True:
        try:
            if vdj_rename_pads():
                return
        except Exception as e:
            print(f"[VDJ] pages not renamed: {e}", flush=True)
            return
        time.sleep(60)


def vdj_setup():
    """Switch on OS2L and add the Lights pads. VirtualDJ rewrites settings.xml when it quits, so it must be closed."""
    if vdj_running():
        raise RuntimeError("Bitte VirtualDJ zuerst beenden")
    txt = vdj_settings_text()
    if txt is None:
        raise RuntimeError("Bitte VirtualDJ einmal öffnen und wieder beenden")
    if not vdj_configured(txt):
        import xml.etree.ElementTree as ET
        new = txt
        for k, v in VDJ_OPTIONS.items():
            line = f'<{k} modified="yes">{v}</{k}>'
            new, n = re.subn(rf"<{k}(?: [^>]*)?(?:/>|>[^<]*</{k}>)", line, new, count=1)
            if not n:
                new, n = re.subn(r"([ \t]*)</internet>", lambda m: f"{m[1]}\t{line}\n{m[0]}", new, count=1)
            if not n:
                raise RuntimeError("Die VirtualDJ-Einstellungen sehen anders aus als erwartet")
        ET.fromstring(new.encode())             # never write a file VirtualDJ could not read
        path = os.path.join(VDJ_HOME, "settings.xml")
        shutil.copy2(path, path + ".vor-lights")
        with open(path + ".new", "w", encoding="utf-8", newline="") as fh:
            fh.write(new)
        os.replace(path + ".new", path)
    os.makedirs(os.path.join(VDJ_HOME, "Pads"), exist_ok=True)
    vdj_rename_pads()
    for p in VDJ_PADS:                          # keep pads the user already has
        dst = os.path.join(VDJ_HOME, "Pads", p)
        if not os.path.exists(dst):
            shutil.copyfile(os.path.join(ROOT, "vdj", p), dst)


# ---------------------------------------------------------------- song folder chosen in the app
def find_library_root(name):
    """The browser only tells us the folder's name; VirtualDJ's database knows the full paths."""
    counts = {}
    for p in vdj_db_all():
        i = p.find("/" + name + "/")
        if i >= 0:
            root = p[:i + len(name) + 1]
            counts[root] = counts.get(root, 0) + 1
    return max(counts, key=counts.get) if counts else None


def vdj_db_all():
    try:
        import xml.etree.ElementTree as ET
        return [s.get("FilePath", "") for s in ET.parse(VDJ_DB).getroot().iter("Song")]
    except Exception:
        return []


# ---------------------------------------------------------------- shared shows (private GitHub repo, one key for the group)
_shares = {"at": 0, "index": None}


def shows_repo():
    try:
        with open(os.path.join(ROOT, "update.json")) as fh:
            return json.load(fh).get("shows_repo") or "elehess/lights-shows"
    except (OSError, ValueError):
        return "elehess/lights-shows"


def gh_api(method, path, body=None, token=None):
    """GitHub REST call; the key goes to curl on stdin, never on the command line."""
    tok = token or SETTINGS.get("share_token")
    if not tok:
        raise RuntimeError("Kein Gruppen-Code eingegeben")
    cfg = f'header = "Authorization: Bearer {tok}"\nheader = "Accept: application/vnd.github+json"\n'
    args = ["curl", "-sS", "-m", "20", "-K", "-", "-X", method, "-w", "\n%{http_code}", f"https://api.github.com/{path}"]
    if body is not None:
        args += ["-H", "Content-Type: application/json", "--data-binary", "@-"]
        cfg += "\n"   # config ends; body follows via a temp file instead (stdin is the config)
    if body is not None:
        with tempfile.NamedTemporaryFile("w", delete=False, suffix=".json") as tf:
            json.dump(body, tf); bpath = tf.name
        args[-1] = "@" + bpath
    try:
        out = subprocess.run(args, input=cfg, capture_output=True, text=True).stdout
    finally:
        if body is not None:
            os.unlink(bpath)
    txt, _, code = out.rpartition("\n")
    data = json.loads(txt) if txt.strip() else {}
    if not code.isdigit() or int(code) >= 400:
        raise RuntimeError({"401": "Gruppen-Code ungültig", "403": "Gruppen-Code darf nicht schreiben", "404": "Gruppen-Code passt nicht zum Show-Speicher"}.get(code, f"GitHub-Fehler {code}"))
    return data


def gh_get_file(path):
    import base64
    d = gh_api("GET", f"repos/{shows_repo()}/contents/{path}")
    return json.loads(base64.b64decode(d["content"]).decode()), d["sha"]


def gh_put_file(path, obj, msg, sha=None):
    import base64
    body = {"message": msg, "content": base64.b64encode(json.dumps(obj, ensure_ascii=False, indent=1).encode()).decode()}
    if sha:
        body["sha"] = sha
    return gh_api("PUT", f"repos/{shows_repo()}/contents/{path}", body)


def shares_index(force=False):
    if force or not _shares["index"] or time.time() - _shares["at"] > 60:
        _shares["index"] = gh_get_file("index.json")[0].get("shows", [])
        _shares["at"] = time.time()
    return _shares["index"]


def share_publish(req):
    user = (SETTINGS.get("user") or "").strip()
    if not user:
        raise RuntimeError("Erst deinen Namen eintragen (Einstellungen → Geteilte Shows)")
    song, show = req["song"], req["show"]
    slug = re.sub(r"[^a-z0-9]+", "-", f"{song.get('artist', '')} {song.get('title', '')}".lower()).strip("-")[:60] or "song"
    path = f"shows/{re.sub(r'[^A-Za-z0-9]+', '_', user)}/{slug}-{round(song.get('length') or 0)}.json"
    entry = {"path": path, "user": user, "artist": song.get("artist", ""), "title": song.get("title", ""),
             "length": song.get("length"), "bpm": song.get("bpm"), "parts": len(show.get("regions") or []), "at": int(time.time())}
    try:
        old = gh_get_file(path)[1]
    except RuntimeError:
        old = None
    gh_put_file(path, {**entry, "show": show}, f"{user}: {entry['artist']} – {entry['title']}", old)
    for _ in range(3):                       # index.json: read-modify-write, retry if someone else just wrote it
        idx, sha = gh_get_file("index.json")
        shows = [e for e in idx.get("shows", []) if e["path"] != path] + [entry]
        try:
            gh_put_file("index.json", {"shows": shows}, f"Index: {user}", sha)
            break
        except RuntimeError:
            time.sleep(1)
    _shares.update(index=shows, at=time.time())
    return entry


def lamps_in(d):
    """[{name, mac}] of the connected NEEWER lamps in the output of system_profiler."""
    out = []
    for part in d.get("SPBluetoothDataType", []):
        for entry in part.get("device_connected", []):
            for name, v in entry.items():
                mac = str(v.get("device_address", "")).upper().replace("-", ":")
                if re.match(r"(NW-|NEEWER)", name, re.I) and re.fullmatch(r"([0-9A-F]{2}:){5}[0-9A-F]{2}", mac):
                    out.append({"name": name, "mac": mac})
    return out


# ---------------------------------------------------------------- version + updates (GitHub releases)
def app_version():
    try:
        with open(os.path.join(ROOT, "VERSION")) as fh:
            return fh.read().strip()
    except OSError:
        return None                       # running from the source folder, not an installed app


def update_repo():
    try:
        with open(os.path.join(ROOT, "update.json")) as fh:
            return json.load(fh).get("repo")
    except (OSError, ValueError):
        return None


def vtuple(v):
    return tuple(int(x) for x in re.findall(r"\d+", v or "0")[:3])


def curl(args, timeout=20):
    """System curl (uses the macOS certificate store, unlike some Python installs)."""
    return subprocess.run(["curl", "-fsSL", "-m", str(timeout), *args], capture_output=True, check=True).stdout


def app_build():
    """Number of this build (its date). The same version can be published again with small fixes: only this number tells them apart."""
    try:
        with open(os.path.join(ROOT, "BUILD")) as fh:
            return int(fh.read().strip())
    except (OSError, ValueError):
        return 0


def scene_hash(folder=None):
    """Fingerprint of the big scene files. While it stays the same, an update leaves them out (build/manifest.py calculates it the same way)."""
    folder, h = folder or os.path.join(ROOT, "pixel", "scene"), hashlib.sha256()
    try:
        for n in sorted(os.listdir(folder)):
            if n.startswith(".") or n.endswith(".new"):
                continue
            with open(os.path.join(folder, n), "rb") as fh:
                h.update(n.encode() + b"\0" + hashlib.sha256(fh.read()).digest())
    except OSError:
        return ""
    return h.hexdigest()


_upd = {"at": 0, "info": None, "busy": False}


def check_update(force=False):
    ver, repo = app_version(), update_repo()
    base = {"version": ver or "dev", "repo": repo}
    if not ver or not repo:
        return {**base, "available": False, "reason": "dev" if not ver else "norepo"}
    if force or time.time() - _upd["at"] > 600:
        try:
            d = json.loads(curl(["-H", "Accept: application/vnd.github+json",
                                 f"https://api.github.com/repos/{repo}/releases/latest"], 10))
            tag = d.get("tag_name", "").lstrip("v")
            asset = next((a for a in d.get("assets", []) if a.get("name") == f"lights-update-{tag}.zip"), None)
            _upd["info"] = {"latest": tag, "notes": d.get("body") or "", "date": d.get("published_at"),
                            "url": asset and asset["browser_download_url"], "size": asset and asset.get("size"), "build": 0, "sha": None}
            # the list next to the packages: build number, checksums and which package is enough
            ml = next((a for a in d.get("assets", []) if a.get("name") == f"lights-update-{tag}.json"), None)
            if ml and ml["browser_download_url"].startswith(f"https://github.com/{repo}/releases/download/"):
                m = json.loads(curl([ml["browser_download_url"]], 10))
                part = m["small"] if m["scene"] == scene_hash() else m["full"]
                pk = next((a for a in d["assets"] if a.get("name") == part["name"]), None)
                if m["version"] == tag and pk:
                    _upd["info"].update(url=pk["browser_download_url"], size=part["size"], sha=part["sha256"], build=int(m["build"]))
            _upd["at"] = time.time()
        except Exception as e:
            return {**base, "available": False, "error": "offline"}
    i = _upd["info"] or {}
    new, old = vtuple(i.get("latest")), vtuple(ver)
    return {**base, **i, "available": bool(i.get("url")) and (new > old or new == old and i.get("build", 0) > app_build())}


def install_update():
    """Download the release zip, check it, copy it over the app folder, restart."""
    info = check_update(force=True)
    if not info.get("available"):
        raise RuntimeError("Kein Update verfügbar")
    url = info["url"]
    if not url.startswith(f"https://github.com/{info['repo']}/releases/download/"):
        raise RuntimeError("Unerwartete Download-Adresse")
    tmp = tempfile.mkdtemp(prefix="lights-update-")
    try:
        zpath = os.path.join(tmp, "u.zip")
        curl(["-o", zpath, url], 900)
        if info.get("sha"):
            with open(zpath, "rb") as fh:
                if hashlib.sha256(fh.read()).hexdigest() != info["sha"]:
                    raise RuntimeError("Download ist unvollständig, bitte nochmal versuchen")
        out = os.path.join(tmp, "x")
        with zipfile.ZipFile(zpath) as z:
            for n in z.namelist():
                if n.startswith("/") or ".." in n.split("/"):
                    raise RuntimeError("Update-Datei ist beschädigt")
            z.extractall(out)
        with open(os.path.join(out, "VERSION")) as fh:
            if fh.read().strip() != info["latest"]:
                raise RuntimeError("Versionsnummer passt nicht")
        for need in ("server.py", "pixel/lights.html"):
            if not os.path.isfile(os.path.join(out, need)):
                raise RuntimeError("Update ist unvollständig")
        for dp, _, fns in os.walk(out):
            for fn in sorted(fns, key=lambda f: f in ("VERSION", "BUILD")):      # the numbers last: a copy that stops half way is offered again
                src = os.path.join(dp, fn); rel = os.path.relpath(src, out)
                dst = os.path.join(ROOT, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst + ".new"); os.replace(dst + ".new", dst)
        new_scene, scene = os.path.join(out, "pixel", "scene"), os.path.join(ROOT, "pixel", "scene")
        if os.path.isdir(new_scene):                  # the package brings the whole scene: files it no longer has would spoil the fingerprint
            for n in set(os.listdir(scene)) - set(os.listdir(new_scene)):
                if os.path.isfile(os.path.join(scene, n)):
                    os.remove(os.path.join(scene, n))
        print(f"[UPDATE] installed {info['latest']} build {app_build()}", flush=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    threading.Timer(0.6, restart).start()
    return info["latest"]


def restart():
    """Replace this process with the new server.py (sockets close on exec, ports are reusable)."""
    if BONJOUR["p"]:
        BONJOUR["p"].terminate()
    os.execv(sys.executable, [sys.executable, "-u", os.path.join(ROOT, "server.py")])


BONJOUR = {"p": None}


# ---------------------------------------------------------------- phone remote (pairing + live state)
REMOTE_FILE = os.path.join(TEST_DIR or os.path.expanduser("~/Library/Application Support/Lights"), "remote-devices.json")
MAX_PHONES = 3
remote_lock = threading.Lock()
pending = {}                         # pairing requests: id -> {secret, code, name, at, state, token}
phones = []                          # [(device_id, queue)] = open phone connections
page_state = {}                      # page id -> {at, bt, s}
waves = {}          # loudness of the last songs for the phones, handed over by the page
REMOTE_ACTIONS = {"press", "release", "drop", "color", "bright", "tempo", "strobe", "auto", "releaseAll", "play", "next", "prev"}


def load_devices():
    try:
        with open(REMOTE_FILE) as fh:
            return json.load(fh).get("devices", [])
    except (OSError, ValueError):
        return []


devices = load_devices()


def save_devices():
    os.makedirs(os.path.dirname(REMOTE_FILE), exist_ok=True)
    tmp = REMOTE_FILE + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"devices": devices}, fh, indent=1)
    os.chmod(tmp, 0o600)
    os.replace(tmp, REMOTE_FILE)


def device_by_token(tok):
    if not tok:
        return None
    for d in devices:
        if hmac.compare_digest(d["token"], tok):
            return d
    return None


WEB_URL = "https://elehess.github.io/lights/"      # start page of the phone app (docs/), opens without the Mac too


def lan_urls():
    host = subprocess.run(["scutil", "--get", "LocalHostName"], capture_output=True, text=True).stdout.strip()
    ip = ""
    for ifc in ("en0", "en1", "en2"):
        ip = subprocess.run(["ipconfig", "getifaddr", ifc], capture_output=True, text=True).stdout.strip()
        if ip:
            break
    return {"host": f"http://{host}.local:{HTTP_PORT}/r" if host else None, "ip": f"http://{ip}:{HTTP_PORT}/r" if ip else None}


_qr_cache = {}


def qr_svg(text):
    """QR code as SVG, drawn by macOS itself (CoreImage) – no extra libraries."""
    if text in _qr_cache:
        return _qr_cache[text]
    js = """ObjC.import('CoreImage'); ObjC.import('AppKit');
function run(argv) { const f = $.CIFilter.filterWithName('CIQRCodeGenerator');
  f.setValueForKey($(argv[0]).dataUsingEncoding($.NSUTF8StringEncoding), 'inputMessage'); f.setValueForKey($('M'), 'inputCorrectionLevel');
  const r = $.NSBitmapImageRep.alloc.initWithCIImage(f.outputImage), w = r.pixelsWide, h = r.pixelsHigh, rows = [];
  for (let y = 0; y < h; y++) { let s = ''; for (let x = 0; x < w; x++) s += r.colorAtXY(x, y).brightnessComponent < .5 ? '1' : '0'; rows.push(s); }
  return rows.join('\\n'); }"""
    rows = subprocess.run(["osascript", "-l", "JavaScript", "-e", js, text], capture_output=True, text=True).stdout.split()
    n = len(rows)
    path = "".join(f"M{x},{y}h1v1h-1z" for y, r in enumerate(rows) for x, c in enumerate(r) if c == "1")
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 {n + 4} {n + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="{n + 4}" height="{n + 4}" fill="#fff"/><path d="{path}" fill="#000"/></svg>'
    _qr_cache[text] = svg
    return svg


def devices_public():
    online = {}
    with remote_lock:
        for did, _ in phones:
            online[did] = online.get(did, 0) + 1
    return [{"id": d["id"], "name": d["name"], "added": d["added"], "seen": d.get("seen"), "online": d["id"] in online} for d in devices]


def broadcast_devices():
    broadcast({"evt": "devices", "devices": devices_public(), "max": MAX_PHONES})


def phone_send(msg, only=None):
    data = json.dumps(msg, ensure_ascii=False)
    with remote_lock:
        for did, q in list(phones):
            if only and did != only:
                continue
            try:
                q.put_nowait(data)
            except queue.Full:
                pass


_chosen = {"page": None}


def best_page_state():
    """Several Lights windows may be open. Phones follow ONE of them: the one driving the most lights,
    preferring a window with a real source over a demo. Stay on it until it goes quiet or another is clearly better."""
    now_ = time.time()
    live = {k: p for k, p in page_state.items() if now_ - p["at"] < 5}
    if not live:
        return None
    score = lambda p: (p["bt"], 0 if str((p["s"] or {}).get("src", "")).startswith("Demo") else 1)
    best = max(live, key=lambda k: score(live[k]))
    cur = _chosen["page"]
    if cur not in live or score(live[best]) > score(live[cur]):
        _chosen["page"] = cur = best
    return live[cur]["s"]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, *a):
        pass

    def is_local(self):
        return self.client_address[0] in ("127.0.0.1", "::1")

    def cookie_token(self):
        m = re.search(r"(?:^|;\s*)lt=([0-9a-f]{64})", self.headers.get("Cookie", ""))
        return m and m.group(1)

    def deny(self):
        self.send_response(403); self.send_header("Content-Length", "0"); self.end_headers()

    def end_headers(self):
        # pages and scripts are always checked for a newer version, so an update never mixes old and new files
        if getattr(self, "path", "").split("?")[0].endswith((".html", ".js", ".bin", ".webp", "/", "/r")) and b"cache-control" not in b"".join(getattr(self, "_headers_buffer", [])).lower():
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def read_json(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        return json.loads(self.rfile.read(min(n, 200000)) or b"{}")

    def sse_headers(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

    def do_HEAD(self):
        if not self.is_local():
            return self.deny()
        return super().do_HEAD()

    def do_GET(self):
        from urllib.parse import urlparse, parse_qs
        u = urlparse(self.path)
        # ---- phone remote: the only things reachable from the network
        if u.path in ("/r", "/r/"):
            self.path = "/pixel/remote.html"; return super().do_GET()
        if u.path == "/remote/icon.png":
            self.path = "/pixel/remote-icon.png"; return super().do_GET()
        if u.path == "/remote/manifest.json":
            return self.send_json({"name": "Lights", "short_name": "Lights", "start_url": "/r", "scope": "/",
                                   "display": "standalone", "orientation": "any", "background_color": "#000000",
                                   "theme_color": "#000000", "icons": [{"src": "/remote/icon.png", "sizes": "512x512", "type": "image/png"}]})
        if u.path == "/remote/me":
            d = device_by_token(self.cookie_token())
            return self.send_json({"paired": bool(d), "name": d and d["name"], "mac": best_page_state() is not None})
        if u.path == "/remote/pair":
            q = parse_qs(u.query); p = pending.get(q.get("id", [""])[0])
            if not p or not hmac.compare_digest(p["secret"], q.get("s", [""])[0]):
                return self.send_json({"state": "gone"})
            if p["state"] == "ok":
                pending.pop(q["id"][0], None)
                body = json.dumps({"state": "ok"}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Set-Cookie", f"lt={p['token']}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Strict")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers(); self.wfile.write(body); return
            return self.send_json({"state": p["state"]})
        if u.path == "/remote/wave.js":
            self.path = "/pixel/wave.js"; return super().do_GET()
        if u.path == "/remote/demo.js":
            self.path = "/pixel/demo.js"; return super().do_GET()
        if u.path == "/remote/wave":
            w = device_by_token(self.cookie_token()) and waves.get(parse_qs(u.query).get("id", [""])[0])
            if not w:
                self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
            self.send_response(200); self.send_header("Content-Type", "application/octet-stream"); self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(w))); self.end_headers(); self.wfile.write(w); return
        if u.path == "/remote/events":
            d = device_by_token(self.cookie_token())
            if not d:
                return self.deny()
            self.sse_headers()
            q = queue.Queue(maxsize=64)
            with remote_lock:
                phones.append((d["id"], q))
            d["seen"] = int(time.time())
            broadcast_devices()
            st = best_page_state()
            q.put_nowait(json.dumps({"evt": "hello", "name": d["name"], "mac": st is not None}))
            if st:
                q.put_nowait(json.dumps({"evt": "state", "s": st}))
            try:
                while True:
                    try:
                        self.wfile.write(f"data: {q.get(timeout=8)}\n\n".encode())
                    except queue.Empty:
                        self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                with remote_lock:
                    phones.remove((d["id"], q))
                broadcast({"evt": "remote", "a": "releaseAll", "dev": d["id"]})   # never leave a held pad stuck
                broadcast_devices()
            return
        if not self.is_local():
            return self.deny()
        # ---- everything below: only this Mac
        if u.path == "/api/vdj":
            return self.send_json(vdj_state())
        if u.path == "/api/settings":
            return self.send_json({"test": bool(TEST_DIR), "user": SETTINGS.get("user", ""), "library": LIBRARY, "share": bool(SETTINGS.get("share_token")),
                                   "share_ok": SETTINGS.get("share_ok", False), "repo": shows_repo()})
        if u.path == "/api/shares":
            try:
                return self.send_json({"ok": True, "shows": shares_index(parse_qs(u.query).get("force") == ["1"])})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e), "shows": []})
        if u.path == "/api/share":
            p = parse_qs(u.query).get("p", [""])[0]
            if not re.fullmatch(r"shows/[A-Za-z0-9_]+/[a-z0-9-]+\.json", p):
                return self.send_json({"ok": False, "error": "bad path"}, 400)
            try:
                return self.send_json({"ok": True, **gh_get_file(p)[0]})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)})
        if u.path == "/update/check":
            return self.send_json(check_update(parse_qs(u.query).get("force") == ["1"]))
        if u.path == "/remote/devices":
            urls = lan_urls()
            return self.send_json({"devices": devices_public(), "max": MAX_PHONES, **urls,
                                   "qr": qr_svg(urls["host"] or urls["ip"] or ""), "web": (web := WEB_URL + "#m=" + (urls["host"] or urls["ip"] or "").split("//")[-1].split("/")[0]), "webQr": qr_svg(web)})
        if self.path == "/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            q = queue.Queue(maxsize=256)
            with clients_lock:
                clients.append(q)
            q.put_nowait(json.dumps({"evt": "history", "items": history["items"]}))
            q.put_nowait(json.dumps({"evt": "devices", "devices": devices_public(), "max": MAX_PHONES}))
            try:
                while True:
                    try:
                        data = q.get(timeout=10)
                        self.wfile.write(f"data: {data}\n\n".encode())
                    except queue.Empty:
                        self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                with clients_lock:
                    clients.remove(q)
            return
        if self.path == "/debug/cmds":
            body = json.dumps(list(raw_cmds)).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
            return
        if self.path == "/status":
            body = json.dumps({**stats, "browser_clients": len(clients), "version": app_version() or "dev"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
            return
        if u.path == "/api/library":
            return self.send_json(library())
        if u.path == "/api/shows":
            return self.send_json(load_shows())
        if u.path == "/api/audio":
            return self.send_audio(parse_qs(u.query).get("p", [""])[0])
        return super().do_GET()

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_audio(self, p):
        real = os.path.realpath(p)
        if not in_library(real) or not real.lower().endswith(AUDIO_EXT) or not os.path.isfile(real):
            self.send_response(404); self.end_headers(); return
        try:
            fh = open(real, "rb")                          # before the answer: macOS may lock the folder, and then "ok" would be a lie
        except OSError:
            self.send_response(403); self.send_header("Content-Length", "0"); self.end_headers(); return
        with fh:
            self.send_open_audio(fh, real)

    def send_open_audio(self, fh, real):
        size = os.path.getsize(real)
        start, end = 0, size - 1
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        if m:
            if m.group(1):
                start = int(m.group(1)); end = int(m.group(2)) if m.group(2) else end
            else:
                start = size - int(m.group(2))
        end = min(end, size - 1)
        ext = os.path.splitext(real)[1].lower()
        ctype = {".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".flac": "audio/flac",
                 ".ogg": "audio/ogg"}.get(ext, "audio/aiff")
        self.send_response(206 if m else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")      # Chrome would lock its copy while a second one reads the same song
        self.send_header("Content-Length", str(end - start + 1))
        if m:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        try:
            fh.seek(start); left = end - start + 1
            while left > 0:
                chunk = fh.read(min(65536, left))
                if not chunk:
                    break
                self.wfile.write(chunk); left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        # ---- phone remote
        if self.path == "/remote/pair":
            try:
                name = str(self.read_json().get("name") or "Handy").strip()[:24] or "Handy"
            except ValueError:
                return self.send_json({"ok": False}, 400)
            now_ = time.time()
            for k in [k for k, p in pending.items() if now_ - p["at"] > 180]:
                pending.pop(k, None)
            if len(pending) >= 4:
                return self.send_json({"ok": False, "error": "busy"}, 429)
            pid, sec, code = secrets.token_hex(6), secrets.token_hex(16), f"{secrets.randbelow(10000):04d}"
            pending[pid] = {"secret": sec, "code": code, "name": name, "at": now_, "state": "wait", "token": None}
            broadcast({"evt": "pair", "id": pid, "name": name, "code": code})
            return self.send_json({"ok": True, "id": pid, "s": sec, "code": code})
        if self.path == "/remote/cmd":
            d = device_by_token(self.cookie_token())
            if not d:
                return self.deny()
            try:
                c = self.read_json()
            except ValueError:
                return self.send_json({"ok": False}, 400)
            if c.get("a") not in REMOTE_ACTIONS:
                return self.send_json({"ok": False}, 400)
            msg = {"evt": "remote", "a": c["a"], "dev": d["id"], "name": d["name"]}
            if isinstance(c.get("id"), str):
                msg["id"] = c["id"][:20]
            if isinstance(c.get("v"), (int, float, str)) or c.get("v") is None:
                msg["v"] = c.get("v")
            broadcast(msg)
            return self.send_json({"ok": True, "mac": best_page_state() is not None})
        if not self.is_local():
            return self.deny()
        # ---- everything below: only this Mac
        if TEST_DIR and self.path in ("/api/vdj/setup", "/api/share/publish", "/update/install"):
            return self.send_json({"ok": False, "error": "In der Testversion ausgeschaltet"})
        if self.path == "/remote/approve":
            c = self.read_json(); p = pending.get(c.get("id"))
            if not p or p["state"] != "wait":
                return self.send_json({"ok": False, "error": "gone"})
            if not c.get("ok"):
                p["state"] = "no"; return self.send_json({"ok": True})
            if len(devices) >= MAX_PHONES:
                return self.send_json({"ok": False, "error": "full"})
            tok = secrets.token_hex(32)
            devices.append({"id": secrets.token_hex(4), "name": p["name"], "token": tok, "added": int(time.time())})
            save_devices()
            p.update(state="ok", token=tok)
            broadcast_devices()
            return self.send_json({"ok": True})
        if self.path == "/remote/forget":
            did = self.read_json().get("id")
            devices[:] = [d for d in devices if d["id"] != did]
            save_devices()
            phone_send({"evt": "bye"}, only=did)
            broadcast_devices()
            return self.send_json({"ok": True})
        if self.path == "/remote/state":
            c = self.read_json()
            page_state[str(c.get("page"))[:20]] = {"at": time.time(), "bt": int(c.get("bt") or 0), "s": c.get("s")}
            if len(page_state) > 8:
                for k in sorted(page_state, key=lambda k: page_state[k]["at"])[:-8]:
                    page_state.pop(k, None)
            st = best_page_state()
            if st is c.get("s"):
                phone_send({"evt": "state", "s": st})
            wid = ((c.get("s") or {}).get("wave") or {}).get("id")
            return self.send_json({"ok": True, "phones": len(phones), **({"wave": wid in waves} if wid else {})})
        if self.path.startswith("/remote/wave?id="):
            wid, n = self.path.split("=", 1)[1], int(self.headers.get("Content-Length", 0) or 0)
            if not re.fullmatch(r"[a-z0-9]{4,20}", wid) or not 0 < n < 500000:
                return self.send_json({"ok": False}, 400)
            waves[wid] = self.rfile.read(n)
            while len(waves) > 8:
                waves.pop(next(iter(waves)), None)
            return self.send_json({"ok": True})
        if self.path == "/api/vdj/setup":
            try:
                vdj_setup()
                return self.send_json({"ok": True, **vdj_state()})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)})
        if self.path == "/api/vdj/open":
            app = vdj_app()
            if app:
                subprocess.run(["open", app])
            return self.send_json({"ok": bool(app)})
        if self.path == "/api/settings":
            c = self.read_json()
            if "user" in c:
                SETTINGS["user"] = str(c["user"]).strip()[:24]
            if c.get("token") is not None:
                tok = str(c["token"]).strip()
                if tok:
                    try:
                        r = gh_api("GET", f"repos/{shows_repo()}", token=tok)
                        if not r.get("permissions", {}).get("push"):
                            return self.send_json({"ok": False, "error": "Der Code darf nur lesen – bitte mit Schreibrecht anlegen"})
                    except Exception as e:
                        return self.send_json({"ok": False, "error": str(e)})
                SETTINGS["share_token"] = tok; SETTINGS["share_ok"] = bool(tok)
            if c.get("libraryName"):
                root = find_library_root(str(c["libraryName"]))
                if not root:
                    return self.send_json({"ok": False, "error": "VirtualDJ kennt noch keine Songs aus diesem Ordner – öffne sie einmal in VirtualDJ"})
                set_roots([root] + [r for r in roots()[1:] if not (r + os.sep).startswith(root + os.sep)])
            save_settings(SETTINGS)
            return self.send_json({"ok": True, "library": LIBRARY})
        if self.path == "/api/share/publish":
            try:
                return self.send_json({"ok": True, "entry": share_publish(self.read_json())})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)})
        if self.path == "/update/install":
            if _upd["busy"]:
                return self.send_json({"ok": False, "error": "läuft schon"})
            _upd["busy"] = True
            try:
                return self.send_json({"ok": True, "version": install_update()})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)})
            finally:
                _upd["busy"] = False
        if self.path == "/api/lamps":      # lamps connected to this Mac with their Bluetooth address: the browser does not tell it
            try:
                d = json.loads(subprocess.run(["/usr/sbin/system_profiler", "-json", "SPBluetoothDataType"], capture_output=True, timeout=15).stdout)
                return self.send_json({"ok": True, "lamps": lamps_in(d)})
            except (OSError, ValueError, subprocess.SubprocessError):
                return self.send_json({"ok": False, "lamps": []})
        if self.path in ("/api/folder/add", "/api/folder/remove"):      # like the songs: only from the Lights page itself
            if self.headers.get("Origin", "") not in (f"http://localhost:{HTTP_PORT}", f"http://127.0.0.1:{HTTP_PORT}"):
                return self.deny()
            c = self.read_json()
            try:
                if self.path.endswith("remove"):
                    drop_folder(str(c.get("path", "")))
                    return self.send_json({"ok": True})
                if not _picking.acquire(blocking=False):
                    raise RuntimeError("Das Auswahlfenster ist schon offen")
                try:
                    new = pick_folder()
                finally:
                    _picking.release()
                if new:
                    add_folder(new)
                return self.send_json({"ok": True, "name": new and os.path.basename(new)})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e) if isinstance(e, RuntimeError) else "Hat nicht geklappt"})
        if self.path.startswith("/api/song/"):      # touches the user's files: only from the Lights page itself, never from another website
            if self.headers.get("Origin", "") not in (f"http://localhost:{HTTP_PORT}", f"http://127.0.0.1:{HTTP_PORT}"):
                return self.deny()
            from urllib.parse import urlparse, parse_qs
            u, q = urlparse(self.path), parse_qs(urlparse(self.path).query)
            try:
                path = song_file(q.get("p", [""])[0])
                if u.path == "/api/song/reveal":
                    subprocess.run(["open", "-R", path], check=True)
                elif u.path == "/api/song/trash":
                    to_trash(path)
                elif u.path == "/api/song/replace":
                    path = replace_song(path, q.get("name", [""])[0], self.rfile, int(self.headers.get("Content-Length", 0) or 0))
                else:
                    raise RuntimeError("Unbekannt")
                return self.send_json({"ok": True, "path": path})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e) if isinstance(e, RuntimeError) else "Hat nicht geklappt"})
        if self.path == "/api/show":
            try:
                req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0) or 0)))
                path = req["path"]
                assert isinstance(path, str) and (req.get("show") is None or isinstance(req["show"], dict))
                data = save_show(path, req.get("show"))
                return self.send_json({"ok": True, "count": len(data)})
            except Exception as e:
                return self.send_json({"ok": False, "error": str(e)}, 400)
        self.send_response(404)
        self.end_headers()


class OS2LHandler(socketserver.BaseRequestHandler):
    """OS2L = stream of JSON objects, e.g. {"evt":"beat","change":false,"pos":12,"bpm":126.0,"strength":0.8}"""

    def handle(self):
        stats["os2l_connections"] += 1
        print(f"[OS2L] connected: {self.client_address[0]}", flush=True)
        dec, buf = json.JSONDecoder(), ""
        try:
            while True:
                chunk = self.request.recv(4096)
                if not chunk:
                    break
                buf += chunk.decode("utf-8", "ignore")
                while True:
                    buf = buf.lstrip()
                    if not buf:
                        break
                    try:
                        obj, end = dec.raw_decode(buf)
                    except json.JSONDecodeError:
                        break  # wait for more data
                    buf = buf[end:]
                    if isinstance(obj, dict):
                        if obj.get("evt") == "cmd":       # deck data, 5x per second
                            stats["decks"] = stats.get("decks", 0) + 1
                            raw_cmds.append([round(time.time(), 3), obj.get("id"), obj.get("param")])
                            broadcast(obj)
                            continue
                        stats["last_event"] = obj
                        if obj.get("evt") == "beat": raw_cmds.append([round(time.time(), 3), "beat", obj.get("pos"), obj.get("bpm"), obj.get("change")])
                        broadcast(obj)
                        if obj.get("evt") != "beat" or obj.get("change") or obj.get("pos", 0) % 32 == 0:
                            print(f"[OS2L] {obj}", flush=True)
        finally:
            stats["os2l_connections"] -= 1
            print("[OS2L] disconnected", flush=True)


def follow_main():
    """Test copy: pass on beats, decks and buttons that the real Lights receives from VirtualDJ."""
    import urllib.request
    while True:
        try:
            with urllib.request.urlopen("http://127.0.0.1:8080/events", timeout=30) as r:
                for ln in r:
                    if ln.startswith(b"data: "):
                        try:
                            obj = json.loads(ln[6:])
                        except ValueError:
                            continue
                        if obj.get("evt") in ("beat", "cmd", "btn"):
                            broadcast(obj)
        except OSError:
            pass
        time.sleep(3)


def main():
    if TEST_DIR:
        threading.Thread(target=watch_history, daemon=True).start()
        threading.Thread(target=follow_main, daemon=True).start()
        ThreadingHTTPServer.daemon_threads = True
        print(f"Lights TEST:  http://localhost:{HTTP_PORT}/pixel/lights.html", flush=True)
        try:
            ThreadingHTTPServer(("127.0.0.1", HTTP_PORT), Handler).serve_forever()
        except KeyboardInterrupt:
            pass
        return
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    os2l = socketserver.ThreadingTCPServer(("0.0.0.0", OS2L_PORT), OS2LHandler)
    os2l.daemon_threads = True
    threading.Thread(target=os2l.serve_forever, daemon=True).start()
    threading.Thread(target=watch_history, daemon=True).start()

    bonjour = None
    try:  # macOS: announce so VirtualDJ auto-discovers the OS2L receiver
        if os.environ.get("NO_BONJOUR") != "1":     # test servers must not attract VirtualDJ
            bonjour = subprocess.Popen(["dns-sd", "-R", "Pixel VJ", "_os2l._tcp", "local", str(OS2L_PORT)],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            BONJOUR["p"] = bonjour
    except FileNotFoundError:
        pass

    ThreadingHTTPServer.daemon_threads = True
    # Reachable in the local network for the phone remote; everything except /r and /remote/* answers
    # only to this Mac, and phones need to be accepted in the app first.
    threading.Thread(target=vdj_rename_loop, daemon=True).start()
    http = ThreadingHTTPServer(("0.0.0.0", HTTP_PORT), Handler)
    print(f"Lights {app_version() or 'dev'}", flush=True)
    print(f"Pixel VJ:  http://localhost:{HTTP_PORT}/pixel/", flush=True)
    print(f"OS2L in:   port {OS2L_PORT} (Bonjour _os2l._tcp)", flush=True)
    try:
        http.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if bonjour:
            bonjour.terminate()


if __name__ == "__main__":
    main()
