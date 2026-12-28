#!/usr/bin/env python3
"""Interactive Brokers bridge: tiny local HTTP API in front of TWS / IB Gateway.

Read-only: it shows accounts and positions and cannot send orders.

Every request must carry the secret from server/.bridge-token in the
X-Bridge-Token header. Listening on localhost is not enough on its own: any
program on this machine, and even a web page open in the browser, can send
requests to localhost ports.

Endpoints (localhost only):
  GET /health    -> {connected, port}
  GET /account   -> account summary values
  GET /positions -> current portfolio with live P&L
"""
import hmac
import importlib.util
import json
import os
import secrets
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import TCPServer

# optional: only needed for the Interactive Brokers connection. Without it the
# bridge still runs (so the rest of the site keeps working) and says what to install.
try:
    from ib_async import IB
    IB_INSTALLED = True
except ImportError:
    IB_INSTALLED = False

# read server/.env so flags work regardless of how the process is launched
_env_path = os.path.join(os.path.dirname(__file__), ".env")
if os.path.exists(_env_path):
    with open(_env_path) as fh:
        for line in fh:
            if "=" in line and not line.strip().startswith("#"):
                k, _, v = line.strip().partition("=")
                os.environ.setdefault(k.strip(), v.strip())

READONLY = True
EXTRA = {}  # (method, first part of the path) -> function(handler), see the end of this file

BRIDGE_PORT = int(os.environ.get("IB_BRIDGE_PORT", "8463"))
# TWS paper/live (7497/7496) and IB Gateway paper/live (4002/4001);
# paper ports first — IB_PORT env overrides the order entirely
CANDIDATE_PORTS = [int(p) for p in os.environ.get("IB_PORT", "7497,4002,7496,4001").split(",")]
CLIENT_ID = int(os.environ.get("IB_CLIENT_ID", "7"))

TOKEN_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".bridge-token")


