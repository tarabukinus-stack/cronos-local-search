from __future__ import annotations

import json
import os
import re
import sqlite3
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_DIR = Path(__file__).resolve().parent
DEFAULT_EXPORTS = Path(r"X:\КРОНОС\Идентиф. номера граждан Украины 2003\exports")
EXPORT_DIR = Path(os.environ.get("CRONOS_EXPORT_DIR", str(DEFAULT_EXPORTS)))
HOST = "127.0.0.1"
PORT = 8765
MAX_RESULTS = 100
MAX_FILES = 5000
MAX_REQUEST_BYTES = 1024 * 1024


def export_files() -> list[Path]:
    if not EXPORT_DIR.is_dir():
        return []
    root = EXPORT_DIR.resolve()
    found: list[Path] = []
    for candidate in EXPORT_DIR.rglob("*.txt"):
        if len(found) >= MAX_FILES:
            break
        try:
            if candidate.is_symlink() or not candidate.is_file():
                continue
            candidate.resolve().relative_to(root)
            found.append(candidate)
        except (OSError, ValueError):
            continue
    return sorted(found, key=lambda item: str(item).casefold())


def iter_lines(path: Path):
    with path.open("rb") as raw:
        prefix = raw.read(65536)
    if prefix.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    else:
        try:
            prefix.decode("utf-8-sig")
            encoding = "utf-8-sig"
        except UnicodeDecodeError:
            encoding = "cp1251"
    with path.open("r", encoding=encoding, errors="replace", newline="") as stream:
        yield from stream


def pipe_parts(line: str) -> list[str]:
    parts = line.rstrip("\r\n").split("|")
    if parts and parts[-1] == "":
        parts.pop()
    return [part.strip() for part in parts]


def records_from_file(path: Path):
    lines = iter_lines(path)
    first_line = next((line for line in lines if line.strip()), None)
    if first_line is None:
        return
    first = pipe_parts(first_line)
    record_mode = (
        len(first) >= 4
        and first[0].casefold() in {"n", "№"}
        and "название поля" in first[2].casefold()
    )

    if record_mode:
        current: dict[str, str] = {}
        for line in lines:
            if not line.strip():
                continue
            parts = pipe_parts(line)
            if len(parts) < 4 or not parts[0].isdigit():
                continue
            field_number, _, label = parts[:3]
            value = "|".join(parts[3:]).strip()
            if field_number == "0" and current:
                yield current
                current = {}
            if label:
                current[label] = value
        if current:
            yield current
        return

    # Fallback for Cronos table exports: the first row contains field names.
    headers = first
    if len(headers) < 2:
        return
    for line in lines:
        if not line.strip():
            continue
        values = pipe_parts(line)
        if not values or not any(values):
            continue
        row = {
            headers[index]: values[index]
            for index in range(min(len(headers), len(values)))
            if headers[index]
        }
        if row:
            yield row


def normalized(value: str) -> str:
    return re.sub(r"\s+", " ", value.casefold().replace("ё", "е")).strip()


def record_title(fields: dict[str, str]) -> str:
    wanted = ("прізвище (укр.)", "ім'я (укр.)", "по батькові (укр.)")
    selected = [fields.get(name, "").strip() for name in wanted]
    title = " ".join(value for value in selected if value)
    if title:
        return title
    for label, value in fields.items():
        key = label.casefold()
        if value.strip() and ("фамили" in key or "прізвищ" in key):
            return value.strip()
    return "Запись"


def source_id(path: Path) -> str:
    return str(path.relative_to(EXPORT_DIR)).replace("\\", "/")


def open_index():
    if not EXPORT_DIR.is_dir():
        raise RuntimeError("Папка локальных выгрузок недоступна.")
    connection = sqlite3.connect(str(EXPORT_DIR / ".local-index.sqlite3"), timeout=60)
    connection.row_factory = sqlite3.Row
    connection.execute(
        "CREATE TABLE IF NOT EXISTS records ("
        "id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, source_name TEXT NOT NULL, "
        "title TEXT NOT NULL, fields_json TEXT NOT NULL)"
    )
    connection.execute(
        "CREATE TABLE IF NOT EXISTS file_state ("
        "source_id TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL)"
    )
    connection.execute(
        "CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING "
        "fts5(record_id UNINDEXED, source_id UNINDEXED, source_name, body, "
        "tokenize='unicode61 remove_diacritics 2')"
    )
    return connection


def delete_source(connection, key: str):
    connection.execute(
        "DELETE FROM search_index WHERE rowid IN "
        "(SELECT id FROM records WHERE source_id = ?)",
        (key,),
    )
    connection.execute("DELETE FROM records WHERE source_id = ?", (key,))


