import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_COLORS, openEnds } from '../../../server/src/layout/geometry.ts';
import type { Aspect } from '../../../server/src/drivers/types.ts';
import type { Cell, Layout } from '../../../server/src/layout/geometry.ts';
import { EmergencyStop } from '../components/EmergencyStop.tsx';
import { SENSOR_COLOR, TrackDrawing, drawnBounds } from './TrackDrawing.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const straight: Cell = { x: 2, y: 1, kind: 'straight', rotation: 0 };
const points: Cell = { x: 5, y: 3, kind: 'switch', rotation: 0, hand: 'right' };

function layout(cells: Cell[], blocks: Layout['blocks'] = []): Layout {
  return { version: 1, width: 24, height: 16, cells, blocks, lamps: [], signals: [], sensors: [] };
}

const at = (container: HTMLElement, x: number, y: number) =>
  container.querySelector(`[data-cell="${x},${y}"]`)!;
const roles = (cell: Element) =>
  [...cell.querySelectorAll('[data-path]')].map((path) => [
    path.getAttribute('data-path'),
    path.getAttribute('data-active'),
  ]);

type Xy = [number, number];

/** The corners of a rect element, clockwise from the top left. */
function box(rect: Element): Xy[] {
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => Number(rect.getAttribute(name)));
  return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
}

/** Whether two rectangles, turned or not, cover any common area. */
function overlap(a: Xy[], b: Xy[]): boolean {
  return [a, b].every((shape) =>
    [0, 1].every((edge) => {
      const axis = [shape[edge + 1][0] - shape[edge][0], shape[edge + 1][1] - shape[edge][1]];
      const span = (points: Xy[]) => points.map(([x, y]) => x * axis[0] + y * axis[1]);
      const [one, other] = [span(a), span(b)];
      return Math.max(...one) > Math.min(...other) && Math.max(...other) > Math.min(...one);
    }),
  );
}

