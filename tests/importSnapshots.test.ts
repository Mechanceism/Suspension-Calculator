// Round 15, Q17 (user: "add the ability to open multiple snapshots at once? I have to open them 1 by 1 currently").
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { serializeProject } from '../src/app/project';
import { importSnapshots, importSnapshot, useSnapshots } from '../src/app/snapshots';

const project = () => JSON.stringify(serializeProject(pickDesign({ ...useApp.getState(), ...defaultDesign() } as never), 'Untitled layout', { tests: true }));
const file = (name: string, text = project()) => new File([text], name);

describe('several snapshots imported at once (Q17)', () => {
  beforeEach(() => { useSnapshots.setState({ list: [], shown: [], currentListed: false, order: [] }); useApp.setState({ notice: null }); });

  it('each added (ticked, in the order chosen), one notice for them all', async () => {
    const got = await importSnapshots([file('A.susp.json'), file('B.susp.json'), file('C.susp.json')]);
    expect(got.map((x) => x.name)).toEqual(['A', 'B', 'C']);
    const st = useSnapshots.getState();
    expect(st.list.map((x) => x.name)).toEqual(['A', 'B', 'C']);
    expect(st.shown).toEqual(got.map((x) => x.id));
    // Colors of their own.
    expect(new Set(st.list.map((x) => x.color)).size).toBe(3);
    expect(useApp.getState().notice).toMatchObject({ kind: 'info', text: 'Imported 3 snapshots (“A”, “B”, “C”). Compare them in the Results tab.' });
  });

  it("a file that isn't a project: the others still come in, the notice says which failed", async () => {
    const got = await importSnapshots([file('A.susp.json'), file('notes.json', '{ not json'), file('B.susp.json')]);
    expect(got.map((x) => x.name)).toEqual(['A', 'B']);
    const n = useApp.getState().notice!;
    expect(n.kind).toBe('error');
    const [first, second] = n.text.split('\n');
    expect(first).toBe('Imported 2 snapshots (“A”, “B”). Compare them in the Results tab.');
    expect(second).toMatch(/^Could not import notes\.json as a snapshot: /);
  });

  it('one file: the notice as before', async () => {
    await importSnapshot(file('Only.susp.json'));
    expect(useApp.getState().notice).toMatchObject({ kind: 'info', text: 'Imported “Only” as a snapshot. Compare it in the Results tab.' });
  });
});
