"""QQMusicApi QR parser with a bounded, pinned HTTPS executor. No credential IO.

SDK is external; only the administrator account manager starts this worker.
stdin/stdout are private IPC, never a browser response or model tool result.
"""
import asyncio
import base64
import copy
from dataclasses import replace
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import http.cookies
import importlib.util
import json
import pathlib
import re
import socket
import sys
import time
import urllib.parse


ERROR_CODES = {'MUSIC_LOGIN_UNAVAILABLE', 'MUSIC_LOGIN_DEPENDENCY', 'MUSIC_LOGIN_EXPIRED', 'MUSIC_RATE_LIMITED', 'MUSIC_LOGIN_REQUEST_REJECTED'}
LOGIN_STAGES = {'qr_request', 'qr_poll', 'check_sig', 'oauth_authorize', 'music_exchange', 'account_check'}
DIAGNOSTIC_VALUES = {
    'checkpoint': {'request_validated', 'response_headers', 'body_checked', 'callback_checked', 'code_parsed'},
    'failureKind': {'request_guard', 'network', 'response_guard', 'sdk_parse'},
    'responseKind': {'empty', 'html', 'json', 'other'},
    'callbackState': {'absent', 'expected', 'rejected'},
    'callbackReason': {'malformed_url', 'unexpected_route', 'scheme_mismatch', 'userinfo_present', 'invalid_port',
                       'port_mismatch', 'host_mismatch', 'path_mismatch', 'fragment_present', 'length_exceeded'},
    'oauthResult': {'single_code', 'missing_code', 'duplicate_code', 'explicit_scope_error', 'explicit_denial', 'other_error', 'unknown'},
}
STAGE_ROUTES = {
    'https://ssl.ptlogin2.qq.com/ptqrshow': 'qr_request',
    'https://ssl.ptlogin2.qq.com/ptqrlogin': 'qr_poll',
    'https://ssl.ptlogin2.graph.qq.com/check_sig': 'check_sig',
    'https://graph.qq.com/oauth2.0/authorize': 'oauth_authorize',
    'https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg': 'account_check',
}
DNS_HOST_LABEL = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?')
CALLBACK_PRESENCE_FIELDS = ('hasAuthorizationCode', 'hasOAuthError')
OAUTH_ERROR_FIELDS = {'error', 'error_code', 'error_description', 'error_uri'}
OAUTH_REDIRECT_STATUSES = {301, 302, 303, 307, 308}
# QQ Connect's published OAuth return codes relevant to the authorization step.
# Token exchange and unrelated API errors are deliberately left unmapped.
QQ_CONNECT_ERROR_GROUPS = {
    'invalid_request': {'100000', '100001', '100003', '100012', '100029', '110404', '110505'},
    'invalid_redirect': {'100010'},
    'invalid_application': {'100008', '100011', '100043', '110401', '110406'},
    'session_invalid': {'100034', '100035', '110509'},
    'signature_invalid': {'100044', '100046', '110507'},
    'permission_denied': {'100030', '100031', '100060', '110405'},
    'app_exchange_forbidden': {'100057'},
    'authorization_code_failed': {'100018', '110508'},
    'rate_limited': {'100062'},
    'service_error': {'100032', '110504'},
}
QQ_CONNECT_ERROR_CATEGORIES = {code: category for category, codes in QQ_CONNECT_ERROR_GROUPS.items() for code in codes}
QQ_CONNECT_CATEGORY_VALUES = set(QQ_CONNECT_ERROR_GROUPS) | {'unknown'}


def diagnostic_callback_host(value):
    if not isinstance(value, str) or not value.isascii() or len(value) > 254:
        return None
    host = value.lower()
    name = host.removesuffix('.')
    labels = name.split('.')
    if (len(name) > 253 or len(labels) < 2 or not all(DNS_HOST_LABEL.fullmatch(label) for label in labels)
            or labels[-1].isdigit() or re.fullmatch(r'0x[0-9a-f]*', labels[-1])):
        return None
    return host


def sanitize_diagnostic(value):
    if not isinstance(value, dict):
        return {}
    result = {key: item for key, item in value.items() if key in DIAGNOSTIC_VALUES and isinstance(item, str) and item in DIAGNOSTIC_VALUES[key]}
    if result.get('callbackState') != 'rejected':
        result.pop('callbackReason', None)
    else:
        host = diagnostic_callback_host(value.get('callbackHost'))
        if host is not None:
            result['callbackHost'] = host
        for key in CALLBACK_PRESENCE_FIELDS:
            if type(value.get(key)) is bool:
                result[key] = value[key]
    if type(value.get('httpStatus')) is int and 100 <= value['httpStatus'] <= 599:
        result['httpStatus'] = value['httpStatus']
    category = value.get('qqConnectFailure')
    if (isinstance(category, str) and category in QQ_CONNECT_CATEGORY_VALUES
            and result.get('callbackReason') == 'host_mismatch' and result.get('callbackHost') == 'graph.qq.com'
            and result.get('hasOAuthError') is True and result.get('hasAuthorizationCode') is False
            and result.get('httpStatus') in OAUTH_REDIRECT_STATUSES):
        result['qqConnectFailure'] = category
    return result