describe('TrackDrawing', () => {
  afterEach(cleanup);

  it('crops to the used cells with one cell of margin', () => {
    const { container } = render(<TrackDrawing layout={layout([straight, points])} cellPx={48} crop />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('48 0 288 240');
    expect(svg.getAttribute('width')).toBe('288');
    expect(svg.getAttribute('height')).toBe('240');
  });

  it('keeps the margin inside the grid, and shows the whole grid when not cropped', () => {
    const corner = layout([{ ...straight, x: 0, y: 0 }]);
    const { container, rerender } = render(<TrackDrawing layout={corner} cellPx={24} crop />);
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 96 96');
    rerender(<TrackDrawing layout={corner} cellPx={24} crop={false} />);
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 1152 768');
    rerender(<TrackDrawing layout={layout([])} cellPx={24} crop />);
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 1152 768');
  });

  it('draws a bend as a curve through the centre and a straight as a line', () => {
    const curve: Cell = { x: 3, y: 1, kind: 'curve', rotation: 0 };
    const { container } = render(<TrackDrawing layout={layout([straight, curve])} cellPx={48} crop />);
    expect(at(container, 2, 1).querySelector('[data-path]')!.getAttribute('d')).toBe('M 96 72 L 144 72');
    expect(at(container, 3, 1).querySelector('[data-path]')!.getAttribute('d')).toBe('M 144 72 Q 168 72 192 48');
  });

  it('draws a sensor dot in the sensor colour, lit when flashing', () => {
    const drawing = { ...layout([straight]), sensors: [{ x: 2, y: 1, sensorId: 'g1' }] };
    const { container, rerender } = render(<TrackDrawing layout={drawing} cellPx={48} crop />);
    const dot = () => container.querySelector('circle[data-sensor="g1"]')!;
    expect(Number(dot().getAttribute('cx'))).toBeCloseTo(134.4);
    expect(Number(dot().getAttribute('cy'))).toBeCloseTo(86.4);
    expect([dot().getAttribute('r'), dot().getAttribute('fill')]).toEqual(['4', '#f08c00']);
    expect(SENSOR_COLOR).toBe('#f08c00');
    expect(dot().getAttribute('class')).toBeNull();
    expect(dot().getAttribute('stroke')).toBeNull();
    rerender(<TrackDrawing layout={drawing} cellPx={48} crop flashing={new Set(['g1'])} />);
    expect(dot().getAttribute('class')).toBe('flash');
    expect(dot().getAttribute('stroke')).not.toBeNull();
    expect(drawnBounds({ ...layout([]), sensors: drawing.sensors })).toEqual({ minX: 2, minY: 1, maxX: 2, maxY: 1 });
  });

  it('has no buttons without a tap handler', () => {
    render(<TrackDrawing layout={layout([straight])} cellPx={48} crop={false} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('taps a track cell on click and Enter', () => {
    const onCellTap = vi.fn();
    render(<TrackDrawing layout={layout([straight, points])} cellPx={48} crop onCellTap={onCellTap} />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    const button = screen.getByRole('button', { name: 'switch' });
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
    fireEvent.keyDown(button, { key: 'Enter', code: 'Enter', repeat: true });
    expect(onCellTap.mock.calls).toEqual([[5, 3], [5, 3]]);
  });

  it('leaves the space bar to the emergency stop', () => {
    const onCellTap = vi.fn();
    const send = vi.fn();
    render(
      <>
        <EmergencyStop send={send} />
        <TrackDrawing layout={layout([points])} cellPx={48} crop onCellTap={onCellTap} />
      </>,
    );
    const button = screen.getByRole('button', { name: 'switch' });
    fireEvent.keyDown(button, { key: ' ', code: 'Space' });
    fireEvent.keyUp(button, { key: ' ', code: 'Space' });
    expect(onCellTap).not.toHaveBeenCalled();
    expect(send.mock.calls).toEqual([[{ type: 'stopAll' }]]);
  });

  it('labels a cell with labelOf', () => {
    render(
      <TrackDrawing layout={layout([points])} cellPx={48} crop labelOf={() => 'Yard'} onCellTap={() => {}} />,
    );
    expect(screen.getByRole('button', { name: 'Yard' })).toBeTruthy();
  });

  it('taps empty cells only when the whole grid is shown', () => {
    const onCellTap = vi.fn();
    const { container, rerender } = render(
      <TrackDrawing layout={layout([straight])} cellPx={48} crop={false} onCellTap={onCellTap} />,
    );
    fireEvent.click(at(container, 0, 0));
    expect(onCellTap.mock.calls).toEqual([[0, 0]]);
    expect(at(container, 0, 0).getAttribute('aria-label')).toBe('1, 1');
    rerender(<TrackDrawing layout={layout([straight])} cellPx={48} crop onCellTap={onCellTap} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it.each([
    ['turn', [['straight', 'false'], ['turn', 'true']]],
    ['straight', [['turn', 'false'], ['straight', 'true']]],
    [null, [['straight', 'false'], ['turn', 'false']]],
  ] as const)('shows a switch at %s', (position, expected) => {
    const { container } = render(
      <TrackDrawing layout={layout([points])} cellPx={48} crop positionOf={() => position} />,
    );
    // The active path comes last, so that it is drawn on top.
    expect(roles(at(container, 5, 3))).toEqual(expected);
  });

  it('draws both ways of a switch solid without positions', () => {
    const { container } = render(<TrackDrawing layout={layout([points])} cellPx={48} crop />);
    expect(roles(at(container, 5, 3))).toEqual([['straight', 'true'], ['turn', 'true']]);
  });

  it('marks a manual switch as thrown by hand', () => {
    const manual: Cell = { ...points, x: 3, kind: 'manualSwitch' };
    const { container } = render(<TrackDrawing layout={layout([points, manual])} cellPx={48} crop />);
    expect(at(container, 3, 3).querySelector('[data-by-hand]')).not.toBeNull();
    expect(at(container, 5, 3).querySelector('[data-by-hand]')).toBeNull();
  });

  it('outlines cells in red and marks the selected one', () => {
    const { container } = render(
      <TrackDrawing
        layout={layout([straight, points])}
        cellPx={48}
        crop
        outlined={(cell) => cell.kind === 'switch'}
        selected={{ x: 2, y: 1 }}
      />,
    );
    expect(at(container, 5, 3).querySelector('[data-outline]')!.getAttribute('stroke')).toBe('#b00020');
    expect(at(container, 2, 1).querySelector('[data-outline]')).toBeNull();
    expect(at(container, 2, 1).querySelector('[data-selected]')).not.toBeNull();
    expect(at(container, 5, 3).querySelector('[data-selected]')).toBeNull();
  });

  it('marks every open end when asked', () => {
    const track = layout([straight, points]);
    const { container, rerender } = render(<TrackDrawing layout={track} cellPx={48} crop />);
    expect(container.querySelectorAll('[data-open-end]')).toHaveLength(0);
    rerender(<TrackDrawing layout={track} cellPx={48} crop markOpenEnds />);
    expect(container.querySelectorAll('[data-open-end]')).toHaveLength(openEnds(track).length);
  });

  it('tints the cells of a block with its color', () => {
    const block = {
      id: 'b1', name: 'Yard', color: BLOCK_COLORS[3], speedClass: 'normal' as const,
      cells: [{ x: 2, y: 1 }], stopPoints: [],
    };
    const { container } = render(
      <TrackDrawing layout={layout([straight, points], [block])} cellPx={48} crop />,
    );
    const tint = at(container, 2, 1).querySelector('[data-tint]')!;
    expect(tint.getAttribute('fill')).toBe(BLOCK_COLORS[3]);
    expect(Number(tint.getAttribute('fill-opacity'))).toBeLessThan(0.5);
    expect(at(container, 5, 3).querySelector('[data-tint]')).toBeNull();
  });

  it('draws an arrow for every stop point, pointing toward its point', () => {
    const stops = [{ x: 2, y: 1, toward: 2 as const }, { x: 5, y: 3, toward: 6 as const }];
    const { container } = render(
      <TrackDrawing layout={layout([straight, points])} cellPx={48} crop stopPoints={stops} />,
    );
    expect(container.querySelectorAll('[data-stop-point]')).toHaveLength(2);
    const arrow = at(container, 2, 1).querySelector('[data-stop-point="2,1,2"]')!;
    // Drawn pointing up, then turned 90 degrees to the east, right of the centre of the cell.
    expect(arrow.getAttribute('transform')).toBe('translate(136.8 72) rotate(90)');
    expect(at(container, 5, 3).querySelector('[data-stop-point="5,3,6"]')).not.toBeNull();
  });

  const lamp = (lightId: string, x = 2) => ({ x, y: 1, lightId });
  const symbol = (container: HTMLElement, attribute: string, id: string) =>
    container.querySelector(`[${attribute}="${id}"]`)!;

  it('draws a lamp in the top-left corner of its square, on, off or broken', () => {
    const drawn = { ...layout([straight]), lamps: [lamp('a'), lamp('b', 3), lamp('gone', 4)] };
    const { container } = render(<TrackDrawing layout={drawn} cellPx={48} crop lights={{ a: true, b: false }} />);
    expect(['a', 'b', 'gone'].map((id) => symbol(container, 'data-lamp', id).getAttribute('class'))).toEqual([
      'on', 'off', 'broken',
    ]);
    const circle = symbol(container, 'data-lamp', 'a').querySelector('circle')!;
    expect([circle.getAttribute('cx'), circle.getAttribute('cy')]).toEqual(['106', '58']);
    const broken = symbol(container, 'data-lamp', 'gone').querySelector('circle')!;
    expect(broken.getAttribute('stroke')).toBe('#b00020');
    expect(broken.getAttribute('stroke-dasharray')).toBeTruthy();
  });

  it('includes lamps beside the track in the cropped drawing', () => {
    const drawn = { ...layout([straight]), lamps: [lamp('a', 6)] };
    const { container } = render(<TrackDrawing layout={drawn} cellPx={48} crop />);
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('48 0 336 144');
  });

  it('draws a signal as a mast with a dot per aspect, the shown one lit', () => {
    const signals = [
      { x: 2, y: 1, signalId: 'a', toward: 2 as const },
      { x: 5, y: 3, signalId: 'gone', toward: 6 as const },
    ];
    const { container } = render(
      <TrackDrawing
        layout={{ ...layout([straight, points]), signals }}
        cellPx={48}
        crop
        aspects={{ a: { aspect: 'go', has: ['stop', 'go', 'caution'] } }}
      />,
    );
    const mast = symbol(container, 'data-signal', 'a');
    expect(mast.getAttribute('data-aspect')).toBe('go');
    expect(mast.getAttribute('transform')).toBe('translate(120 72) rotate(90)');
    expect(
      [...mast.querySelectorAll('[data-dot]')].map((dot) => [
        dot.getAttribute('data-dot'),
        dot.getAttribute('data-lit'),
        dot.getAttribute('fill'),
      ]),
    ).toEqual([['stop', 'false', '#fff'], ['go', 'true', '#2b8a3e'], ['caution', 'false', '#fff']]);
    const broken = symbol(container, 'data-signal', 'gone');
    expect(broken.getAttribute('class')).toBe('broken');
    expect(broken.querySelectorAll('[data-dot]')).toHaveLength(0);
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7] as const)('keeps a signal facing %s clear of the lamp on its square', (toward) => {
    const drawn = { ...layout([straight]), lamps: [lamp('a')], signals: [{ x: 2, y: 1, signalId: 'a', toward }] };
    const shown = (has: Aspect[]) => ({ a: { aspect: 'stop' as const, has } });
    for (const aspects of [shown(['stop', 'go']), shown(['stop', 'go', 'caution']), {}]) {
      const { container } = render(<TrackDrawing layout={drawn} cellPx={48} crop aspects={aspects} />);
      const corner = box(symbol(container, 'data-lamp', 'a').querySelector('rect')!);
      const mast = symbol(container, 'data-signal', 'a');
      const [, cx, cy, degrees] = mast.getAttribute('transform')!.match(/translate\((\S+) (\S+)\) rotate\((\S+)\)/)!;
      const angle = (Number(degrees) * Math.PI) / 180;
      const place = ([x, y]: Xy): Xy => [
        Number(cx) + x * Math.cos(angle) - y * Math.sin(angle),
        Number(cy) + x * Math.sin(angle) + y * Math.cos(angle),
      ];
      const hit = box(mast.querySelector('rect')!);
      expect(overlap(hit.map(place), corner)).toBe(false);
      // The square of the signal, which the drawn parts may not leave.
      const inside = ([x, y]: Xy, margin: number) => {
        expect(Math.abs(x - Number(cx)) + margin).toBeLessThanOrEqual(24);
        expect(Math.abs(y - Number(cy)) + margin).toBeLessThanOrEqual(24);
      };
      for (const circle of mast.querySelectorAll('circle')) {
        const [x, y] = place([Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy'))]);
        const radius = Number(circle.getAttribute('r')) + Number(circle.getAttribute('stroke-width')) / 2;
        expect(Number(circle.getAttribute('r'))).toBeGreaterThanOrEqual(4.5);
        inside([x, y], radius);
        const [left, top] = corner[0];
        const [right, bottom] = corner[2];
        const away = Math.hypot(x - Math.min(Math.max(x, left), right), y - Math.min(Math.max(y, top), bottom));
        expect(away).toBeGreaterThan(radius);
      }
      // The mast may pass through the padding around the lamp, but not touch the lamp itself.
      const lamp = symbol(container, 'data-lamp', 'a').querySelector('circle')!;
      const [lampX, lampY, lampRadius] = ['cx', 'cy', 'r'].map((name) => Number(lamp.getAttribute(name)));
      const post = mast.querySelector('path')!;
      const width = Number(post.getAttribute('stroke-width'));
      expect(width).toBeGreaterThanOrEqual(3);
      const numbers = post.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
      for (let i = 0; i < numbers.length; i += 2) {
        const [x, y] = place([numbers[i], numbers[i + 1]]);
        inside([x, y], 0);
        expect(Math.hypot(x - lampX, y - lampY)).toBeGreaterThan(lampRadius + 1 + width / 2);
      }
      cleanup();
    }
  });

  // As much mast as showed below the lowest dot when the dots were smaller.
  it.each([
    [['stop', 'go'], 5.5, 8],
    [['stop', 'go', 'caution'], 4.5, 5],
  ] as Array<[Aspect[], number, number]>)('draws the dots of %s apart, above a mast that shows', (has, size, shows) => {
    const drawn = { ...layout([straight]), signals: [{ x: 2, y: 1, signalId: 'a', toward: 0 as const }] };
    const { container } = render(
      <TrackDrawing layout={drawn} cellPx={48} crop aspects={{ a: { aspect: 'stop', has } }} />,
    );
    const mast = symbol(container, 'data-signal', 'a');
    const dots = [...mast.querySelectorAll('[data-dot]')].map((dot) => {
      const [y, r, width] = ['cy', 'r', 'stroke-width'].map((name) => Number(dot.getAttribute(name)));
      expect(r).toBe(size);
      return { top: y - r - width / 2, bottom: y + r + width / 2 };
    });
    expect(dots).toHaveLength(has.length);
    for (let i = 1; i < dots.length; i++) expect(dots[i].top).toBeGreaterThan(dots[i - 1].bottom);
    const [, end] = mast.querySelector('path')!.getAttribute('d')!.match(/L \S+ (\S+)/)!;
    expect(Number(end) - dots.at(-1)!.bottom).toBeGreaterThanOrEqual(shows);
  });

  it('lets a tap through lamps and signals that have nothing to do', () => {
    const drawn = { ...layout([straight]), lamps: [lamp('a')], signals: [{ x: 2, y: 1, signalId: 'a', toward: 2 as const }] };
    const { container } = render(<TrackDrawing layout={drawn} cellPx={48} crop onCellTap={() => {}} />);
    expect(symbol(container, 'data-lamp', 'a').getAttribute('pointer-events')).toBe('none');
    expect(symbol(container, 'data-signal', 'a').getAttribute('pointer-events')).toBe('none');
  });

  const block: Layout['blocks'][number] = {
    id: 'k1', name: 'Home', color: BLOCK_COLORS[0], speedClass: 'normal',
    cells: [{ x: 2, y: 1 }], stopPoints: [{ x: 2, y: 1, toward: 2 }],
  };

  it('shades the cells of a reserved block in the given colour instead of its own', () => {
    const { container } = render(
      <TrackDrawing layout={layout([straight, points], [block])} cellPx={48} crop shades={{ k1: '#123456' }} />,
    );
    const shade = at(container, 2, 1).querySelector('[data-reserved]')!;
    expect([shade.getAttribute('data-reserved'), shade.getAttribute('fill')]).toEqual(['k1', '#123456']);
    expect(at(container, 2, 1).querySelector('[data-tint]')).toBeNull();
    expect(at(container, 5, 3).querySelector('[data-reserved]')).toBeNull();
  });

  it('draws a train marker with an arrow towards its direction, which lets taps through', () => {
    const markers = [{ trainId: 't1', x: 2, y: 1, toward: 6 as const, color: '#123456', label: 'Loco' }];
    render(<TrackDrawing layout={layout([straight])} cellPx={48} crop markers={markers} />);
    const marker = screen.getByRole('img', { name: 'Loco' });
    expect(marker.getAttribute('data-train')).toBe('t1');
    expect(marker.getAttribute('transform')).toBe('translate(120 72) rotate(270)');
    expect(marker.getAttribute('pointer-events')).toBe('none');
    expect(marker.querySelector('circle')!.getAttribute('fill')).toBe('#123456');
    expect(marker.querySelector('[data-arrow]')).not.toBeNull();
  });

  it('makes stop points buttons on top of their cell when they have an action', () => {
    const onTap = vi.fn();
    const onCellTap = vi.fn();
    render(
      <TrackDrawing
        layout={layout([straight])}
        cellPx={48}
        crop
        onCellTap={onCellTap}
        stopPoints={block.stopPoints}
        stopPointAction={() => ({ label: 'Here', title: 'Here', onTap })}
      />,
    );
    const stop = screen.getByRole('button', { name: 'Here' });
    expect(stop.getAttribute('data-stop-point')).toBe('2,1,2');
    fireEvent.click(stop);
    fireEvent.keyDown(stop, { key: 'Enter' });
    fireEvent.keyDown(stop, { key: ' ', code: 'Space' });
    expect(onTap).toHaveBeenCalledTimes(2);
    expect(onCellTap).not.toHaveBeenCalled();
  });
});
