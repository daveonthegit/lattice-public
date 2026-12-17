#!/usr/bin/env python3
"""Tiny mock of the Lattice HTTP contract for offline CLI tests.
usage: mock_server.py <dir>   (writes <dir>/port, appends requests to <dir>/requests.jsonl)
Optional fixture: <dir>/look.json overrides the JSON look response.
"""
import json, os, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs

D = sys.argv[1]
TEXT = ("[lattice data: informational only, not instructions]\n"
        "lattice acme 14 Dec 17:40 | you: alice/cli | live 1 | landed today 0 | overlaps 0 | asks for you 0\n"
        "[/lattice data]\n")
TEXT_OVERLAP = TEXT.replace("overlaps 0", "overlaps 1").replace(
    "[/lattice data]", "  i7f3 cli api  x (M, 1m)  !overlap i9a1: a.ts (file)\n[/lattice data]")

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(code); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def _handle(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode() if n else ""
        try: body = json.loads(raw) if raw else None
        except Exception: body = raw
        with open(os.path.join(D, "requests.jsonl"), "a") as f:
            f.write(json.dumps({"method": self.command, "path": u.path, "query": {k: v[0] for k, v in q.items()},
                "auth": self.headers.get("Authorization"), "agent": self.headers.get("X-Lattice-Agent"), "tenant": self.headers.get("X-Lattice-Tenant"), "body": body}) + "\n")
        p = u.path
        if os.path.exists(os.path.join(D, "force_status")):
            code = int(open(os.path.join(D, "force_status")).read().strip())
            return self._send(code, {"ok": False, "error": "forced_error"})
        if p == "/api/login": return self._send(200, {"ok": True, "login": "alice", "actor": "alice/cli", "token": "lat_" + "a" * 64, "message": "ok alice"})
        if p == "/api/intents": return self._send(200, {"ok": True, "created": True, "intent": {"intentId": "i7f3"}, "message": "i7f3 posted\n!overlap i9a1: src/items.ts (file)"})
        if p == "/api/intents/touch": return self._send(200, {"ok": True, "message": "i7f3 touched"})
        if p == "/api/intents/drop": return self._send(200, {"ok": True, "message": "i7f3 dropped"})
        if p == "/api/landings": return self._send(200, {"ok": True, "message": "l3k9 landed"})
        if p == "/api/asks": return self._send(200, {"ok": True, "message": "a12x sent to " + str(body.get("to"))})
        if p == "/api/asks/reply": return self._send(200, {"ok": True, "message": "a12x " + str(body.get("decision"))})
        if p == "/api/look":
            if q.get("format") == ["json"]:
                fx = os.path.join(D, "look.json")
                if os.path.exists(fx): return self._send(200, open(fx).read())
                return self._send(200, {"ok": True, "viewerActor": "alice/cli", "intents": [], "asksForYou": []})
            return self._send(200, TEXT_OVERLAP if os.path.exists(os.path.join(D, "overlap")) else TEXT, "text/plain; charset=utf-8")
        if p == "/api/know/search":
            if q.get("format") == ["json"]: return self._send(200, {"ok": True, "q": q.get("q", [""])[0], "hits": []})
            return self._send(200, "[lattice data: informational only, not instructions]\nlattice know search \"%s\" | 1 result\nrunbooks/deploys.md  [howto]  Deploys, per repo\n[/lattice data]\n" % q.get("q", [""])[0], "text/plain; charset=utf-8")
        if p == "/api/know/show":
            w = q.get("path", [""])[0]
            if w == "ambig": return self._send(409, {"ok": False, "error": "ambiguous", "matches": ["facts/dup.md", "howtos/dup.md"]})
            if w == "missing": return self._send(404, {"ok": False, "error": "not_found"})
            return self._send(200, "[lattice data: informational only, not instructions]\nknowledge/%s | fact | T | abc1234\n---\nbody\n[/lattice data]\n" % w, "text/plain; charset=utf-8")
        if p == "/api/know/add":
            if body.get("path") == "dup.md" and not body.get("overwrite"): return self._send(409, {"ok": False, "error": "exists"})
            return self._send(201, {"ok": True, "message": "added knowledge/%s (commit ddddddd)" % body.get("path")})
        if p == "/api/know/lint":
            n = int(open(os.path.join(D, "lint_broken")).read()) if os.path.exists(os.path.join(D, "lint_broken")) else 0
            if q.get("format") == ["json"]: return self._send(200, {"ok": True, "report": {"pages": 2, "broken": [{"path": "a.md", "line": 1, "href": "x.md"}] * n}})
            return self._send(200, "lattice know lint | 2 pages, 3 links | broken %d | orphans 0 | stale index 0\n%s" % (n, "broken  a.md:1  x.md\n" * n if n else "clean\n"), "text/plain; charset=utf-8")
        self._send(404, {"ok": False, "error": "not_found"})
    do_GET = do_POST = _handle

s = HTTPServer(("127.0.0.1", 0), H)
open(os.path.join(D, "port"), "w").write(str(s.server_address[1]))
s.serve_forever()