class BridgeError(Exception):
    def __init__(self, code='MUSIC_LOGIN_UNAVAILABLE', stage=None, diagnostic=None):
        self.code = code if isinstance(code, str) and code in ERROR_CODES else 'MUSIC_LOGIN_UNAVAILABLE'
        self.stage = stage if isinstance(stage, str) and stage in LOGIN_STAGES else None
        self.diagnostic = sanitize_diagnostic(diagnostic) if self.stage == 'oauth_authorize' else {}
        super().__init__(self.code)


class LoginDiagnostic:
    """Retain bounded diagnostics, including a rejected callback's redacted shape."""
    def __init__(self):
        self.stage = None
        self.detail = {}

    def mark(self, stage):
        if stage != self.stage:
            self.detail = {}
        self.stage = stage if stage in LOGIN_STAGES else None

    def update(self, **detail):
        if self.stage == 'oauth_authorize':
            if 'callbackState' in detail:
                for key in ('callbackHost', *CALLBACK_PRESENCE_FIELDS, 'qqConnectFailure'):
                    self.detail.pop(key, None)
            self.detail.update(sanitize_diagnostic(detail))


def safe_error(exc, stage=None, diagnostic=None):
    if isinstance(exc, BridgeError):
        return BridgeError(exc.code, stage or exc.stage, diagnostic if diagnostic is not None else exc.diagnostic)
    if isinstance(exc, ModuleNotFoundError):
        return BridgeError('MUSIC_LOGIN_DEPENDENCY', stage, diagnostic)
    name = type(exc).__name__
    code = 'MUSIC_LOGIN_EXPIRED' if name in {'LoginAuthExpiredError', 'CredentialExpiredError'} else 'MUSIC_RATE_LIMITED' if name in {'LoginRateLimitError', 'RatelimitedError'} else 'MUSIC_LOGIN_UNAVAILABLE'
    return BridgeError(code, stage, diagnostic)


def error_result(exc):
    error = safe_error(exc)
    return {'error': error.code, **({'stage': error.stage} if error.stage else {}), **({'diagnostic': error.diagnostic} if error.diagnostic else {})}


API = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
STRINGS = {'openid', 'refresh_token', 'access_token', 'musickey', 'unionid', 'str_musicid', 'refresh_key', 'encrypt_uin'}
INTEGERS = {'expired_at', 'musicid', 'musickey_create_time', 'key_expires_in', 'first_login', 'bind_account_type', 'need_refresh_key_in', 'login_type'}
ANON_COMM = {'ct': 24, 'cv': 4747474, 'format': 'json', 'uin': 0, 'g_tk': 5381, 'platform': 'yqq.json'}
ROUTES = {
    'https://ssl.ptlogin2.qq.com/ptqrshow': ('GET', 'https://xui.ptlogin2.qq.com/'),
    'https://ssl.ptlogin2.qq.com/ptqrlogin': ('GET', 'https://xui.ptlogin2.qq.com/'),
    'https://ssl.ptlogin2.graph.qq.com/check_sig': ('GET', 'https://xui.ptlogin2.qq.com/'),
    'https://graph.qq.com/oauth2.0/authorize': ('POST', None),
    'https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg': ('GET', None),
    API: ('POST', 'https://y.qq.com/'),
}
COOKIE_NAMES = {'qrsig', 'p_skey', 'p_uin', 'pt4_token', 'ptcz', 'uin', 'skey', 'qqmusic_uin', 'qm_keyst', 'qqmusic_key'}
QQ_AUTHORIZE_COOKIES = {'p_skey', 'p_uin', 'pt4_token', 'ptcz', 'uin', 'skey'}
REDIRECT_RESPONSE = {'https://ssl.ptlogin2.graph.qq.com/check_sig', 'https://graph.qq.com/oauth2.0/authorize'}
COOKIE_TOKEN = re.compile(r'^[A-Za-z0-9*._~+/=:%!$@?-]{1,4096}$')


def reject():
    raise BridgeError('MUSIC_LOGIN_REQUEST_REJECTED')


