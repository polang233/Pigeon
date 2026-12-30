#!/usr/bin/env python3
"""仅在本机提供 web/ 示例。python3 tools/serve.py [端口]。不读取本机 Agent 或 Magpie。"""
import mimetypes
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

WEB = Path(__file__).resolve().parents[1] / 'web'
TYPES = {'.html', '.css', '.js', '.json', '.svg', '.png', '.jpg', '.webp', '.woff2'}


class Preview(BaseHTTPRequestHandler):
    def do_GET(self):
        self.serve_file(True)

    def do_HEAD(self):
        self.serve_file(False)

    def serve_file(self, with_body):
        try:
            name = unquote(urlsplit(self.path).path).lstrip('/') or 'index.html'
            file = (WEB / name).resolve()
            rel = file.relative_to(WEB)
            if (not file.is_file() or file.suffix.lower() not in TYPES
                    or rel.parts[0] in {'test', 'api'} or rel.parts[:2] == ('art', 'local')
                    or any(part.startswith('.') for part in rel.parts)):
                return self.send_error(404)
            data = file.read_bytes()
        except (ValueError, OSError, RuntimeError):
            return self.send_error(404)
        self.send_response(200)
        self.send_header('Content-Type', mimetypes.guess_type(file.name)[0] or 'application/octet-stream')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if with_body:
            self.wfile.write(data)

    def log_message(self, fmt, *args):
        if not self.path.startswith('/api/'):
            super().log_message(fmt, *args)


class Server(ThreadingHTTPServer):
    # 默认只排 5 个连接，页面一次要几十个脚本，偶尔会有一个被拒掉、整页空白
    request_queue_size = 128


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5189
    with Server(('127.0.0.1', port), Preview) as server:
        print(f'Pigeon 演示 http://127.0.0.1:{server.server_port}/?workspace=1', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
