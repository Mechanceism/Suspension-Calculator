/**
 * Round 26, L4: the Fusion add-in for the live link (File → Live link… → Fusion: the download). Added once in Fusion
 * (Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins → +), its button *Suspension Calculator live* (Utilities →
 * Add-Ins) starts the server (liveServerPy.ts) and shows the pairing code; pressed again, its state and Stop. Then:
 *   - the design: the user parameters the app sends (every point's X, Y, Z; the sizes, the car, the springs) set
 *     where they differ (a parameter whose value is the app's keeps its own expression), and the sketch
 *     "Suspension hardpoints" moved to them in place (rebuilt only when its points or links change), so features on
 *     it keep their references;
 *   - a point changed here, by its parameters or by dragging its sketch point, goes to the app (mm, the CAD frame);
 *     only the points: a change of another parameter is noted to the app, and the app's value comes back with its
 *     next change ("Points only").
 * Fusion's API may only be used on its main thread: the server's thread waits; a timer thread fires a custom event
 * a few times a second, and the add-in's work runs in its handler. The design waits while a Fusion command is open.
 */
import { LIVE_SERVER_PY, LIVE_PORT } from './liveServerPy';
import { zipFiles } from '../zip';

export const FUSION_ADDIN = 'SuspensionCalculatorLive';

