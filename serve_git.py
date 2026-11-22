#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把本地裸仓库通过 git smart HTTP 暴露出来，供酒馆「安装扩展」用仓库链接安装。

用法:
    python3 serve_git.py [端口] [仓库根目录]

默认端口 8099，根目录为脚本同级的 repo/。
启动后安装地址形如: http://127.0.0.1:8099/baibai-a1111.git

只用标准库:直接用 subprocess 调 `git http-backend`，不依赖 cgi 模块
(Python 3.13 已移除 cgi)。
"""

import os
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

PROJECT_ROOT = Path(__file__).resolve().parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8099
REPO_ROOT = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else PROJECT_ROOT / 'repo'


def git_env(path_info: str, query: str, method: str, content_type: str, remote_addr: str,
            content_length: str, protocol: str) -> dict:
    env = {
        'GIT_PROJECT_ROOT': str(REPO_ROOT),
        'GIT_HTTP_EXPORT_ALL': '1',
        'PATH_INFO': path_info,
        'QUERY_STRING': query,
        'REQUEST_METHOD': method,
        'CONTENT_TYPE': content_type,
        'REMOTE_ADDR': remote_addr,
        'SERVER_PROTOCOL': protocol,
        'SERVER_NAME': '127.0.0.1',
        'SERVER_PORT': str(PORT),
        'GATEWAY_INTERFACE': 'CGI/1.1',
    }
    if content_length:
        env['CONTENT_LENGTH'] = content_length
    return env


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'git-smart-http'

    def log_message(self, fmt, *args):  # 安静一点，但保留错误
        if args and str(args[0]).startswith(('4', '5')):
            sys.stderr.write('%s - %s\n' % (self.address_string(), fmt % args))

    def _guard(self) -> bool:
        """只允许仓库目录内的路径，避免 .. 穿越。"""
        path = unquote(urlparse(self.path).path)
        parts = [p for p in path.split('/') if p not in ('', '.')]
        if '..' in parts or not parts:
            self.send_error(400, 'bad path')
            return False
        name = parts[0]
        if not (REPO_ROOT / name).exists():
            self.send_error(404, 'repository not found: %s' % name)
            return False
        return True

    def _run_backend(self, method: str) -> None:
        parsed = urlparse(self.path)
        path_info = unquote(parsed.path)
        query = parsed.query
        length = self.headers.get('Content-Length', '')
        body = self.rfile.read(int(length)) if length else b''

        env = git_env(path_info, query, method,
                      self.headers.get('Content-Type', ''),
                      self.client_address[0], length, self.request_version)
        try:
            proc = subprocess.run(['git', 'http-backend'], input=body, env=env,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        except FileNotFoundError:
            self.send_error(500, 'git not installed on this machine')
            return

        out = proc.stdout
        # CGI 输出:头部空行分隔,头部形如 "Status: 200 OK" / "Content-Type: ..."
        split = out.find(b'\r\n\r\n')
        sep = 4
        if split < 0:
            split = out.find(b'\n\n')
            sep = 2
        if split < 0:
            self.send_error(500, 'git http-backend produced no headers: %s'
                            % proc.stderr.decode('utf-8', 'replace')[:200])
            return

        head, payload = out[:split], out[split + sep:]
        status = 200
        headers = []
        for line in head.replace(b'\r\n', b'\n').split(b'\n'):
            if not line.strip():
                continue
            name, _, value = line.partition(b':')
            name_s, value_s = name.decode('latin-1').strip(), value.decode('latin-1').strip()
            if name_s.lower() == 'status':
                try:
                    status = int(value_s.split()[0])
                except (ValueError, IndexError):
                    status = 500
            else:
                headers.append((name_s, value_s))

        self.send_response(status)
        for name_s, value_s in headers:
            self.send_header(name_s, value_s)
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path in ('/', '/index.html'):
            body = ('git smart http ready\nrepos: %s\n'
                    % ', '.join(p.name for p in sorted(REPO_ROOT.glob('*.git')))).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if not self._guard():
            return
        self._run_backend('GET')

    def do_POST(self):
        if not self._guard():
            return
        self._run_backend('POST')


if __name__ == '__main__':
    if not REPO_ROOT.exists():
        sys.stderr.write('仓库根目录不存在: %s\n' % REPO_ROOT)
        raise SystemExit(1)
    repos = sorted(p.name for p in REPO_ROOT.glob('*.git'))
    print('serving %s' % REPO_ROOT)
    for name in repos:
        print('  install URL: http://127.0.0.1:%d/%s' % (PORT, name))
    ThreadingHTTPServer(('0.0.0.0', PORT), Handler).serve_forever()
