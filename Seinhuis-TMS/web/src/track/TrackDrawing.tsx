// The schematic drawing of a layout, one SVG group per cell. What a tap does is up to the caller.
import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import type { Position } from '../../../server/src/controller.ts';
import type { Aspect } from '../../../server/src/drivers/types.ts';
import { cellLabel, openEnds, paths, points, usedBounds } from '../../../server/src/layout/geometry.ts';
import type { Cell, Lamp, Layout, LayoutSensor, LayoutSignal, Path, Point, StopPoint } from '../../../server/src/layout/geometry.ts';
import { travelAt } from '../../../server/src/engine/travel.ts';
import type { Travel } from '../../../server/src/engine/travel.ts';
import { BASE_CELL_PX } from './zoom.ts';

/** Size of a cell in the units of the viewBox. */
const SIZE = BASE_CELL_PX;
/** Wide enough to stay visible at 50 %. */
const TRACK_WIDTH = 8;

/** One per train, by its index in the configuration. */
export const TRAIN_COLORS: readonly string[] = ['#1864ab', '#d9480f', '#2b8a3e', '#862e9c', '#c92a2a', '#0b7285'];

export const SENSOR_COLOR = '#f08c00';

/** The connection points within a cell: edge middles and corners, clockwise from the top. */
const AT: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5], [0, 0],
];

interface Props {
  layout: Layout;
  cellPx: number;
  /** Only the cells in use, with one cell of margin. */
  crop: boolean;
  /** Without it, both ways of a switch are drawn solid. */
  positionOf?: (cell: Cell) => Position | null;
  outlined?: (cell: Cell) => boolean;
  markOpenEnds?: boolean;
  selected?: { x: number; y: number } | null;
  labelOf?: (cell: Cell) => string;
  /** Drawn as arrows in the direction of travel. */
  stopPoints?: StopPoint[];
  /** Turns the stop points into symbols on top of the cells, like lamps and signals. */
  stopPointAction?: (stop: StopPoint) => SymbolAction;
  /** Colour per reserved block id. */
  shades?: Record<string, string>;
  markers?: TrainMarker[];
  /** Cells whose switch a train waits for, outlined in its colour. */
  handSwitches?: HandSwitch[];
  onCellTap?: (x: number, y: number) => void;
  /** Whether each light is on; a lamp whose light is missing is drawn broken. */
  lights?: Record<string, boolean | undefined>;
  /** What each signal shows and can show; a missing signal is drawn broken. */
  aspects?: Record<string, { aspect: Aspect; has: Aspect[] } | undefined>;
  /** Without these, lamps and signals let a tap through to their cell. */
  lampAction?: (lightId: string) => SymbolAction;
  signalAction?: (signalId: string) => SymbolAction;
  /** Ids of the sensors drawn lit. */
  flashing?: ReadonlySet<string>;
  /** Draws the lines between the squares darker. */
  grid?: boolean;
  /** Squares lit up, as `x,y`. */
  marked?: ReadonlySet<string>;
}

export interface HandSwitch {
  trainId: string;
  x: number;
  y: number;
  color: string;
  label: string;
}

export interface MarkerTravel extends Travel {
  /** When `elapsed` was right, on the page's `performance.now()`. */
  receivedAt: number;
  /** How fast its time runs: the speed-up of test mode. */
  rate: number;
}

/** A train on the drawing, facing `toward`; without it, only the block it is in is known. */
export interface TrainMarker {
  trainId: string;
  x: number;
  y: number;
  toward?: Point;
  color: string;
  label: string;
  /** The train moves: it is drawn where these say, instead of at x, y. */
  travel?: MarkerTravel;
  /** The train may be anywhere in the block: drawn as a question, with the label written out. */
  lost?: boolean;
}

/** What a lamp, signal or stop point says, and what a tap on it does. */
export interface SymbolAction {
  label: string;
  title: string;
  /** Missing when a tap does nothing. */
  onTap?: () => void;
}

const ASPECT_COLORS: Record<Aspect, string> = { stop: '#d00000', go: '#2b8a3e', caution: '#f2b705' };
const BROKEN = { fill: '#fff', stroke: '#b00020', strokeWidth: 3, strokeDasharray: '3 2' };

