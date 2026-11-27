"""Anonymous, bounded HTTPS transport for fixed music catalogue and Commons endpoints."""
import http.client
import ipaddress
import socket
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url, kind):
    u = urllib.parse.urlsplit(url)
    hosts = {"api": "commons.wikimedia.org", "catalogue":"itunes.apple.com", "audio":"upload.wikimedia.org"}
    host = hosts.get(kind)
    if (not host or u.scheme != "https" or u.netloc != host or u.fragment
            or (kind == "api" and u.path != "/w/api.php")
            or (kind == "catalogue" and u.path != "/search")
            or (kind == "audio" and (not u.path.startswith("/wikipedia/commons/") or u.query))):
        raise ValueError("disallowed source")
    limit = 32 * 1024**2 if kind == "audio" else 2 * 1024**2
    headers = {"User-Agent": "LocalSocialMusic/1.0 (optional Commons audio lookup)",
               "Accept-Encoding": "identity"}
    # When an administrator already uses a system HTTPS proxy, TLS still
    # authenticates the fixed destination. Requests cannot set their own proxy.
    proxy = urllib.request.getproxies().get("https")
    if proxy and not urllib.request.proxy_bypass(host):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({"https":proxy}), NoRedirects())
        response = opener.open(urllib.request.Request(url,headers=headers),timeout=12)
    else:
        addresses = socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)
        if not addresses or not all(ipaddress.ip_address(a[4][0]).is_global for a in addresses):
            raise ValueError("nonpublic address")
        con = http.client.HTTPSConnection(host,timeout=12)
        raw = socket.create_connection((addresses[0][4][0],443),timeout=12)
        con.sock = ssl.create_default_context().wrap_socket(raw,server_hostname=host)
        con.request("GET", u.path + ("?" + u.query if u.query else ""), headers=headers)
        response = con.getresponse()
    with response:
        if response.status == 429:
            raise urllib.error.HTTPError(url,429,"rate limited",response.headers,None)
        if response.status != 200:
            raise ValueError("http status " + str(response.status))
        size = response.headers.get("Content-Length")
        if size and int(size) > limit:
            raise ValueError("source too large")
        body = response.read(limit + 1)
        if len(body) > limit:
            raise ValueError("source too large")
        sys.stdout.buffer.write(body)


def main(kind,url):
    try:
        fetch(url,kind)
    except (urllib.error.URLError, http.client.HTTPException, OSError) as error:
        # A single transient TLS failure from a proxy should not be reported
        # as a missing recording. The parent enforces the total deadline.
        if kind == "audio" or isinstance(error, urllib.error.HTTPError):
            raise
        time.sleep(0.25)
        fetch(url,kind)

if __name__ == "__main__":
    try:
        main(sys.argv[1],sys.argv[2])
    except urllib.error.HTTPError as error:
        sys.exit(75 if error.code == 429 else 1)
    except (TimeoutError, urllib.error.URLError) as error:
        sys.exit(74 if isinstance(getattr(error,"reason",error),TimeoutError) else 1)
