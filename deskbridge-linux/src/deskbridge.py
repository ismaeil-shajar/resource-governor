#!/usr/bin/env python3
"""DeskBridge (Linux side) - links this Linux machine with a Mac running Resource Governor.

A small user service that owns a private Unix socket, watches the clipboard and opens links sent from the Mac.
Resource Governor on the Mac keeps ONE ssh connection to this machine; that connection carries the
clipboard/link channel (forwarded to this socket) and a SOCKS proxy through this machine's network (e.g. its VPN).
Everything is encrypted and authenticated by SSH, and no port is opened on the network.

Only the Python standard library is used.
"""
import hashlib
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import threading
import time

VERSION = "1.1.0"
CONF_DIR = os.environ.get("DESKBRIDGE_HOME") or os.path.expanduser("~/.config/deskbridge")
CONF = os.path.join(CONF_DIR, "config.json")
PAUSED = os.path.join(CONF_DIR, "paused")

MAX_CLIP = 1000000          # characters; larger clipboards are not synced
MAX_LINE = 8 * 1024 * 1024  # bytes per protocol line
POLL = 0.6                  # seconds between clipboard checks
URL_RE = re.compile(r"^https?://[^\s\"'<>]+$", re.I)

def log(*a):
    print(time.strftime("%H:%M:%S"), *a, file=sys.stderr, flush=True)


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def write_json(path, obj):
    os.makedirs(CONF_DIR, mode=0o700, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def is_paused():
    return os.path.exists(PAUSED)


# ---------------------------------------------------------------- clipboard

def clip_cmds(cfg):
    g, s = os.environ.get("DESKBRIDGE_CLIP_GET"), os.environ.get("DESKBRIDGE_CLIP_SET")
    if g and s:
        return shlex.split(g), shlex.split(s)
    backend = cfg.get("clipboard", "auto")
    have_x = bool(os.environ.get("DISPLAY")) and shutil.which("xclip")
    have_wl = bool(os.environ.get("WAYLAND_DISPLAY")) and shutil.which("wl-paste")
    # On GNOME/Wayland a background program cannot read the clipboard through
    # wl-paste without stealing focus, but GNOME mirrors the clipboard to
    # XWayland, so xclip is the reliable choice there.
    if backend == "xclip" or (backend == "auto" and have_x):
        base = ["xclip", "-selection", "clipboard", "-t", "UTF8_STRING"]
        return base + ["-o"], base + ["-i"]
    if backend == "wl" or (backend == "auto" and have_wl):
        return ["wl-paste", "-n", "-t", "text"], ["wl-copy"]
    return None, None


class Clip:
    def __init__(self, cfg):
        self.get_cmd, self.set_cmd = clip_cmds(cfg)
        self.last = None
        if self.get_cmd:
            cur = self.get()
            self.last = self._h(cur) if cur else None  # never push what was there before we started
        else:
            log("no clipboard tool found (install xclip or wl-clipboard); links still work")

    @staticmethod
    def _h(text):
        return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()

    def get(self):
        try:
            r = subprocess.run(self.get_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3)
        except Exception:
            return None
        if r.returncode != 0:
            return None
        return r.stdout.decode("utf-8", "replace")

    def poll(self):
        """Return new local clipboard text, or None if nothing new."""
        if not self.get_cmd:
            return None
        text = self.get()
        if not text or len(text) > MAX_CLIP:
            return None
        h = self._h(text)
        if h == self.last:
            return None
        self.last = h
        return text

    def apply(self, text):
        if not self.set_cmd or not text or len(text) > MAX_CLIP:
            return
        self.last = self._h(text)
        try:
            subprocess.run(self.set_cmd, input=text.encode("utf-8"), stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=3)
        except Exception as e:
            log("clipboard set failed:", e)


# ----------------------------------------------------------------- protocol

def send(sock, lock, obj):
    data = (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8", "replace")
    with lock:
        sock.sendall(data)


def read_msgs(sock):
    f = sock.makefile("rb")
    while True:
        raw = f.readline(MAX_LINE)
        if not raw or not raw.endswith(b"\n"):
            return
        try:
            msg = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            continue
        if isinstance(msg, dict):
            yield msg


def open_url(url):
    if not isinstance(url, str) or not URL_RE.match(url):
        log("refused to open non-http link")
        return False
    try:
        subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except Exception as e:
        log("could not open link:", e)
        return False


# -------------------------------------------------------------- linux agent

def linux_sock_path():
    base = os.environ.get("XDG_RUNTIME_DIR") or "/run/user/%d" % os.getuid()
    if not os.path.isdir(base):
        base = CONF_DIR
    return os.path.join(base, "deskbridge.sock")


def linux_agent():
    cfg = load_json(CONF)
    os.makedirs(CONF_DIR, mode=0o700, exist_ok=True)
    path = linux_sock_path()
    try:
        os.unlink(path)
    except OSError:
        pass
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old = os.umask(0o177)
    try:
        srv.bind(path)  # owner-only socket: only this user (and their ssh logins) can connect
    finally:
        os.umask(old)
    srv.listen(8)
    clip = Clip(cfg)
    peers = {}  # socket -> lock
    plock = threading.Lock()
    log("DeskBridge %s listening on %s" % (VERSION, path))

    def broadcast(obj):
        with plock:
            items = list(peers.items())
        for s, lk in items:
            try:
                send(s, lk, obj)
            except OSError:
                pass
        return len(items)

    def serve(conn):
        lk = threading.Lock()
        try:
            for m in read_msgs(conn):
                t = m.get("t")
                if t == "hello":
                    with plock:
                        peers[conn] = lk
                    log("Mac connected")
                    send(conn, lk, {"t": "hello", "version": VERSION})
                elif t == "clip":
                    if not is_paused():
                        clip.apply(m.get("text"))
                elif t == "url":
                    send(conn, lk, {"t": "ok", "opened": open_url(m.get("url"))})
                elif t == "relay-url":
                    u = m.get("url")
                    n = broadcast({"t": "url", "url": u}) if isinstance(u, str) and URL_RE.match(u) else 0
                    send(conn, lk, {"t": "ok", "peers": n})
                elif t == "ping":
                    with plock:
                        n = len(peers)
                    send(conn, lk, {"t": "pong", "peers": n, "paused": is_paused()})
        except OSError:
            pass
        finally:
            with plock:
                if peers.pop(conn, None) is not None:
                    log("Mac disconnected")
            conn.close()

    def watch():
        while True:
            time.sleep(POLL)
            text = clip.poll()
            if text and not is_paused():
                broadcast({"t": "clip", "text": text})

    threading.Thread(target=watch, daemon=True).start()
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=serve, args=(conn,), daemon=True).start()


# ---------------------------------------------------------------------- CLI

def request(path, obj, wait=True):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(5)
    s.connect(path)
    send(s, threading.Lock(), obj)
    try:
        return next(read_msgs(s), {}) if wait else {}
    finally:
        s.close()


def cmd_send_url(args):
    url = args[0] if args else (Clip(load_json(CONF)).get() or "").strip()
    if not URL_RE.match(url or ""):
        print("No http(s) link given or found in the clipboard.")
        return 1
    try:
        n = request(linux_sock_path(), {"t": "relay-url", "url": url}).get("peers", 0)
        print("Link sent to the Mac." if n else "The Mac is not connected.")
    except OSError:
        print("DeskBridge is not running (start with: systemctl --user start deskbridge)")
        return 1
    return 0


def cmd_status(_):
    try:
        r = request(linux_sock_path(), {"t": "ping"})
        print("service:    running")
        print("Mac linked: ", bool(r.get("peers")))
        print("clipboard: ", "paused" if r.get("paused") else "syncing")
    except OSError:
        print("service:    not running (start with: systemctl --user start deskbridge)")
        return 1
    return 0


def cmd_pause(args, mode=None):
    os.makedirs(CONF_DIR, mode=0o700, exist_ok=True)
    on = (not is_paused()) if mode is None else mode
    if on:
        open(PAUSED, "w").close()
    elif is_paused():
        os.unlink(PAUSED)
    print("clipboard sync paused on this machine" if on else "clipboard sync resumed")
    return 0


def cmd_info(_):
    """Asked by Resource Governor over ssh before it opens the tunnel."""
    print(json.dumps({"sock": linux_sock_path(), "home": os.path.expanduser("~"), "version": VERSION}))
    return 0


USAGE = """DeskBridge %s (Linux side of Resource Governor)
  deskbridge status            is the service running, is the Mac linked
  deskbridge send-url [URL]    open a link on the Mac (default: the link in the clipboard)
  deskbridge pause | resume    stop / start clipboard sync on this machine
  deskbridge agent             run the service (systemd does this: systemctl --user start deskbridge)
On the Mac, pair from Resource Governor > DeskBridge (or: gov bridge setup user@this-machine).
""" % VERSION


def main(argv):
    if sys.platform == "darwin" and not os.environ.get("DESKBRIDGE_ALLOW_MAC"):
        sys.exit("This is the Linux side of DeskBridge. On the Mac, DeskBridge is part of Resource Governor.")
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(USAGE)
        return 0
    cmd, args = argv[0], argv[1:]
    commands = {"agent": lambda a: linux_agent(), "info": cmd_info, "send-url": cmd_send_url, "status": cmd_status,
                "pause": lambda a: cmd_pause(a, True), "resume": lambda a: cmd_pause(a, False), "toggle-pause": cmd_pause}
    if cmd in commands:
        return commands[cmd](args)
    print(USAGE)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]) or 0)
    except KeyboardInterrupt:
        pass
