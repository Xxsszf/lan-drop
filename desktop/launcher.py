"""Independent-window client for the existing LAN Drop service."""
import json
import http.client
import logging
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import tkinter as tk
from tkinter import font as tkfont, messagebox
from urllib.parse import urlsplit

# 在「修改服务地址」中填写实际服务器的 IP 或主机名；此处只是通用占位地址。
DEFAULT_URL = os.environ.get("LAN_DROP_URL", "http://192.168.1.100:8787/")
DATA = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "LANDropDesktop"
ASSETS = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
FONT = "Microsoft YaHei UI"
PALETTE = {
    "bg": "#000000",
    "surface": "#1C1C1E",
    "elevated": "#2C2C2E",
    "text": "#FFFFFF",
    "muted": "#8E8E93",
    "accent": "#0A84FF",
    "accent_hover": "#409CFF",
    "accent_press": "#0060C0",
    "accent_disabled": "#163A5F",
    "disabled_text": "#48484A",
}


def round_rect(canvas, x1, y1, x2, y2, radius, **kwargs):
    radius = min(radius, max(0, (x2 - x1) / 2), max(0, (y2 - y1) / 2))
    points = [
        x1 + radius, y1, x2 - radius, y1, x2, y1, x2, y1 + radius,
        x2, y2 - radius, x2, y2, x2 - radius, y2, x1 + radius, y2,
        x1, y2, x1, y2 - radius, x1, y1 + radius, x1, y1,
    ]
    return canvas.create_polygon(points, smooth=True, splinesteps=24, **kwargs)


def enable_dark_titlebar(root):
    if os.name != "nt":
        return
    try:
        import ctypes
        hwnd = ctypes.windll.user32.GetParent(root.winfo_id())
        value = ctypes.c_int(1)
        for attribute in (20, 19):
            ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, attribute, ctypes.byref(value), ctypes.sizeof(value))
    except Exception:
        pass


class RoundButton(tk.Canvas):
    def __init__(self, master, text, command, *, kind, bg, pad_x=16):
        self.kind = kind
        self.command = command
        self.label = text
        self.font = (FONT, 10)
        self._state = "normal"
        self._hover = False
        self._pressed = False
        width = tkfont.Font(font=self.font).measure(text) + pad_x * 2
        super().__init__(master, width=width, height=34, bg=bg, highlightthickness=0, bd=0, cursor="hand2")
        self.bind("<Enter>", lambda _e: self._mark(hover=True))
        self.bind("<Leave>", lambda _e: self._mark(hover=False, pressed=False))
        self.bind("<ButtonPress-1>", lambda _e: self._mark(pressed=True))
        self.bind("<ButtonRelease-1>", self._release)
        self._draw()

    def configure(self, cnf=None, **kw):
        if isinstance(cnf, dict):
            kw = {**cnf, **kw}
        state = kw.pop("state", None)
        if state is not None:
            self._state = state
            super().configure(cursor="arrow" if state == "disabled" else "hand2")
            self._draw()
        if kw:
            super().configure(**kw)

    def _colors(self):
        disabled = self._state == "disabled"
        if self.kind == "blue":
            if disabled:
                return PALETTE["accent_disabled"], PALETTE["muted"]
            if self._pressed:
                return PALETTE["accent_press"], PALETTE["text"]
            if self._hover:
                return PALETTE["accent_hover"], PALETTE["text"]
            return PALETTE["accent"], PALETTE["text"]
        if self.kind == "plain":
            if disabled:
                return None, PALETTE["disabled_text"]
            if self._hover or self._pressed:
                return PALETTE["elevated"], PALETTE["accent"]
            return None, PALETTE["accent"]
        if disabled:
            return PALETTE["surface"], PALETTE["disabled_text"]
        if self._pressed:
            return "#545458", PALETTE["text"]
        if self._hover:
            return "#48484A", PALETTE["text"]
        return PALETTE["elevated"], PALETTE["text"]

    def _draw(self):
        self.delete("all")
        fill, fg = self._colors()
        width, height = int(float(self["width"])), int(float(self["height"]))
        if fill:
            round_rect(self, 0, 0, width, height, height / 2, fill=fill, outline="")
        self.create_text(width / 2, height / 2, text=self.label, fill=fg, font=self.font)

    def _mark(self, hover=None, pressed=None):
        if hover is not None:
            self._hover = hover
        if pressed is not None:
            self._pressed = pressed
        self._draw()

    def _release(self, event):
        armed = (
            self._pressed and self._state != "disabled"
            and 0 <= event.x <= int(float(self["width"])) and 0 <= event.y <= int(float(self["height"]))
        )
        self._pressed = False
        self._draw()
        if armed and self.command:
            self.command()