const key = ({ x, y }: { x: number; y: number }) => `${x},${y}`;

/** The squares with anything on them; a lamp may be beside the track. */
export function drawnBounds({ cells, lamps, signals, sensors }: Layout) {
  return usedBounds({ cells: [...cells, ...lamps, ...signals, ...sensors] as Cell[] });
}

/** The squares drawn, from the first to the last column and row. */
export function view(layout: Layout, crop: boolean) {
  const used = crop ? drawnBounds(layout) : null;
  if (!used) return { minX: 0, minY: 0, maxX: layout.width - 1, maxY: layout.height - 1 };
  return {
    minX: Math.max(used.minX - 1, 0),
    minY: Math.max(used.minY - 1, 0),
    maxX: Math.min(used.maxX + 1, layout.width - 1),
    maxY: Math.min(used.maxY + 1, layout.height - 1),
  };
}

/** A point of the cell at (x, y), moved `inset` of the way to the centre. */
function pointAt(x: number, y: number, point: Point, inset = 0): [number, number] {
  const [dx, dy] = AT[point];
  return [(x + dx + (0.5 - dx) * inset) * SIZE, (y + dy + (0.5 - dy) * inset) * SIZE];
}

function pathData(x: number, y: number, { from, to }: Path): string {
  const start = pointAt(x, y, from).join(' ');
  const end = pointAt(x, y, to).join(' ');
  if ((from + 4) % 8 === to) return `M ${start} L ${end}`;
  return `M ${start} Q ${pointAt(x, y, from, 1).join(' ')} ${end}`;
}

function Track({ cell, position }: { cell: Cell; position: Position | null | undefined }) {
  const { x, y, kind, rotation } = cell;

  if (kind === 'buffer') {
    const end = points(cell)[0];
    // The crossbar lies across the track, through the centre.
    const [left, right] = [(end + 2) % 8, (end + 6) % 8] as Point[];
    return (
      <path
        d={`M ${pointAt(x, y, end).join(' ')} L ${pointAt(x, y, end, 1).join(' ')} M ${pointAt(x, y, left, 0.4).join(' ')} L ${pointAt(x, y, right, 0.4).join(' ')}`}
        stroke="#111"
        strokeWidth={TRACK_WIDTH}
        fill="none"
      />
    );
  }

  const ways = paths(cell).map((path) => ({
    ...path,
    active: path.role === null || position === undefined || path.role === position,
  }));
  // Active ways last, so that they are drawn over the faint ones.
  ways.sort((a, b) => Number(a.active) - Number(b.active));

  // Tells a switch thrown by hand from a motorised one: a ring on the side away from the turn.
  const ring = ((rotation + (cell.hand === 'left' ? 4 : 0)) % 8) as Point;
  const [ringX, ringY] = pointAt(x, y, ring, 0.4);

  return (
    <>
      {ways.map((way) => (
        <path
          key={`${way.from}-${way.to}`}
          data-path={way.role ?? ''}
          data-active={way.active}
          d={pathData(x, y, way)}
          stroke={way.active ? '#111' : '#b0b0b0'}
          strokeWidth={TRACK_WIDTH}
          fill="none"
        />
      ))}
      {kind === 'manualSwitch' && (
        <circle data-by-hand cx={ringX} cy={ringY} r={SIZE * 0.1} fill="#fff" stroke="#0b4f9c" strokeWidth={3} />
      )}
    </>
  );
}

/** The group of a lamp, signal or stop point, on top of the cells so that a tap on it does not reach the cell. */
function symbolProps(action: SymbolAction | undefined) {
  if (!action) return { pointerEvents: 'none' };
  const { label, onTap } = action;
  if (!onTap) return { role: 'img', 'aria-label': label };
  return {
    role: 'button',
    tabIndex: 0,
    'aria-label': label,
    onClick: onTap,
    // Not the space bar, as for the cells.
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !event.repeat) onTap();
    },
    style: { cursor: 'pointer' },
  };
}

