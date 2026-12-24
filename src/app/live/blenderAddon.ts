/**
 * Round 26, L3: the Blender add-on for the live link (File → Live link… → Blender: the download). Installed once
 * (Preferences → Add-ons → Install from Disk), it adds a *Suspension* tab to the 3D view's sidebar: *Start* opens the
 * server (liveServerPy.ts) and shows the pairing code to type in the app. Then:
 *   - the design: the rig the app sends is built in the collection "Suspension Calculator" like the export's script
 *     (the same functions, BLENDER_LIB_PY), the first time whole, after that in place (the bones moved, added or
 *     removed, the empties moved, the models rebuilt), so models parented to the bones stay on them;
 *   - the pose: the app's Corner sliders or Tests playback pose the rig (each bone on its part, rods aimed, the empties
 *     moved);
 *   - a hardpoint moved here (an empty in "Hardpoints") goes to the app; while posed, as the panel chooses: locked
 *     (the empties can't be moved until the design pose) or taken back to the design by the app (which says so, with
 *     Undo).
 * What the app sends waits while a point is being moved, and the rig is only rebuilt in Object Mode.
 */
import { LIVE_SERVER_PY, LIVE_PORT } from './liveServerPy';
import { BLENDER_LIB_PY } from '../blenderExport';
import { zipFiles } from '../zip';

export const BLENDER_ADDON = 'suspension_calculator_live';

