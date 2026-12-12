import { describe, it, expect } from 'vitest';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { serializeProject } from '../src/app/project';
import { importedName, importParts } from '../src/app/fileActions';
import { importSnapshot, useSnapshots } from '../src/app/snapshots';

// Round 10, L5c (user): an imported file showed as "Untitled layout" — the name saved inside it — though the user
// had renamed the file. The file's name is used; the saved one only while the file is as it was exported.
describe('imported file names', () => {
  it('takes a renamed file’s name, else the name saved inside', () => {
    expect(importedName('Kart v2.susp.json', 'Untitled layout')).toBe('Kart v2');
    expect(importedName('Untitled layout.susp.json', 'Untitled layout')).toBe('Untitled layout');
    expect(importedName('Untitled layout model.susp.json', 'Untitled layout')).toBe('Untitled layout');
    expect(importedName('Mower tests.susp-tests.json', 'Mower')).toBe('Mower');
    expect(importedName('Mower snapshot 2026-12-12 15.04.susp.json', 'Mower')).toBe('Mower');
    // Characters a download name can't hold come back from the name inside.
    expect(importedName('A_B rev 2.susp.json', 'A/B rev 2')).toBe('A/B rev 2');
    // A rename that ends like a suffix is still the user's.
    expect(importedName('Kart model.susp.json', 'Untitled layout')).toBe('Kart model');
    expect(importedName('Untitled layout (1).susp.json', 'Untitled layout')).toBe('Untitled layout (1)');
    expect(importedName('car.json', 'Saved')).toBe('car');
    expect(importedName('.susp.json', 'Saved')).toBe('Saved');
  });
  it('import and import as a snapshot use it', async () => {
    const file = JSON.stringify(serializeProject(pickDesign({ ...useApp.getState(), ...defaultDesign() } as never), 'Untitled layout', { tests: true }));
    await importParts(new File([file], 'Kart v2.susp.json'), 'all');
    expect(useApp.getState().fileName).toBe('Kart v2');
    await importParts(new File([file], 'Untitled layout.susp.json'), 'model');
    expect(useApp.getState().fileName).toBe('Untitled layout');
    const sn = await importSnapshot(new File([file], 'Before springs.susp.json'));
    expect(sn?.name).toBe('Before springs');
    expect(useSnapshots.getState().list.some((x) => x.name === 'Before springs')).toBe(true);
  });
});