/** An arrow in the direction of travel, near the side of the cell it points to. */
function StopArrow({ stop, action }: { stop: StopPoint; action?: SymbolAction }) {
  const { x, y, toward } = stop;
  const [cx, cy] = pointAt(x, y, toward, 0.3);
  return (
    <g
      data-stop-point={`${x},${y},${toward}`}
      transform={`translate(${cx} ${cy}) rotate(${toward * 45})`}
      {...(action && symbolProps(action))}
    >
      {action && <title>{action.title}</title>}
      {/* A larger target than the arrow, clear of one pointing the other way. */}
      {action && <circle r={12} fill="transparent" />}
      <path d="M 0 -9 L 8 7 L -8 7 Z" fill="#0b4f9c" stroke="#fff" strokeWidth={2} />
    </g>
  );
}

const placeTransform = (x: number, y: number, angle: number) => `translate(${x * SIZE} ${y * SIZE}) rotate(${angle})`;

const elapsedNow = ({ elapsed, receivedAt, rate }: MarkerTravel) => elapsed + (performance.now() - receivedAt) * rate;

/** Where a moving train is now; null when its way is not known. */
function travelTransform(travel: MarkerTravel): string | null {
  const at = travelAt(travel.path, elapsedNow(travel));
  return at && placeTransform(at.x, at.y, at.angle);
}

function Train({ marker }: { marker: TrainMarker }) {
  const { trainId, x, y, toward, color, label, lost, travel } = marker;
  const group = useRef<SVGGElement>(null);
  const { path, elapsed, receivedAt, rate } = travel ?? {};
  // Moves only this marker: drawing the whole track again for every frame would be slow.
  useEffect(() => {
    if (!path || elapsed === undefined || receivedAt === undefined || rate === undefined) return;
    const now = { path, elapsed, receivedAt, rate };
    let frame = 0;
    const move = () => {
      const transform = travelTransform(now);
      if (transform === null) return;
      group.current?.setAttribute('transform', transform);
      if (elapsedNow(now) < path[path.length - 1].until) frame = requestAnimationFrame(move);
    };
    move();
    return () => cancelAnimationFrame(frame);
  }, [path, elapsed, receivedAt, rate]);
  const moving = travel ? travelTransform(travel) : null;
  return (
    <g
      ref={group}
      data-train={trainId}
      role="img"
      aria-label={label}
      transform={moving ?? placeTransform(x + 0.5, y + 0.5, (toward ?? 0) * 45)}
      pointerEvents="none"
    >
      {lost ? (
        <>
          <circle r={13} fill="#fff" stroke={color} strokeWidth={3} strokeDasharray="5 3" />
          <text y={6} textAnchor="middle" fontSize={17} fontWeight="bold" fill={color}>
            ?
          </text>
          {/* A white edge keeps it readable over the track. */}
          <text y={23} textAnchor="middle" fontSize={9} fontWeight="bold" fill="#111" stroke="#fff" strokeWidth={3} paintOrder="stroke">
            {label}
          </text>
        </>
      ) : (
        <circle r={13} fill={color} stroke="#fff" strokeWidth={2} />
      )}
      {(toward !== undefined || moving !== null) && (
        <path data-arrow d="M 0 -9 L 7 1 L 2.5 1 L 2.5 8 L -2.5 8 L -2.5 1 L -7 1 Z" fill="#fff" />
      )}
    </g>
  );
}

/** A thick, pulsing outline; taps go through to the cell. */
function HandSwitchMark({ mark }: { mark: HandSwitch }) {
  const { x, y, color, label } = mark;
  return (
    <rect
      data-hand-switch={`${x},${y}`}
      role="img"
      aria-label={label}
      x={x * SIZE + 3}
      y={y * SIZE + 3}
      width={SIZE - 6}
      height={SIZE - 6}
      fill="none"
      stroke={color}
      strokeWidth={6}
      pointerEvents="none"
    >
      <animate attributeName="stroke-opacity" values="1;0.25;1" dur="1s" repeatCount="indefinite" />
    </rect>
  );
}

/** A light, in the top-left corner of its square. */
function LampSymbol({ lamp, on, action }: { lamp: Lamp; on: boolean | undefined; action?: SymbolAction }) {
  const [x, y] = [lamp.x * SIZE, lamp.y * SIZE];
  const state = on === undefined ? 'broken' : on ? 'on' : 'off';
  const look = on === undefined ? BROKEN : { fill: on ? '#ffd43b' : '#fff', stroke: '#111', strokeWidth: 2 };
  return (
    <g data-lamp={lamp.lightId} className={state} {...symbolProps(action)}>
      {action && <title>{action.title}</title>}
      <rect x={x} y={y} width={18} height={18} fill="transparent" />
      <circle cx={x + 10} cy={y + 10} r={6} {...look} />
    </g>
  );
}

