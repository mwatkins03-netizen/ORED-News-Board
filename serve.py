#!/usr/bin/env python3
"""
Local server for the ORED Federal Funding Newsboard (standard library only).

    python3 serve.py            # http://127.0.0.1:8900/
    python3 serve.py 9000       # another port

Static files (allowlist only): /, /index.html, /assets/*, /data/*, /feed.xml.

API (only for Host 127.0.0.1:<port> or localhost:<port>; no CORS headers):
    GET  /api/status   -> {"server": true, "generatedAt", "envKey": bool, "refreshing": bool,
                           "phase": "fetching"|"summarising"|"writing"|null, "startedAt": ISO|null,
                           "lastResult": null | {...run_refresh summary..., "finishedAt", "ok", "error"}}
    POST /api/refresh  -> requires header "X-Newsboard: 1" (and a same-origin Origin if one is sent).
                          Starts a background refresh; 202 {"started": true}, or 409
                          {"error": "already-running"}. Optional X-Provider (anthropic|openai|gemini;
                          400 if unknown), X-Api-Key (else that provider's env key), X-Model.
    POST /api/models   -> same protections; X-Provider + X-Api-Key (else env key). 200
                          {"ok": true, "models": [...]} or {"ok": false, "error": "..."}.
    GET /api/status also returns envKeys {provider: bool}, defaultProvider and providers[].
                          and jev {configured}. Jev settings are env-only (JEV_WORKER_URL, JEV_TOKEN,
                          NEWSBOARD_JEV); no request header or body can change them.
The API key is never logged, echoed, stored on disk or put in lastResult.
"""

import datetime as _dt
import importlib.util
import json
import os
import posixpath
import sys
import threading
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
BOARD = os.path.join(ROOT, "data", "board.json")
MAX_BODY = 64 * 1024

_spec = importlib.util.spec_from_file_location("newsboard_refresh", os.path.join(ROOT, "refresh", "refresh.py"))
refresh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(refresh)

_lock = threading.Lock()
_state = {"refreshing": False, "phase": None, "startedAt": None, "lastResult": None}
PORT = 8900


def _now_iso():
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def _generated_at():
    try:
        with open(BOARD, encoding="utf-8") as f:
            return json.load(f).get("generatedAt")
    except (OSError, ValueError):
        return None


def _allowed_static(path):
    """Allowlist: /, /index.html, /assets/*, /data/*, /feed.xml. No dotfiles, no traversal."""
    if path in ("/", "/index.html", "/feed.xml"):
        return True
    if not (path.startswith("/assets/") or path.startswith("/data/")):
        return False
    norm = posixpath.normpath(path)
    if norm != path.rstrip("/") or ".." in path.split("/"):
        return False
    parts = [p for p in path.split("/") if p]
    if any(p.startswith(".") for p in parts):
        return False
    if path.endswith("/") or path.endswith(".key") or path.endswith(".env"):
        return False
    full = os.path.join(ROOT, *parts)
    return os.path.isfile(full)


