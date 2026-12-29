/**
 * Round 38, step 5: what the Add menu offers at a level (the user: "add the "+Add" and have all the nodes that currently
 * used and that could be used") — on the car, and inside a corner's design. What the corner's type can't have on its own is
 * offered with the change it needs (a linkage part in a standard corner: a custom linkage that moves the same way).
 */
import { useApp, rootOf, resolvedCorner, rockerAllowed, canSteer, layoutOf, type Axle, type DesignState } from '../store';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';
import { customRefusal } from '../../core/suspension/asCustom';
import { SUSPENSION_LABELS } from '../../core/suspension/doubleWishbone';
import type { SignalKind } from '../signalNodes';
import { ask } from '../ask';
import { secondAllowed, secondOf, type SecondWhat } from '../second';
import { ADDABLE, designGroups, nodeGraph, type NodeLevel } from './graph';
import { activate, addAero, addSecond, addAssist, addBrakePart, addDiff, addLinkBody, addMotor, addSignal, addSteerRack, addSwitch, addTireModel, addVersions, makeCustom } from './edits';

export interface AddItem {
  label: string;
  hint: string;
  /** Why it can't be added now. */
  off?: string;
  run: (at: [number, number]) => void;
}
export interface AddSection { head: string; items: AddItem[] }

const CAR_SECTIONS: [string, string[]][] = [
  ['Drive', ['motor', 'diff']], ['Steering', ['steering', 'psteer']], ['Brakes', ['mc', 'valve', 'abs']], ['Tires and air', ['tire', 'aero']],
];

function addCar(kind: string, at: [number, number]) {
  if (kind === 'motor') addMotor(at);
  else if (kind === 'diff') addDiff(at);
  else if (kind === 'steering') addSteerRack(at);
  else if (kind === 'psteer') addAssist(at);
  else if (kind === 'mc' || kind === 'valve' || kind === 'abs') addBrakePart(kind, at);
  else if (kind === 'tire') addTireModel(at);
  else if (kind === 'aero') addAero(at);
  else if (kind.startsWith('signal:')) addSignal(kind.slice(7) as SignalKind, at);
}

/** The nodes here that can have versions and don't. */
function versionItems(d: DesignState, level: NodeLevel): AddItem[] {
  const seen = new Set<string>();
  return nodeGraph(d, level).nodes.flatMap((n): AddItem[] => {
    if (!n.versions || seen.has(n.versions)) return [];
    seen.add(n.versions);
    const g = n.versions.startsWith('design-') ? designGroups(d).find((x) => `design-${x.root}` === n.versions) : null;
    const label = g ? `Design ${'ABCD'[designGroups(d).indexOf(g)]}: ${g.corners.join(', ')}` : n.title;
    return [{ label, hint: `Keep two sets of its values and switch between them${g ? ' (the corner’s whole design)' : ''}`, run: () => addVersions(level, n.versions!) }];
  });
}

export function addMenu(d: DesignState, level: NodeLevel): AddSection[] {
  const sw: AddItem = { label: 'Switch', hint: ADDABLE.find((a) => a.kind === 'switch')!.hint, run: (at) => addSwitch(level, at) };
  const versions = { head: 'Two versions of', items: versionItems(d, level) };
  if (level === 'car') {
    const item = (kind: string): AddItem => { const a = ADDABLE.find((x) => x.kind === kind)!; return { label: a.label, hint: a.hint, run: (at) => addCar(kind, at) }; };
    return [
      ...CAR_SECTIONS.map(([head, kinds]) => ({ head, items: kinds.map(item) })),
      { head: 'Signals', items: ADDABLE.filter((a) => a.kind.startsWith('signal:')).map((a) => item(a.kind)) },
      { head: 'Choose between', items: [sw] },
      { head: 'One per car', items: [{ label: 'Trailer', hint: 'One trailer at the hitch', ...(d.tow.on ? { off: 'It’s on already' } : {}), run: () => useApp.getState().setTow({ on: true }) }] },
      versions,
    ];
  }
  return [...cornerItems(d, level), { head: 'Choose between', items: [{ ...sw, hint: 'Wire two parts’ sockets for the same mount in (the coilover’s lower end on the lower or the upper arm), and its output to the mount: pick the one in use' }] }, versions];
}

