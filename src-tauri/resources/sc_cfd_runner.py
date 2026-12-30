#!/usr/bin/env python3
# Suspension Calculator: the OpenFOAM runner (round 32). Run where ESI OpenFOAM is: python3 sc_cfd_runner.py
# --- Suspension Calculator live link: a WebSocket server on this computer only (standard library only). ---
import socket, threading, hashlib, base64, struct, json, secrets, queue, re

_GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
# (The desktop app's page is http://tauri.localhost on Windows, tauri://localhost elsewhere.)
_LOCAL_ORIGIN = re.compile(r'^(https?://(localhost|127\.0\.0\.1|\[::1\]|tauri\.localhost)(:\d+)?|tauri://localhost)$', re.I)
MAX_MESSAGE = 64 * 1024 * 1024
PROTOCOL = 3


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


# --- The OpenFOAM runner. ---
import os, sys, time, argparse, errno, subprocess, shutil, signal

RUNNER_VERSION = 2
APP_IDLE = 900  # (s: started by the app and unused this long, it ends)
DEFAULT_PORT = 47934
ALLOWED_DIRS = ('system/', 'constant/', '0.orig/')
ALLOWED_FILES = ('caseInfo.json', 'Allrun', 'README.txt')
_PATH_OK = re.compile(r'^[A-Za-z0-9_.\-]+(/[A-Za-z0-9_.\-]+)*$')
_DIRECTIVE = re.compile(r'#(\w+)')
_CODE = re.compile(r'codeStream|\bcoded\w*|systemCall|\bcode(Include|Options|Libs|Context)?\s*$|\bcode\s+#?\{', re.M)
PARALLEL = ('snappyHexMesh', 'checkMesh', 'potentialFoam', 'simpleFoam')


def now():
    return time.strftime('%Y-%m-%dT%H:%M:%S')


def check_files(files):
    """What's wrong with a case's files (empty: nothing)."""
    errs = []
    if not isinstance(files, dict) or not files:
        return ['No files.']
    for path, text in files.items():
        if not isinstance(path, str) or not isinstance(text, str):
            errs.append('A file that is not text.')
            continue
        if not _PATH_OK.match(path) or '..' in path.split('/'):
            errs.append('A file outside the case: {}'.format(path))
            continue
        if path in ALLOWED_FILES:
            continue
        if not path.startswith(ALLOWED_DIRS):
            errs.append('Not a case file: {}'.format(path))
            continue
        if path.endswith('.stl'):
            continue
        for m in _DIRECTIVE.finditer(text):
            rest = text[m.end():m.end() + 40]
            if not (m.group(1) == 'includeEtc' and rest.strip().startswith('"caseDicts/setConstraintTypes"')):
                errs.append('{}: #{} is not allowed.'.format(path, m.group(1)))
        if _CODE.search(text):
            errs.append('{}: code in a dictionary is not allowed.'.format(path))
        if path == 'system/controlDict':
            for t in re.findall(r'\btype\s+(\w+)\s*;', text):
                if t != 'forces':
                    errs.append('system/controlDict: only forces function objects are allowed ({}).'.format(t))
            for libs in re.findall(r'\blibs\s*\(([^)]*)\)', text):
                if libs.split() != ['forces']:
                    errs.append('system/controlDict: libs ({}) is not allowed.'.format(libs.strip()))
    return errs


# --- Native Windows (round 32, C12 / C13): ESI's own build, its programs run directly, with no Linux and no bash. ---
NATIVE = 'win64MingwDPInt32Opt'
NATIVE_VERSION = 'v2512'
NATIVE_URL = 'https://dl.openfoam.com/source/v2512/OpenFOAM-v2512-windows-mingw.exe'
NATIVE_SHA256 = '5fd48b65b77efffa3a773b9cba4160e0a9edabc592ead83264252126f88751eb'
NATIVE_BYTES = 206030706
NATIVE_FREE_GB = 4
START_LINK = 'suspension-calculator-cfd'


def usual_dir():
    return os.path.join(os.environ.get('LOCALAPPDATA') or os.path.expanduser('~'), 'SuspensionCalculator')


def picked(which):
    """The folder picked in the desktop app's Set up Aero ('program' or 'runs'), or None (aero.rs writes the file)."""
    try:
        with open(os.path.join(usual_dir(), 'folders.json'), encoding='utf-8') as f:
            p = json.load(f).get(which)
        return p if isinstance(p, str) and os.path.isabs(p) else None
    except (OSError, ValueError, AttributeError):
        return None


def app_dir():
    """Where the setup's things are: this file's own folder when it is the app's copy (its Python beside it), else the one
    picked, else the usual one."""
    here = os.path.dirname(os.path.abspath(sys.argv[0] or '.'))
    if os.path.isfile(os.path.join(here, 'python', 'pythonw.exe')):
        return here
    return picked('program') or usual_dir()


def runs_dir():
    return picked('runs') or os.path.expanduser('~/sc-cfd')


def native_env(of):
    env = dict(os.environ, WM_PROJECT='OpenFOAM', WM_PROJECT_VERSION=of['version'], WM_PROJECT_DIR=of['dir'], FOAM_SIGFPE='1')
    env['PATH'] = os.pathsep.join([of['bin'], of['mpi'] or of['bin'], os.path.join(os.environ.get('WINDIR', 'C:\\Windows'), 'System32')])
    return env