def _run(key, model, provider):
    def progress(phase):
        _state["phase"] = phase

    result = None
    try:
        res = refresh.run_refresh(api_key=key, model=model, provider=provider, progress=progress)
        result = {k: v for k, v in res.items() if k not in ("boardPath", "feedPath")}
        result["ok"] = True
        result["error"] = None
    except Exception as e:
        # Short, generic reason only: never the key, headers or request details.
        result = {"ok": False, "error": "refresh failed (%s)" % e.__class__.__name__}
    finally:
        key = None
        result["finishedAt"] = _now_iso()
        _state["lastResult"] = result
        _state["phase"] = None
        _state["refreshing"] = False
        _state["startedAt"] = None
        _lock.release()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):
        # Request line only; headers (which may carry X-Api-Key) are never logged.
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def end_headers(self):
        path = self.path.split("?", 1)[0]
        if path.startswith("/data/") or path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _host_ok(self):
        host = (self.headers.get("Host") or "").strip().lower()
        return host in ("127.0.0.1:%d" % PORT, "localhost:%d" % PORT)

    def _path(self):
        return urllib.parse.unquote(self.path.split("?", 1)[0].split("#", 1)[0])

    def list_directory(self, path):  # never list directories
        self.send_error(404)
        return None

    def do_HEAD(self):
        path = self._path()
        if path.startswith("/api/") or not self._host_ok() or not _allowed_static(path):
            self.send_error(404 if self._host_ok() else 403)
            return
        return super().do_HEAD()

    def do_GET(self):
        path = self._path()
        if not self._host_ok():
            return self._json(403, {"error": "forbidden-host"})
        if path == "/api/status":
            env_keys = {p["id"]: bool(refresh.provider_env_key(p["id"])) for p in refresh.PROVIDERS}
            dp = refresh.default_provider()
            return self._json(200, {"server": True, "generatedAt": _generated_at(),
                                    "envKey": any(env_keys.values()), "envKeys": env_keys,
                                    "defaultProvider": dp if dp in refresh.PROVIDER_BY_ID else None,
                                    "providers": [{"id": p["id"], "label": p["label"], "defaultModel": p["defaultModel"],
                                                   "models": list(p["models"])} for p in refresh.PROVIDERS],
                                    "jev": {"configured": refresh.jev_config() is not None},
                                    "refreshing": _state["refreshing"], "phase": _state["phase"],
                                    "startedAt": _state["startedAt"], "lastResult": _state["lastResult"]})
        if path.startswith("/api/"):
            return self._json(404, {"error": "not-found"})
        if not _allowed_static(path):
            self.send_error(404)
            return
        return super().do_GET()

    def do_POST(self):
        path = self._path()
        if not self._host_ok():
            return self._json(403, {"error": "forbidden-host"})
        if path not in ("/api/refresh", "/api/models"):
            return self._json(404, {"error": "not-found"})
        if (self.headers.get("X-Newsboard") or "").strip() != "1":
            return self._json(403, {"error": "missing-x-newsboard-header"})
        origin = self.headers.get("Origin")
        if origin is not None and origin.strip().lower() not in ("http://127.0.0.1:%d" % PORT, "http://localhost:%d" % PORT):
            return self._json(403, {"error": "forbidden-origin"})
        cl = self.headers.get("Content-Length")
        length = 0
        if cl is not None:
            try:
                length = int(cl.strip())
            except ValueError:
                return self._json(400, {"error": "bad-content-length"})
            if length < 0:
                return self._json(400, {"error": "bad-content-length"})
            if length > MAX_BODY:
                return self._json(413, {"error": "body-too-large"})
        if length:
            self.rfile.read(length)  # body unused; drain it
        provider = (self.headers.get("X-Provider") or "").strip().lower() or None
        if provider is not None and provider not in refresh.PROVIDER_BY_ID:
            return self._json(400, {"error": "unknown-provider"})
        if path == "/api/models":
            return self._models(provider)
        if not _lock.acquire(blocking=False):
            return self._json(409, {"error": "already-running"})
        key = (self.headers.get("X-Api-Key") or "").strip() or None
        model = (self.headers.get("X-Model") or "").strip()[:100] or None
        _state.update(refreshing=True, phase="fetching", startedAt=_now_iso())
        threading.Thread(target=_run, args=(key, model, provider), daemon=True).start()
        key = None
        return self._json(202, {"started": True})

    def _models(self, provider):
        """Settings page "Check key": list models the key can use (15 s timeout)."""
        if not provider:
            return self._json(400, {"error": "unknown-provider"})
        key = (self.headers.get("X-Api-Key") or "").strip() or refresh.provider_env_key(provider)
        if not key:
            return self._json(200, {"ok": False, "error": "No API key provided"})
        try:
            models = refresh.list_models(provider, key, timeout=refresh.MODELS_TIMEOUT)
            return self._json(200, {"ok": True, "models": models})
        except refresh.AIError as e:
            return self._json(200, {"ok": False, "error": refresh.plain_ai_error(e, provider)})
        except Exception as e:
            return self._json(200, {"ok": False, "error": "check failed (%s)" % e.__class__.__name__})
        finally:
            key = None


def main():
    global PORT
    PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8900
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("ORED newsboard serving %s at http://127.0.0.1:%d/" % (ROOT, PORT), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
