/**
 * Round 26, L4: the Fusion add-in for the live link (File → Live link… → Fusion: the download). Added once in Fusion
 * (Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins → +), its button *Suspension Calculator live* (Utilities →
 * Add-Ins) starts the server (liveServerPy.ts) and shows the pairing code; pressed again, its state and Stop. Then:
 *   - the design: the user parameters the app sends (every point's X, Y, Z; the sizes, the car, the springs) set
 *     where they differ (a parameter whose value is the app's keeps its own expression), and the sketch
 *     "Suspension hardpoints" moved to them in place (rebuilt only when its points or links change), so features on
 *     it keep their references;
 *   - a point changed here, by its parameters or by dragging its sketch point, goes to the app (mm, the CAD frame);
 *     round 27, P2: and every other parameter it sets (the wheelbase, tracks, ride heights, sizes, springs), in the
 *     app's units (mm, degrees), which sets them as its own fields do.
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
# (File > Live link...). The parameters and the sketch follow the app; parameters and points changed here change the design.
import adsk.core, adsk.fusion, traceback, threading, time, json, os, math

` + LIVE_SERVER_PY + String.raw`
PORT = ${LIVE_PORT}
CMD_ID = 'SuspensionCalculatorLive'
EVENT_ID = 'SuspensionCalculatorLiveTick'
PANEL_ID = 'SolidScriptsAddinsPanel'
ATTR = 'SuspensionCalculator'
QUIET = 0.4  # (s after the last change made here before what the app sent is applied)
TOL = 1e-4   # (mm)
SKETCH = 'Suspension hardpoints'
COMPONENT = 'Suspension Calculator'  # (round 27, P7: the sketch's own component, moved there as any component)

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
                'status': 'Stopped', 'held': '', 'noted': set(), 'paired': False, 'doc': None, 'place': None})


# Round 27, P4: the code, and whether the link was running, kept for next time (beside this file).
_dlg = {'text': None, 'shown': None}


def _settings_path():
    return os.path.join(os.path.dirname(os.path.realpath(__file__)), 'settings.json')


def _settings():
    try:
        with open(_settings_path(), 'r', encoding='utf-8') as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_settings(**kw):
    s = _settings()
    s.update(kw)
    try:
        with open(_settings_path(), 'w', encoding='utf-8') as f:
            json.dump(s, f)
    except OSError:
        pass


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


def _val(param, unit):
    """A parameter's value in the app's units (mm, degrees, or as it is)."""
    return _mm(param) if unit == 'mm' else math.degrees(param.value) if unit == 'deg' else param.value


def _point_params(d, name):
    ps = [d.userParameters.itemByName(name + '_' + a) for a in 'XYZ']
    return ps if all(ps) else None


def _occ(d, make=False, name=COMPONENT):
    """Round 27, P7: the occurrence of the add-in's component (marked by an attribute; made when asked)."""
    root = d.rootComponent
    for i in range(root.occurrences.count):
        o = root.occurrences.item(i)
        if o.component.attributes.itemByName(ATTR, 'component') is not None:
            return o
    if not make:
        return None
    o = root.occurrences.addNewComponent(adsk.core.Matrix3D.create())
    o.component.name = name
    o.component.attributes.add(ATTR, 'component', '1')
    return o


def _sketch(d, data):
    if not data.get('sketch'):
        return None
    occ = _occ(d)
    if occ is None:
        return None
    sks = occ.component.sketches
    for i in range(sks.count):
        sk = sks.item(i)
        if sk.name == data['sketch']:
            return sk
    return None


def _xyz(sk, sp):
    """A sketch point in mm, in its component's own frame (the native sketch: not the component's position)."""
    g = sk.sketchToModelSpace(sp.geometry)
    return [g.x * 10.0, g.y * 10.0, g.z * 10.0]


def _place_of(occ):
    """The component's position: its rotation (row-major) and its move (mm)."""
    a = occ.transform2.asArray()
    return {'m': [a[0], a[1], a[2], a[4], a[5], a[6], a[8], a[9], a[10]], 't': [a[3] * 10.0, a[7] * 10.0, a[11] * 10.0]}


def _matrix(place):
    m, t = place['m'], place['t']
    mx = adsk.core.Matrix3D.create()
    mx.setWithArray([m[0], m[1], m[2], t[0] / 10.0, m[3], m[4], m[5], t[1] / 10.0, m[6], m[7], m[8], t[2] / 10.0, 0.0, 0.0, 0.0, 1.0])
    return mx


def _same_place(a, b):
    return (a is not None and b is not None and all(abs(x - y) < 1e-6 for x, y in zip(a['m'], b['m']))
            and all(abs(x - y) < 1e-3 for x, y in zip(a['t'], b['t'])))


def _capture(d):
    """Keep the component's position (Capture Position): a moved component would otherwise go back on the next compute."""
    try:
        if d.snapshots.hasPendingSnapshot:
            d.snapshots.add()
    except Exception:
        pass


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
                others[p['name']] = (_val(q, p['unit']), p['unit'])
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
        _place(d, data)
        return
    if sk is not None:
        sk.deleteMe()
    # (Round 27, P7: the sketch in the add-in's component; one left in the root by an older add-in or script goes.)
    root = d.rootComponent
    for i in range(root.sketches.count - 1, -1, -1):
        if root.sketches.item(i).name == data['sketch']:
            root.sketches.item(i).deleteMe()
    comp = _occ(d, True, data.get('component') or COMPONENT).component
    sk = comp.sketches.add(comp.xYConstructionPlane)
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
    _place(d, data)


def _place(d, data):
    """Round 27, P7: the component where the app's placement puts it (its turn and move), kept; then watched."""
    occ = _occ(d)
    place = data.get('place')
    if occ is None or not place:
        return
    if not _same_place(_place_of(occ), place):
        occ.transform2 = _matrix(place)
        _capture(d)
    _st['place'] = _place_of(occ)


def _unit_kind(unit):
    """How the app reads a parameter of this unit: 'mm' (any length), 'deg' (an angle) or '' (no unit)."""
    u = (unit or '').strip()
    return 'deg' if u in ('deg', 'rad') else '' if u == '' else 'mm'


def _record_synced(d, data):
    """Round 27, P3: what was just set, kept in the design (saved with the file), for the next link to compare with."""
    params = {}
    for p in data['parameters']:
        try:
            params[p['name']] = float(p['expr'].split()[0])
        except ValueError:
            pass
    pts = {}
    for name in data['points']:
        v = [params.get(name + '_' + a) for a in 'XYZ']
        if None not in v:
            pts[name] = v
    rec = {'time': time.strftime('%Y-%m-%d %H:%M'), 'project': data.get('name'), 'sketch': data.get('sketch'), 'params': params, 'points': pts,
           'place': data.get('place')}
    try:
        d.attributes.add(ATTR, 'synced', json.dumps(rec))
    except Exception:
        pass


def _state_msg():
    """Round 27, P3: on pairing, what this design holds (every user parameter in the app's units, the sketch's points
    in mm) and what was last synced, for the app to see whether either changed while apart."""
    d, why = _design()
    doc = _app.activeDocument
    out = {'type': 'state', 'units': 'mm', 'file': doc.name if doc else None, 'params': {}, 'points': {}, 'synced': None}
    if d is None:
        out['note'] = why
        return out
    ps = d.userParameters
    for i in range(ps.count):
        q = ps.item(i)
        out['params'][q.name] = round(_val(q, _unit_kind(q.unit)), 6)
    a = d.attributes.itemByName(ATTR, 'synced')
    if a is not None:
        try:
            out['synced'] = json.loads(a.value)
        except ValueError:
            pass
    sk = _sketch(d, {'sketch': (out['synced'] or {}).get('sketch') or SKETCH})
    for name, sp in _sketch_points(sk).items():
        out['points'][name] = [round(v, 4) for v in _xyz(sk, sp)]
    occ = _occ(d)
    if occ is not None:
        out['place'] = _place_of(occ)
    return out


def _changes(d, data):
    """Points changed here since the add-in last set or sent them: by a parameter (typed) or by the sketch (dragged).
    (Fusion doesn't tie a sketch point to the parameters: each is watched against its own; the app's reply sets both.)"""
    out = {}
    sk = _sketch(d, data)
    sk_pts = _sketch_points(sk)
    for name in list(_st['params']):
        ps = _point_params(d, name)
        if ps is not None:
            pv = [_mm(q) for q in ps]
            if max(abs(a - b) for a, b in zip(pv, _st['params'][name])) > TOL:
                out[name] = pv
                _st['params'][name] = pv
        sp = sk_pts.get(name)
        if sp is not None and name in _st['sketch']:
            sv = _xyz(sk, sp)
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
            _st['paired'] = True
            _st['doc'] = _doc_name()
            _server.send(_state_msg())
        elif kind == 'closed':
            _st['status'] = 'Waiting for the app'
            _st['paired'] = False
        elif kind == 'code':
            _save_settings(code=msg)
        elif kind == 'message' and msg.get('type') == 'design':
            _st['design'] = msg
        elif kind == 'message' and msg.get('type') == 'rejected':
            _st['held'] = 'Locked in the app (put back): ' + ', '.join(msg.get('names') or [])
    _update_dialog()
    # (Another document made active while linked: forget this one's sketch; the app is told what the new one holds.)
    if _st['paired'] and _doc_name() != _st['doc']:
        _st['doc'] = _doc_name()
        _st['data'], _st['params'], _st['sketch'], _st['others'], _st['place'] = None, {}, {}, {}, None
        _server.send(_state_msg())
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
        changed = []
        for name, (was, unit) in list(_st['others'].items()):
            q = d.userParameters.itemByName(name)
            if q is None:
                continue
            v = _val(q, unit)
            if abs(v - was) > (TOL if unit == 'mm' else 1e-6):
                _st['others'][name] = (v, unit)
                changed.append([name, round(v, 6), unit])
        if changed:
            _st['quiet_until'] = now + QUIET
            _server.send({'type': 'params', 'params': changed})
    busy = _ui is not None and _ui.activeCommand not in ('SelectCommand', '', None)
    # Round 27, P7: the component moved, turned or jointed here (once the command is done): kept, and sent.
    occ = _occ(d) if data is not None and not busy else None
    if occ is not None and _st.get('place') is not None and not _same_place(_place_of(occ), _st['place']):
        _capture(d)
        p = _place_of(occ)
        if not _same_place(p, _st['place']):
            _st['place'] = p
            _st['quiet_until'] = now + QUIET
            _server.send({'type': 'placed', 'm': [round(v, 9) for v in p['m']], 't': [round(v, 4) for v in p['t']]})
    if _st['design'] is not None and now >= _st['quiet_until']:
        if busy:
            _st['held'] = ('Waiting: close this dialog (OK) for the design to update.' if _ui.activeCommand == CMD_ID else
                           'Waiting: finish the Fusion command ({}) for the design to update.'.format(_ui.activeCommand))
            return
        msg = _st['design']
        _st['design'] = None
        _st['held'] = ''
        _apply_design(d, msg)
        _record_synced(d, msg)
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
    saved = _settings()
    srv = LiveServer(int(port or saved.get('port') or PORT), {'target': 'fusion', 'host': 'Fusion', 'file': _doc_name() or 'no document', 'up': _up()}, code=saved.get('code'))
    srv.start()
    _server = srv
    _save_settings(code=srv.code, running=True)
    _st['status'] = 'Waiting for the app'
    _event = _app.registerCustomEvent(EVENT_ID)
    h = _TickHandler()
    _event.add(h)
    _handlers.append(h)
    _pump_stop.clear()
    _pump = threading.Thread(target=_pump_loop, name='Suspension Calculator live tick', daemon=True)
    _pump.start()
    return srv


def _doc_name():
    try:
        doc = _app.activeDocument
        return doc.name if doc else None
    except Exception:
        return None


def stop_link(forget=True):
    """Stop the link (forget: the user stopped it, so Fusion doesn't start it next time)."""
    global _server, _event, _pump
    if forget:
        _save_settings(running=False)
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


def _dialog_html():
    """Round 27, P5: the dialog's text: the code to type in the app, then (once it links) that it's connected."""
    if _server is None:
        return 'The live link is stopped.'
    if _st['paired']:
        return ('<b>Connected to Suspension Calculator.</b><br><br>Click OK to carry on. The parameters and the sketch '
                '"{}" follow the app; changes here go back to it.{}'.format(SKETCH, '<br><br>' + _st['held'] if _st['held'] else ''))
    return ('In the app: <b>File &gt; Live link...</b>, choose <b>Fusion 360</b>, type this code and <b>Connect</b>:'
            '<br><br><span style="font-size:20px; letter-spacing:3px"><b>{}</b></span><br><br>'
            'This changes to "Connected" once the app links. You can close it meanwhile: the link keeps waiting. '
            'Only this computer can connect, and only with the code.'.format(_server.code))


def _update_dialog():
    t = _dlg['text']
    if t is None:
        return
    html = _dialog_html()
    if html != _dlg['shown']:
        try:
            t.formattedText = html
            _dlg['shown'] = html
        except Exception:
            _dlg['text'] = None


class _ExecuteHandler(adsk.core.CommandEventHandler):
    """Pressed while linked (no dialog): stop it?"""
    def notify(self, args):
        try:
            if _server is None or _dlg['text'] is not None:
                return
            text = 'Linked to Suspension Calculator (code {}).{}\n\nStop the live link?'.format(_server.code, '\n' + _st['held'] if _st['held'] else '')
            r = _ui.messageBox(text, 'Suspension Calculator live', adsk.core.MessageBoxButtonTypes.YesNoButtonType, adsk.core.MessageBoxIconTypes.QuestionIconType)
            if r == adsk.core.DialogResults.DialogYes:
                stop_link()
        except Exception:
            _ui.messageBox('Failed:\n{}'.format(traceback.format_exc()))


class _InputChangedHandler(adsk.core.InputChangedEventHandler):
    def notify(self, args):
        try:
            if args.input.id == 'sc_new_code' and _server is not None:
                _save_settings(code=_server.new_code())
                _update_dialog()
            elif args.input.id == 'sc_stop' and _server is not None:
                stop_link()
                _update_dialog()
        except Exception:
            print('Suspension Calculator live link:', traceback.format_exc())


class _DestroyHandler(adsk.core.CommandEventHandler):
    def notify(self, args):
        _dlg['text'] = None
        _dlg['shown'] = None


class _CreatedHandler(adsk.core.CommandCreatedEventHandler):
    def notify(self, args):
        try:
            cmd = args.command
            for h, ev in ((_ExecuteHandler(), cmd.execute), (_DestroyHandler(), cmd.destroy)):
                ev.add(h)
                _handlers.append(h)
            if _server is not None and _st['paired']:
                return  # (no inputs: Fusion runs execute at once, which asks whether to stop)
            if _server is None:
                try:
                    start()
                except OSError as e:
                    _ui.messageBox('Could not start the live link: {}'.format(e), 'Suspension Calculator live')
                    return
            for k, v in (('isRepeatable', False), ('okButtonText', 'OK'), ('cancelButtonText', 'Close')):
                try:
                    setattr(cmd, k, v)
                except Exception:
                    pass
            ins = cmd.commandInputs
            t = ins.addTextBoxCommandInput('sc_text', '', _dialog_html(), 9, True)
            t.isFullWidth = True
            ins.addBoolValueInput('sc_new_code', 'New code', False, '', False)
            ins.addBoolValueInput('sc_stop', 'Stop the link', False, '', False)
            _dlg['text'], _dlg['shown'] = t, _dialog_html()
            h = _InputChangedHandler()
            cmd.inputChanged.add(h)
            _handlers.append(h)
        except Exception:
            _ui.messageBox('Failed:\n{}'.format(traceback.format_exc()))


def run(context):
    global _app, _ui
    try:
        _app = adsk.core.Application.get()
        _ui = _app.userInterface
        cmd = _ui.commandDefinitions.itemById(CMD_ID)
        if cmd is None:
            cmd = _ui.commandDefinitions.addButtonDefinition(CMD_ID, 'Suspension Calculator live', 'Start the live link to the Suspension Calculator app and show the code to type there; while linked, stop it')
        h = _CreatedHandler()
        cmd.commandCreated.add(h)
        _handlers.append(h)
        panel = _ui.allToolbarPanels.itemById(PANEL_ID)
        if panel is not None and panel.controls.itemById(CMD_ID) is None:
            panel.controls.addCommand(cmd)
        # (Round 27, P4: running when Fusion last closed, or the add-in was stopped: started again, quietly; the app,
        # which keeps the code, links again by itself.)
        if _settings().get('running'):
            try:
                start()
            except OSError:
                pass
    except Exception:
        if _ui:
            _ui.messageBox('Failed:\n{}'.format(traceback.format_exc()))


def stop(context):
    """Fusion stops the add-in (closing, or the add-in stopped): the link (kept as running, for next time), its button."""
    stop_link(forget=False)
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
    description: { '': 'Live link to the Suspension Calculator app: parameters and sketch follow the app; parameters and points changed here change its design' },
    supportedOS: 'windows|mac', editEnabled: true, runOnStartup: false,
  }, null, '\t')}\n`;
}

export function fusionAddinZip(): Uint8Array {
  return zipFiles([
    { path: `${FUSION_ADDIN}/${FUSION_ADDIN}.py`, text: fusionAddinPy() },
    { path: `${FUSION_ADDIN}/${FUSION_ADDIN}.manifest`, text: fusionAddinManifest() },
    { path: `${FUSION_ADDIN}/README.txt`, text: `Suspension Calculator live link for Fusion 360\n\n1. Unzip; keep the ${FUSION_ADDIN} folder.\n2. In Fusion: Utilities > Add-Ins > Scripts and Add-Ins, the Add-Ins tab, + (add from your computer): pick the folder, then Run (tick Run on Startup to keep it).\n3. Open (or create) a parametric design. Utilities > Add-Ins > Suspension Calculator live: it starts and shows a code.\n4. In the app: File > Live link..., choose Fusion, type the code and Connect.\n\nThe user parameters (FL_UCA_Out_X...) and the sketch "Suspension hardpoints", in the component "Suspension Calculator", follow the app. Move, turn or joint that component and the app's Placement in Fusion follows (the points' parameters are in the component's own frame). Change a parameter (a point's, the wheelbase, a track, a size, a spring...) or drag a point in the sketch, and the app's design changes (Undo there).\nThe code is kept (the dialog's New code makes another); with Run on Startup ticked, the link starts with Fusion when it was running, and the app links again by itself. Pressed while linked, the button asks whether to stop. Only this computer can connect, and only with the code.\n` },
  ]);
}