def native_cmd(of, app, args, n):
    cmd = [os.path.join(of['bin'], app + '.exe')] + args
    return [os.path.join(of['mpi'], 'mpiexec.exe'), '-n', str(n)] + cmd + ['-parallel'] if n > 1 else cmd


def physical_cores():
    """Windows: the processor's cores (its threads share them, and more ranks than cores gain nothing)."""
    try:
        import ctypes
        size = ctypes.c_ulong(0)
        ask = ctypes.windll.kernel32.GetLogicalProcessorInformationEx
        ask(0, None, ctypes.byref(size))
        buf = ctypes.create_string_buffer(size.value)
        if not ask(0, buf, ctypes.byref(size)):
            raise OSError('not said')
        at, n = 0, 0
        while at < size.value:
            n, at = n + 1, at + struct.unpack_from('<I', buf.raw, at + 4)[0]
        return max(1, n)
    except (ImportError, AttributeError, OSError, struct.error):
        return max(1, (os.cpu_count() or 2) // 2)


def default_cores():
    return max(1, (physical_cores() if os.name == 'nt' else os.cpu_count() or 2) - 1)


def find_openfoam(given=None):
    """ESI OpenFOAM: its folder, its bashrc and its version (native Windows: its programs' folder and MPI's), or None."""
    cands = []
    if given:
        cands.append(given)
    if os.name == 'nt':
        native = ([given] if given else []) + [os.path.join(app_dir(), 'OpenFOAM-' + NATIVE_VERSION)]
        for c in native:
            b = os.path.join(c, 'platforms', NATIVE, 'bin')
            if os.path.isfile(os.path.join(b, 'simpleFoam.exe')):
                m = re.search(r'(\d{4})', os.path.basename(os.path.normpath(c)))
                mpi = os.path.join(os.path.dirname(os.path.normpath(c)), 'mpi')
                return {'dir': c, 'bashrc': None, 'bin': b, 'version': 'v' + m.group(1) if m else 'unknown',
                        'mpi': mpi if os.path.isfile(os.path.join(mpi, 'mpiexec.exe')) else None}
    if os.environ.get('WM_PROJECT_DIR'):
        cands.append(os.environ['WM_PROJECT_DIR'])
    for base in ('/usr/lib/openfoam', '/opt', os.path.expanduser('~/OpenFOAM')):
        if os.path.isdir(base):
            for n in sorted(os.listdir(base), reverse=True):
                if re.match(r'^(openfoam\d{4}|OpenFOAM-v\d{4})$', n, re.I):
                    cands.append(os.path.join(base, n))
    for c in cands:
        rc = os.path.join(c, 'etc', 'bashrc')
        if os.path.isfile(rc):
            m = re.search(r'(\d{4})', os.path.basename(os.path.normpath(c)))
            return {'dir': c, 'bashrc': rc, 'version': ('v' + m.group(1)) if m else 'unknown'}
    return None


def is_ours(pid, case_dir):
    """Whether a process is still a case's run (not a number reused since): on Linux its command line names the
    case's folder; on Windows it is one of a case's programs, or the bash that runs them."""
    try:
        if os.path.isdir('/proc'):
            with open('/proc/{}/cmdline'.format(pid), 'rb') as f:
                return case_dir.replace('\\', '/').encode() in f.read()
        out = subprocess.run(['tasklist', '/FI', 'PID eq {}'.format(pid), '/FO', 'CSV', '/NH'], capture_output=True, text=True).stdout
        return any(k in out.lower() for k in ('bash', 'mpiexec', 'foam.exe', 'mesh.exe', 'decomposepar', 'surfacefeature'))
    except (OSError, ValueError):
        return False


def kill_tree(pid):
    """A step's process and all it started (its own session on Linux)."""
    if not pid:
        return
    try:
        if hasattr(os, 'killpg'):
            os.killpg(pid, signal.SIGTERM)
        else:
            subprocess.call(['taskkill', '/PID', str(pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        pass


def is_wsl():
    try:
        with open('/proc/version') as f:
            return 'microsoft' in f.read().lower()
    except OSError:
        return False


class Runner(object):
    def __init__(self, root, openfoam, cores, bash):
        self.root = root
        self.openfoam = openfoam
        self.cores = max(1, int(cores))
        self.bash = bash
        self.lock = threading.RLock()
        self.events = queue.Queue()
        self.stop = threading.Event()
        self.proc = None
        self.current = None
        self.stage = None
        self.setup = None
        os.makedirs(root, exist_ok=True)
        self.queue_path = os.path.join(root, 'queue.json')
        self.jobs = []
        if os.path.isfile(self.queue_path):
            try:
                with open(self.queue_path) as f:
                    self.jobs = json.load(f).get('jobs', [])
            except (OSError, ValueError):
                self.jobs = []
        # A case cut off when the runner stopped runs again (what it left running stopped first).
        for j in self.jobs:
            for c in j['cases']:
                if c['status'] == 'running':
                    pid = c.pop('pid', None)
                    if pid and is_ours(pid, self.case_dir(j['id'], c['name'])):
                        kill_tree(pid)
                        time.sleep(0.5)
                    c['status'] = 'queued'
                    c['note'] = 'Cut off when the runner stopped: run again.'
        self.save()

    def save(self):
        with self.lock:
            tmp = self.queue_path + '.tmp'
            with open(tmp, 'w') as f:
                json.dump({'version': RUNNER_VERSION, 'jobs': self.jobs}, f, indent=1)
            # Windows refuses it while another program (a virus scanner, a backup) has the file open: tried again for
            # up to 3 s, then left to the next save. A case never fails for it.
            for attempt in range(60):
                try:
                    os.replace(tmp, self.queue_path)
                    return
                except PermissionError:
                    time.sleep(0.05)
            print('The queue file is held open by another program: saved at the next change.')

    def busy(self):
        return any(c['status'] in ('queued', 'running') for j in self.jobs for c in j['cases']) and self.openfoam is not None

    def job(self, job_id):
        return next((j for j in self.jobs if j['id'] == job_id), None)

    def case_dir(self, job_id, name):
        return os.path.join(self.root, job_id, name)

    def summary(self):
        with self.lock:
            return [{'id': j['id'], 'name': j['name'], 'created': j['created'],
                     'cases': [{k: c.get(k) for k in ('name', 'status', 'note', 'error', 'started', 'finished')} for c in j['cases']]}
                    for j in self.jobs]

    def submit(self, job):
        jid = str(job.get('id', ''))
        if not re.match(r'^[A-Za-z0-9_\-]{1,64}$', jid):
            return 'A job needs an id of letters, digits, _ and -.'
        cases = job.get('cases')
        if not isinstance(cases, list) or not cases:
            return 'A job needs its cases.'
        errs = []
        for c in cases:
            if not re.match(r'^[A-Za-z0-9_\-]{1,64}$', str(c.get('name', ''))):
                errs.append('A case name of letters, digits, _ and -.')
            errs += ['{}: {}'.format(c.get('name'), e) for e in check_files(c.get('files'))]
        if errs:
            return ' '.join(errs[:8])
        with self.lock:
            if self.job(jid):
                return 'A job {} is already here.'.format(jid)
            entry = {'id': jid, 'name': str(job.get('name', jid))[:200], 'created': now(), 'cases': []}
            for c in cases:
                d = self.case_dir(jid, c['name'])
                for path, text in c['files'].items():
                    full = os.path.join(d, *path.split('/'))
                    os.makedirs(os.path.dirname(full), exist_ok=True)
                    with open(full, 'w', newline='\n') as f:
                        f.write(text)
                entry['cases'].append({'name': c['name'], 'status': 'queued', 'inputs': sorted(c['files'].keys())})
            self.jobs.append(entry)
            self.save()
        return None

    def cancel(self, job_id, case=None):
        with self.lock:
            j = self.job(job_id)
            if not j:
                return
            for c in j['cases']:
                if case and c['name'] != case:
                    continue
                if c['status'] == 'queued':
                    c['status'] = 'cancelled'
                elif c['status'] == 'running':
                    c['status'] = 'cancelled'
                    self.kill()
            self.save()

    def remove(self, job_id):
        with self.lock:
            j = self.job(job_id)
            if not j:
                return
            if self.current and self.current[0] == job_id:
                self.cancel(job_id)
            self.jobs = [x for x in self.jobs if x['id'] != job_id]
            self.save()
        shutil.rmtree(os.path.join(self.root, job_id), ignore_errors=True)

    def kill(self):
        p = self.proc
        if p is None or p.poll() is not None:
            return
        kill_tree(p.pid)

    def clean(self, d, inputs):
        """Everything a run made, taken away (the case's own files kept)."""
        keep = set(inputs)
        for dirpath, dirnames, filenames in os.walk(d, topdown=False):
            for fn in filenames:
                rel = os.path.relpath(os.path.join(dirpath, fn), d).replace(os.sep, '/')
                if rel not in keep:
                    for attempt in range(6):
                        try:
                            os.remove(os.path.join(dirpath, fn))
                            break
                        except PermissionError:
                            if attempt == 5:
                                raise
                            time.sleep(0.5)
            if dirpath != d and not os.listdir(dirpath):
                os.rmdir(dirpath)

    def steps(self, n):
        s = [('surfaceFeatureExtract', []), ('blockMesh', [])]
        if n > 1:
            s += [('restore0', []), ('decomposePar', ['-copyZero', '-force']), ('snappyHexMesh', ['-overwrite']),
                  ('checkMesh', []), ('potentialFoam', ['-writephi']), ('simpleFoam', [])]
        else:
            s += [('snappyHexMesh', ['-overwrite']), ('restore0', []), ('checkMesh', []), ('potentialFoam', ['-writephi']), ('simpleFoam', [])]
        return s

    def run_step(self, d, app, args, n, c=None):
        if app == 'restore0':
            src, dst = os.path.join(d, '0.orig'), os.path.join(d, '0')
            shutil.rmtree(dst, ignore_errors=True)
            shutil.copytree(src, dst)
            return 0
        if self.openfoam.get('bin'):
            run = native_cmd(self.openfoam, app, args, n if app in PARALLEL else 1)
            kw = {'cwd': d, 'env': native_env(self.openfoam), 'creationflags': getattr(subprocess, 'CREATE_NO_WINDOW', 0)}
        else:
            cmd = ' '.join([app] + args)
            if n > 1 and app in PARALLEL:
                cmd = 'mpirun -np {} {} -parallel'.format(n, cmd)
            run = [self.bash, '-c', 'source "{}" >/dev/null 2>&1; cd "{}" && {}'.format(self.openfoam['bashrc'].replace('\\', '/'), d.replace('\\', '/'), cmd)]
            kw = {'start_new_session': True} if hasattr(os, 'killpg') else {}
        with open(os.path.join(d, 'log.' + app), 'w') as log:
            self.proc = subprocess.Popen(run, stdout=log, stderr=subprocess.STDOUT, **kw)
            if c is not None:
                with self.lock:
                    c['pid'] = self.proc.pid
                    self.save()
            code = self.proc.wait()
            self.proc = None
        return code

    def run_case(self, j, c):
        d = self.case_dir(j['id'], c['name'])
        self.clean(d, c['inputs'])
        n = 1 if self.openfoam.get('bin') and not self.openfoam.get('mpi') else self.cores
        with open(os.path.join(d, 'system', 'decomposeParDict'), 'w', newline='\n') as f:
            f.write(decompose_dict(n))
        for app, args in self.steps(n):
            if self.stop.is_set() or c['status'] == 'cancelled':
                return 'cancelled', None
            self.stage = app
            code = self.run_step(d, app, args, n, c)
            if c['status'] == 'cancelled':
                return 'cancelled', None
            if code != 0 and app != 'checkMesh':
                return 'failed', '{} stopped (exit {}): {}'.format(app, code, tail_text(os.path.join(d, 'log.' + app), 12))
        return 'done', None

    def work_loop(self):
        while not self.stop.is_set():
            pick = None
            with self.lock:
                for j in self.jobs:
                    c = next((c for c in j['cases'] if c['status'] == 'queued'), None)
                    if c:
                        pick = (j, c)
                        break
                if pick and self.openfoam:
                    pick[1]['status'] = 'running'
                    pick[1]['started'] = now()
                    pick[1].pop('error', None)
                    self.current = (pick[0]['id'], pick[1]['name'])
                    self.save()
            if not pick or not self.openfoam:
                self.stop.wait(1.0)
                continue
            j, c = pick
            try:
                status, error = self.run_case(j, c)
            except Exception as e:  # (a failure of the runner itself: the case fails, the queue goes on)
                status, error = 'failed', 'The runner: {}'.format(e)
            with self.lock:
                if status == 'cancelled' and self.stop.is_set():
                    c['status'] = 'queued'
                else:
                    c['status'] = status
                c['finished'] = now()
                c.pop('pid', None)
                if error:
                    c['error'] = error
                self.current = None
                self.stage = None
                self.save()
            self.events.put({'type': 'cfd.caseDone', 'job': j['id'], 'case': c['name'], 'status': c['status'], 'error': c.get('error')})

    def progress(self):
        cur = self.current
        if not cur:
            return None
        d = self.case_dir(*cur)
        p = {'type': 'cfd.progress', 'job': cur[0], 'case': cur[1], 'stage': self.stage}
        if self.stage == 'simpleFoam':
            text = tail_text(os.path.join(d, 'log.simpleFoam'), 400)
            its = re.findall(r'^Time = (\d+)', text, re.M)
            p['iteration'] = int(its[-1]) if its else 0
            try:
                with open(os.path.join(d, 'caseInfo.json')) as f:
                    p['iterations'] = int(json.load(f).get('iterations') or 0)
            except (OSError, ValueError, TypeError):
                pass
            res = {}
            for name, val in re.findall(r'Solving for (\w+), Initial residual = ([\d.eE+-]+)', text):
                res[name] = float(val)
            p['residuals'] = res
        if self.stage in ('snappyHexMesh', 'checkMesh', 'potentialFoam', 'simpleFoam'):
            cm = re.search(r'cells:\s+(\d+)', tail_text(os.path.join(d, 'log.checkMesh'), 200))
            if cm:
                p['cells'] = int(cm.group(1))
        return p

    def results(self, job_id, names=None):
        j = self.job(job_id)
        if not j:
            return None
        out = []
        for c in j['cases']:
            if names and c['name'] not in names:
                continue
            d = self.case_dir(job_id, c['name'])
            entry = {'name': c['name'], 'status': c['status'], 'error': c.get('error')}
            try:
                with open(os.path.join(d, 'caseInfo.json')) as f:
                    info = json.load(f)
                entry['info'] = info
            except (OSError, ValueError):
                info = None
            if c['status'] == 'done' and info:
                keep = 2 * int(info.get('average', 200)) + 20
                outputs = {}
                pp = os.path.join(d, 'postProcessing')
                for fo in sorted(os.listdir(pp)) if os.path.isdir(pp) else []:
                    files = {}
                    for t in sorted(os.listdir(os.path.join(pp, fo)), key=lambda s: float(s) if re.match(r'^[\d.eE+-]+$', s) else 0):
                        for kind in ('force', 'moment', 'forces'):
                            fp = os.path.join(pp, fo, t, kind + '.dat')
                            if os.path.isfile(fp):
                                files.setdefault(kind, []).append(head_tail(fp, keep))
                    outputs[fo] = files
                entry['outputs'] = outputs
            out.append(entry)
        return out


def tail_text(path, lines):
    try:
        with open(path, 'rb') as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 200 * lines))
            text = f.read().decode('utf-8', 'replace')
        return '\n'.join(text.splitlines()[-lines:])
    except OSError:
        return ''


def head_tail(path, rows):
    """A .dat file's header comments and its last rows."""
    with open(path, encoding='utf-8', errors='replace') as f:
        lines = f.read().splitlines()
    head = [l for l in lines[:20] if l.startswith('#')]
    data = [l for l in lines if l and not l.startswith('#')]
    return '\n'.join(head + data[-rows:]) + '\n'


def remove_tree(d):
    """A folder and all in it, read-only files too (Windows refuses those until they are made writable)."""
    def again(fn, path, _):
        try:
            os.chmod(path, 0o700)
            fn(path)
        except OSError:
            pass
    if os.path.isdir(d):
        shutil.rmtree(d, onerror=again)


class Setup(object):
    """Installs native OpenFOAM into the app's own folder (no administrator, nothing else on the computer changed):
    downloads ESI's installer (checked against its known SHA-256), unpacks it, keeps the part the cases need, unpacks
    Microsoft's MPI that comes with it, and runs a small case on two cores. Its state goes to the app as it changes."""
    STEPS = ('Downloading OpenFOAM', 'Installing', 'Testing')

    def __init__(self, runner, base=None, installer=None):
        self.runner = runner
        self.base = base or app_dir()
        self.installer = installer
        self.state = None
        self.thread = None
        self.cancelled = threading.Event()

    def running(self):
        return self.thread is not None and self.thread.is_alive()

    def start(self):
        if not self.running():
            self.cancelled.clear()
            self.say(0)
            self.thread = threading.Thread(target=self.work, name='setup', daemon=True)
            self.thread.start()

    def say(self, step, done=None, total=None, error=None, ready=False):
        self.state = {'step': step, 'steps': list(self.STEPS), 'done': done, 'total': total, 'error': error, 'ready': ready}
        self.runner.events.put(dict(self.state, type='cfd.setup'))

    def work(self):
        step = 0
        tmp = os.path.join(self.base, 'setup')
        try:
            os.makedirs(tmp, exist_ok=True)
            free = shutil.disk_usage(self.base).free / 1e9
            if free < NATIVE_FREE_GB:
                raise RuntimeError('Only {:.1f} GB free on this drive: {} GB are needed while installing (about 1 GB after).'.format(free, NATIVE_FREE_GB))
            exe = self.installer or self.download(os.path.join(tmp, 'openfoam.exe'))
            step = 1
            self.say(1)
            of = self.install(exe, tmp)
            step = 2
            self.say(2)
            self.test(of, tmp)
            self.runner.openfoam = find_openfoam(of)
            self.runner.cores = default_cores()
            self.say(3, ready=True)
        except Exception as e:
            print('Setup: {}: {}'.format(self.STEPS[step], e))
            self.say(step, error='Stopped.' if self.cancelled.is_set() else str(e))
            if step == 0:
                return  # (what is downloaded is kept, to go on from)
        remove_tree(tmp)

    def download(self, path):
        import urllib.request
        part = path + '.part'
        for attempt in range(4):
            have = os.path.getsize(part) if os.path.isfile(part) else 0
            try:
                if have < NATIVE_BYTES:
                    req = urllib.request.Request(NATIVE_URL, headers={'Range': 'bytes={}-'.format(have)} if have else {})
                    with urllib.request.urlopen(req, timeout=30) as r:
                        if have and r.status != 206:
                            have = 0
                        last = 0.0
                        with open(part, 'ab' if have else 'wb') as f:
                            while True:
                                if self.cancelled.is_set():
                                    raise RuntimeError('Stopped.')
                                chunk = r.read(1 << 18)
                                if not chunk:
                                    break
                                f.write(chunk)
                                have += len(chunk)
                                if time.time() - last > 0.4:
                                    last = time.time()
                                    self.say(0, have, NATIVE_BYTES)
                h = hashlib.sha256()
                with open(part, 'rb') as f:
                    for chunk in iter(lambda: f.read(1 << 20), b''):
                        h.update(chunk)
                if h.hexdigest() == NATIVE_SHA256:
                    os.replace(part, path)
                    return path
                if have >= NATIVE_BYTES:
                    os.remove(part)  # (not the file it should be: again from the start)
            except OSError as e:
                if attempt == 3:
                    raise RuntimeError('The download failed ({}). Check the internet connection, then try again: it goes on from where it stopped.'.format(e))
            time.sleep(1.5 * (attempt + 1))
        raise RuntimeError('The download is not the file expected, so it was not used. Try again later.')

    @staticmethod
    def quiet(cmd, timeout, **kw):
        return subprocess.run(cmd, timeout=timeout, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), **kw)

    @staticmethod
    def move(src, dst):
        for attempt in range(20):  # (a virus scanner may still hold a file just unpacked)
            try:
                os.rename(src, dst)
                return
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.5)

    def install(self, exe, tmp):
        raw = os.path.join(tmp, 'raw')
        remove_tree(raw)
        link = os.path.join(desktop_dir(), 'OpenFOAM-{}-MSYS2-Terminal.lnk'.format(NATIVE_VERSION))
        had_link = os.path.exists(link)
        r = self.quiet('"{}" /S /D={}'.format(exe, raw), 900)  # (its installer wants /D last and never quoted)
        if not had_link and os.path.exists(link):
            os.remove(link)  # (its terminal's shortcut: that terminal isn't kept)
        src = os.path.join(raw, 'msys64', 'home', 'ofuser', 'OpenFOAM', 'OpenFOAM-' + NATIVE_VERSION)
        if r.returncode != 0 or not os.path.isdir(os.path.join(src, 'platforms')):
            raise RuntimeError('OpenFOAM\'s installer ended with {} and nothing usable (a virus scanner may have stopped it).'.format(r.returncode))
        mpi_new = os.path.join(tmp, 'mpi')
        self.unpack_mpi(os.path.join(raw, 'thirdParty', 'msmpisetup.exe'), tmp, mpi_new)
        new = os.path.join(tmp, 'OpenFOAM-' + NATIVE_VERSION)
        remove_tree(new)
        os.makedirs(os.path.join(new, 'tutorials'))
        for n in ('platforms', 'etc', 'COPYING', 'META-INFO', 'README.md'):
            if os.path.exists(os.path.join(src, n)):
                self.move(os.path.join(src, n), os.path.join(new, n))
        self.move(os.path.join(src, 'tutorials', 'incompressible', 'simpleFoam', 'pitzDaily'), os.path.join(new, 'tutorials', 'pitzDaily'))
        of = os.path.join(self.base, 'OpenFOAM-' + NATIVE_VERSION)
        for a, b in ((mpi_new, os.path.join(self.base, 'mpi')), (new, of)):
            remove_tree(b)
            self.move(a, b)
        return of

    def unpack_mpi(self, setup, tmp, out):
        """Microsoft MPI's runtime out of its setup (which would want an administrator): the 64-bit one of the packages in it."""
        with open(setup, 'rb') as f:
            data = f.read()
        mark = b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
        starts = [m.start() for m in re.finditer(re.escape(mark), data)]
        for k, at in enumerate(starts):
            msi, d = os.path.join(tmp, 'mpi{}.msi'.format(k)), os.path.join(tmp, 'mpi{}'.format(k))
            with open(msi, 'wb') as f:
                f.write(data[at:starts[k + 1] if k + 1 < len(starts) else len(data)])
            for attempt in range(10):
                r = self.quiet('msiexec /a "{}" /qn TARGETDIR="{}"'.format(msi, d), 300)
                if r.returncode != 1618:  # (another installation is going on: wait for it)
                    break
                time.sleep(6)
            dll = os.path.join(d, 'PFiles', 'System64', 'msmpi.dll')
            if os.path.isfile(dll):
                os.makedirs(out, exist_ok=True)
                shutil.copy2(dll, out)
                there = os.path.join(d, 'PFiles', 'Microsoft MPI')
                for n in ('mpiexec.exe', 'smpd.exe'):
                    shutil.copy2(os.path.join(there, 'Bin', n), out)
                if os.path.isdir(os.path.join(there, 'License')):
                    shutil.copytree(os.path.join(there, 'License'), os.path.join(out, 'License'))
                return
        raise RuntimeError('Microsoft MPI could not be unpacked.')

    def test(self, of_dir, tmp):
        of = find_openfoam(of_dir)
        if not of or not of['mpi']:
            raise RuntimeError('OpenFOAM is not where it was installed.')
        d = os.path.join(tmp, 'test')
        remove_tree(d)
        shutil.copytree(os.path.join(of_dir, 'tutorials', 'pitzDaily'), d)
        cd = os.path.join(d, 'system', 'controlDict')
        with open(cd) as f:
            text = f.read()
        with open(cd, 'w', newline='\n') as f:
            f.write(re.sub(r'(?m)^(endTime|writeInterval)(\s+)\S+;', r'\g<1>\g<2>5;', text))
        with open(os.path.join(d, 'system', 'decomposeParDict'), 'w', newline='\n') as f:
            f.write(decompose_dict(2))
        for app, args, n in (('blockMesh', [], 1), ('decomposePar', ['-force'], 1), ('simpleFoam', [], 2)):
            r = self.quiet(native_cmd(of, app, args, n), 180, cwd=d, env=native_env(of))
            text = r.stdout.decode('utf-8', 'replace')
            if r.returncode != 0 or not re.search(r'(?m)^End', text):
                raise RuntimeError('{} did not run (exit {}): {}'.format(app, r.returncode, ' '.join(text.split()[-40:]) or 'it said nothing'))