export function blenderAddonPy(): string {
  return String.raw`# Suspension Calculator live link for Blender (4.2 or later).
# Install: Edit > Preferences > Add-ons > (the menu at the top right) Install from Disk..., pick this zip, tick it.
# Then in the 3D view's sidebar (N): the Suspension tab > Start, and type the code it shows in the app
# (File > Live link...). The rig follows the app's design and pose; hardpoints moved here change the design.
bl_info = {
    'name': 'Suspension Calculator live link',
    'author': 'Suspension Calculator',
    'version': (1, 0, 0),
    'blender': (4, 2, 0),
    'location': '3D View > Sidebar > Suspension',
    'description': "Links Blender to the Suspension Calculator app: the rig follows the app's design and pose, and hardpoints moved here change the design",
    'category': 'Rigging',
}

import bpy, bmesh, json, math, time, os, contextlib
from mathutils import Matrix, Vector, Quaternion

` + LIVE_SERVER_PY + `
DATA = None
RIG = 'Suspension rig'

` + BLENDER_LIB_PY + String.raw`

# ---- The live link ----
PORT = ${LIVE_PORT}
QUIET = 0.4  # (s after the last move of a point before what the app sent is applied)
_server = None
_state = {}


def _reset_state():
    _state.clear()
    _state.update({
        'design': None, 'pose': None, 'set': {}, 'outbox': {}, 'moving_until': 0.0, 'last_send': 0.0,
        'posed': False, 'status': 'Stopped', 'note': '', 'held': '', 'rev': None,
    })


_reset_state()


def _redraw():
    wm = bpy.context.window_manager
    for win in getattr(wm, 'windows', []):
        for area in win.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


def _context():
    """(Timers have no window: the operators need one.)"""
    wm = bpy.context.window_manager
    for win in getattr(wm, 'windows', []):
        return bpy.context.temp_override(window=win)
    return contextlib.nullcontext()


def _transforming():
    """Is the user moving something right now (a modal transform)?"""
    wm = bpy.context.window_manager
    for win in getattr(wm, 'windows', []):
        for op in getattr(win, 'modal_operators', ()):
            if op.bl_idname.startswith('TRANSFORM_OT'):
                return True
    return False


def _lock_posed():
    return getattr(bpy.context.window_manager, 'sc_posed_moves', 'LOCK') == 'LOCK'


def _rest():
    return {p['name']: Vector(p['rest']) for p in DATA['points']}


def _wanted_bones():
    rest = _rest()
    out = [(b['name'], rest[b['a']], rest[b['b']], None) for b in DATA['bones']]
    for w in DATA['wheels']:
        c, ax = Vector(w['center']), Vector(w['axis'])
        tail = c + ax * max(w['width'] / 2, 0.05)
        out.append((w['name'], c, tail, None))
        out.append((w['name'] + '_Spin', c, tail, w['name']))
    return out


def _child(coll, name):
    """A sub-collection by name (Blender adds .001 when the name is taken elsewhere)."""
    for c in coll.children:
        if c.name == name or c.name.startswith(name + '.'):
            return c
    return None


def _update_rig():
    """Build the rig (the first time) or update it in place. False: not now (not in Object Mode)."""
    if bpy.context.mode != 'OBJECT':
        _state['held'] = 'Leave {} to update the rig.'.format(bpy.context.mode.replace('_', ' ').title())
        return False
    _state['held'] = ''
    coll = bpy.data.collections.get(DATA['collection'])
    rig = bpy.data.objects.get(RIG)
    if coll is None or rig is None or rig.type != 'ARMATURE' or rig.name not in coll.objects:
        run(live=True)
        _state['set'] = {p['name']: Vector(p['rest']) for p in DATA['points']}
        return True
    vl = bpy.context.view_layer
    active, selected = vl.objects.active, [o for o in vl.objects.selected if o is not None]
    hidden = rig.hide_get()
    rig.hide_set(False)
    vl.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = rig.data.edit_bones
    wanted = _wanted_bones()
    names = {w[0] for w in wanted}
    for b in list(eb):
        if b.name not in names:
            eb.remove(b)
    for name, head, tail, parent in wanted:
        b = eb.get(name) or eb.new(name)
        b.head, b.tail, b.roll = head, tail, 0.0
        if parent:
            b.parent = eb.get(parent)
            b.use_connect = False
    bpy.ops.object.mode_set(mode='OBJECT')
    rig.hide_set(hidden)
    vl.objects.active = active
    for o in selected:
        if o.name in vl.objects:
            o.select_set(True)
    # The empties: added, removed, moved to the design.
    pc = _child(coll, 'Hardpoints') or sub(coll, 'Hardpoints')
    keep = set()
    for p in DATA['points']:
        keep.add(p['name'])
        e = bpy.data.objects.get(p['name'])
        if e is None:
            e = bpy.data.objects.new(p['name'], None)
            e.empty_display_type = 'SPHERE'
            e.empty_display_size = 0.012
            pc.objects.link(e)
            e.parent = rig
        e['label'] = p['label']
        e.location = Vector(p['rest'])
        _state['set'][p['name']] = Vector(p['rest'])
    for o in list(pc.objects):
        if o.name not in keep:
            bpy.data.objects.remove(o, do_unlink=True)
            _state['set'].pop(o.name, None)
    # The models: rebuilt (none for points and links).
    mc = _child(coll, 'Models')
    if mc is not None:
        remove_tree(mc)
    if DATA['detail'] != 'points':
        build_models(rig, sub(coll, 'Models'))
    place(coll)
    return True


def _pose(msg):
    rig = bpy.data.objects.get(RIG)
    if rig is None or DATA is None:
        return
    bodies = {}
    for k, v in (msg.get('bodies') or {}).items():
        bodies[k] = Matrix.Translation(Vector(v[:3])) @ Quaternion(v[3:7]).to_matrix().to_4x4()
    pts = msg.get('points') or {}
    rest = _rest()

    def at(n):
        return Vector(pts[n]) if n in pts else rest[n]

    for b in DATA['bones'] + [dict(name=w['name'], body=w['body'], a=None, b=None, stretch=False) for w in DATA['wheels']]:
        pb = rig.pose.bones.get(b['name'])
        if pb is None:
            continue
        pb.rotation_mode = 'QUATERNION'
        rest_m = pb.bone.matrix_local
        if b['body'] is not None:
            basis = bone_basis(b, rest_m, bodies.get(b['body'], Matrix.Identity(4)), None, None, None, None)
        elif b['a'] is not None:
            basis = bone_basis(b, rest_m, None, at(b['a']), at(b['b']), rest[b['a']], rest[b['b']])
        else:
            basis = Matrix.Identity(4)
        loc, q, sc = basis.decompose()
        pb.location, pb.rotation_quaternion, pb.scale = loc, q, sc
    posed = not msg.get('design', True)
    _state['posed'] = posed
    lock = posed and _lock_posed()
    for p in DATA['points']:
        e = bpy.data.objects.get(p['name'])
        if e is None:
            continue
        v = at(p['name'])
        e.location = v
        e.lock_location = (lock, lock, lock)
        _state['set'][p['name']] = v.copy()


def _moved():
    """The hardpoints the user moved since the add-on last set them (their parent's frame: the rig's, metres)."""
    out = {}
    if DATA is None:
        return out
    for name, ref in _state['set'].items():
        e = bpy.data.objects.get(name)
        if e is not None and (e.location - ref).length > 1e-6:
            out[name] = e.location.copy()
    return out


def tick():
    """The link's work on the main thread (a timer every 50 ms; the tests call it themselves)."""
    global DATA
    if _server is None:
        return None
    now = time.time()
    for kind, msg in _server.poll():
        if kind == 'paired':
            _state['status'] = 'Linked to {}'.format(msg.get('app') or 'the app')
        elif kind == 'closed':
            _state['status'] = 'Waiting for the app'
        elif kind == 'code':
            _state['note'] = 'Five wrong codes: a new code.'
        elif kind == 'message':
            t = msg.get('type')
            if t == 'design':
                _state['design'], _state['pose'] = msg, None
            elif t == 'pose':
                _state['pose'] = msg
            elif t == 'rejected':
                _state['note'] = 'Locked in the app (put back): ' + ', '.join(msg.get('names') or [])
        _redraw()
    # Points moved here: to the app (a few times a second while moving).
    moved = _moved()
    if moved:
        _state['moving_until'] = now + QUIET
        if _state['posed'] and _lock_posed():
            for name in moved:  # (typed in, past the lock: put back)
                bpy.data.objects[name].location = _state['set'][name]
            _state['note'] = 'Posed: hardpoints are locked until the design pose (or choose "Taken back to design").'
        else:
            for name, v in moved.items():
                _state['outbox'][name] = v
                _state['set'][name] = v.copy()
    if _transforming():
        _state['moving_until'] = now + QUIET
    if _state['outbox'] and now - _state['last_send'] > 0.1:
        pts = [[n, round(v.x, 6), round(v.y, 6), round(v.z, 6)] for n, v in _state['outbox'].items()]
        _server.send({'type': 'points', 'units': 'm', 'points': pts, 'posed': bool(_state['posed'])})
        _state['outbox'] = {}
        _state['last_send'] = now
    # What the app sent, once the user isn't moving a point.
    if now >= _state['moving_until'] and not _state['outbox']:
        msg = _state['design']
        if msg is not None:
            old = DATA
            DATA = msg['rig']
            with _context():
                done = _update_rig()
            if done:
                _state['design'] = None
                _state['rev'] = msg.get('rev')
            else:
                DATA = old
            _redraw()
        if _state['design'] is None and _state['pose'] is not None and DATA is not None:
            _pose(_state['pose'])
            _state['pose'] = None
    return 0.05


def start(port=None):
    global _server
    if _server is not None:
        return _server
    _reset_state()
    info = {'target': 'blender', 'host': 'Blender ' + bpy.app.version_string,
            'file': os.path.basename(bpy.data.filepath) or 'unsaved file'}
    srv = LiveServer(int(port or PORT), info)
    srv.start()
    _server = srv
    _state['status'] = 'Waiting for the app'
    if not bpy.app.background and not bpy.app.timers.is_registered(tick):
        bpy.app.timers.register(tick, first_interval=0.05, persistent=True)
    return srv


def stop():
    global _server
    if bpy.app.timers.is_registered(tick):
        bpy.app.timers.unregister(tick)
    if _server is not None:
        _server.stop()
    _server = None
    _state['status'] = 'Stopped'
    if DATA is not None:
        for p in DATA['points']:
            e = bpy.data.objects.get(p['name'])
            if e is not None:
                e.lock_location = (False, False, False)


class SC_OT_live_start(bpy.types.Operator):
    bl_idname = 'suspension.live_start'
    bl_label = 'Start'
    bl_description = 'Start the live link: shows a code to type in the app (File > Live link...)'

    def execute(self, context):
        try:
            start(context.window_manager.sc_live_port)
        except OSError as e:
            self.report({'ERROR'}, 'Could not start the live link: {}'.format(e))
            return {'CANCELLED'}
        return {'FINISHED'}


class SC_OT_live_stop(bpy.types.Operator):
    bl_idname = 'suspension.live_stop'
    bl_label = 'Stop'
    bl_description = 'Stop the live link (the rig stays as it is)'

    def execute(self, context):
        stop()
        return {'FINISHED'}


class SC_PT_live(bpy.types.Panel):
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'Suspension'
    bl_label = 'Suspension Calculator'

    def draw(self, context):
        wm = context.window_manager
        col = self.layout.column()
        if _server is None:
            col.label(text='Live link: stopped')
            col.prop(wm, 'sc_live_port')
            col.operator('suspension.live_start', icon='PLAY')
        else:
            box = col.box()
            box.label(text='Code: ' + _server.code, icon='KEYINGSET')
            box.label(text=_state['status'] + (' (port {})'.format(_server.port) if not _server.paired else ''))
            if _state['held']:
                box.label(text=_state['held'], icon='INFO')
            if _state['posed']:
                box.label(text='Posed by the app', icon='POSE_HLT')
            col.operator('suspension.live_stop', icon='PAUSE')
        col.separator()
        col.label(text='A hardpoint moved while posed:')
        col.prop(wm, 'sc_posed_moves', text='')
        if _state.get('note'):
            col.label(text=_state['note'])


def _posed_moves_changed(self, context):
    """(The choice takes effect at once: the empties locked or freed while posed.)"""
    if DATA is None:
        return
    lock = bool(_state.get('posed')) and _lock_posed()
    for p in DATA['points']:
        e = bpy.data.objects.get(p['name'])
        if e is not None:
            e.lock_location = (lock, lock, lock)


_classes = (SC_OT_live_start, SC_OT_live_stop, SC_PT_live)


def register():
    bpy.types.WindowManager.sc_live_port = bpy.props.IntProperty(name='Port', default=PORT, min=1024, max=65535)
    bpy.types.WindowManager.sc_posed_moves = bpy.props.EnumProperty(name='Moved while posed', items=[
        ('LOCK', 'Locked while posed', 'Hardpoints can be moved only at the design pose'),
        ('TAKE_BACK', 'Taken back to design', 'The app takes the move back through the part that carries the point to the design, and says so (with Undo)'),
    ], default='LOCK', update=_posed_moves_changed)
    for c in _classes:
        bpy.utils.register_class(c)


def unregister():
    stop()
    for c in reversed(_classes):
        bpy.utils.unregister_class(c)
    del bpy.types.WindowManager.sc_posed_moves
    del bpy.types.WindowManager.sc_live_port
`;
}

/** The add-on's zip (install it from Blender's Preferences). */
export function blenderAddonZip(): Uint8Array {
  return zipFiles([
    { path: `${BLENDER_ADDON}/__init__.py`, text: blenderAddonPy() },
    { path: `${BLENDER_ADDON}/README.txt`, text: 'Suspension Calculator live link for Blender (4.2 or later)\n\n1. In Blender: Edit > Preferences > Add-ons, the menu at the top right > Install from Disk..., pick this zip (don\'t unzip it), and tick "Suspension Calculator live link".\n2. In the 3D view, press N for the sidebar: the Suspension tab > Start. It shows a code.\n3. In the app: File > Live link..., choose Blender, type the code and Connect.\n\nThe rig (collection "Suspension Calculator") follows the app: its design, and the pose its Corner sliders or a Tests playback give. Move a hardpoint (an empty in "Hardpoints") and the design changes in the app (Undo there). While the app poses the car, the hardpoints are locked, or, if you choose "Taken back to design" in the panel, a move is taken back to the design by the app, which tells you (with Undo).\nOnly this computer can connect, and only with the code.\n' },
  ]);
}
