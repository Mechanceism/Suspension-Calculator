import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';

// Round 8: the Inputs tabs, less cluttered.
describe('Vehicle → Inputs', () => {
  it('has no Corners section (J1: the Corner page has the corner box)', () => {
    const h = renderToStaticMarkup(createElement(VehicleSidebar, { model: null }));
    expect(h).toContain('<summary><span>Vehicle</span>');
    expect(h).not.toContain('<summary><span>Corners</span>');
    expect(h).not.toContain('Front left / right same dimensions');
  });
});