def refresh_index(connection):
    files = export_files()
    current = {source_id(path): path for path in files}
    saved = {
        row["source_id"]: (row["size"], row["mtime_ns"])
        for row in connection.execute("SELECT source_id, size, mtime_ns FROM file_state")
    }

    for stale in set(saved) - set(current):
        delete_source(connection, stale)
        connection.execute("DELETE FROM file_state WHERE source_id = ?", (stale,))

    for key, path in current.items():
        try:
            stat = path.stat()
        except OSError:
            continue
        marker = (stat.st_size, stat.st_mtime_ns)
        if saved.get(key) == marker:
            continue

        delete_source(connection, key)
        try:
            for fields in records_from_file(path):
                title = record_title(fields)
                body = " ".join([path.stem] + list(fields.keys()) + list(fields.values()))
                cursor = connection.execute(
                    "INSERT INTO records(source_id, source_name, title, fields_json) "
                    "VALUES (?, ?, ?, ?)",
                    (key, path.stem, title, json.dumps(fields, ensure_ascii=False)),
                )
                record_id = cursor.lastrowid
                connection.execute(
                    "INSERT INTO search_index(rowid, record_id, source_id, source_name, body) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (record_id, record_id, key, path.stem, body),
                )
        except (OSError, UnicodeError):
            delete_source(connection, key)
            continue
        connection.execute(
            "INSERT INTO file_state(source_id, size, mtime_ns) VALUES (?, ?, ?) "
            "ON CONFLICT(source_id) DO UPDATE SET size=excluded.size, mtime_ns=excluded.mtime_ns",
            (key, stat.st_size, stat.st_mtime_ns),
        )
        connection.commit()

    connection.commit()


def make_fts_query(payload: dict) -> str:
    tokens = []
    for key in ("query", "birth_date", "region"):
        value = normalized(str(payload.get(key, "") or ""))
        tokens.extend(re.findall(r"[\w]+", value, flags=re.UNICODE))
    unique_tokens = list(dict.fromkeys(tokens))
    return " AND ".join(f'"{token.replace(chr(34), "")}"*' for token in unique_tokens)


def search(payload: dict) -> dict:
    if not Path("X:/").exists():
        return {"total": 0, "results": [], "truncated": False, "error": "Диск X: отключён."}
    fts_query = make_fts_query(payload)
    if not fts_query:
        return {"total": 0, "results": [], "truncated": False}

    source_values = payload.get("sources")
    selected = [
        str(item)
        for item in (source_values if isinstance(source_values, list) else [])
        if str(item).strip()
    ]
    if isinstance(source_values, list) and not selected:
        return {"total": 0, "results": [], "truncated": False}

    connection = open_index()
    try:
        refresh_index(connection)
        where = "search_index MATCH ?"
        params: list = [fts_query]
        if selected:
            marks = ",".join("?" for _ in selected)
            where += f" AND records.source_id IN ({marks})"
            params.extend(selected)

        total = connection.execute(
            f"SELECT COUNT(*) FROM search_index "
            f"JOIN records ON records.id = search_index.rowid WHERE {where}",
            params,
        ).fetchone()[0]
        rows = connection.execute(
            f"SELECT records.source_name, records.title, records.fields_json "
            f"FROM search_index JOIN records ON records.id = search_index.rowid "
            f"WHERE {where} LIMIT ?",
            params + [MAX_RESULTS],
        ).fetchall()
        results = [
            {
                "title": row["title"],
                "subtitle": f"Совпадение в источнике «{row['source_name']}»",
                "source": row["source_name"],
                "fields": json.loads(row["fields_json"]),
            }
            for row in rows
        ]
        return {
            "total": total,
            "results": results,
            "truncated": total > MAX_RESULTS,
        }
    finally:
        connection.close()


class Handler(BaseHTTPRequestHandler):
    server_version = "CronosLocal/1.0"

    def send_json(self, status: int, data: dict):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        route = urlparse(self.path).path
        if route == "/api/status":
            files = export_files()
            drive_connected = Path("X:/").exists()
            self.send_json(200, {
                "ready": drive_connected and bool(files),
                "drive_connected": drive_connected,
                "export_directory": str(EXPORT_DIR),
                "sources": [
                    {"id": str(item.relative_to(EXPORT_DIR)).replace("\\", "/"), "name": item.stem}
                    for item in files
                ],
            })
            return
        if route in {"/", "/index.html"}:
            try:
                body = (APP_DIR / "index.html").read_bytes()
            except OSError:
                self.send_error(404, "index.html is missing")
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)

    def do_POST(self):
        if urlparse(self.path).path != "/api/search":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400, "Invalid content length")
            return
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self.send_error(413, "Request too large")
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("Expected JSON object")
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            self.send_error(400, "Invalid JSON")
            return
        try:
            self.send_json(200, search(payload))
        except (OSError, sqlite3.Error, RuntimeError):
            self.send_json(503, {
                "total": 0,
                "results": [],
                "truncated": False,
                "error": "Не удалось обновить локальный индекс. Проверьте диск X: и формат выгрузок.",
            })

    def log_message(self, fmt, *args):
        # Do not log request bodies or search terms.
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    if not Path("X:/").exists():
        print("Диск X: не подключён. Подключите внешний диск и запустите модуль снова.")
        raise SystemExit(2)
    if not EXPORT_DIR.is_dir():
        print(f"Не найдена папка экспорта Cronos: {EXPORT_DIR}")
        print("Создайте её и сохраните в неё текстовые выгрузки из Cronos.")
        raise SystemExit(2)
    print(f"Локальный модуль: http://{HOST}:{PORT}")
    print(f"Папка выгрузок: {EXPORT_DIR}")
    print("Данные остаются на этом компьютере; для остановки нажмите Ctrl+C.")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