/** A sensor, in the bottom-right corner of its square; taps go through to the cell. */
function SensorDot({ sensor, lit }: { sensor: LayoutSensor; lit: boolean }) {
  return (
    <circle
      data-sensor={sensor.sensorId}
      className={lit ? 'flash' : undefined}
      cx={(sensor.x + 0.8) * SIZE}
      cy={(sensor.y + 0.8) * SIZE}
      r={4}
      fill={SENSOR_COLOR}
      {...(lit && { stroke: '#ffd43b', strokeWidth: 6 })}
      pointerEvents="none"
    />
  );
}

/**
 * A mast beside the track, drawn for travel upwards and turned to `toward`. It stands to the right,
 * or to the left where that would cover the lamp in the top-left corner of the square.
 */
function SignalSymbol(props: {
  signal: LayoutSignal;
  shown: { aspect: Aspect; has: Aspect[] } | undefined;
  action?: SymbolAction;
}) {
  const { signal, shown, action } = props;
  const [cx, cy] = [(signal.x + 0.5) * SIZE, (signal.y + 0.5) * SIZE];
  const x = signal.toward >= 4 && signal.toward <= 6 ? -12 : 12;
  // As large as fits without the dots touching: turned to a diagonal, the square and the lamp
  // leave little room, so three dots are smaller than two.
  const dots = shown?.has.length === 3 ? { r: 4.5, top: -13, step: 10.75 } : { r: 5.5, top: -11.5, step: 13 };
  // The mast starts at the lowest dot, so that it shows as long as there is room for.
  const from = shown ? dots.top + (shown.has.length - 1) * dots.step : -3;
  return (
    <g
      data-signal={signal.signalId}
      data-aspect={shown?.aspect}
      className={shown ? undefined : 'broken'}
      transform={`translate(${cx} ${cy}) rotate(${signal.toward * 45})`}
      {...symbolProps(action)}
    >
      {action && <title>{action.title}</title>}
      <rect x={x - 6} y={-14} width={12} height={28} fill="transparent" />
      <path d={`M ${x} ${from} L ${x} 19.25 M ${x - 2.5} 19.25 L ${x + 2.5} 19.25`} stroke="#111" strokeWidth={3} fill="none" />
      {shown ? (
        shown.has.map((aspect, index) => (
          <circle
            key={aspect}
            data-dot={aspect}
            data-lit={aspect === shown.aspect}
            cx={x}
            cy={dots.top + index * dots.step}
            r={dots.r}
            fill={aspect === shown.aspect ? ASPECT_COLORS[aspect] : '#fff'}
            stroke={ASPECT_COLORS[aspect]}
            strokeWidth={1.5}
          />
        ))
      ) : (
        <circle cx={x} cy={-3} r={7.5} {...BROKEN} />
      )}
    </g>
  );
}

