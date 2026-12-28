/**
 * Round 26, L1: the live link's server, as Python source that both the Blender add-on and the Fusion add-in carry.
 * The browser can only connect, so the server runs in Blender or Fusion: a WebSocket server on this computer only
 * (127.0.0.1), written with Python's standard library (neither ships a WebSocket library). One app at a time; a web
 * page from anywhere but this computer is refused (its Origin); the app must first send the pairing code shown in
 * Blender or Fusion (after five wrong codes a new one is made). Messages are JSON text. The server's thread reads;
 * what arrives waits in `inbox` until the add-on's main thread takes it with `poll()` (Blender's and Fusion's APIs
 * may only be used from their main thread); `send()` works from any thread.
 */
export const LIVE_PROTOCOL = 3;
export const LIVE_PORT = 47913;

export const LIVE_SERVER_PY = String.raw`# --- Suspension Calculator live link: a WebSocket server on this computer only (standard library only). ---
import socket, threading, hashlib, base64, struct, json, secrets, queue, re

_GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
# (The desktop app's page is http://tauri.localhost on Windows, tauri://localhost elsewhere.)
_LOCAL_ORIGIN = re.compile(r'^(https?://(localhost|127\.0\.0\.1|\[::1\]|tauri\.localhost)(:\d+)?|tauri://localhost)$', re.I)
MAX_MESSAGE = 64 * 1024 * 1024
PROTOCOL = ${LIVE_PROTOCOL}


def _unmask(data, mask):
    n = len(data)
    if not n:
        return b''
    m = (mask * (n // 4 + 1))[:n]
    return (int.from_bytes(data, 'little') ^ int.from_bytes(m, 'little')).to_bytes(n, 'little')


class _Closed(Exception):
    pass


class LiveServer(object):
    """The live link's server. poll() on the main thread gives what arrived: ('paired', hello), ('message', msg),
    ('closed', None) or ('code', new_code)."""

    def __init__(self, port, info, extra_origins=(), code=None):
        self.port = port
        self.info = dict(info)
        self.extra_origins = tuple(extra_origins)
        # (Round 27, P4: the code kept from the last time, so the app can link again by itself.)
        self.code = code if isinstance(code, str) and re.fullmatch(r'[0-9]{6}', code) else self._new_code()
        self.inbox = queue.Queue()
        self.paired = False
        self.peer = None
        self.failures = 0
        self.error = None
        self._conn = None
        self._buf = bytearray()
        self._send_lock = threading.Lock()
        self._sock = None
        self._stop = threading.Event()
        self._thread = None

    @staticmethod
    def _new_code():
        return '{:06d}'.format(secrets.randbelow(1000000))

    def new_code(self):
        """A new code (the add-on's *New code*): the app linked with the old one is let go."""
        self.code = self._new_code()
        self.failures = 0
        conn = self._conn
        if conn is not None:
            try:
                conn.close()
            except OSError:
                pass
        return self.code

    @property
    def running(self):
        return self._thread is not None and self._thread.is_alive()

    def start(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):  # (Windows: no other program may take the port over)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(('127.0.0.1', self.port))
        except OSError as e:
            s.close()
            self.error = 'Port {} is in use (another Blender or Fusion with the live link on?): {}'.format(self.port, e)
            raise
        s.listen(2)
        s.settimeout(0.5)
        self._sock = s
        self._stop.clear()
        self.error = None
        self._thread = threading.Thread(target=self._accept_loop, name='Suspension Calculator live link', daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        conn = self._conn
        if conn is not None:
            try:
                self._send_frame(conn, 8, struct.pack('>H', 1001))
            except OSError:
                pass
            try:
                conn.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
        if self._thread is not None:
            self._thread.join(2.0)
        self._thread = None
        self._sock = None

    def send(self, obj):
        """Send a message to the app (False when none is paired)."""
        conn = self._conn
        if conn is None or not self.paired:
            return False
        try:
            self._send_frame(conn, 1, json.dumps(obj, separators=(',', ':')).encode('utf-8'))
            return True
        except OSError:
            return False

    def poll(self):
        out = []
        while True:
            try:
                out.append(self.inbox.get_nowait())
            except queue.Empty:
                return out

    # (The server's thread.)
    def _accept_loop(self):
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            if self._conn is not None:  # one app at a time
                try:
                    conn.sendall(b'HTTP/1.1 409 Conflict\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
                except OSError:
                    pass
                conn.close()
                continue
            self._conn = conn
            self._buf = bytearray()
            threading.Thread(target=self._serve, args=(conn,), daemon=True).start()

    def _serve(self, conn):
        try:
            conn.settimeout(10.0)
            if not self._handshake(conn):
                return
            conn.settimeout(None)
            while not self._stop.is_set():
                text = self._read_message(conn)
                if text is None:
                    break
                try:
                    msg = json.loads(text)
                except ValueError:
                    continue
                if not isinstance(msg, dict):
                    continue
                if not self.paired:
                    if msg.get('type') != 'hello' or str(msg.get('code', '')).strip() != self.code:
                        self.failures += 1
                        if self.failures >= 5:
                            self.code = self._new_code()
                            self.failures = 0
                            self.inbox.put(('code', self.code))
                        self._send_frame(conn, 1, json.dumps({'type': 'error', 'text': 'Wrong code: type the code shown in {}.'.format(self.info.get('host', 'the add-on'))}).encode('utf-8'))
                        break
                    self.paired = True
                    self.failures = 0
                    self.peer = msg.get('app')
                    welcome = dict(self.info)
                    welcome.update({'type': 'welcome', 'protocol': PROTOCOL})
                    self._send_frame(conn, 1, json.dumps(welcome).encode('utf-8'))
                    self.inbox.put(('paired', msg))
                    continue
                self.inbox.put(('message', msg))
        except (OSError, _Closed, ValueError):
            pass
        finally:
            was = self.paired
            self.paired = False
            self.peer = None
            self._conn = None
            try:
                conn.close()
            except OSError:
                pass
            if was:
                self.inbox.put(('closed', None))

    def _handshake(self, conn):
        data = bytearray()
        while b'\r\n\r\n' not in data:
            chunk = conn.recv(4096)
            if not chunk:
                return False
            data += chunk
            if len(data) > 16384:
                return False
        head, rest = bytes(data).split(b'\r\n\r\n', 1)
        lines = head.decode('latin-1').split('\r\n')
        if not lines[0].startswith('GET '):
            return False
        h = {}
        for line in lines[1:]:
            if ':' in line:
                k, v = line.split(':', 1)
                h[k.strip().lower()] = v.strip()
        origin = h.get('origin')
        # (A web page always sends its Origin: only this computer's pages may connect. Other programs on this
        # computer send none; they still need the code.)
        if origin and not (_LOCAL_ORIGIN.match(origin) or origin in self.extra_origins):
            conn.sendall(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
            return False
        key = h.get('sec-websocket-key')
        if 'websocket' not in h.get('upgrade', '').lower() or not key:
            conn.sendall(b'HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
            return False
        accept = base64.b64encode(hashlib.sha1(key.encode('ascii') + _GUID).digest()).decode('ascii')
        conn.sendall(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n').encode('ascii'))
        self._buf = bytearray(rest)
        return True

    def _recv_exact(self, conn, n):
        while len(self._buf) < n:
            chunk = conn.recv(max(65536, n - len(self._buf)))
            if not chunk:
                raise _Closed()
            self._buf += chunk
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _read_message(self, conn):
        parts, size, kind = [], 0, None
        while True:
            b0, b1 = self._recv_exact(conn, 2)
            fin, op = b0 & 0x80, b0 & 0x0F
            masked, n = b1 & 0x80, b1 & 0x7F
            if n == 126:
                n = struct.unpack('>H', self._recv_exact(conn, 2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._recv_exact(conn, 8))[0]
            if not masked:
                raise _Closed()  # (a browser always masks)
            mask = self._recv_exact(conn, 4)
            if op >= 8:  # a control frame
                if n > 125:
                    raise _Closed()
                payload = _unmask(self._recv_exact(conn, n), mask)
                if op == 8:
                    try:
                        self._send_frame(conn, 8, payload[:2])
                    except OSError:
                        pass
                    return None
                if op == 9:
                    self._send_frame(conn, 10, payload)
                continue
            size += n
            if size > MAX_MESSAGE:
                raise _Closed()
            payload = _unmask(self._recv_exact(conn, n), mask)
            if op in (1, 2):
                kind, parts = op, [payload]
            elif op == 0 and kind is not None:
                parts.append(payload)
            if fin:
                if kind == 1:
                    return b''.join(parts).decode('utf-8')
                parts, size, kind = [], 0, None  # (binary: not used)

    def _send_frame(self, conn, op, payload):
        n = len(payload)
        if n < 126:
            head = struct.pack('>BB', 0x80 | op, n)
        elif n < 65536:
            head = struct.pack('>BBH', 0x80 | op, 126, n)
        else:
            head = struct.pack('>BBQ', 0x80 | op, 127, n)
        with self._send_lock:
            conn.sendall(head + payload)
# --- (end of the live link's server) ---
`;