export function fusionAddinPy(): string {
  return String.raw`# Suspension Calculator live link for Fusion 360 (an add-in).
# Add it once: Utilities > Add-Ins > Scripts and Add-Ins > the Add-Ins tab > + (add from your computer), pick the
# ${FUSION_ADDIN} folder (unzipped) and Run (tick "Run on Startup" to have it each time). Then the button
# "Suspension Calculator live" (Utilities > Add-Ins) starts it and shows a code to type in the app
# (File > Live link...). The parameters and the sketch follow the app; points changed here change the design.
import adsk.core, adsk.fusion, traceback, threading, time, json, os, math

` + LIVE_SERVER_PY + String.raw`
PORT = ${LIVE_PORT}
CMD_ID = 'SuspensionCalculatorLive'
EVENT_ID = 'SuspensionCalculatorLiveTick'
PANEL_ID = 'SolidScriptsAddinsPanel'
ATTR = 'SuspensionCalculator'
QUIET = 0.4  # (s after the last change made here before what the app sent is applied)
TOL = 1e-4   # (mm)

_app = None
_ui = None
_handlers = []
_server = None
_event = None
_pump = None
_pump_stop = threading.Event()
_st = {}


def _reset():
    _st.clear()
    _st.update({'design': None, 'data': None, 'params': {}, 'sketch': {}, 'others': {}, 'quiet_until': 0.0,
                'status': 'Stopped', 'held': '', 'noted': set()})


_reset()


def _design():
    d = adsk.fusion.Design.cast(_app.activeProduct) if _app else None
    if d is None:
        return None, 'Open a design in Fusion (the live link sets its user parameters).'
    if d.designType != adsk.fusion.DesignTypes.ParametricDesignType:
        return None, 'User parameters need a parametric design: turn on "Capture Design History".'
    return d, ''


def _up():
    """Which way up Fusion's designs are (Preferences > General > Default modeling orientation)."""
    try:
        o = _app.preferences.generalPreferences.defaultModelingOrientation
        return 'Y' if o == adsk.core.DefaultModelingOrientations.YUpModelingOrientation else 'Z'
    except Exception:
        return None


def _mm(param):
    return param.value * 10.0  # (Fusion's lengths are in cm inside)


def _point_params(d, name):
    ps = [d.userParameters.itemByName(name + '_' + a) for a in 'XYZ']
    return ps if all(ps) else None


def _sketch(d, data):
    if not data.get('sketch'):
        return None
    root = d.rootComponent
    for i in range(root.sketches.count):
        sk = root.sketches.item(i)
        if sk.name == data['sketch']:
            return sk
    return None


def _sketch_points(sk):
    out = {}
    if sk is None:
        return out
    for i in range(sk.sketchPoints.count):
        sp = sk.sketchPoints.item(i)
        a = sp.attributes.itemByName(ATTR, 'point')
        if a:
            out[a.value] = sp
    return out


def _apply_design(d, data):
    """Set the parameters that differ, then move the sketch's points to them (or build the sketch)."""
    params = d.userParameters
    known = {}
    for p in data['parameters']:
        old = params.itemByName(p['name'])
        if old is None:
            params.add(p['name'], adsk.core.ValueInput.createByString(p['expr']), p['unit'], p['comment'])
        else:
            try:
                want = float(p['expr'].split()[0])
            except ValueError:
                want = None
            # (Fusion keeps lengths in cm and angles in radians inside.)
            now = _mm(old) if p['unit'] == 'mm' else math.degrees(old.value) if p['unit'] == 'deg' else old.value
            if want is None or abs(now - want) > (TOL if p['unit'] == 'mm' else 1e-6):
                old.expression = p['expr']
            if old.comment != p['comment']:
                old.comment = p['comment']
    for name in data['points']:
        ps = _point_params(d, name)
        if ps:
            known[name] = [_mm(q) for q in ps]
    others = {}
    point_params = {n + '_' + a for n in data['points'] for a in 'XYZ'}
    for p in data['parameters']:
        if p['name'] not in point_params:
            q = params.itemByName(p['name'])
            if q is not None:
                others[p['name']] = q.value
    _st['params'], _st['others'] = known, others
    _st['sketch'] = {n: list(v) for n, v in known.items()}
    if not data.get('sketch'):
        return
    sk = _sketch(d, data)
    have = _sketch_points(sk)
    lines_now = sk.sketchCurves.sketchLines.count if sk is not None else -1
    if sk is not None and set(have) == set(data['points']) and lines_now == len(data['lines']):
        # (In place: each point moved to its parameters; its lines follow.)
        sk.isComputeDeferred = True
        for name, sp in have.items():
            v = known.get(name)
            if v is None:
                continue
            target = sk.modelToSketchSpace(adsk.core.Point3D.create(v[0] / 10.0, v[1] / 10.0, v[2] / 10.0))
            g = sp.geometry
            if abs(target.x - g.x) + abs(target.y - g.y) + abs(target.z - g.z) > 1e-7:
                sp.move(adsk.core.Vector3D.create(target.x - g.x, target.y - g.y, target.z - g.z))
        sk.isComputeDeferred = False
        return
    if sk is not None:
        sk.deleteMe()
    root = d.rootComponent
    sk = root.sketches.add(root.xYConstructionPlane)
    sk.name = data['sketch']
    sk.isComputeDeferred = True
    pts = {}
    for name in data['points']:
        v = known.get(name)
        if v is None:
            continue
        sp = sk.sketchPoints.add(sk.modelToSketchSpace(adsk.core.Point3D.create(v[0] / 10.0, v[1] / 10.0, v[2] / 10.0)))
        sp.attributes.add(ATTR, 'point', name)
        pts[name] = sp
    for a, b in data['lines']:
        if a in pts and b in pts:
            sk.sketchCurves.sketchLines.addByTwoPoints(pts[a], pts[b])
    sk.isComputeDeferred = False


def _changes(d, data):
    """Points changed here since the add-in last set or sent them: by a parameter (typed) or by the sketch (dragged).
    (Fusion doesn't tie a sketch point to the parameters: each is watched against its own; the app's reply sets both.)"""
    out = {}
    sk_pts = _sketch_points(_sketch(d, data))
    for name in list(_st['params']):
        ps = _point_params(d, name)
        if ps is not None:
            pv = [_mm(q) for q in ps]
            if max(abs(a - b) for a, b in zip(pv, _st['params'][name])) > TOL:
                out[name] = pv
                _st['params'][name] = pv
        sp = sk_pts.get(name)
        if sp is not None and name in _st['sketch']:
            w = sp.worldGeometry
            sv = [w.x * 10.0, w.y * 10.0, w.z * 10.0]
            if max(abs(a - b) for a, b in zip(sv, _st['sketch'][name])) > TOL:
                out[name] = sv
                _st['sketch'][name] = sv
    return out


def tick():
    """The link's work on Fusion's main thread (the custom event; the tests call it themselves)."""
    if _server is None:
        return
    now = time.time()
    for kind, msg in _server.poll():
        if kind == 'paired':
            _st['status'] = 'Linked to {}'.format(msg.get('app') or 'the app')
        elif kind == 'closed':
            _st['status'] = 'Waiting for the app'
        elif kind == 'message' and msg.get('type') == 'design':
            _st['design'] = msg
        elif kind == 'message' and msg.get('type') == 'rejected':
            _st['held'] = 'Locked in the app (put back): ' + ', '.join(msg.get('names') or [])
    d, why = _design()
    if d is None:
        if _st['design'] is not None and why not in _st['noted']:
            _st['noted'].add(why)
            _server.send({'type': 'note', 'kind': 'warn', 'text': why})
        return
    data = _st['data']
    if data is not None:
        moved = _changes(d, data)
        if moved:
            _st['quiet_until'] = now + QUIET
            _server.send({'type': 'points', 'units': 'mm', 'points': [[n] + [round(x, 4) for x in v] for n, v in moved.items()]})
        for name, was in list(_st['others'].items()):
            q = d.userParameters.itemByName(name)
            if q is not None and abs(q.value - was) > 1e-9:
                _st['others'][name] = q.value
                _server.send({'type': 'note', 'text': '{} changed in Fusion: only the points go to the app; the app sets {} again with its next change.'.format(name, name)})
    busy = _ui is not None and _ui.activeCommand not in ('SelectCommand', '', None)
    if _st['design'] is not None and now >= _st['quiet_until']:
        if busy:
            _st['held'] = 'Waiting: finish the Fusion command ({}) for the design to update.'.format(_ui.activeCommand)
            return
        msg = _st['design']
        _st['design'] = None
        _st['held'] = ''
        _apply_design(d, msg)
        _st['data'] = msg


class _TickHandler(adsk.core.CustomEventHandler):
    def notify(self, args):
        try:
            tick()
        except Exception:
            print('Suspension Calculator live link:', traceback.format_exc())


def _pump_loop():
    while not _pump_stop.wait(0.2):
        try:
            _app.fireCustomEvent(EVENT_ID, '')
        except Exception:
            break


def start(port=None):
    global _server, _event, _pump
    if _server is not None:
        return _server
    _reset()
    doc = _app.activeDocument
    srv = LiveServer(int(port or PORT), {'target': 'fusion', 'host': 'Fusion', 'file': doc.name if doc else 'no document', 'up': _up()})
    srv.start()
    _server = srv
    _st['status'] = 'Waiting for the app'
    _event = _app.registerCustomEvent(EVENT_ID)
    h = _TickHandler()
    _event.add(h)
    _handlers.append(h)
    _pump_stop.clear()
    _pump = threading.Thread(target=_pump_loop, name='Suspension Calculator live tick', daemon=True)
    _pump.start()
    return srv


def stop_link():
    global _server, _event, _pump
    _pump_stop.set()
    if _pump is not None:
        _pump.join(1.0)
    _pump = None
    if _event is not None:
        try:
            _app.unregisterCustomEvent(EVENT_ID)
        except Exception:
            pass
    _event = None
    if _server is not None:
        _server.stop()
    _server = None
    _st['status'] = 'Stopped'


class _ExecuteHandler(adsk.core.CommandEventHandler):
    def notify(self, args):
        try:
            if _server is None:
                try:
                    start()
                except OSError as e:
                    _ui.messageBox('Could not start the live link: {}'.format(e), 'Suspension Calculator live')
                    return
                _ui.messageBox('Live link started.\n\nIn the app: File > Live link..., choose Fusion and type the code:\n\n    {}\n\n(Only this computer can connect, and only with the code.)'.format(_server.code), 'Suspension Calculator live')
            else:
                text = '{}.\nCode: {}{}\n\nStop the live link?'.format(_st['status'], _server.code, '\n' + _st['held'] if _st['held'] else '')
                r = _ui.messageBox(text, 'Suspension Calculator live', adsk.core.MessageBoxButtonTypes.YesNoButtonType, adsk.core.MessageBoxIconTypes.QuestionIconType)
                if r == adsk.core.DialogResults.DialogYes:
                    stop_link()
        except Exception:
            _ui.messageBox('Failed:\n{}'.format(traceback.format_exc()))


class _CreatedHandler(adsk.core.CommandCreatedEventHandler):
    def notify(self, args):
        h = _ExecuteHandler()
        args.command.execute.add(h)
        _handlers.append(h)


def run(context):
    global _app, _ui
    try:
        _app = adsk.core.Application.get()
        _ui = _app.userInterface
        cmd = _ui.commandDefinitions.itemById(CMD_ID)
        if cmd is None:
            cmd = _ui.commandDefinitions.addButtonDefinition(CMD_ID, 'Suspension Calculator live', 'Start or stop the live link to the Suspension Calculator app (it shows the code to type in the app)')
        h = _CreatedHandler()
        cmd.commandCreated.add(h)
        _handlers.append(h)
        panel = _ui.allToolbarPanels.itemById(PANEL_ID)
        if panel is not None and panel.controls.itemById(CMD_ID) is None:
            panel.controls.addCommand(cmd)
    except Exception:
        if _ui:
            _ui.messageBox('Failed:\n{}'.format(traceback.format_exc()))


def stop(context):
    """Fusion stops the add-in: the link, then its button."""
    stop_link()
    if _ui is None:
        return
    panel = _ui.allToolbarPanels.itemById(PANEL_ID)
    ctrl = panel.controls.itemById(CMD_ID) if panel is not None else None
    if ctrl is not None:
        ctrl.deleteMe()
    cmd = _ui.commandDefinitions.itemById(CMD_ID)
    if cmd is not None:
        cmd.deleteMe()
    _handlers.clear()
`;
}