def credential_value(value):
    if not isinstance(value, dict) or set(value) - STRINGS - INTEGERS or len(json.dumps(value)) > 16384:
        reject()
    for key, item in value.items():
        if key in STRINGS and (not isinstance(item, str) or len(item) > 4096 or re.search(r'[\x00-\x20\x7f;,"\\]', item)):
            reject()
        if key in INTEGERS and (type(item) is not int or item < 0 or item > 9007199254740991):
            reject()
    if not value.get('musickey') or type(value.get('musicid')) is not int or value['musicid'] <= 0 or value.get('login_type') != 2:
        reject()
    if value.get('str_musicid') and not re.fullmatch(r'\d{1,16}', value['str_musicid']):
        reject()
    if not COOKIE_TOKEN.fullmatch(value['musickey']):
        reject()
    return copy.deepcopy(value)


def source_body(value):
    if not isinstance(value, dict) or set(value) != {'comm', 'req_0'} or value['comm'] != ANON_COMM:
        reject()
    if any(type(value['comm'][k]) is not type(v) for k, v in ANON_COMM.items()):
        reject()
    req = value['req_0']
    if not isinstance(req, dict) or set(req) != {'module', 'method', 'param'} or not isinstance(req['param'], dict):
        reject()
    p, pair = req['param'], (req['module'], req['method'])
    mid = lambda x: isinstance(x, str) and re.fullmatch(r'[A-Za-z0-9]{14}', x)
    allowed = False
    if pair == ('music.trackInfo.UniformRuleCtrl', 'CgiGetTrackInfo'):
        allowed = (set(p) == {'ctx', 'client', 'mids', 'types', 'modify_stamp'} and type(p['ctx']) is int and p['ctx'] == 0 and type(p['client']) is int and p['client'] == 1
                   and isinstance(p['mids'], list) and 1 <= len(p['mids']) <= 5 and all(mid(x) for x in p['mids'])
                   and all(isinstance(p[k], list) and len(p[k]) == len(p['mids']) and all(type(v) is int and v == 0 for v in p[k]) for k in ('types', 'modify_stamp')))
    elif pair == ('music.musichallSong.OtherVersionServer', 'GetOtherVersionSongs'):
        allowed = set(p) == {'songmid'} and mid(p['songmid'])
    elif pair == ('music.vkey.GetVkey', 'UrlGetVkey'):
        allowed = (set(p) == {'uin', 'filename', 'guid', 'songmid', 'songtype', 'ctx'} and p['uin'] == '0' and p['guid'] == '9029678333' and type(p['ctx']) is int and p['ctx'] == 0
                   and isinstance(p['songmid'], list) and len(p['songmid']) == 1 and mid(p['songmid'][0]) and p['songtype'] == [0] and type(p['songtype'][0]) is int
                   and isinstance(p['filename'], list) and len(p['filename']) == 1 and isinstance(p['filename'][0], str) and re.fullmatch(r'M500[A-Za-z0-9]{14}\.mp3', p['filename'][0]))
    if not allowed:
        reject()
    return copy.deepcopy(value)


def session_value(value, now=None):
    now = int(time.time() * 1000) if now is None else now
    if (not isinstance(value, dict) or set(value) != {'version', 'qrsig', 'expiresAt'} or value['version'] != 1
            or not isinstance(value['qrsig'], str) or not re.fullmatch(r'[A-Za-z0-9*._~+/=-]{16,1024}', value['qrsig'])
            or type(value['expiresAt']) is not int or value['expiresAt'] > now + 181000):
        reject()
    return value


def profile_cookies(value):
    cred = credential_value(value)
    identity = cred.get('str_musicid') or str(cred['musicid'])
    return {'uin': identity, 'qqmusic_uin': identity, 'qm_keyst': cred['musickey'], 'qqmusic_key': cred['musickey']}


def with_identity(body, value):
    body, cred = source_body(body), credential_value(value)
    from qqmusic_api.core.versioning import DEFAULT_VERSION_POLICY
    from qqmusic_api.models.request import Credential
    token = DEFAULT_VERSION_POLICY.get_g_tk(Credential.model_validate(cred))
    body['comm'].update(uin=cred['musicid'], g_tk=token, g_tk_new_20200303=token)
    if body['req_0']['method'] == 'UrlGetVkey':
        body['req_0']['param']['uin'] = str(cred['musicid'])
    return body