class RoundCard(tk.Frame):
    def __init__(self, master, radius=16, pad=14):
        super().__init__(master, bg=PALETTE["bg"])
        self.radius = radius
        self.canvas = tk.Canvas(self, bg=PALETTE["bg"], highlightthickness=0, bd=0)
        self.canvas.place(x=0, y=0, relwidth=1, relheight=1)
        self.inner = tk.Frame(self, bg=PALETTE["surface"])
        self.inner.pack(fill="both", expand=True, padx=pad, pady=pad)
        self.inner.lift()
        self.bind("<Configure>", self._paint)

    def _paint(self, _event=None):
        width, height = self.winfo_width(), self.winfo_height()
        if width < 2 or height < 2:
            return
        self.canvas.delete("shape")
        round_rect(self.canvas, 0, 0, width, height, self.radius, fill=PALETTE["surface"], outline="", tags="shape")
        self.inner.lift()


class ActivityBar(tk.Canvas):
    def __init__(self, master):
        super().__init__(master, height=6, bg=PALETTE["bg"], highlightthickness=0, bd=0)
        self._running = False
        self._phase = 0.0
        self.bind("<Configure>", lambda _e: self._draw())

    def start(self):
        if self._running:
            return
        self._running = True
        self._step()

    def stop(self):
        self._running = False
        self._phase = 0
        self._draw()

    def _step(self):
        if not self._running:
            return
        self._phase = (self._phase + 0.018) % 1
        self._draw()
        self.after(16, self._step)

    def _draw(self):
        width, height = self.winfo_width(), self.winfo_height()
        if width < 4 or height < 2:
            return
        self.delete("all")
        round_rect(self, 0, 0, width, height, height / 2, fill=PALETTE["elevated"], outline="")
        if not self._running:
            return
        span = max(height, width * 0.28)
        left = (width + span) * self._phase - span
        round_rect(self, max(0, left), 0, min(width, left + span), height, height / 2, fill=PALETTE["accent"], outline="")


