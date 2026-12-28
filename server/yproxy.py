#!/usr/bin/env python3
"""Local Yahoo Finance fetch proxy.

Yahoo blocks requests whose TLS fingerprint doesn't look like a real browser,
so plain Node fetch/curl gets HTTP 429. This tiny sidecar fetches Yahoo URLs
using curl_cffi's Chrome impersonation and hands the body back to the Node API.
Listens on 127.0.0.1 only and refuses non-Yahoo hosts.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socketserver import TCPServer
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("YPROXY_PORT", "3002"))
ALLOWED_HOSTS = {"query1.finance.yahoo.com", "query2.finance.yahoo.com"}

try:
    from curl_cffi import requests as creq
    session = creq.Session(impersonate="chrome")
except ImportError:
    session = None

crumb = None


def get_crumb():
    """Some Yahoo endpoints (e.g. quoteSummary) require a session crumb."""
    global crumb
    session.get("https://fc.yahoo.com", timeout=10)
    crumb = session.get("https://query1.finance.yahoo.com/v1/test/getcrumb", timeout=10).text.strip()
    return crumb


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, status, body: bytes, ctype="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _target(self):
        u = urlparse(self.path)
        if u.path != "/yf":
            return None
        target = (parse_qs(u.query).get("url") or [""])[0]
        t = urlparse(target)
        if t.scheme != "https" or t.hostname not in ALLOWED_HOSTS:
            return None
        return target

    def _fetch(self, target, body=None):
        """GET or POST the target with automatic crumb retry."""
        def go(url):
            if body is None:
                return session.get(url, timeout=15)
            return session.post(url, data=body, headers={"Content-Type": "application/json"}, timeout=15)
        try:
            r = go(target)
            # any 401 gets a crumb retry — Yahoo's wording varies by endpoint
            # ("Invalid Crumb", "User is unable to access this feature", ...)
            if r.status_code == 401:
                c = crumb or get_crumb()
                sep = "&" if "?" in target else "?"
                r = go(f"{target}{sep}crumb={c}")
                if r.status_code == 401:  # crumb expired — refresh once
                    c = get_crumb()
                    r = go(f"{target}{sep}crumb={c}")
            self._send(r.status_code, r.content)
        except Exception as e:
            self._send(502, json.dumps({"error": str(e)}).encode())

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/health":
            ok = session is not None
            self._send(200 if ok else 501, json.dumps({"ok": ok}).encode())
            return
        target = self._target()
        if target is None:
            self._send(400, b'{"error":"bad path or host not allowed"}')
            return
        if session is None:
            self._send(501, b'{"error":"curl_cffi not installed - run: pip3 install --user curl_cffi"}')
            return
        self._fetch(target)

    def do_POST(self):
        target = self._target()
        if target is None:
            self._send(400, b'{"error":"bad path or host not allowed"}')
            return
        if session is None:
            self._send(501, b'{"error":"curl_cffi not installed - run: pip3 install --user curl_cffi"}')
            return
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b"{}"
        self._fetch(target, body=body)


class Server(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer also looks up this computer's network name here, which can
        # take many seconds on some networks. We only serve localhost: skip it.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = "localhost", self.server_address[1]


if __name__ == "__main__":
    if session is None:
        print("[yproxy] WARNING: curl_cffi not installed -> Yahoo requests may be rate-limited.")
        print("[yproxy] Fix with: pip3 install -r requirements.txt")
    server = Server(("127.0.0.1", PORT), Handler)
    print(f"[yproxy] Yahoo fetch proxy on http://127.0.0.1:{PORT}")
    server.serve_forever()
