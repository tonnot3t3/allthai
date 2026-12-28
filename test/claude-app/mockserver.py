"""Static server for dist/claude + a tiny shared document store that stands in for the artifact's db.
GET  /__db/doc?path=a/b          → {"exists": bool, "data": {...}}
POST /__db/doc?path=a/b&uid=U    → body = JSON document (rejects writes for read-only uids)
GET  /__db/list?path=a           → [{"id":..., "data": {...}}]
GET  /__db/dump                  → whole store
GET  /__room/peers?room=R&peer=P&uid=U    → peers in room R (also P's heartbeat)
POST /__room/presence?room=R&peer=P&uid=U → body = P's whole presence object
POST /__room/leave?room=R&peer=P
"""
import json, os, sys, threading, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

ROOT = sys.argv[1]
PORT = int(sys.argv[2])
READONLY = {'u-viewer'}
STORE = {}
ROOMS = {}          # room -> {peer: {'uid', 'presence', 'seen'}}
LOCK = threading.Lock()


def room_rows(name):
    now = time.time()
    r = ROOMS.setdefault(name, {})
    for peer in [k for k, v in r.items() if now - v['seen'] > 3]:
        del r[peer]
    return [{'peer': k, 'uid': v['uid'], 'presence': v['presence']} for k, v in sorted(r.items())]


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == '/__db/doc':
            with LOCK:
                d = STORE.get(q['path'])
            return self._json(200, {'exists': d is not None, 'data': d})
        if u.path == '/__db/list':
            pre = q['path'] + '/'
            with LOCK:
                rows = [{'id': k[len(pre):], 'data': v} for k, v in sorted(STORE.items()) if k.startswith(pre) and '/' not in k[len(pre):]]
            return self._json(200, rows)
        if u.path == '/__room/peers':
            with LOCK:
                r = ROOMS.setdefault(q['room'], {})
                if q.get('peer') in r:
                    r[q['peer']]['seen'] = time.time()
                rows = room_rows(q['room'])
            return self._json(200, rows)
        if u.path == '/__db/dump':
            with LOCK:
                return self._json(200, STORE)
        return super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'{}')
        if u.path == '/__db/doc':
            if q.get('uid') in READONLY:
                return self._json(403, {'code': 'invalid_argument', 'message': 'read only'})
            with LOCK:
                STORE[q['path']] = body
            return self._json(200, {'ok': True})
        if u.path == '/__room/presence':
            with LOCK:
                ROOMS.setdefault(q['room'], {})[q['peer']] = {'uid': q.get('uid') or None, 'presence': body, 'seen': time.time()}
            return self._json(200, {'ok': True})
        if u.path == '/__room/leave':
            with LOCK:
                ROOMS.setdefault(q['room'], {}).pop(q['peer'], None)
            return self._json(200, {'ok': True})
        self.send_response(404); self.end_headers()


ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
