/**
 * Round 26, L4: the Fusion add-in for the live link (Linking → Fusion 360…: the download). Added once in Fusion
 * (Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins → +), its button *Suspension Calculator live* (Utilities →
 * Add-Ins) starts the server (liveServerPy.ts) and shows the pairing code; pressed again, its state and Stop. Then:
 *   - the design: the user parameters the app sends (every point's X, Y, Z; the sizes, the car, the springs) set
 *     where they differ (a parameter whose value is the app's keeps its own expression), and the sketch
 *     "Suspension hardpoints" moved to them in place (round 27, P8: never rebuilt; a point or link added or deleted
 *     only as the design gains or loses it; what the user draws in it stays), so features on
 *     it keep their references;
 *   - a point changed here, by its parameters or by dragging its sketch point, goes to the app (mm, the CAD frame);
 *     round 27, P2: and every other parameter it sets (the wheelbase, tracks, ride heights, sizes, springs), in the
 *     app's units (mm, degrees), which sets them as its own fields do.
 * Fusion's API may only be used on its main thread: the server's thread waits; a timer thread fires a custom event
 * a few times a second, and the add-in's work runs in its handler. The design waits while a Fusion command is open.
 */
import { LIVE_SERVER_PY, LIVE_PORT } from './liveServerPy';
import { FUSION_SKETCH_PY } from '../fusionExport';
import { zipFiles } from '../zip';

export const FUSION_ADDIN = 'SuspensionCalculatorLive';

