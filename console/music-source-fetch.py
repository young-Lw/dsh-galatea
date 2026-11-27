"""Bounded anonymous music transport; signed addresses arrive only on stdin."""
import http.client
import ipaddress
import json
import re
import socket
import ssl
import sys
import time
import urllib.parse

API_LIMIT = 2 * 1024 * 1024
AUDIO_LIMIT = 32 * 1024 * 1024
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36'
ROUTES = {
    ('music.163.com', '/api/search/get'): ('POST', 'https://music.163.com/', 'application/x-www-form-urlencoded'),
    ('music.163.com', '/api/v3/song/detail'): ('POST', 'https://music.163.com/', 'application/x-www-form-urlencoded'),
    ('music.163.com', '/api/song/enhance/player/url/v1'): ('POST', 'https://music.163.com/', 'application/x-www-form-urlencoded'),
    ('u.y.qq.com', '/cgi-bin/musicu.fcg'): ('POST', 'https://y.qq.com/', 'application/json'),
    ('c.y.qq.com', '/splcloud/fcgi-bin/smartbox_new.fcg'): ('GET', 'https://y.qq.com/', None),
    ('api.bilibili.com', '/x/web-interface/search/type'): ('GET', 'https://www.bilibili.com/', None),
    ('api.bilibili.com', '/x/web-interface/view'): ('GET', 'https://www.bilibili.com/', None),
    ('api.bilibili.com', '/x/player/playurl'): ('GET', 'https://www.bilibili.com/', None),
}


class SourceError(Exception):
    pass


class RateLimited(SourceError):
    pass


def validate_request(payload):
    if not isinstance(payload, dict) or set(payload) - {'kind', 'url', 'method', 'body', 'headers'}:
        raise SourceError()
    raw = payload.get('url')
    if not isinstance(raw, str) or len(raw) > 8192 or re.search(r'[\x00-\x20\x7f\\]', raw):
        raise SourceError()
    u = urllib.parse.urlsplit(raw)
    if u.scheme != 'https' or u.username is not None or u.password is not None or u.fragment or u.port not in (None, 443):
        raise SourceError()
    host = u.hostname or ''
    kind = payload.get('kind')
    if kind == 'api':
        route = ROUTES.get((host, u.path))
        if not route:
            raise SourceError()
        method, referer, content_type = route
        if method == 'POST' and u.query:
            raise SourceError()
        limit = API_LIMIT
    elif kind == 'audio':
        if host == 'isure.stream.qqmusic.qq.com':
            referer = 'https://y.qq.com/'
            if not re.fullmatch(r'/M500[A-Za-z0-9]{14}\.mp3', u.path):
                raise SourceError()
        elif re.fullmatch(r'[a-z0-9-]+\.music\.126\.net', host):
            referer = 'https://music.163.com/'
        elif any(host.endswith('.' + domain) for domain in ('bilivideo.com', 'bilivideo.cn')):
            referer = 'https://www.bilibili.com/'
        else:
            raise SourceError()
        method, content_type, limit = 'GET', None, AUDIO_LIMIT
    else:
        raise SourceError()
    if payload.get('method', 'GET') != method:
        raise SourceError()
    body = payload.get('body')
    if method == 'GET':
        if body not in (None, ''):
            raise SourceError()
        encoded_body = None
    else:
        if not isinstance(body, str) or len(body.encode('utf-8')) > 16384:
            raise SourceError()
        encoded_body = body.encode('utf-8')
    supplied = payload.get('headers', {})
    if not isinstance(supplied, dict):
        raise SourceError()
    seen = set()
    for key, value in supplied.items():
        if not isinstance(key, str) or not isinstance(value, str):
            raise SourceError()
        name = key.lower()
        if name in seen or name not in ('referer', 'content-type'):
            raise SourceError()
        seen.add(name)
        if (name == 'referer' and value != referer) or (name == 'content-type' and value != content_type):
            raise SourceError()
    outgoing = {'User-Agent': UA, 'Accept-Encoding': 'identity', 'Connection': 'close', 'Referer': referer}
    if content_type:
        outgoing['Content-Type'] = content_type
    return u, method, outgoing, encoded_body, limit


def resolve_public(host, resolver=socket.getaddrinfo):
    addresses = resolver(host, 443, type=socket.SOCK_STREAM)
    if not addresses or len(addresses) > 64:
        raise SourceError()
    for row in addresses:
        address = ipaddress.ip_address(row[4][0])
        if not address.is_global or (getattr(address, 'ipv4_mapped', None) and not address.ipv4_mapped.is_global):
            raise SourceError()
    return sorted(addresses, key=lambda row: row[0] != socket.AF_INET)


def connect_pinned(host, addresses, timeout):
    family, socktype, proto, _, sockaddr = addresses[0]
    raw = socket.socket(family, socktype, proto)
    raw.settimeout(timeout)
    try:
        raw.connect(sockaddr)
        secured = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
    except Exception:
        raw.close()
        raise
    con = http.client.HTTPSConnection(host, 443, timeout=timeout)
    con.sock = secured
    return con


def read_response(response, connection, limit, deadline, kind):
    if response.status == 429:
        raise RateLimited()
    if response.status != 200:
        # Redirects are not followed, including redirects to an allowed host.
        raise SourceError()
    encoding = response.getheader('Content-Encoding', 'identity').lower()
    if encoding not in ('', 'identity'):
        raise SourceError()
    declared = response.getheader('Content-Length')
    if declared is not None:
        if not re.fullmatch(r'\d+', declared) or int(declared) > limit:
            raise SourceError()
        declared = int(declared)
    if kind == 'audio':
        mime = response.getheader('Content-Type', '').split(';', 1)[0].strip().lower()
        if mime and mime not in ('audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/aac', 'application/octet-stream', 'video/mp4'):
            raise SourceError()
    body, size = [], 0
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError()
        if connection.sock:
            connection.sock.settimeout(min(12, remaining))
        chunk = response.read(min(65536, limit + 1 - size))
        if not chunk:
            break
        body.append(chunk)
        size += len(chunk)
        if size > limit:
            raise SourceError()
    if not size or (declared is not None and declared != size):
        raise SourceError()
    return b''.join(body)


def fetch(payload):
    u, method, headers, body, limit = validate_request(payload)
    deadline = time.monotonic() + (48 if payload['kind'] == 'audio' else 22)
    addresses = resolve_public(u.hostname)
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError()
    connection = connect_pinned(u.hostname, addresses, min(12, remaining))
    try:
        connection.request(method, u.path + ('?' + u.query if u.query else ''), body=body, headers=headers)
        response = connection.getresponse()
        try:
            return read_response(response, connection, limit, deadline, payload['kind'])
        finally:
            response.close()
    finally:
        connection.close()


if __name__ == '__main__':
    try:
        data = sys.stdin.buffer.read(32769)
        if len(data) > 32768:
            raise SourceError()
        sys.stdout.buffer.write(fetch(json.loads(data.decode('utf-8'))))
    except RateLimited:
        sys.stderr.write('MUSIC_RATE_LIMITED\n')
        sys.exit(75)
    except (TimeoutError, socket.timeout):
        sys.stderr.write('MUSIC_SOURCE_TIMEOUT\n')
        sys.exit(74)
    except Exception:
        sys.stderr.write('MUSIC_SOURCE_UNAVAILABLE\n')
        sys.exit(1)