def validate_route(method, url, params, data, cookies):
    if url not in ROUTES or method != ROUTES[url][0] or not isinstance(params, dict) or not isinstance(cookies, dict):
        reject()
    for key, value in {**params, **(data if isinstance(data, dict) else {})}.items():
        if not isinstance(key, str) or len(key) > 64 or not isinstance(value, (str, int)) or isinstance(value, bool) or len(str(value)) > 4096 or re.search(r'[\x00-\x1f\x7f]', str(value)):
            reject()
    for key, value in cookies.items():
        if key not in COOKIE_NAMES or not isinstance(value, str) or not COOKIE_TOKEN.fullmatch(value):
            reject()
    if url.endswith('/ptqrshow'):
        if cookies or params.get('appid') != '716027609' or params.get('pt_3rd_aid') != '100497308':
            reject()
    elif url.endswith('/ptqrlogin'):
        if set(cookies) != {'qrsig'} or params.get('u1') != 'https://graph.qq.com/oauth2.0/login_jump' or params.get('aid') != '716027609':
            reject()
    elif url.endswith('/check_sig'):
        if cookies or params.get('s_url') != 'https://graph.qq.com/oauth2.0/login_jump' or params.get('aid') != '716027609' or not re.fullmatch(r'\d{4,16}', str(params.get('uin', ''))):
            reject()
    elif url.endswith('/authorize'):
        if params or not isinstance(data, dict) or data.get('client_id') != '100497308' or data.get('redirect_uri') != 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/' or data.get('response_type') != 'code' or data.get('scope') != 'get_user_info' or not cookies.get('p_skey'):
            reject()
        if set(cookies) - QQ_AUTHORIZE_COOKIES:
            reject()
    elif url.endswith('/fcg_get_profile_homepage.fcg'):
        if set(cookies) != {'uin', 'qqmusic_uin', 'qm_keyst', 'qqmusic_key'} or str(params.get('userid')) != cookies['uin'] or str(params.get('loginUin')) != cookies['uin']:
            reject()
    elif params or set(cookies) - {'uin', 'qqmusic_uin', 'qm_keyst', 'qqmusic_key'}:
        reject()
    if method == 'GET' and data is not None:
        reject()


def classify_callback(location, url):
    """Report the first failed check in the existing callback predicate."""
    if not location:
        return 'absent', None
    try:
        parsed = urllib.parse.urlsplit(location)
    except (ValueError, TypeError):
        return 'rejected', 'malformed_url'
    if url not in REDIRECT_RESPONSE:
        return 'rejected', 'unexpected_route'
    if parsed.scheme != 'https':
        return 'rejected', 'scheme_mismatch'
    if parsed.username or parsed.password:
        return 'rejected', 'userinfo_present'
    try:
        if parsed.port not in (None, 443):
            return 'rejected', 'port_mismatch'
    except ValueError:
        return 'rejected', 'invalid_port'
    expected_host, expected_path = ('y.qq.com', '/portal/wx_redirect.html') if url.endswith('/authorize') else ('graph.qq.com', '/oauth2.0/login_jump')
    if parsed.hostname != expected_host:
        return 'rejected', 'host_mismatch'
    if parsed.path != expected_path:
        return 'rejected', 'path_mismatch'
    if parsed.fragment:
        return 'rejected', 'fragment_present'
    if len(location) > 4096:
        return 'rejected', 'length_exceeded'
    return 'expected', None


def callback_state(location, url):
    return classify_callback(location, url)[0]


def qq_connect_error_category(keys, parts):
    error_parts = [part for key, part in zip(keys, parts) if key in {'error', 'error_code'}]
    if len(error_parts) != 1:
        return 'unknown'
    raw = error_parts[0].partition('=')[2]
    # Six ASCII digits or their percent-encoded form. Free-form values stay opaque.
    if not re.fullmatch(r'(?:[0-9]|%3[0-9]){6}', raw):
        return 'unknown'
    return QQ_CONNECT_ERROR_CATEGORIES.get(urllib.parse.unquote(raw), 'unknown')


def callback_diagnostic(location, url, http_status):
    state, reason = classify_callback(location, url)
    detail = {'callbackState': state, 'callbackReason': reason}
    if (url != 'https://graph.qq.com/oauth2.0/authorize' or state != 'rejected'
            or not isinstance(location, str) or len(location) > 4096 or reason == 'malformed_url'):
        return detail
    parsed = urllib.parse.urlsplit(location)
    host = diagnostic_callback_host(parsed.hostname)
    if host is not None:
        detail['callbackHost'] = host
    parts = parsed.query.split('&')
    if len(parts) <= 32:
        try:
            # Read parameter names only. A blank field still counts as present.
            keys = [urllib.parse.unquote_plus(part.partition('=')[0], errors='strict') for part in parts]
        except UnicodeError:
            return detail
        detail['hasAuthorizationCode'] = 'code' in keys
        detail['hasOAuthError'] = not OAUTH_ERROR_FIELDS.isdisjoint(keys)
        if (reason == 'host_mismatch' and host == 'graph.qq.com' and http_status in OAUTH_REDIRECT_STATUSES
                and parsed.username is None and not parsed.fragment
                and detail['hasOAuthError'] and not detail['hasAuthorizationCode']):
            detail['qqConnectFailure'] = qq_connect_error_category(keys, parts)
    return detail


