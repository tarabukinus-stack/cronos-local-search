from __future__ import annotations

import runpy
import sys
import threading
import time
import webbrowser
from pathlib import Path
from urllib.request import urlopen

APP_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
SERVER_SCRIPT = APP_DIR / "local_server.py"
URL = "http://127.0.0.1:8765/"


def open_browser_when_ready() -> None:
    for _ in range(100):
        try:
            with urlopen(URL + "api/status", timeout=0.25):
                webbrowser.open(URL)
                return
        except Exception:
            time.sleep(0.1)


if __name__ == "__main__":
    if not SERVER_SCRIPT.is_file():
        raise SystemExit("Не найден локальный сервер приложения.")
    threading.Thread(target=open_browser_when_ready, daemon=True).start()
    runpy.run_path(str(SERVER_SCRIPT), run_name="__main__")
