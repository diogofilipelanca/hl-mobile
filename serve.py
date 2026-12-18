#!/usr/bin/env python3
"""Local server for HL Mobile. Open http://localhost:8080 in the phone's browser.

localhost counts as a secure context, so the service worker (offline mode) and
"Add to home screen" work without HTTPS.

This server also speaks the multiplayer bridge protocol on /relay (see
tools/bridge.py), so the game can join LAN and internet servers while the page
comes from here. Use --lan to serve other devices on the network too.
"""
import functools
import http.server
import os
import sys
from urllib.parse import urlparse

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tools'))
import bridge  # noqa: E402

PORT = 8080
BIND = '127.0.0.1'
ROOT = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[1:]
if '--lan' in args:
    BIND = '0.0.0.0'
    args.remove('--lan')
if args:
    PORT = int(args[0])


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.wasm': 'application/wasm',
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.webmanifest': 'application/manifest+json',
        '.pk3': 'application/octet-stream',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def do_GET(self):
        # /relay is the WebSocket<->UDP bridge for multiplayer; everything
        # else is the normal site.
        if urlparse(self.path).path == '/relay':
            bridge.serve_ws(self, self.path)
        else:
            super().do_GET()


if __name__ == '__main__':
    handler = functools.partial(Handler, directory=ROOT)
    with http.server.ThreadingHTTPServer((BIND, PORT), handler) as httpd:
        shown = 'localhost' if BIND == '127.0.0.1' else BIND
        print(f'HL Mobile: http://{shown}:{PORT}  (Ctrl+C para parar)')
        print(f'Multijogador: ws://{shown}:{PORT}/relay  (também serve de bridge)')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