def explicit_oauth_error(values):
    # Only explicit protocol fields. HTML prose, numeric business codes and
    # error_description must never be guessed into a scope rejection.
    error = values.get('error')
    if error == 'invalid_scope':
        return 'explicit_scope_error'
    if error == 'access_denied':
        return 'explicit_denial'
    if (isinstance(error, (str, int)) and error not in ('', 0)) or (type(values.get('error_code')) is int and values['error_code'] != 0):
        return 'other_error'
    return None


def describe_oauth_response(diagnostic, content, location, content_type=''):
    if diagnostic.stage != 'oauth_authorize':
        return
    stripped = content.strip()
    kind, value = 'other', None
    if not stripped:
        kind = 'empty'
    elif content_type.split(';', 1)[0].strip().lower() == 'text/html' or stripped[:20].lower().startswith((b'<html', b'<!doctype html')):
        kind = 'html'
    else:
        try:
            value = json.loads(content)
            kind = 'json'
        except (ValueError, UnicodeError):
            pass
    result = explicit_oauth_error(value) if isinstance(value, dict) else None
    if callback_state(location, 'https://graph.qq.com/oauth2.0/authorize') == 'expected':
        try:
            pairs = urllib.parse.parse_qsl(urllib.parse.urlsplit(location).query, keep_blank_values=True, max_num_fields=32)
            codes = [item for key, item in pairs if key == 'code']
            errors = [item for key, item in pairs if key == 'error']
            # Duplicate error fields are ambiguous; no scope/denial inference.
            result = explicit_oauth_error({'error': errors[0]}) if len(errors) == 1 else None
            result = result or ('duplicate_code' if len(codes) > 1 else 'single_code' if len(codes) == 1 and re.fullmatch(r'[A-Za-z0-9_-]{8,1024}', codes[0]) else 'missing_code')
        except ValueError:
            result = 'unknown'
    diagnostic.update(responseKind=kind, oauthResult=result or 'unknown')


def normalize_oauth_callback(result, diagnostic):
    """Validate the literal code, then adapt only SDK's in-memory parser input.

    No callback request, SDK patch, percent decoding of codes or additional
    permission. Unknown parameters cannot supply the authorization code.
    """
    location = result.headers.get('Location', '')
    if not location:
        return result
    diagnostic.update(failureKind='response_guard')
    if callback_state(location, 'https://graph.qq.com/oauth2.0/authorize') != 'expected':
        raise BridgeError()
    try:
        query = urllib.parse.urlsplit(location).query
        pairs = urllib.parse.parse_qsl(query, keep_blank_values=True, max_num_fields=32)
    except ValueError:
        diagnostic.update(oauthResult='unknown')
        raise BridgeError() from None
    codes = [value for key, value in pairs if key == 'code']
    errors = [key for key, _ in pairs if key in {'error', 'error_code', 'error_description', 'error_uri'}]
    if len(codes) > 1:
        diagnostic.update(oauthResult='duplicate_code')
        raise BridgeError()
    if errors:
        # Even an empty error field or error+code is an ambiguous grant.
        if diagnostic.detail.get('oauthResult') not in {'explicit_scope_error', 'explicit_denial'}:
            diagnostic.update(oauthResult='other_error')
        raise BridgeError()
    literal_codes = [part[5:] for part in query.split('&') if part.startswith('code=')]
    if len(codes) != 1 or len(literal_codes) != 1 or codes[0] != literal_codes[0] or not re.fullmatch(r'[A-Za-z0-9_-]{8,1024}', literal_codes[0]):
        diagnostic.update(oauthResult='missing_code')
        raise BridgeError()
    # The upstream regex requires a trailing '&' and can otherwise match an
    # unrelated key ending in 'code'. Feed only the validated literal grant.
    headers = {**result.headers, 'Location': 'https://y.qq.com/portal/wx_redirect.html?code=' + literal_codes[0] + '&'}
    diagnostic.update(checkpoint='code_parsed', oauthResult='single_code')
    return replace(result, headers=headers)