/** Inside a corner's design. */
function cornerItems(d: DesignState, level: CornerId): AddSection[] {
  const root = rootOf(level, d.links);
  const corners = CORNER_IDS.filter((id) => rootOf(id, d.links) === root);
  const g = resolvedCorner(d, root).geom, kind = g.kind ?? 'doubleWishbone';
  const type = SUSPENSION_LABELS[kind].replace(/\s*\(.*$/, '').toLowerCase();
  const custom = kind === 'custom' && !!g.custom;
  const no = custom ? null : customRefusal(kind);
  const axles = [...new Set(corners.map((id): Axle => (isFront(id) ? 'front' : 'rear')))];
  const on = corners.join(', ');
  const linkPart = (what: string, hint: string): AddItem => ({
    label: what, hint: custom ? hint : `${hint}. In a ${type}, it first makes the corner a custom linkage that moves exactly as it does now`, ...(no ? { off: no } : {}),
    run: (at) => {
      if (custom) { addLinkBody(level, at); return; }
      void ask(`Make this corner a custom linkage?`, {
        text: `A ${type} has no place for another part. As a custom linkage it moves exactly as it does now (${on}), and parts and joints can be added and wired freely. Undo puts it back.`,
        yes: 'Make it custom and add', no: 'Leave it',
      }).then((yes) => { if (yes && makeCustom(level)) addLinkBody(level, at); });
    },
  });
  const layout = layoutOf(g);
  const noRocker = custom ? 'In a custom linkage a rocker is a body: add an arm or link' : !rockerAllowed(kind) ? `A ${type} has no pushrod and rocker here` : layout === 'rocker' ? 'It has them already' : null;
  const bar = axles.filter((a) => d.shared[a].antiRollBar === 'none'), heave = axles.filter((a) => d.shared[a].heaveSpring === 'none');
  const noBrake = corners.filter((id) => d.settings[id].brake === 'none'), noSteer = corners.filter((id) => !d.settings[id].steered), noDrive = corners.filter((id) => !d.settings[id].powered);
  const st = () => useApp.getState();
  const u = secondOf(g);
  const second = (what: SecondWhat, label: string, hint: string): AddItem => ({
    label, hint, ...(!secondAllowed(kind) ? { off: `A ${type} has no suspension to work on` } : u && (u.what === what || u.what === 'coilover') ? { off: 'It has one already: a corner has one second spring and one second damper' } : {}),
    run: () => addSecond(level, u ? 'coilover' : what),
  });
  return [
    { head: 'Springs and dampers', items: [
      second('spring', 'Second spring', 'Beside the coilover, on mounts of its own: a helper spring, or a spring apart from the damper'),
      second('damper', 'Second damper', 'Beside the coilover, on mounts of its own: twin shocks'),
      second('coilover', 'Second coilover', 'A spring and a damper together, on mounts of their own'),
    ] },
    { head: 'Linkage', items: [
      linkPart('Arm or link', 'A body of the linkage: wire its New joint to the parts it joins'),
      { label: 'Pushrod and rocker', hint: 'The coilover worked by a pushrod through a rocker', ...(noRocker ? { off: noRocker } : {}), run: () => { activate(level); st().setSpringLayout('rocker'); } },
    ] },
    { head: 'Shared with the other side', items: [
      { label: 'Anti-roll bar', hint: 'Its rate and its type are on the car’s axle node', ...(bar.length ? {} : { off: 'Its axle has one already' }), run: () => bar.forEach((a) => st().setShared(a, { antiRollBar: 'wheelRate' })) },
      { label: 'Heave spring', hint: 'Works when both wheels move together', ...(heave.length ? {} : { off: 'Its axle has one already' }), run: () => heave.forEach((a) => st().setShared(a, { heaveSpring: 'wheelRate' })) },
    ] },
    { head: `From the car, to ${on}`, items: [
      { label: 'Brake', hint: 'Wired from the brakes as an axle’s usually are', ...(noBrake.length ? {} : { off: 'It has one already' }), run: () => noBrake.forEach((id) => st().setCornerSetting(id, 'brake', 'outboard')) },
      { label: 'Steering', hint: 'Wired from the first Steering node, through the power steering', ...(!canSteer(kind) ? { off: `A ${type} doesn’t steer` } : noSteer.length ? {} : { off: 'It steers already' }), run: () => noSteer.forEach((id) => st().wireSteer(id, 'assist')) },
      { label: 'Drive', hint: 'Driven by the motor through its axle’s differential', ...(noDrive.length ? {} : { off: 'It’s driven already' }), run: () => noDrive.forEach((id) => st().setCornerSetting(id, 'powered', true)) },
    ] },
  ];
}