def decompose_dict(n):
    return ('FoamFile\n{\n    version 2.0;\n    format ascii;\n    class dictionary;\n    object decomposeParDict;\n}\n\n'
            'numberOfSubdomains %d;\n\nmethod scotch;\n' % n)


def desktop_dir():
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') as k:
            return os.path.expandvars(winreg.QueryValueEx(k, 'Desktop')[0])
    except (ImportError, OSError):
        return os.path.join(os.path.expanduser('~'), 'Desktop')


UNINSTALL_KEY = r'Software\Microsoft\Windows\CurrentVersion\Uninstall\SuspensionCalculatorCFD'


def register(base):
    """Windows, for this user only: the link the app starts the runner with (it takes nothing from the page), and an
    entry in Settings > Apps to take it all away."""
    import winreg
    cmd = '"{}" "{}"'.format(os.path.join(base, 'python', 'pythonw.exe'), os.path.join(base, 'sc_cfd_runner.py'))
    root = 'Software\\Classes\\' + START_LINK
    for key, vals in ((root, {'': 'URL:Suspension Calculator CFD', 'URL Protocol': ''}), (root + r'\shell\open\command', {'': cmd + ' --app'}),
                      (UNINSTALL_KEY, {'DisplayName': 'Suspension Calculator Aero (OpenFOAM)', 'Publisher': 'Suspension Calculator',
                                       'DisplayVersion': NATIVE_VERSION, 'InstallLocation': base, 'UninstallString': cmd + ' --uninstall'})):
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as k:
            for name, v in vals.items():
                winreg.SetValueEx(k, name, 0, winreg.REG_SZ, v)