def read_bounded(response, connection, url, deadline, limit, diagnostic=None):
    diagnostic = diagnostic or LoginDiagnostic()
    diagnostic.update(failureKind='response_guard')
    if response.status == 429:
        raise BridgeError('MUSIC_RATE_LIMITED')
    if response.status != 200 and not (response.status == 302 and url in REDIRECT_RESPONSE):
        raise BridgeError()
    if response.getheader('Content-Encoding', 'identity').lower() not in ('', 'identity'):
        raise BridgeError()
    length = response.getheader('Content-Length')
    if length is not None and (not re.fullmatch(r'\d+', length) or int(length) > limit):
        raise BridgeError()
    chunks, size = [], 0
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            diagnostic.update(failureKind='network')
            raise TimeoutError()
        diagnostic.update(failureKind='network')
        if connection.sock:
            connection.sock.settimeout(min(10, remaining))
        chunk = response.read(min(65536, limit + 1 - size))
        diagnostic.update(failureKind='response_guard')
        if not chunk:
            break
        size += len(chunk)
        if size > limit:
            raise BridgeError()
        chunks.append(chunk)
    if length is not None and int(length) != size:
        raise BridgeError()
    return b''.join(chunks)


def cookie_expired(cookie, now):
    max_age = cookie['max-age']
    if re.fullmatch(r'-?[0-9]+', max_age):
        return max_age.startswith('-') or not max_age.strip('0')
    if cookie['expires']:
        try:
            expires = parsedate_to_datetime(cookie['expires'])
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=timezone.utc)
            return expires <= now
        except (ValueError, TypeError, OverflowError):
            pass
    return False


def select_authorize_cookies(headers):
    """Project check_sig Set-Cookie headers to the fixed HTTPS authorize request."""
    target_path = '/oauth2.0/authorize'
    now = datetime.now(timezone.utc)
    applicable = {}
    for key, raw in headers:
        if key.lower() != 'set-cookie':
            continue
        jar = http.cookies.SimpleCookie()
        jar.load(raw)
        for name, cookie in jar.items():
            # Only these explicit domains cover both fixed hosts. Host-only
            # cookies from ssl.ptlogin2.graph.qq.com cannot cross to graph.qq.com.
            domain = cookie['domain'].lower().removeprefix('.')
            if name not in QQ_AUTHORIZE_COOKIES or domain not in {'graph.qq.com', 'qq.com'}:
                continue
            path = cookie['path'] if cookie['path'].startswith('/') else '/'  # Default for /check_sig.
            prefix = path if path.endswith('/') else path + '/'
            if target_path != path and not target_path.startswith(prefix):
                continue
            identity = (name, domain, path)
            if cookie_expired(cookie, now) or not COOKIE_TOKEN.fullmatch(cookie.value):
                applicable.pop(identity, None)
            else:
                applicable[identity] = cookie.value

    by_name = {}
    for (name, _, path), value in applicable.items():
        by_name.setdefault(name, []).append((len(path), value))
    selected = {}
    for name, candidates in by_name.items():
        longest = max(length for length, _ in candidates)
        values = {value for length, value in candidates if length == longest}
        # The SDK takes one value per name. Do not guess between equally scoped values.
        if len(values) == 1:
            selected[name] = values.pop()
    return selected