export function fusionAddinPy(): string {
  return String.raw`# Suspension Calculator live link for Fusion 360 (an add-in).
# Add it once: Utilities > Add-Ins > Scripts and Add-Ins > the Add-Ins tab > + (add from your computer), pick the
# ${FUSION_ADDIN} folder (unzipped) and Run (tick "Run on Startup" to have it each time). Then the button
# "Suspension Calculator live" (Utilities > Add-Ins) starts it and shows a code to type in the app
# (the Linking menu). The parameters and the sketch follow the app; parameters and points changed here change the design.
import adsk.core, adsk.fusion, traceback, threading, time, json, os, math, sys

` + LIVE_SERVER_PY + FUSION_SKETCH_PY + String.raw`
PORT = ${LIVE_PORT}
CMD_ID = 'SuspensionCalculatorLive'
EVENT_ID = 'SuspensionCalculatorLiveTick'
PANEL_ID = 'SolidScriptsAddinsPanel'
ATTR = 'SuspensionCalculator'
QUIET = 0.4  # (s after the last change made here before what the app sent is applied)
TOL = 1e-4   # (mm)
TICK = 0.2   # (s: the shortest gap between two looks at the design)
DUTY = 0.2   # (the most of Fusion's main thread the link may take: a slow tick spaces the next ones out)
REFS_S = 5.0  # (s: how long the watched parameters and sketch points are kept before they are looked up again)
SKETCH = 'Suspension hardpoints'
COMPONENT = 'Suspension Calculator'  # (round 27, P7: the sketch's own component, moved there as any component)

_app = None
_ui = None
_handlers = []
_server = None
_event = None
_pump = None
_pump_stop = threading.Event()
_tick_free = threading.Event()  # (set when the last tick is done: never more than one waiting in Fusion's queue)
_st = {}


def _reset():
    _st.clear()
    _st.update({'design': None, 'data': None, 'params': {}, 'sketch': {}, 'others': {}, 'quiet_until': 0.0,
                'status': 'Stopped', 'held': '', 'noted': set(), 'paired': False, 'doc': None, 'place': None,
                'part_docs': set(), 'root_place': None, 'refs': None, 'occ': None, 'tick_s': 0.0,
                'pose': None, 'posed': False, 'slack': False})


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


def _bodies_of(e):
    """A picked thing's bodies: a body itself, the one a picked face, edge or corner is on (a click on a body in the
    view picks its face), or an occurrence's (and those inside it)."""
    if isinstance(e, (adsk.fusion.BRepBody, adsk.fusion.MeshBody)):
        return [e]
    if isinstance(e, (adsk.fusion.BRepFace, adsk.fusion.BRepEdge, adsk.fusion.BRepVertex)):
        return [e.body]
    if isinstance(e, adsk.fusion.Occurrence):
        out = _occ_bodies(e)
        for o in e.childOccurrences:
            out.extend(_bodies_of(o))
        return out
    return []


def _visible(b):
    return getattr(b, 'isVisible', True)


def _occ_bodies(occ):
    """An occurrence's own bodies, solid and mesh, as they sit in the design."""
    out = [occ.bRepBodies.item(i) for i in range(occ.bRepBodies.count)]
    mbs = occ.component.meshBodies
    out += [mbs.item(i).createForAssemblyContext(occ) for i in range(mbs.count)]
    return out


def _mesh_msg(d):
    """Round 32, C3: the car's model for the app's CFD: the picked bodies (or occurrences), else every visible body
    outside the app's own component, as triangles in the design's frame (mm; Fusion's own unit is the cm)."""
    root = d.rootComponent
    sel = _app.userInterface.activeSelections
    picked, other = [], 0
    for i in range(sel.count):
        e = sel.item(i).entity
        bodies = _bodies_of(e)
        if not bodies and not isinstance(e, adsk.fusion.Component):  # (the whole design picked: all visible)
            other += 1
        for b in bodies:
            if not any(b == x for x in picked):  # (two of its faces, or it and its component)
                picked.append(b)
    use = picked
    if not use:
        use = [root.bRepBodies.item(i) for i in range(root.bRepBodies.count)] + [root.meshBodies.item(i) for i in range(root.meshBodies.count)]
        for i in range(root.allOccurrences.count):
            occ = root.allOccurrences.item(i)
            if occ.component.name == COMPONENT or not occ.isVisible:
                continue
            use += _occ_bodies(occ)
        use = [b for b in use if _visible(b)]
    parts = []
    for b in use:
        if isinstance(b, adsk.fusion.MeshBody):
            mesh = b.displayMesh
        else:
            calc = b.meshManager.createMeshCalculator()
            calc.setQuality(adsk.fusion.TriangleMeshQualityOptions.NormalQualityTriangleMesh)
            mesh = calc.calculate()
        xyz = mesh.nodeCoordinatesAsDouble
        f = list(mesh.nodeIndices)
        if not f:
            continue
        name = b.name
        if b.assemblyContext is not None:
            name = '{} {}'.format(b.assemblyContext.name.split(':')[0], b.name)
        parts.append({'name': name, 'v': [round(x * 10, 4) for x in xyz], 'f': f})
    return {'type': 'mesh', 'units': 'mm', 'parts': parts, 'selected': bool(picked), 'other': other, 'file': _doc_name()}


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


IDENT = {'m': [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0], 't': [0.0, 0.0, 0.0]}


def _parts_only(d):
    """Round 27, P7: a Part design holds one component (Fusion: "Part Design documents can only contain one
    component"): there the sketch is in the root, the add-in placing its points itself."""
    if _doc_name() in _st['part_docs']:
        return True
    try:
        return d.designIntent == adsk.fusion.DesignIntentTypes.PartDesignIntentType
    except Exception:
        return False  # (an older Fusion: no design intent; a refused component says so below)


def _apply_place(place, v):
    """A point (mm) in the component's frame placed as the component would be: m·v + t."""
    m, t = place['m'], place['t']
    return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + t[0], m[3] * v[0] + m[4] * v[1] + m[5] * v[2] + t[1],
            m[6] * v[0] + m[7] * v[1] + m[8] * v[2] + t[2]]


def _unapply_place(place, v):
    """Back to the component's frame: mᵀ·(v − t)."""
    m, t = place['m'], place['t']
    a = [v[0] - t[0], v[1] - t[1], v[2] - t[2]]
    return [m[0] * a[0] + m[3] * a[1] + m[6] * a[2], m[1] * a[0] + m[4] * a[1] + m[7] * a[2], m[2] * a[0] + m[5] * a[1] + m[8] * a[2]]


def _occ(d, make=False, name=COMPONENT):
    """Round 27, P7: the occurrence of the add-in's component (marked by an attribute; made when asked; None in a
    Part design, which can't have another). Kept a few seconds once found: a large assembly isn't searched each tick."""
    kept = _st.get('occ')
    if kept is not None and time.time() < kept[1]:
        try:
            if kept[0].isValid:
                return kept[0]
        except (RuntimeError, AttributeError):
            pass
    _st['occ'] = None
    root = d.rootComponent
    for i in range(root.occurrences.count):
        o = root.occurrences.item(i)
        if o.component.attributes.itemByName(ATTR, 'component') is not None:
            _st['occ'] = (o, time.time() + REFS_S)
            return o
    if not make or _parts_only(d):
        return None
    try:
        o = root.occurrences.addNewComponent(adsk.core.Matrix3D.create())
    except RuntimeError:
        # (Refused: a Part design, in a Fusion that doesn't say its design intent.)
        _st['part_docs'].add(_doc_name())
        return None
    o.component.name = name
    o.component.attributes.add(ATTR, 'component', '1')
    return o


def _sketch(d, data):
    if not data.get('sketch'):
        return None
    if _parts_only(d):
        sks = d.rootComponent.sketches
    else:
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


def _refs(d, data, now):
    """What _changes watches, looked up once (by name and by tag) and kept a few seconds: the points' parameters and
    sketch points, and the other parameters. Looking them all up each tick is hundreds of calls into Fusion."""
    r = _st.get('refs')
    if r is not None and now < r['until']:
        return r
    sk = _sketch(d, data)
    pts = _sketch_points(sk)
    params = d.userParameters
    r = {'until': now + REFS_S, 'sk': sk,
         'points': {n: (_point_params(d, n), pts.get(n)) for n in _st['params']},
         'others': {n: params.itemByName(n) for n in _st['others']}}
    _st['refs'] = r
    return r


def _sketch_xyz(sk, sp):
    """A sketch point in the component's frame (mm): a Part design's root sketch taken back from its placement."""
    v = _xyz(sk, sp)
    return _unapply_place(_st['root_place'], v) if _st.get('root_place') else v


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
    if sk is None and not _parts_only(d):
        # (Round 27, P7: the sketch in the add-in's component; one left in the root by an older add-in or script goes.)
        occ = _occ(d, True, data.get('component') or COMPONENT)
        if occ is not None:
            root = d.rootComponent
            for i in range(root.sketches.count - 1, -1, -1):
                if root.sketches.item(i).name == data['sketch']:
                    root.sketches.item(i).deleteMe()
            sk = occ.component.sketches.add(occ.component.xYConstructionPlane)
            sk.name = data['sketch']
    # (A Part design: in its root, the points placed here as the component would place them.)
    root_place = (data.get('place') or IDENT) if _parts_only(d) else None
    if root_place is not None:
        sk = _sketch(d, data)
        if sk is None:
            root = d.rootComponent
            sk = root.sketches.add(root.xYConstructionPlane)
            sk.name = data['sketch']
        key = 'part:' + str(_doc_name())
        if key not in _st['noted']:
            _st['noted'].add(key)
            _server.send({'type': 'note', 'kind': 'info', 'text': 'This is a Part design (Fusion allows only one component in it): the sketch is in its root, placed as the app\'s Placement says. To move it with Fusion\'s Move or a joint, use an Assembly design.'})
    _st['root_place'] = root_place
    if root_place is not None:
        known = {n: _apply_place(root_place, v) for n, v in known.items()}
    # (Round 27, P8: kept, never rebuilt: points moved in place, added or deleted only as the design gains or loses
    # them, the app's own lines likewise; what the user drew in it, or attached to it, stays.)
    sc_sync_sketch(sk, data['points'], data['lines'], {n: [c / 10.0 for c in v] for n, v in known.items()})
    if root_place is None:
        _place(d, data)
    # (Where Fusion put each point, not where it was asked to: a point its sketch solver holds a little off, by the
    # user's constraints or geometry, is then not taken for a move, sent to the app and answered, again and again.)
    _st['refs'] = None
    pts = _sketch_points(sk)
    for n in list(_st['sketch']):
        if n in pts:
            _st['sketch'][n] = _sketch_xyz(sk, pts[n])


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
           'place': data.get('place'), 'placement': data.get('placement')}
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
    back = ((out['synced'] or {}).get('place') or IDENT) if _parts_only(d) else None
    for name, sp in _sketch_points(sk).items():
        v = _xyz(sk, sp)
        out['points'][name] = [round(c, 4) for c in (_unapply_place(back, v) if back else v)]
    occ = _occ(d)
    if occ is not None:
        out['place'] = _place_of(occ)
    return out


def _changes(d, data):
    """Points changed here since the add-in last set or sent them: by a parameter (typed) or by the sketch (dragged).
    (Fusion doesn't tie a sketch point to the parameters: each is watched against its own; the app's reply sets both.)"""
    by_params, by_sketch = {}, {}
    r = _refs(d, data, time.time())
    sk = r['sk']
    try:
        for name, (ps, sp) in r['points'].items():
            if ps is not None and name in _st['params']:
                pv = [_mm(q) for q in ps]
                if max(abs(a - b) for a, b in zip(pv, _st['params'][name])) > TOL:
                    by_params[name] = pv
                    _st['params'][name] = pv
            if sp is not None and name in _st['sketch']:
                sv = _sketch_xyz(sk, sp)
                if max(abs(a - b) for a, b in zip(sv, _st['sketch'][name])) > TOL:
                    by_sketch[name] = sv
                    _st['sketch'][name] = sv
    except RuntimeError:
        # (One of them deleted in Fusion since it was looked up: looked up again next time.)
        _st['refs'] = None
    return by_params, by_sketch


def tick():
    """The link's work on Fusion's main thread (the custom event; the tests call it themselves)."""
    if _server is None:
        return
    now = time.time()
    for kind, msg in _server.poll():
        if kind == 'paired':
            _st['status'] = 'Linked to {}'.format(msg.get('app') or 'the app')
            _st['paired'] = True
            _st['slack'] = False
            _st['doc'] = _doc_name()
            _server.send(_state_msg())
        elif kind == 'closed':
            _st['status'] = 'Waiting for the app'
            _st['paired'] = False
            # (Round 27, P9: the app gone, a posed sketch goes back to the design: the file isn't left posed.)
            _st['slack'] = True
            _st['pose'] = None
        elif kind == 'code':
            _save_settings(code=msg)
        elif kind == 'message' and msg.get('type') == 'design':
            _st['design'] = msg
        elif kind == 'message' and msg.get('type') == 'pose':
            _st['pose'] = msg  # (only the latest: one sent while Fusion was busy is passed over)
        elif kind == 'message' and msg.get('type') == 'rejected':
            _st['held'] = 'Locked in the app (put back): ' + ', '.join(msg.get('names') or [])
        elif kind == 'message' and msg.get('type') == 'meshRequest':
            _st['mesh_req'] = True
    _update_dialog()
    # (Another document made active while linked: forget this one's sketch; the app is told what the new one holds.)
    if _st['paired'] and _doc_name() != _st['doc']:
        _st['doc'] = _doc_name()
        _st['data'], _st['params'], _st['sketch'], _st['others'], _st['place'], _st['root_place'] = None, {}, {}, {}, None, None
        _st['refs'], _st['occ'] = None, None
        _server.send(_state_msg())
    d, why = _design()
    if _st.get('mesh_req'):
        _st['mesh_req'] = False
        if d is None:
            _server.send({'type': 'note', 'kind': 'warn', 'text': 'No design open in Fusion: no model to send. ' + str(why or '')})
        else:
            try:
                out = _mesh_msg(d)
                _server.send(out)
            except Exception:
                _server.send({'type': 'note', 'kind': 'warn', 'text': 'The model couldn\'t be sent: ' + traceback.format_exc().strip().splitlines()[-1]})
    if d is None:
        if _st['design'] is not None and why not in _st['noted']:
            _st['noted'].add(why)
            _server.send({'type': 'note', 'kind': 'warn', 'text': why})
        return
    data = _st['data']
    if data is not None:
        # (Round 27, P9: said how, a parameter typed or a sketch point dragged; only the app knows whether it's posed.)
        for via, moved in zip(('params', 'sketch'), _changes(d, data)):
            if moved:
                _st['quiet_until'] = now + QUIET
                _server.send({'type': 'points', 'units': 'mm', 'via': via, 'points': [[n] + [round(x, 4) for x in v] for n, v in moved.items()]})
        changed = []
        others = (_st.get('refs') or {}).get('others') or {}
        for name, (was, unit) in list(_st['others'].items()):
            q = others.get(name)
            if q is None:
                continue
            try:
                v = _val(q, unit)
            except RuntimeError:
                _st['refs'] = None
                continue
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
        _st['posed'] = False
    # Round 27, P9: the pose the app sent (the app keeps it; this only shows it), after any design; or, the app gone,
    # back to the design.
    if _st['data'] is not None and _st['design'] is None and now >= _st['quiet_until'] and not busy:
        if _st['pose'] is not None:
            p = _st['pose']
            _st['pose'] = None
            if (p.get('rev') or 0) >= (_st['data'].get('rev') or 0):
                _pose_sketch(d, _st['data'], p.get('points') or {})
                _st['posed'] = not p.get('design')
        elif _st['slack'] and _st['posed']:
            _pose_sketch(d, _st['data'], {})
            _st['posed'] = False
        _st['slack'] = False


def _pose_sketch(d, data, given):
    """Round 27, P9: the sketch's points where the app's pose puts them (mm, in the component), the rest at the design
    (their parameters), which stay the design's values; what is attached to the points follows them."""
    sk = _sketch(d, data)
    if sk is None:
        return
    pos = {n: list(given.get(n) or v) for n, v in _st['params'].items()}
    if _st.get('root_place'):
        pos = {n: _apply_place(_st['root_place'], v) for n, v in pos.items()}
    sc_sync_sketch(sk, data['points'], data['lines'], {n: [c / 10.0 for c in v] for n, v in pos.items()})
    # (Where Fusion put them, as after a design: the pose isn't taken for the user's moves.)
    _st['refs'] = None
    pts = _sketch_points(sk)
    for n in list(_st['sketch']):
        if n in pts:
            _st['sketch'][n] = _sketch_xyz(sk, pts[n])


def _report(tb):
    """An error in the link's work: printed (Text Commands), shown in the dialog and sent to the app, once each."""
    print('Suspension Calculator live link:', tb)
    lines = [l.strip() for l in tb.strip().splitlines()]
    at = [l for l in lines if l.startswith('File ')]
    where = at[-1].split(', ', 1)[-1] if at else ''
    msg = 'Error in the Fusion add-in: {}{}'.format(lines[-1] if lines else 'unknown', ' ({})'.format(where) if where else '')
    if msg == _st.get('error'):
        return
    _st['error'] = msg
    _st['held'] = msg
    try:
        if _server is not None:
            _server.send({'type': 'note', 'kind': 'warn', 'text': msg})
    except Exception:
        pass


class _TickHandler(adsk.core.CustomEventHandler):
    def notify(self, args):
        a = time.perf_counter()
        try:
            tick()
        except Exception:
            _report(traceback.format_exc())
        finally:
            _st['tick_s'] = time.perf_counter() - a
            _tick_free.set()


def _pump_loop():
    """Asks Fusion's main thread for a tick, but only once the last one is done, and spaced so the link takes at most
    DUTY of it: a slow machine, or a slow design, gets fewer looks, never a queue of them it can't catch up with."""
    _tick_free.set()
    gap = TICK
    while not _pump_stop.wait(gap):
        # (After 10 s with no tick done, one is asked for again: an event Fusion dropped doesn't stop the link.)
        _tick_free.wait(10.0)
        if _pump_stop.is_set():
            break
        _tick_free.clear()
        try:
            _app.fireCustomEvent(EVENT_ID, '')
        except Exception:
            break
        gap = min(5.0, max(TICK, _st.get('tick_s', 0.0) * (1.0 - DUTY) / DUTY))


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
    _tick_free.set()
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


def _copy_text(text):
    """Round 27, P10: text on the clipboard (Fusion's Python has no clipboard module): Windows through its clipboard
    API (its own handle on user32 and kernel32, so no other add-in's settings are touched), a Mac through pbcopy."""
    try:
        if sys.platform.startswith('win'):
            import ctypes
            from ctypes import wintypes
            u32 = ctypes.WinDLL('user32', use_last_error=True)
            k32 = ctypes.WinDLL('kernel32', use_last_error=True)
            u32.OpenClipboard.argtypes, u32.OpenClipboard.restype = [wintypes.HWND], wintypes.BOOL
            u32.EmptyClipboard.restype = wintypes.BOOL
            u32.SetClipboardData.argtypes, u32.SetClipboardData.restype = [wintypes.UINT, wintypes.HANDLE], wintypes.HANDLE
            u32.CloseClipboard.restype = wintypes.BOOL
            k32.GlobalAlloc.argtypes, k32.GlobalAlloc.restype = [wintypes.UINT, ctypes.c_size_t], wintypes.HGLOBAL
            k32.GlobalLock.argtypes, k32.GlobalLock.restype = [wintypes.HGLOBAL], wintypes.LPVOID
            k32.GlobalUnlock.argtypes, k32.GlobalUnlock.restype = [wintypes.HGLOBAL], wintypes.BOOL
            k32.GlobalFree.argtypes, k32.GlobalFree.restype = [wintypes.HGLOBAL], wintypes.HGLOBAL
            data = (text + '\0').encode('utf-16-le')
            if not u32.OpenClipboard(None):
                return False
            try:
                u32.EmptyClipboard()
                h = k32.GlobalAlloc(0x0002, len(data))  # (GMEM_MOVEABLE)
                if not h:
                    return False
                p = k32.GlobalLock(h)
                if not p:
                    k32.GlobalFree(h)
                    return False
                ctypes.memmove(p, data, len(data))
                k32.GlobalUnlock(h)
                if not u32.SetClipboardData(13, h):  # (CF_UNICODETEXT; the clipboard owns it once set)
                    k32.GlobalFree(h)
                    return False
                return True
            finally:
                u32.CloseClipboard()
        import subprocess
        subprocess.run(['pbcopy'], input=text.encode('utf-8'), check=True, timeout=5)
        return True
    except Exception:
        print('Suspension Calculator live link: copying the code:', traceback.format_exc())
        return False


def _dialog_html():
    """Round 27, P5: the dialog's text: the code to type in the app, then (once it links) that it's connected."""
    if _server is None:
        return 'The live link is stopped.'
    if _st['paired']:
        return ('<b>Connected to Suspension Calculator.</b><br><br>Click OK to carry on. The parameters and the sketch '
                '"{}" follow the app; changes here go back to it.{}'.format(SKETCH, '<br><br>' + _st['held'] if _st['held'] else ''))
    copied = _dlg.get('copied')
    note = ('<br><b>Copied.</b> In the app: <b>Paste and connect</b>.' if copied == _server.code else
            '<br>Could not copy it: type it in the app.' if copied == '' else '')
    return ('In the app: <b>Linking</b>, choose <b>Fusion 360</b>, type this code and <b>Connect</b> '
            '(or <b>Copy code</b> here, then <b>Paste and connect</b> there):'
            '<br><br><span style="font-size:20px; letter-spacing:3px"><b>{}</b></span><br>{}<br>'
            'This changes to "Connected" once the app links. You can close it meanwhile: the link keeps waiting. '
            'Only this computer can connect, and only with the code.'.format(_server.code, note))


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
            if args.input.id == 'sc_copy' and _server is not None:
                _dlg['copied'] = _server.code if _copy_text(_server.code) else ''
                _update_dialog()
            elif args.input.id == 'sc_new_code' and _server is not None:
                _save_settings(code=_server.new_code())
                _dlg['copied'] = None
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
        _dlg['copied'] = None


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
            ins.addBoolValueInput('sc_copy', 'Copy code', False, '', False)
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
    { path: `${FUSION_ADDIN}/README.txt`, text: `Suspension Calculator live link for Fusion 360\n\n1. Unzip; keep the ${FUSION_ADDIN} folder.\n2. In Fusion: Utilities > Add-Ins > Scripts and Add-Ins, the Add-Ins tab, + (add from your computer): pick the folder, then Run (tick Run on Startup to keep it).\n3. Open (or create) a parametric design. Utilities > Add-Ins > Suspension Calculator live: it starts and shows a code.\n4. In the app: the Linking menu, choose Fusion, type the code and Connect (or press Copy code in the dialog, then Paste and connect in the app).\n\nThe user parameters (FL_UCA_Out_X...) and the sketch "Suspension hardpoints", in the component "Suspension Calculator", follow the app. Move, turn or joint that component and the app's Placement in Fusion follows (the points' parameters are in the component's own frame). Change a parameter (a point's, the wheelbase, a track, a size, a spring...) or drag a point in the sketch, and the app's design changes (Undo there).\nThe code is kept (the dialog's New code makes another); with Run on Startup ticked, the link starts with Fusion when it was running, and the app links again by itself. Pressed while linked, the button asks whether to stop. Only this computer can connect, and only with the code.\n` },
  ]);
}