export function TrackDrawing(props: Props) {
  const { layout, cellPx, crop, positionOf, outlined, markOpenEnds, selected, labelOf, stopPoints, onCellTap } = props;
  const { lights, aspects, lampAction, signalAction, stopPointAction, shades, markers, handSwitches } = props;
  const { flashing, grid, marked } = props;
  const { minX, minY, maxX, maxY } = view(layout, crop);
  const columns = maxX - minX + 1;
  const rows = maxY - minY + 1;

  const cells = new Map(layout.cells.map((cell) => [key(cell), cell]));
  const tints = new Map(layout.blocks.flatMap((block) => block.cells.map((at) => [key(at), block.color])));
  const reserved = new Map(
    layout.blocks.flatMap((block) => (shades?.[block.id] ? block.cells.map((at) => [key(at), block.id]) : [])),
  );
  const open = markOpenEnds ? openEnds(layout) : [];

  // Not the space bar: that is the emergency stop, and may never also throw a switch.
  const onKeyDown = (x: number, y: number) => (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.repeat) onCellTap?.(x, y);
  };

  const squares = Array.from({ length: columns * rows }, (_, index) => ({
    x: minX + (index % columns),
    y: minY + Math.floor(index / columns),
  }));

  return (
    <svg
      viewBox={`${minX * SIZE} ${minY * SIZE} ${columns * SIZE} ${rows * SIZE}`}
      width={columns * cellPx}
      height={rows * cellPx}
      style={{ display: 'block', flex: 'none' }}
    >
      {squares.map(({ x, y }) => {
        const id = key({ x, y });
        const cell = cells.get(id);
        const tint = tints.get(id);
        const holder = reserved.get(id);
        // A cropped drawing is for driving, where an empty cell has nothing to do.
        const tappable = onCellTap !== undefined && (cell !== undefined || !crop);
        const frame = { x: x * SIZE + 2, y: y * SIZE + 2, width: SIZE - 4, height: SIZE - 4, fill: 'none' };
        return (
          <g
            key={id}
            data-cell={id}
            {...(tappable && {
              role: 'button',
              tabIndex: 0,
              'aria-label': cell ? (labelOf?.(cell) ?? cell.kind) : cellLabel({ x, y }),
              onClick: () => onCellTap(x, y),
              onKeyDown: onKeyDown(x, y),
              style: { cursor: 'pointer' },
            })}
          >
            <rect x={x * SIZE} y={y * SIZE} width={SIZE} height={SIZE} fill="#fff" stroke={grid ? '#808080' : '#d0d0d0'} />
            {holder !== undefined && (
              <rect data-reserved={holder} x={x * SIZE} y={y * SIZE} width={SIZE} height={SIZE} fill={shades![holder]} fillOpacity={0.45} />
            )}
            {/* A reservation takes the place of the block's own colour, so that the two do not mix. */}
            {holder === undefined && tint !== undefined && (
              <rect data-tint x={x * SIZE} y={y * SIZE} width={SIZE} height={SIZE} fill={tint} fillOpacity={0.25} />
            )}
            {marked?.has(id) && (
              <rect data-marked {...frame} fill="#ffd43b" fillOpacity={0.85} stroke="#e67700" strokeWidth={4} />
            )}
            {cell && <Track cell={cell} position={positionOf ? positionOf(cell) : undefined} />}
            {open
              .filter((end) => end.x === x && end.y === y)
              .map(({ point }) => {
                const [cx, cy] = pointAt(x, y, point, 0.25);
                return (
                  <circle key={point} data-open-end cx={cx} cy={cy} r={SIZE * 0.12} fill="#d9480f" stroke="#fff" strokeWidth={2} />
                );
              })}
            {!stopPointAction &&
              stopPoints
                ?.filter((stop) => stop.x === x && stop.y === y)
                .map((stop) => <StopArrow key={stop.toward} stop={stop} />)}
            {cell && outlined?.(cell) && <rect data-outline {...frame} stroke="#b00020" strokeWidth={4} />}
            {selected && selected.x === x && selected.y === y && (
              <rect data-selected {...frame} stroke="#0b4f9c" strokeWidth={4} strokeDasharray="8 4" />
            )}
          </g>
        );
      })}
      {layout.lamps.map((lamp) => (
        <LampSymbol key={key(lamp)} lamp={lamp} on={lights?.[lamp.lightId]} action={lampAction?.(lamp.lightId)} />
      ))}
      {layout.signals.map((signal) => (
        <SignalSymbol
          key={`${key(signal)},${signal.toward}`}
          signal={signal}
          shown={aspects?.[signal.signalId]}
          action={signalAction?.(signal.signalId)}
        />
      ))}
      {layout.sensors.map((sensor) => (
        <SensorDot key={key(sensor)} sensor={sensor} lit={flashing?.has(sensor.sensorId) ?? false} />
      ))}
      {handSwitches?.map((mark) => (
        <HandSwitchMark key={mark.trainId} mark={mark} />
      ))}
      {/* A lost train has a marker in each block it holds. */}
      {markers?.map((marker, index) => (
        <Train key={`${marker.trainId}:${index}`} marker={marker} />
      ))}
      {stopPointAction &&
        stopPoints?.map((stop) => (
          <StopArrow key={`${key(stop)},${stop.toward}`} stop={stop} action={stopPointAction(stop)} />
        ))}
    </svg>
  );
}