def server_url(value):
    parts = urlsplit(value.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        raise ValueError("请输入 http:// 或 https:// 开头的服务地址，不要包含账户密码。")
    return value.strip().rstrip("/") + "/"


def load_url():
    try:
        return server_url(json.loads((DATA / "settings.json").read_text(encoding="utf-8"))["url"])
    except (OSError, ValueError, KeyError, TypeError):
        return DEFAULT_URL


def find_edge():
    roots = [os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")]
    for root in roots:
        if root:
            candidate = Path(root) / "Microsoft/Edge/Application/msedge.exe"
            if candidate.is_file():
                return str(candidate)
    raise RuntimeError("未找到 Microsoft Edge，请先安装或修复 Edge 后重试。")


def check_service(url):
    # Connect directly to the LAN host, and initialize TLS only for HTTPS URLs.
    parts = urlsplit(url + "api/info")
    cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    connection = cls(parts.hostname, parts.port, timeout=5)
    try:
        connection.request("GET", parts.path + ("?" + parts.query if parts.query else ""))
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f"服务返回 HTTP {response.status}")
        data = json.loads(response.read(65536))
    finally:
        connection.close()
    if not isinstance(data, dict) or not {"version", "maxFileMB", "hostname"}.issubset(data):
        raise RuntimeError("此地址没有返回局域网快传服务信息，请检查地址。")
    return data


def open_client(url):
    profile = DATA / "Profile"
    profile.mkdir(parents=True, exist_ok=True)
    # Use a separate profile so closing/reopening the client keeps its device identity,
    # while normal browser windows and their proxy settings remain independent.
    return subprocess.Popen([
        find_edge(), "--app=" + url, "--user-data-dir=" + str(profile),
        "--no-first-run", "--no-default-browser-check", "--no-proxy-server",
        "--disable-background-mode", "--window-size=1200,850",
    ], creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)


class Launcher:
    def __init__(self):
        self.url = load_url()
        self.events = queue.Queue()
        self.busy = False
        self.root = tk.Tk()
        self.root.title("局域网快传")
        self.root.configure(bg=PALETTE["bg"])
        self.root.resizable(False, False)
        icon = ASSETS / "icon.ico"
        if icon.is_file():
            self.root.iconbitmap(str(icon))
        for name in ("TkDefaultFont", "TkTextFont"):
            tkfont.nametofont(name).configure(family=FONT, size=10)
        self._build()
        self.root.after(100, self.poll)
        self.root.after(30, self.connect)

    def _build(self):
        root = self.root
        body = tk.Frame(root, bg=PALETTE["bg"])
        body.pack(fill="both", expand=True, padx=28, pady=24)
        tk.Label(body, text="局域网快传", bg=PALETTE["bg"], fg=PALETTE["text"], font=(FONT, 26, "bold")).pack(anchor="w")
        tk.Label(
            body, text="连接同一局域网里的小电脑，用独立窗口收发文件",
            bg=PALETTE["bg"], fg=PALETTE["muted"], font=(FONT, 10),
        ).pack(anchor="w", pady=(6, 16))

        card = RoundCard(body, radius=16, pad=16)
        card.pack(fill="x")
        tk.Label(card.inner, text="服务地址", bg=PALETTE["surface"], fg=PALETTE["muted"], font=(FONT, 9)).pack(anchor="w")
        self.address = tk.Label(
            card.inner, text=self.url, bg=PALETTE["surface"], fg=PALETTE["text"],
            font=(FONT, 12), anchor="w", justify="left",
        )
        self.address.pack(anchor="w", fill="x", pady=(4, 0))

        self.status = tk.StringVar(value="正在连接小电脑…")
        tk.Label(
            body, textvariable=self.status, bg=PALETTE["bg"], fg=PALETTE["muted"],
            font=(FONT, 10), anchor="w", justify="left", wraplength=500,
        ).pack(anchor="w", fill="x", pady=(16, 10))
        self.progress = ActivityBar(body)
        self.progress.pack(fill="x")

        actions = tk.Frame(body, bg=PALETTE["bg"])
        actions.pack(anchor="w", pady=(18, 0))
        self.retry = RoundButton(actions, "重试连接", self.connect, kind="blue", bg=PALETTE["bg"], pad_x=18)
        self.retry.pack(side="left")
        self.settings = RoundButton(actions, "修改服务地址", self.change_url, kind="gray", bg=PALETTE["bg"])
        self.settings.pack(side="left", padx=8)
        RoundButton(actions, "关闭", root.destroy, kind="plain", bg=PALETTE["bg"], pad_x=12).pack(side="left")

        root.update_idletasks()
        width, height = 560, max(340, root.winfo_reqheight() + 8)
        screen_w, screen_h = root.winfo_screenwidth(), root.winfo_screenheight()
        root.geometry(f"{width}x{height}+{(screen_w - width) // 2}+{(screen_h - height) // 3}")
        enable_dark_titlebar(root)

    def connect(self):
        if self.busy:
            return
        self.busy = True
        self.retry.configure(state="disabled")
        self.settings.configure(state="disabled")
        self.status.set("正在连接小电脑…")
        self.progress.start()
        url = self.url

        def worker():
            try:
                check_service(url)
                self.events.put((True, ""))
            except Exception as exc:
                logging.warning("Service check failed: %s", exc)
                self.events.put((False, str(exc)))

        threading.Thread(target=worker, daemon=True).start()

    def change_url(self):
        dialog = tk.Toplevel(self.root)
        dialog.title("服务地址")
        dialog.configure(bg=PALETTE["bg"])
        dialog.resizable(False, False)
        dialog.transient(self.root)
        body = tk.Frame(dialog, bg=PALETTE["bg"])
        body.pack(fill="both", expand=True, padx=24, pady=22)
        tk.Label(body, text="服务地址", bg=PALETTE["bg"], fg=PALETTE["text"], font=(FONT, 18, "bold")).pack(anchor="w")
        tk.Label(
        body, text="输入局域网快传服务的地址",
            bg=PALETTE["bg"], fg=PALETTE["muted"], font=(FONT, 10),
        ).pack(anchor="w", pady=(4, 14))
        value = tk.StringVar(value=self.url)
        field = tk.Entry(
            body, textvariable=value, relief="flat", bd=0, font=(FONT, 11),
            bg=PALETTE["elevated"], fg=PALETTE["text"], insertbackground=PALETTE["text"], width=42,
        )
        shell = tk.Frame(body, bg=PALETTE["elevated"])
        shell.pack(fill="x")
        field.pack(in_=shell, fill="x", padx=12, pady=8)
        saved = {"ok": False}

        def save():
            try:
                url = server_url(value.get())
                DATA.mkdir(parents=True, exist_ok=True)
                (DATA / "settings.json").write_text(json.dumps({"url": url}, ensure_ascii=False, indent=2), encoding="utf-8")
            except (ValueError, OSError) as exc:
                messagebox.showerror("无法保存地址", str(exc), parent=dialog)
                return
            self.url = url
            self.address.configure(text=url)
            saved["ok"] = True
            dialog.destroy()

        buttons = tk.Frame(body, bg=PALETTE["bg"])
        buttons.pack(anchor="e", pady=(16, 0))
        RoundButton(buttons, "取消", dialog.destroy, kind="plain", bg=PALETTE["bg"], pad_x=12).pack(side="right")
        RoundButton(buttons, "保存", save, kind="blue", bg=PALETTE["bg"], pad_x=18).pack(side="right", padx=(0, 8))
        dialog.update_idletasks()
        dialog.geometry(f"+{self.root.winfo_rootx() + 40}+{self.root.winfo_rooty() + 40}")
        enable_dark_titlebar(dialog)
        dialog.grab_set()
        field.focus_set()
        dialog.wait_window()
        if saved["ok"]:
            self.connect()

    def poll(self):
        try:
            ok, error = self.events.get_nowait()
        except queue.Empty:
            pass
        else:
            self.busy = False
            self.progress.stop()
            self.retry.configure(state="normal")
            self.settings.configure(state="normal")
            if ok:
                try:
                    open_client(self.url)
                    logging.info("Opened desktop client: %s", self.url)
                    self.root.destroy()
                    return
                except Exception as exc:
                    logging.exception("Client launch failed")
                    error = str(exc)
            self.status.set("暂时无法打开。请确认小电脑已开机，两台设备连接同一局域网。\n" + error)
        self.root.after(100, self.poll)


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=str(DATA / "launcher.log"), level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", encoding="utf-8")
    if "--check" in sys.argv:
        try:
            check_service(load_url())
            find_edge()
            return 0
        except Exception:
            logging.exception("Desktop client self-check failed")
            return 1
    try:
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        pass
    Launcher().root.mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
