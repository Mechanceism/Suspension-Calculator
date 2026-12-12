import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { motorTorque, wheelDrive, type Powertrain } from '../src/core/vehicle/powertrain';
import { torqueCurve, peakOf, pushCurve, curveStartRpm } from '../src/core/vehicle/powertrainCurve';
import { LineChart, PowertrainCurves, PushChart } from '../src/app/panels/PowertrainChart';

const gas: Powertrain = { kind: 'gas', peakTorque: 300, peakPower: 150, maxRpm: 7000, torqueRpm: 4000, powerRpm: 6000, idleRpm: 900, ratio: 12, efficiency: 0.9 };
const ev: Powertrain = { kind: 'electric', peakTorque: 400, peakPower: 150, maxRpm: 12000, ratio: 9, efficiency: 0.95 };

// Round 10, L1: torque and power against rpm, push and drag against speed.
describe('powertrain curves', () => {
  it('gas: from idle to the redline, the peaks where the model puts them', () => {
    const c = torqueCurve(gas);
    expect(c[0]!.rpm).toBe(900);
    expect(curveStartRpm(gas)).toBe(900);
    expect(c[c.length - 1]!.rpm).toBe(7000);
    for (const p of c) {
      expect(p.torque).toBeCloseTo(motorTorque(gas, p.rpm), 9);
      expect(p.power).toBeCloseTo((p.torque * p.rpm * 2 * Math.PI) / 60 / 1000, 9);
    }
    expect(peakOf(c, 'torque')!.rpm).toBe(4000);
    expect(peakOf(c, 'torque')!.torque).toBeCloseTo(300, 6);
    // The peak power is at the power rpm, and is the peak power asked for (the torque there gives it).
    expect(peakOf(c, 'power')!.rpm).toBe(6000);
    expect(peakOf(c, 'power')!.power).toBeCloseTo(150, 6);
  });

  it('electric: from standstill, full torque up to the base speed, then constant power', () => {
    const c = torqueCurve(ev);
    expect(c[0]!.rpm).toBe(0);
    const base = (150e3 / 400) * (60 / (2 * Math.PI));
    expect(c.some((p) => Math.abs(p.rpm - base) < 1e-9)).toBe(true); // (the corner is a sample)
    expect(peakOf(c, 'torque')!.rpm).toBe(0); // (flat: the first)
    for (const p of c.filter((q) => q.rpm >= base)) expect(p.power).toBeCloseTo(150, 6);
  });

  it('push against speed is the wheel drive; drag is the drag area · v² + rolling', () => {
    const pts = pushCurve(gas, 0.3, 0.4, 120, 60, 20);
    expect(pts).toHaveLength(21);
    for (const p of pts) {
      expect(p.push).toBeCloseTo(wheelDrive(gas, p.v, 0.3).force, 9);
      expect(p.drag).toBeCloseTo(0.4 * p.v * p.v + 120, 9);
    }
  });

  it('draws the charts: titles in display units, peak labels, no chart without data', () => {
    const c = torqueCurve(gas);
    const html = renderToStaticMarkup(createElement(PowertrainCurves, { points: c, peakT: peakOf(c, 'torque'), peakP: peakOf(c, 'power'), marks: [{ x: 7000, label: 'redline' }] }));
    expect(html).toContain('Torque (N·m)');
    expect(html).toContain('Power (kW)');
    expect(html).toContain('300 N·m @ 4000');
    expect(html).toContain('150 kW @ 6000');
    expect(html).toContain('redline');
    expect(html).not.toContain('pt-legend'); // (one series each: the title names it)
    const push = renderToStaticMarkup(createElement(PushChart, { points: pushCurve(gas, 0.3, 0.4, 120, 60), weight: 1000 * 9.80665, top: 50 }));
    expect(push).toContain('pt-legend');
    expect(push).toContain('Push');
    expect(push).toContain('Drag');
    expect(push).toMatch(/top \d+/); // (in the display speed unit)
    expect(renderToStaticMarkup(createElement(LineChart, { title: 'x', xLabel: 'rpm', ariaLabel: 'x', series: [{ name: 'a', color: '#fff', unit: '', points: [{ x: 0, y: 1 }] }] }))).toBe('');
  });
});