class PinnedHTTP:
    def __init__(self, diagnostic=None):
        spec = importlib.util.spec_from_file_location('music_anonymous_transport', pathlib.Path(__file__).with_name('music-source-fetch.py'))
        self.net = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.net)
        self.deadline, self.count = time.monotonic() + 45, 0
        self.diagnostic = diagnostic or LoginDiagnostic()

    def request(self, method, url, *, params=None, data=None, cookies=None, json_body=None):
        if url in STAGE_ROUTES:
            self.diagnostic.mark(STAGE_ROUTES[url])
        self.diagnostic.update(failureKind='request_guard')
        params, cookies = params or {}, cookies or {}
        validate_route(method, url, params, data, cookies)
        self.count += 1
        if self.count > 5 or time.monotonic() >= self.deadline:
            raise BridgeError()
        u = urllib.parse.urlsplit(url)
        encoded = None
        headers = {'User-Agent': self.net.UA, 'Accept-Encoding': 'identity', 'Connection': 'close'}
        if ROUTES[url][1]:
            headers['Referer'] = ROUTES[url][1]
        if json_body is not None:
            if url != API or data is not None:
                reject()
            encoded = json.dumps(json_body, ensure_ascii=False).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        elif data is not None:
            if not isinstance(data, dict):
                reject()
            encoded = urllib.parse.urlencode(data).encode('ascii')
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
        if encoded is not None and len(encoded) > 32768:
            reject()
        if cookies:
            headers['Cookie'] = '; '.join(k + '=' + v for k, v in cookies.items())
        self.diagnostic.update(checkpoint='request_validated', failureKind='network')
        try:
            addresses = self.net.resolve_public(u.hostname)
        except self.net.SourceError:
            self.diagnostic.update(failureKind='request_guard')
            raise
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError()
        connection = self.net.connect_pinned(u.hostname, addresses, min(10, left))
        try:
            target = u.path + ('?' + urllib.parse.urlencode(params) if params else '')
            connection.request(method, target, body=encoded, headers=headers)
            response = connection.getresponse()
            try:
                location = response.getheader('Location', '')
                callback = callback_diagnostic(location, url, response.status)
                self.diagnostic.update(checkpoint='response_headers', httpStatus=response.status, failureKind='response_guard',
                                       **callback)
                mime = response.getheader('Content-Type', '').split(';', 1)[0].strip().lower()
                self.diagnostic.update(responseKind='html' if mime == 'text/html' else 'json' if mime == 'application/json' else 'other')
                content = read_bounded(response, connection, url, self.deadline, 128 * 1024 if url.endswith('/ptqrshow') else 2 * 1024 * 1024, self.diagnostic)
                self.diagnostic.update(checkpoint='body_checked')
                describe_oauth_response(self.diagnostic, content, location, mime)
                if url == 'https://ssl.ptlogin2.graph.qq.com/check_sig':
                    selected = select_authorize_cookies(response.getheaders())
                else:
                    selected = {}
                    for key, raw in response.getheaders():
                        if key.lower() != 'set-cookie':
                            continue
                        jar = http.cookies.SimpleCookie()
                        jar.load(raw)
                        for name, value in jar.items():
                            if name in COOKIE_NAMES and COOKIE_TOKEN.fullmatch(value.value):
                                selected[name] = value.value
                if callback['callbackState'] == 'rejected':
                    reject()
                self.diagnostic.update(checkpoint='callback_checked', failureKind='sdk_parse')
                from qqmusic_api.core.response import RawPayload
                # Location is only parsed by SDK; this transport never follows it.
                return RawPayload(response.status, url, {'Location': location}, selected, content, content.decode('utf-8', errors='replace'))
            finally:
                response.close()
        finally:
            connection.close()