def uninstall(base):
    """Takes away what the setup put here (the sweeps' folder is kept)."""
    import winreg
    root = 'Software\\Classes\\' + START_LINK
    for key in (root + r'\shell\open\command', root + r'\shell\open', root + r'\shell', root, UNINSTALL_KEY):
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        except OSError:
            pass
    for n in ('OpenFOAM-' + NATIVE_VERSION, 'mpi', 'setup'):
        remove_tree(os.path.join(base, n))
    for n in ('sc_cfd_runner.py', 'runner.log'):
        try:
            os.remove(os.path.join(base, n))
        except OSError:
            pass
    # (This Python's own folder: once it has ended; then the folder itself, only if nothing else is in it.)
    subprocess.Popen('cmd /c ping -n 4 127.0.0.1 >nul & rmdir /s /q "{}" & rmdir "{}"'.format(os.path.join(base, 'python'), base), cwd=os.environ.get('WINDIR'),
                     creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))


class RunnerServer(LiveServer):
    """The live link's server, on the address asked (WSL2: Windows reaches it on localhost, or here on 0.0.0.0)."""

    def __init__(self, port, info, host='127.0.0.1', code=None):
        LiveServer.__init__(self, port, info, code=code)
        self.host = host

    def start(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((self.host, self.port))
        except OSError as e:
            s.close()
            self.error = 'Port {} is in use (another runner on?): {}'.format(self.port, e)
            raise
        s.listen(2)
        s.settimeout(0.5)
        self._sock = s
        self._stop.clear()
        self.error = None
        self._thread = threading.Thread(target=self._accept_loop, name='Suspension Calculator CFD runner', daemon=True)
        self._thread.start()


def status_msg(runner, args):
    of = runner.openfoam
    return {'type': 'cfd.status', 'runner': RUNNER_VERSION, 'openfoam': of and {'version': of['version'], 'dir': of['dir']},
            'cores': runner.cores, 'cpus': os.cpu_count() or 1, 'wsl': is_wsl(), 'folder': runner.root,
            'jobs': runner.summary(), 'progress': runner.progress(), 'native': bool(of and of.get('bin')), 'setup': runner.setup and runner.setup.state}


def handle(runner, srv, msg, args):
    t = msg.get('type')
    re_id = msg.get('id')
    reply = None
    if t == 'cfd.status':
        reply = status_msg(runner, args)
    elif t == 'cfd.submit':
        err = runner.submit(msg.get('job') or {})
        reply = {'type': 'cfd.submitted', 'job': (msg.get('job') or {}).get('id'), 'ok': err is None, 'error': err}
    elif t == 'cfd.cancel':
        runner.cancel(str(msg.get('job')), msg.get('case'))
        reply = status_msg(runner, args)
    elif t == 'cfd.remove':
        runner.remove(str(msg.get('job')))
        reply = status_msg(runner, args)
    elif t == 'cfd.results':
        r = runner.results(str(msg.get('job')), msg.get('cases'))
        reply = {'type': 'cfd.results', 'job': msg.get('job'), 'cases': r} if r is not None else {'type': 'cfd.error', 'text': 'No job {}.'.format(msg.get('job'))}
    elif t == 'cfd.cores':
        runner.cores = max(1, min(int(msg.get('cores') or 1), os.cpu_count() or 1))
        reply = status_msg(runner, args)
    elif t == 'cfd.setup' and runner.setup:
        if msg.get('stop'):
            runner.setup.cancelled.set()
        elif not runner.openfoam:
            runner.setup.start()
        reply = status_msg(runner, args)
    else:
        reply = {'type': 'cfd.error', 'text': 'Unknown request: {}'.format(t)}
    if reply is not None:
        if re_id is not None:
            reply['re'] = re_id
        srv.send(reply)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Suspension Calculator: runs its OpenFOAM cases (ESI OpenFOAM).')
    ap.add_argument('--folder', default=runs_dir(), help='where the queue and the cases are kept (default ~/sc-cfd, or the folder picked in the app)')
    ap.add_argument('--cores', type=int, default=default_cores(), help='cores a case runs on (default: all but one)')
    ap.add_argument('--port', type=int, default=DEFAULT_PORT)
    ap.add_argument('--host', default='127.0.0.1', help='address to listen on (WSL2: if Windows can\'t reach it, 0.0.0.0)')
    ap.add_argument('--openfoam', default=None, help='the OpenFOAM folder (with etc/bashrc), if not found on its own')
    ap.add_argument('--bash', default=shutil.which('bash') or '/bin/bash', help='the bash to run OpenFOAM in')
    ap.add_argument('--new-code', action='store_true', help='make a new pairing code')
    ap.add_argument('--code', default=None, help='the pairing code to use (the app\'s setup gives its own)')
    ap.add_argument('--app', action='store_true', help='started by the app: no window (what it says goes to runner.log), and it ends by itself when unused')
    ap.add_argument('--setup', action='store_true', help='Windows: install OpenFOAM when it is missing')
    ap.add_argument('--uninstall', action='store_true', help='Windows: take away what the setup installed')
    args = ap.parse_args(argv)
    if args.uninstall:
        uninstall(app_dir())
        return 0
    if args.app or sys.stdout is None:
        os.makedirs(app_dir(), exist_ok=True)
        sys.stdout = sys.stderr = open(os.path.join(app_dir(), 'runner.log'), 'w', encoding='utf-8', buffering=1)
    of = find_openfoam(args.openfoam)
    saved_path = os.path.join(args.folder, 'runner.json')
    saved = {}
    if os.path.isfile(saved_path) and not args.new_code:
        try:
            with open(saved_path) as f:
                saved = json.load(f)
        except (OSError, ValueError):
            saved = {}
    info = {'target': 'openfoam', 'host': 'OpenFOAM runner ({})'.format(of['version'] if of else 'OpenFOAM not found'), 'runner': RUNNER_VERSION}
    srv = RunnerServer(args.port, info, host=args.host, code=args.code or saved.get('code'))
    # (The port first: a runner already there keeps its queue and its running case, which Runner() would take as cut off.)
    try:
        srv.start()
    except OSError as e:
        # (Windows says a port held exclusively is 'forbidden'.)
        if e.errno != errno.EADDRINUSE and getattr(e, 'winerror', None) not in (10048, 10013):
            raise
        print('Port {} is already in use: most likely the runner is already running, in another window.'.format(args.port))
        if saved.get('code'):
            print('You can use that one: its pairing code is {}.'.format(saved['code']))
        print('To start a new one, stop the other first (Ctrl+C in its window), or give another port: --port {}'.format(args.port + 1))
        sys.stdout.flush()
        return 1
    runner = Runner(args.folder, of, args.cores, args.bash)
    if os.name == 'nt':
        runner.setup = Setup(runner)
    if args.setup and runner.setup:
        if os.path.isfile(os.path.join(app_dir(), 'python', 'pythonw.exe')):  # (the app's own copy: by hand there is none to start)
            register(app_dir())
        if not of:
            runner.setup.start()
    with open(saved_path, 'w') as f:
        json.dump({'code': srv.code}, f)
    print('Suspension Calculator CFD runner {} on port {}.'.format(RUNNER_VERSION, args.port))
    print('OpenFOAM: {}'.format('{} ({})'.format(of['version'], of['dir']) if of else 'not found: start this in an OpenFOAM shell, or give --openfoam <folder>'))
    print('Cases kept in {}; {} core(s) a case.'.format(args.folder, runner.cores))
    print('Pairing code: {}'.format(srv.code))
    sys.stdout.flush()
    worker = threading.Thread(target=runner.work_loop, name='cases', daemon=True)
    worker.start()
    last = 0.0
    used = time.time()
    try:
        while True:
            if srv.paired or runner.busy() or (runner.setup and runner.setup.running()):
                used = time.time()
            elif args.app and time.time() - used > APP_IDLE:
                print('Not used for {} minutes: ended. The app starts it again.'.format(APP_IDLE // 60))
                break
            try:
                kind, payload = srv.inbox.get(timeout=0.5)
            except queue.Empty:
                kind, payload = None, None
            if kind == 'paired':
                srv.send(status_msg(runner, args))
            elif kind == 'message':
                try:
                    handle(runner, srv, payload, args)
                except Exception as e:  # (a bad request: said, the runner goes on)
                    srv.send({'type': 'cfd.error', 'text': 'The runner: {}'.format(e)})
            elif kind == 'code':
                print('New pairing code: {}'.format(payload))
                with open(saved_path, 'w') as f:
                    json.dump({'code': payload}, f)
                sys.stdout.flush()
            while True:
                try:
                    ev = runner.events.get_nowait()
                except queue.Empty:
                    break
                if ev['type'] == 'cfd.caseDone':
                    print('{} {}: {}{}'.format(ev['job'], ev['case'], ev['status'], ' (' + ev['error'] + ')' if ev.get('error') else ''))
                    sys.stdout.flush()
                if srv.paired:
                    srv.send(ev)
                    if ev.get('ready'):
                        srv.send(status_msg(runner, args))
            if srv.paired and time.time() - last > 2.0:
                last = time.time()
                p = runner.progress()
                if p:
                    srv.send(p)
    except KeyboardInterrupt:
        print('Stopping: a case running now runs again next time.')
    finally:
        runner.stop.set()
        runner.kill()
        srv.stop()
        worker.join(timeout=5)


if __name__ == '__main__':
    sys.exit(main())
