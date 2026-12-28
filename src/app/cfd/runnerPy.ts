/**
 * Round 32, C6: the OpenFOAM runner — a Python 3 program (standard library only) you download from the app and run
 * where OpenFOAM is (Linux, or Ubuntu in WSL2): `python3 sc_cfd_runner.py`. It shows a pairing code; the app links to
 * it as it does to Fusion and Blender (the live links' server, its own port), sends a sweep's cases, and gets their
 * progress and results back.
 *
 * - Finds ESI OpenFOAM (an OpenFOAM shell's WM_PROJECT_DIR, or /usr/lib/openfoam/openfoamNNNN, or --openfoam).
 * - Keeps its queue on disk (~/sc-cfd/queue.json and a folder a job): an overnight sweep carries on with the app
 *   closed; a case cut off (the runner stopped) runs again from the start.
 * - Runs each case's programs itself, in a fixed order, on the cores you allow (--cores): the app sends data only.
 *   A case's files must be in system/, constant/ or 0.orig/ (and caseInfo.json); none may use OpenFOAM's ways of
 *   running code (#codeStream, coded conditions, systemCall, other #-directives than the constraint types' include,
 *   function objects but forces). So a page that pairs can't make it run anything else.
 */
import { LIVE_SERVER_PY } from '../live/liveServerPy';

export const CFD_PORT = 47914;
export const CFD_RUNNER_VERSION = 1;
export const CFD_RUNNER_FILE = 'sc_cfd_runner.py';

const RUNNER_BODY = String.raw`

# --- The OpenFOAM runner. ---
import os, sys, time, argparse, errno, subprocess, shutil, signal

RUNNER_VERSION = __VERSION__
DEFAULT_PORT = __PORT__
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


def find_openfoam(given=None):
    """ESI OpenFOAM: its folder, its bashrc and its version, or None."""
    cands = []
    if given:
        cands.append(given)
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
    case's folder; on Windows it is a bash."""
    try:
        if os.path.isdir('/proc'):
            with open('/proc/{}/cmdline'.format(pid), 'rb') as f:
                return case_dir.replace('\\', '/').encode() in f.read()
        out = subprocess.run(['tasklist', '/FI', 'PID eq {}'.format(pid), '/FO', 'CSV', '/NH'], capture_output=True, text=True).stdout
        return 'bash' in out.lower()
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
            os.replace(tmp, self.queue_path)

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
        cmd = ' '.join([app] + args)
        if n > 1 and app in PARALLEL:
            cmd = 'mpirun -np {} {} -parallel'.format(n, cmd)
        script = 'source "{}" >/dev/null 2>&1; cd "{}" && {}'.format(self.openfoam['bashrc'].replace('\\', '/'), d.replace('\\', '/'), cmd)
        with open(os.path.join(d, 'log.' + app), 'w') as log:
            kw = {'start_new_session': True} if hasattr(os, 'killpg') else {}
            self.proc = subprocess.Popen([self.bash, '-c', script], stdout=log, stderr=subprocess.STDOUT, **kw)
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
        n = self.cores
        with open(os.path.join(d, 'system', 'decomposeParDict'), 'w', newline='\n') as f:
            f.write('FoamFile\n{\n    version 2.0;\n    format ascii;\n    class dictionary;\n    object decomposeParDict;\n}\n\n'
                    'numberOfSubdomains %d;\n\nmethod scotch;\n' % n)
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
            'jobs': runner.summary(), 'progress': runner.progress()}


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
    else:
        reply = {'type': 'cfd.error', 'text': 'Unknown request: {}'.format(t)}
    if reply is not None:
        if re_id is not None:
            reply['re'] = re_id
        srv.send(reply)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Suspension Calculator: runs its OpenFOAM cases (ESI OpenFOAM).')
    ap.add_argument('--folder', default=os.path.expanduser('~/sc-cfd'), help='where the queue and the cases are kept (default ~/sc-cfd)')
    ap.add_argument('--cores', type=int, default=max(1, (os.cpu_count() or 2) - 1), help='cores a case runs on (default: all but one)')
    ap.add_argument('--port', type=int, default=DEFAULT_PORT)
    ap.add_argument('--host', default='127.0.0.1', help='address to listen on (WSL2: if Windows can\'t reach it, 0.0.0.0)')
    ap.add_argument('--openfoam', default=None, help='the OpenFOAM folder (with etc/bashrc), if not found on its own')
    ap.add_argument('--bash', default=shutil.which('bash') or '/bin/bash', help='the bash to run OpenFOAM in')
    ap.add_argument('--new-code', action='store_true', help='make a new pairing code')
    args = ap.parse_args(argv)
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
    srv = RunnerServer(args.port, info, host=args.host, code=saved.get('code'))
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
    try:
        while True:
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
                print('{} {}: {}{}'.format(ev['job'], ev['case'], ev['status'], ' (' + ev['error'] + ')' if ev.get('error') else ''))
                sys.stdout.flush()
                if srv.paired:
                    srv.send(ev)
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
`;

/** The runner as the file you download. */
export function cfdRunnerPy(): string {
  return '#!/usr/bin/env python3\n# Suspension Calculator: the OpenFOAM runner (round 32). Run where ESI OpenFOAM is: python3 sc_cfd_runner.py\n' +
    LIVE_SERVER_PY + RUNNER_BODY.replace('__VERSION__', String(CFD_RUNNER_VERSION)).replace('__PORT__', String(CFD_PORT));
}
