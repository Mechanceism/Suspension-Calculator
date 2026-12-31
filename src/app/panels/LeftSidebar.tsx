/**
 * Design → One corner: its inputs, a topic at a time (round 38, step 3). The corner is picked at the top, whatever the
 * topic. The Inspector follows what is picked in the view: a part's or a joint's settings, results, loads and strength
 * together.
 */
import { useApp, isHeld } from '../store';
import type { Model } from '../useModel';
import type { CornerTopic } from '../topics';
import { Inspector, CoiloverPlacement } from './Inspector';
import { More } from './FieldRows';
import { Hardpoints, HardpointsNote } from './Hardpoints';
import { SpringFields, DamperFields, SecondFields, SpringNote, DamperNote } from './SpringPanel';
import { TirePanel, TireNote } from './TirePanel';
import { SteeringPanel, SteeringNote } from './SteeringPanel';
import { CornerSetup, CornerPick } from './VehiclePanels';
import { LocksPanel } from './LocksPanel';
import { CornerFreeValues } from './OptimizePanel';
import { Topics, type Topic } from './Topics';
import { StrengthBody } from './StrengthMenu';

export const cornerTopics = (model: Model, locks: number): Topic<CornerTopic>[] => [
  { id: 'inspector', short: 'Inspector', icon: 'inspector', bare: true, body: () => <Inspector model={model} /> },
  { id: 'corner', short: 'Corner', icon: 'corner', apart: true, body: () => <CornerSetup /> },
  { id: 'hardpoints', short: 'Points', title: 'Hardpoints', icon: 'hardpoints', note: <HardpointsNote />, body: () => <Hardpoints /> },
  { id: 'spring', short: 'Spring', title: 'Spring & load', icon: 'spring', note: <SpringNote />, body: () => <><SpringFields /><More label="Where it sits: length and angles…"><CoiloverPlacement /></More><SecondFields /></> },
  { id: 'damper', short: 'Damper', title: 'Damper & bump stop', icon: 'damper', note: <DamperNote />, body: () => <><DamperFields model={model} /><SecondFields /></> },
  { id: 'steering', short: 'Steering', icon: 'steering', note: <SteeringNote />, body: () => <SteeringPanel /> },
  { id: 'tire', short: 'Tire', icon: 'tire', note: <TireNote />, body: () => <TirePanel /> },
  { id: 'strength', short: 'Strength', title: 'Part strengths', icon: 'strength', body: () => <StrengthBody here /> },
  { id: 'locks', short: 'Locks', title: 'Locks and free values', icon: 'locks', apart: true, badge: locks || undefined, body: () => <><LocksPanel /><CornerFreeValues /></> },
];
export const useLockCount = () => useApp((s) => Object.keys(s.locks).length + s.dimensions.filter(isHeld).length);

export function LeftSidebar({ model }: { model: Model }) {
  const tab = useApp((s) => s.leftTab);
  const set = useApp((s) => s.set);
  return (
    <>
      <CornerPick />
      <Topics label="Inputs" topics={cornerTopics(model, useLockCount())} active={tab} onPick={(t) => set('leftTab', t)} />
    </>
  );
}