export function fusionAddinManifest(): string {
  return `${JSON.stringify({
    autodeskProduct: 'Fusion360', type: 'addin', author: 'Suspension Calculator',
    description: { '': 'Live link to the Suspension Calculator app: parameters and sketch follow the app; points changed here change its design' },
    supportedOS: 'windows|mac', editEnabled: true, runOnStartup: false,
  }, null, '\t')}\n`;
}

export function fusionAddinZip(): Uint8Array {
  return zipFiles([
    { path: `${FUSION_ADDIN}/${FUSION_ADDIN}.py`, text: fusionAddinPy() },
    { path: `${FUSION_ADDIN}/${FUSION_ADDIN}.manifest`, text: fusionAddinManifest() },
    { path: `${FUSION_ADDIN}/README.txt`, text: `Suspension Calculator live link for Fusion 360\n\n1. Unzip; keep the ${FUSION_ADDIN} folder.\n2. In Fusion: Utilities > Add-Ins > Scripts and Add-Ins, the Add-Ins tab, + (add from your computer): pick the folder, then Run (tick Run on Startup to keep it).\n3. Open (or create) a parametric design. Utilities > Add-Ins > Suspension Calculator live: it starts and shows a code.\n4. In the app: File > Live link..., choose Fusion, type the code and Connect.\n\nThe user parameters (FL_UCA_Out_X...) and the sketch "Suspension hardpoints" follow the app. Change a point's parameters, or drag its point in the sketch, and the app's design changes (Undo there). Only the points go back: the sizes and springs are set by the app.\nPress the button again for the link's state, or to stop it. Only this computer can connect, and only with the code.\n` },
  ]);
}
