#!/usr/bin/env python3
"""Zero-dependency local HTTP server for the SOTA-Jieqi 2.0 offline webapp."""
import http.server
import os
import socketserver
import sys
import webbrowser

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.wasm': 'application/wasm',
        '.nnue': 'application/octet-stream',
        '.webmanifest': 'application/manifest+json',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.js': 'application/javascript',
        '.css': 'text/css',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


class ReusableTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


if __name__ == '__main__':
    os.chdir(ROOT)
    url = f'http://localhost:{PORT}'
    with ReusableTCPServer(('0.0.0.0', PORT), Handler) as httpd:
        print(f'SOTA-Jieqi 2.0 offline webapp serving on {url}')
        print('Press Ctrl+C to stop.')
        if os.environ.get('NO_OPEN') != '1':
            try:
                webbrowser.open(url)
            except Exception:
                pass
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\nStopped.')
