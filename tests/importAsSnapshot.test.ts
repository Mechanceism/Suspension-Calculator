// Round 15, Q18 (user: "if you try to import a model file it doesn't offer to bring in as a snapshot instead, that
// would be a nice addition to that prompt").
import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { serializeProject } from '../src/app/project';
import { usePendingImport } from '../src/app/fileActions';
import { useSnapshots } from '../src/app/snapshots';
import { ImportDialog, importPendingAsSnapshot } from '../src/app/panels/FileMenu';

const project = () => JSON.stringify(serializeProject(pickDesign({ ...useApp.getState(), ...defaultDesign() } as never), 'Untitled layout', { tests: true }));
const dialog = (file: File, part: Parameters<typeof ImportDialog>[0]['part']) => renderToStaticMarkup(createElement(ImportDialog, { file, part, parts: { model: true, tests: false } }));

describe('the import prompt offers Add as snapshot (Q18)', () => {
  beforeEach(() => { useSnapshots.setState({ list: [], shown: [], currentListed: false, order: [] }); usePendingImport.setState({ file: null, part: 'all' }); });

  it('for a project file (all, model or tests), not for settings, a tire or aero data', () => {
    const file = new File([project()], 'Kart.susp.json');
    for (const part of ['all', 'model', 'tests'] as const) {
      expect(dialog(file, part)).toContain('>Add as snapshot</button>');
    }
    for (const part of ['settings', 'tire', 'aero'] as const) {
      const html = dialog(file, part);
      expect(html).toContain('Import “Kart.susp.json”');
      expect(html).not.toContain('Add as snapshot');
    }
  });

  it('adds the file to the snapshots, the prompt closes, and the design stays as it is', async () => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    const before = JSON.stringify(pickDesign(useApp.getState()));
    usePendingImport.setState({ file: new File([project()], 'Kart rev 3.susp.json'), part: 'model' });
    importPendingAsSnapshot();
    expect(usePendingImport.getState().file).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(useSnapshots.getState().list.map((x) => x.name)).toEqual(['Kart rev 3']);
    expect(useApp.getState().fileName).toBe('Mine');
    expect(JSON.stringify(pickDesign(useApp.getState()))).toBe(before);
  });
});