class LoginExecutor:
    """SDK protocol adapter without Client/device-store/browser-cookie side effects."""
    def __init__(self, http, diagnostic=None):
        from qqmusic_api.models.request import Credential
        from qqmusic_api.core.versioning import Platform, DEFAULT_VERSION_POLICY
        self.credential, self.platform, self.version_policy = Credential(), Platform.WEB, DEFAULT_VERSION_POLICY
        self.http = http
        self.diagnostic = diagnostic or LoginDiagnostic()
        if isinstance(http, PinnedHTTP):
            http.diagnostic = self.diagnostic

    async def execute(self, request):
        from qqmusic_api.core.request import HttpRequest, CgiRequest
        from qqmusic_api.core.response import parse_cgi_item
        if isinstance(request, HttpRequest):
            self.diagnostic.mark(STAGE_ROUTES.get(request.url))
            self.diagnostic.update(failureKind='request_guard')
            if set(request.kwargs or {}) - {'allow_redirects'} or request.json is not None or request.response_model is not None:
                reject()
            if request.kwargs and request.kwargs.get('allow_redirects') is not False:
                reject()
            cookies = dict(request.cookies or {})
            data = request.data
            if request.credential and request.credential.is_valid():
                if not request.url.endswith('/fcg_get_profile_homepage.fcg'):
                    reject()
                cookies = profile_cookies(request.credential.model_dump())
            if request.url.endswith('/authorize'):
                cookies = {k: v for k, v in cookies.items() if k in QQ_AUTHORIZE_COOKIES}
                # SDK defaults include app friends; this bridge needs identity
                # only. Platform refusal must fail, never retry with more scope.
                if not isinstance(data, dict) or data.get('scope') not in ('get_user_info', 'get_user_info,get_app_friends'):
                    reject()
                data = {**data, 'scope': 'get_user_info'}
            self.diagnostic.update(failureKind='network')
            result = self.http.request(request.method, request.url, params=dict(request.params or {}), data=data, cookies=cookies)
            self.diagnostic.update(failureKind='sdk_parse')
            if self.diagnostic.stage == 'oauth_authorize' and not isinstance(self.http, PinnedHTTP):
                location = result.headers.get('Location', '')
                self.diagnostic.update(httpStatus=result.status_code, **callback_diagnostic(location, request.url, result.status_code))
                describe_oauth_response(self.diagnostic, result.content, location, result.headers.get('Content-Type', ''))
            if self.diagnostic.stage == 'oauth_authorize':
                result = normalize_oauth_callback(result, self.diagnostic)
                self.diagnostic.update(failureKind='sdk_parse')
            if request.raw:
                return result
            decoded = result.json()
            if not isinstance(decoded, dict) or type(decoded.get('code')) is not int:
                raise BridgeError()
            if decoded['code'] in (2001, 104604):
                raise BridgeError('MUSIC_RATE_LIMITED')
            return decoded
        if isinstance(request, CgiRequest) and (request.module, request.method) == ('QQConnectLogin.LoginServer', 'QQLogin'):
            self.diagnostic.mark('music_exchange')
        if not isinstance(request, CgiRequest) or (request.module, request.method) != ('QQConnectLogin.LoginServer', 'QQLogin') or request.comm != {'tmeLoginType': 2} or request.credential or request.sign:
            reject()
        if set(request.param) != {'code'} or not isinstance(request.param['code'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,1024}', request.param['code']):
            reject()
        body = {'comm': {**ANON_COMM, 'tmeLoginType': 2}, 'req_0': {'module': request.module, 'method': request.method, 'param': request.param}}
        data = self.http.request('POST', API, json_body=body).json()
        if not isinstance(data, dict) or data.get('code') != 0 or not isinstance(data.get('req_0'), dict):
            raise BridgeError()
        return parse_cgi_item(data['req_0'], allow_error_codes=request.allow_error_codes, parse_on_allow=request.parse_on_allow, response_model=request.response_model)


async def handle(payload, http=None):
    diagnostic = LoginDiagnostic()
    try:
        return await _handle(payload, http, diagnostic)
    except Exception as exc:
        # Includes SDK parsing between HTTP calls. Do not attach the original
        # exception, body, URL, token or request to the IPC error. Only bounded
        # HTTP status and the fixed diagnostics schema may cross this boundary.
        raise safe_error(exc, diagnostic.stage, diagnostic.detail) from None


async def _handle(payload, http, diagnostic):
    if not isinstance(payload, dict) or payload.get('action') not in {'start', 'poll', 'check', 'request'}:
        reject()
    action = payload['action']
    required = {'start': {'action'}, 'poll': {'action', 'session'}, 'check': {'action', 'credential'}, 'request': {'action', 'credential', 'body'}}[action]
    if set(payload) != required:
        reject()
    diagnostic.mark({'start': 'qr_request', 'poll': 'qr_poll', 'check': 'account_check'}.get(action))
    from qqmusic_api.modules.login import LoginApi
    from qqmusic_api.models.login import QR, QRLoginType, QRCodeLoginEvents
    from qqmusic_api.models.request import Credential
    http = http or PinnedHTTP(diagnostic)
    api = LoginApi(LoginExecutor(http, diagnostic))
    if action == 'start':
        qr = await api.get_qrcode(QRLoginType.QQ)
        if qr.mimetype != 'image/png' or len(qr.data) > 128 * 1024 or not qr.data.startswith(b'\x89PNG\r\n\x1a\n'):
            raise BridgeError()
        session = session_value({'version': 1, 'qrsig': qr.identifier, 'expiresAt': int(time.time() * 1000) + 180000})
        return {'session': session, 'qrPng': base64.b64encode(qr.data).decode('ascii')}
    if action == 'poll':
        session = session_value(payload['session'])
        if session['expiresAt'] <= int(time.time() * 1000):
            return {'state': 'expired'}
        result = await api.check_qrcode(QR(b'', QRLoginType.QQ, 'image/png', session['qrsig']))
        if result.event == QRCodeLoginEvents.DONE:
            if result.credential is None:
                raise BridgeError()
            return {'state': 'authorized', 'credential': credential_value(result.credential.model_dump())}
        mapping = {QRCodeLoginEvents.SCAN: 'waiting', QRCodeLoginEvents.CONF: 'confirm', QRCodeLoginEvents.TIMEOUT: 'expired', QRCodeLoginEvents.REFUSE: 'expired'}
        if result.event not in mapping:
            raise BridgeError()
        return {'state': mapping[result.event]}
    credential = credential_value(payload['credential'])
    if action == 'check':
        return {'state': 'expired' if await api.check_expired(Credential.model_validate(credential)) else 'connected'}
    data = http.request('POST', API, json_body=with_identity(payload['body'], credential), cookies=profile_cookies(credential)).json()
    if not isinstance(data, dict):
        raise BridgeError()
    if data.get('code') in (1000, 104400, 104401) or (isinstance(data.get('req_0'), dict) and data['req_0'].get('code') in (1000, 104400, 104401)):
        raise BridgeError('MUSIC_LOGIN_EXPIRED')
    return {'data': data}


def main():
    try:
        data = sys.stdin.buffer.read(65537)
        if len(data) > 65536:
            reject()
        result = asyncio.run(handle(json.loads(data.decode('utf-8'))))
    except Exception as exc:
        result = error_result(exc)
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode('utf-8'))


if __name__ == '__main__':
    main()