def load_token():
    """Create the shared secret on first run, or read the one already there."""
    try:
        fd = os.open(TOKEN_PATH, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(secrets.token_hex(32))
    except FileExistsError:
        pass
    for _ in range(20):  # another process may be writing it right now
        with open(TOKEN_PATH) as fh:
            token = fh.read().strip()
        if len(token) >= 32:
            return token
        time.sleep(0.1)
    raise SystemExit(f"[ibbridge] {TOKEN_PATH} is empty or damaged - delete it and start again")


BRIDGE_TOKEN = load_token()

ib = IB() if IB_INSTALLED else None
connected_port = None
portfolio_subscribed = False
pnl_subs = {}  # account -> PnL subscription (streaming unrealized/realized/daily)


def ensure_pnl_subs():
    """accountSummary has no per-account P&L — reqPnL is the right channel."""
    new = False
    for acct in ib.managedAccounts():
        if acct not in pnl_subs:
            try:
                pnl_subs[acct] = ib.reqPnL(acct)
                new = True
            except Exception:
                pass
    if new:
        # wait (max ~5s) until every account's stream delivered a first value;
        # later requests read the live values instantly
        for _ in range(20):
            ib.sleep(0.25)
            if all(s.unrealizedPnL is not None and s.unrealizedPnL == s.unrealizedPnL
                   for s in pnl_subs.values()):
                break


def ensure_connected():
    global connected_port, portfolio_subscribed
    if ib.isConnected():
        return True
    portfolio_subscribed = False
    pnl_subs.clear()
    for port in CANDIDATE_PORTS:
        try:
            ib.connect("127.0.0.1", port, clientId=CLIENT_ID, timeout=6, readonly=READONLY)
            connected_port = port
            print(f"[ibbridge] connected to TWS/Gateway on port {port} ({'read-only' if READONLY else 'ORDERS ENABLED'})")
            return True
        except Exception:
            continue
    connected_port = None
    return False


def ensure_portfolio_stream():
    """IB Gateway needs an explicit account-updates subscription for portfolio()"""
    global portfolio_subscribed
    if portfolio_subscribed:
        return
    accounts = ib.managedAccounts()
    if accounts:
        ib.client.reqAccountUpdates(True, accounts[0])
        portfolio_subscribed = True
        ib.sleep(1.5)


def merged_positions():
    """Positions across ALL accounts, merging multiple lots per (account, symbol)."""
    agg = {}
    for p in ib.positions():
        key = (p.account, p.contract.symbol, p.contract.secType, p.contract.currency)
        row = agg.setdefault(key, {"qty": 0.0, "cost": 0.0})
        row["qty"] += p.position
        row["cost"] += p.avgCost * p.position
    rows = []
    for (account, symbol, sec_type, currency), v in agg.items():
        if v["qty"] == 0:
            continue
        rows.append({
            "account": account,
            "symbol": symbol,
            "secType": sec_type,
            "currency": currency,
            "position": v["qty"],
            "avgCost": round(v["cost"] / v["qty"], 4),
            "marketPrice": None,
            "marketValue": None,
            "unrealizedPNL": None,
            "realizedPNL": None,
        })
    return rows


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _allowed(self):
        """True only for our own Node server; everyone else gets an error reply."""
        if not hmac.compare_digest(self.headers.get("X-Bridge-Token", "").encode(), BRIDGE_TOKEN.encode()):
            self._send(403, {"error": "forbidden"})
            return False
        if not IB_INSTALLED:
            self._send(503, {"error": "Interactive Brokers support is not installed (run: npm run setup:ibkr)"})
            return False
        return True

    def do_GET(self):
        if not self._allowed():
            return
        try:
            if self.path == "/health":
                ok = ensure_connected()
                self._send(200, {"connected": ok, "port": connected_port})
                return
            if not ensure_connected():
                self._send(503, {"error": "TWS/IB Gateway is not reachable — is it running with API enabled?"})
                return
            ib.sleep(0.3)  # let streaming account/portfolio updates land

            if self.path == "/account":
                # one summary per managed account (the user may have several)
                by_account = {}
                for v in ib.accountSummary():
                    if v.account == "All":
                        continue  # IB's pseudo-account would double-count our totals
                    if v.tag in ("NetLiquidation", "TotalCashValue", "BuyingPower",
                                 "GrossPositionValue", "UnrealizedPnL", "RealizedPnL",
                                 "AvailableFunds"):
                        by_account.setdefault(v.account, {})[v.tag] = {"value": v.value, "currency": v.currency}
                # per-account P&L comes from the reqPnL stream, not the summary
                ensure_pnl_subs()
                for acct, sub in pnl_subs.items():
                    row = by_account.setdefault(acct, {})
                    for tag, val in (("UnrealizedPnL", sub.unrealizedPnL),
                                     ("RealizedPnL", sub.realizedPnL),
                                     ("DailyPnL", sub.dailyPnL)):
                        if val is not None and val == val:  # skip NaN
                            row[tag] = {"value": str(round(val, 2)), "currency": "USD"}
                self._send(200, {"accounts": by_account,
                                 "managed": ib.managedAccounts(),
                                 "port": connected_port})
            elif self.path == "/positions":
                # the positions channel covers ALL accounts (the portfolio stream
                # is single-account only); market prices are enriched Node-side
                self._send(200, {"positions": merged_positions(), "port": connected_port})
            else:
                self._extra("GET")
        except Exception as e:  # noqa: BLE001
            try:
                ib.disconnect()
            except Exception:
                pass
            self._send(500, {"error": str(e)})

    def _extra(self, method):
        run = EXTRA.get((method, self.path.split("/")[1]))
        if run:
            run(self)
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self._allowed():
            self._extra("POST")

    def do_DELETE(self):
        if self._allowed():
            self._extra("DELETE")


# An add-on folder "private" next to this one may register more routes in EXTRA and
# change READONLY. It is not part of this project; without it this stays read-only.
_addon_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "private", "bridge.py")
if IB_INSTALLED and os.path.exists(_addon_path):
    _spec = importlib.util.spec_from_file_location("bridge_addon", _addon_path)
    _addon = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_addon)
    _addon.setup(sys.modules[__name__])

if __name__ == "__main__":
    # (skip HTTPServer's lookup of this computer's network name: it can take seconds)
    HTTPServer.server_bind = TCPServer.server_bind
    # single-threaded on purpose: serializes access to the IB client
    server = HTTPServer(("127.0.0.1", BRIDGE_PORT), Handler)
    mode = "read-only" if READONLY else "ORDERS ENABLED"
    if not IB_INSTALLED:
        mode = "off - ib_async is not installed; only needed for Interactive Brokers"
    print(f"[ibbridge] listening on http://127.0.0.1:{BRIDGE_PORT} ({mode})")
    server.serve_forever()
