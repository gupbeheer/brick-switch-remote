// The drawing on the Drive page: tap a switch to throw it, or to record one thrown by hand
// or whose position is unknown,
// a manual lamp to switch it and a manual signal to step through its aspects. It also shows the
// reserved blocks, the trains and the switches they wait for, and while a train is being placed a tap only places it.
// A sensor flashes on a hit.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Position, State } from '../../../server/src/controller.ts';
import { cellAt } from '../../../server/src/layout/geometry.ts';
import type { Cell, StopPoint, SymbolKind } from '../../../server/src/layout/geometry.ts';
import { deviceName, findDevice, isReady } from '../device.ts';
import { headerBottom } from '../header.ts';
import { t } from '../i18n/i18n.ts';
import { ASPECTS, nextAspect } from '../../../server/src/lights.ts';
import type { Send } from '../useServer.ts';
import { drawnBounds, TRAIN_COLORS, TrackDrawing, view } from './TrackDrawing.tsx';
import type { HandSwitch, SymbolAction, TrainMarker } from './TrackDrawing.tsx';
import { BASE_CELL_PX, fitScale, loadZoom, pinnedHeight, saveZoom, zoomIn, zoomOut } from './zoom.ts';
import type { Zoom } from './zoom.ts';

const PIECE_KEYS: Record<SymbolKind, string> = {
  straight: 'pieceStraight',
  curve: 'pieceCurve',
  switch: 'pieceSwitch',
  manualSwitch: 'pieceManual',
  crossing: 'pieceCrossing',
  crossingDiagonal: 'pieceCrossingDiagonal',
  buffer: 'pieceBuffer',
};

/** By point, clockwise from the top. */
const TOWARD_KEYS = [
  'toward.up', 'toward.upRight', 'toward.right', 'toward.downRight',
  'toward.down', 'toward.downLeft', 'toward.left', 'toward.upLeft',
];

/** The width of an element, or of the window while the element has none, and the height around it. */
function useRoom() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  const [header, setHeader] = useState(headerBottom);
  const [height, setHeight] = useState(window.innerHeight);
  const measure = useCallback(() => {
    setWidth(element?.clientWidth || window.innerWidth);
    setHeader(headerBottom());
    setHeight(window.innerHeight);
  }, [element]);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (element) observer?.observe(element);
    const top = document.querySelector('header');
    if (top) observer?.observe(top);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [element, measure]);
  return { ref: setElement, element, width: width || window.innerWidth, header, height, measure };
}

const FLASH_MS = 1000;

/** The sensors whose time of a last hit changed less than `FLASH_MS` ago; the first one seen is no hit. */
function useFlashing(hits: State['sensorHits']): ReadonlySet<string> {
  const seen = useRef(hits);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [flashing, setFlashing] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const before = seen.current;
    seen.current = hits;
    for (const [id, at] of Object.entries(hits)) {
      if (before[id] === at) continue;
      // A hit while it still flashes starts the time again.
      clearTimeout(timers.current.get(id));
      setFlashing((lit) => new Set(lit).add(id));
      const end = () => setFlashing((lit) => new Set([...lit].filter((other) => other !== id)));
      timers.current.set(id, setTimeout(end, FLASH_MS));
    }
  }, [hits]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return flashing;
}

/** Room for the row numbers, left of the drawing. */
const ROWS_PX = 28;
/** Room for the column numbers, above it. */
const COLUMNS_PX = 20;

/** The numbers of the columns or rows, counted from 1 as in `cellLabel`. */
function Axis({ axis, from, to, cellPx }: { axis: 'columns' | 'rows'; from: number; to: number; cellPx: number }) {
  const rows = axis === 'rows';
  // Number every square, unless the squares are too small for that.
  const every = cellPx >= 18 ? 1 : 5;
  return (
    <div
      data-axis={axis}
      aria-hidden="true"
      style={{
        display: 'flex',
        flexDirection: rows ? 'column' : 'row',
        fontSize: 13,
        fontWeight: 600,
        lineHeight: 1,
        background: '#f2f2f2',
        // The numbers stay in view when the drawing scrolls.
        position: 'sticky',
        ...(rows
          ? { left: 0, width: ROWS_PX, flex: 'none' }
          : { top: 0, zIndex: 1, paddingLeft: ROWS_PX, height: COLUMNS_PX }),
      }}
    >
      {Array.from({ length: to - from + 1 }, (_, index) => from + index + 1).map((number) => (
        <span
          key={number}
          style={{
            flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', [rows ? 'height' : 'width']: cellPx,
          }}
        >
          {number % every === 0 || every === 1 ? number : ''}
        </span>
      ))}
    </div>
  );
}

interface Props {
  state: State;
  send: Send;
  /** When `state` came in, on `performance.now()`: moving trains go on from there. */
  receivedAt: number;
  /** The id of the train being placed, or null. */
  placing?: string | null;
  /** Called once the train being placed has been sent to a stop point. */
  onPlaced?: () => void;
  /** Shows the lines and numbers of the grid. */
  grid?: boolean;
  onGrid?: () => void;
  /** Squares to light up; a new `key` brings them into view when they are not. */
  marked?: { key: string; cells: ReadonlyArray<{ x: number; y: number }> };
}

export function DriveTrack({ state, send, receivedAt, placing = null, onPlaced, grid = false, onGrid, marked }: Props) {
  const { layout, switchPositions, busy } = state;
  const [zoom, setZoom] = useState<Zoom>(() => loadZoom());
  const area = useRoom();
  const flashing = useFlashing(state.sensorHits);
  /** The switch whose position is being asked. */
  const [asked, setAsked] = useState<{ x: number; y: number; switchId?: string } | null>(null);
  /** The tapped switch whose device was not ready. */
  const [refused, setRefused] = useState<{ x: number; y: number } | null>(null);
  // Placing closes what a tap on a switch had opened.
  useEffect(() => {
    setAsked(null);
    setRefused(null);
  }, [placing]);

  useEffect(() => {
    if (!area.element || !marked) return;
    const squares = [...area.element.querySelectorAll('[data-marked]')];
    if (squares.length === 0) return;
    const around = () => {
      const all = squares.map((square) => square.getBoundingClientRect());
      return {
        left: Math.min(...all.map((s) => s.left)), top: Math.min(...all.map((s) => s.top)),
        right: Math.max(...all.map((s) => s.right)), bottom: Math.max(...all.map((s) => s.bottom)),
      };
    };
    const box = area.element.getBoundingClientRect();
    const before = around();
    if (before.left < box.left + ROWS_PX || before.right > box.right) {
      area.element.scrollLeft += (before.left + before.right - box.left - box.right) / 2;
    }
    if (before.top < box.top + COLUMNS_PX || before.bottom > box.bottom) {
      area.element.scrollTop += (before.top + before.bottom - box.top - box.bottom) / 2;
    }
    const { top, bottom } = around();
    if (top < headerBottom() || bottom > window.innerHeight) {
      window.scrollTo({ top: box.top + window.scrollY - headerBottom() - 8 });
    }
    // Only when another time is chosen, not when the page is scrolled or zoomed after that.
  }, [marked?.key]);

  if (!drawnBounds(layout)) return null;

  const switchOf = (cell: Cell) =>
    cell.kind === 'switch' ? state.config.switches.find((item) => item.id === cell.switchId) : undefined;
  const positionOf = (cell: Cell): Position | null => {
    if (cell.kind === 'manualSwitch') return cell.manualPosition ?? null;
    const item = switchOf(cell);
    return item ? (switchPositions[item.id] ?? null) : null;
  };
  const unready = (cell: Cell) => {
    const item = switchOf(cell);
    return item !== undefined && !isReady(state, item.deviceId);
  };

  function labelOf(cell: Cell): string {
    const piece = t(PIECE_KEYS[cell.kind]);
    if (cell.kind !== 'switch' && cell.kind !== 'manualSwitch') return piece;
    const item = switchOf(cell);
    const position = t(positionOf(cell) ?? 'positionUnknown');
    return [item?.name || piece, ...(cell.kind === 'manualSwitch' ? [t('byHand')] : []), position].join(', ');
  }

  // The SVG cells are not disabled by the fieldset around the page, so that is checked here.
  const connected = () => !area.element?.closest('fieldset:disabled');

  /** The switch in the cell, if a command for it can be sent now; says why when it cannot. */
  function target(x: number, y: number): Cell | null {
    setAsked(null);
    setRefused(null);
    const cell = cellAt(layout, x, y);
    if (!cell || !connected()) return null;
    if (cell.kind === 'manualSwitch') return cell;
    const item = switchOf(cell);
    if (!item || busy.includes(item.id)) return null;
    // Recording how it is now needs no device.
    if (positionOf(cell) !== null && unready(cell)) {
      setRefused({ x, y });
      return null;
    }
    return cell;
  }

  function set(cell: Cell, position: Position): void {
    if (cell.kind === 'manualSwitch') send({ type: 'setManualSwitch', x: cell.x, y: cell.y, position });
    else send({ type: 'throwSwitch', switchId: cell.switchId!, position });
  }

  const trainName = (id: string) => state.config.trains.find((item) => item.id === id)?.name || t('unnamed');
  const colorOf = (id: string) => {
    const index = state.config.trains.findIndex((item) => item.id === id);
    return TRAIN_COLORS[index % TRAIN_COLORS.length];
  };
  const shades = Object.fromEntries(
    Object.entries(state.engine.reserved).map(([blockId, trainId]) => [blockId, colorOf(trainId)]),
  );
  const markers = state.config.trains.flatMap(({ id }): TrainMarker[] => {
    const { place, at = null, travel } = state.engine.trains[id] ?? {};
    if (!place) return [];
    if (travel && travel.path.length > 1) {
      const { x, y } = travel.path[0];
      const rate = state.simulation?.speedUp ?? 1;
      return [{ trainId: id, x, y, color: colorOf(id), label: trainName(id), travel: { ...travel, receivedAt, rate } }];
    }
    // A calibrating train has left its place: only the block it is in is known.
    const cell = at === place.blockId ? undefined : layout.blocks.find((block) => block.id === at)?.cells[0];
    if (cell) return [{ trainId: id, x: cell.x, y: cell.y, color: colorOf(id), label: trainName(id) }];
    const { x, y, toward } = place;
    const label = t('drive.trainAt', { name: trainName(id), direction: t(TOWARD_KEYS[toward]) });
    return [{ trainId: id, x, y, toward, color: colorOf(id), label }];
  });
  // A lost train could be anywhere in the blocks it holds.
  for (const [blockId, id] of Object.entries(state.engine.reserved)) {
    if (!state.engine.trains[id]?.lost) continue;
    const cell = layout.blocks.find((block) => block.id === blockId)?.cells[0];
    const label = t('drive.lostMarker', { name: trainName(id) });
    if (cell) markers.push({ trainId: id, x: cell.x, y: cell.y, color: colorOf(id), label, lost: true });
  }
  const handSwitches = state.config.trains.flatMap(({ id }): HandSwitch[] => {
    const prompt = state.engine.trains[id]?.manualSwitch;
    if (!prompt) return [];
    const { x, y } = prompt;
    return [{ trainId: id, x, y, color: colorOf(id), label: t('drive.handSwitch', { name: trainName(id) }) }];
  });
  const stopPoints = layout.blocks.flatMap((block) => block.stopPoints);

  function place(stop: StopPoint): void {
    const block = layout.blocks.find((item) => item.stopPoints.includes(stop));
    if (placing === null || !block || !connected()) return;
    const { x, y, toward } = stop;
    send({ type: 'placeTrain', trainId: placing, blockId: block.id, x, y, toward });
    onPlaced?.();
  }

  function placeAction(stop: StopPoint): SymbolAction {
    const label = t('drive.placeHere', { name: trainName(placing!), direction: t(TOWARD_KEYS[stop.toward]) });
    return { label, title: label, onTap: () => place(stop) };
  }

  function tap(x: number, y: number): void {
    if (placing !== null) {
      // With a stop point each way, only an arrow says which one is meant.
      const here = stopPoints.filter((stop) => stop.x === x && stop.y === y);
      if (here.length === 1) place(here[0]);
      return;
    }
    const cell = target(x, y);
    if (!cell) return;
    const position = positionOf(cell);
    if (position === null) setAsked({ x, y, switchId: cell.switchId });
    else set(cell, position === 'straight' ? 'turn' : 'straight');
  }

  function choose(position: Position): void {
    const cell = target(asked!.x, asked!.y);
    // The layout may have changed while the choice was open.
    if (!cell || cell.switchId !== asked!.switchId || positionOf(cell) !== null) return;
    // Only recorded: pushing a switch to where it already is can break a gear.
    if (cell.kind === 'switch') send({ type: 'setSwitchPosition', switchId: cell.switchId!, position });
    else set(cell, position);
  }

  /** Sends the message of a tap on a lamp or signal, if it can be sent now. */
  const sendNow = (message: Parameters<Send>[0]) => () => {
    setAsked(null);
    setRefused(null);
    if (connected()) send(message);
  };

  const lights = Object.fromEntries(state.lights.map((light) => [light.id, light.on]));
  function lampAction(lightId: string): SymbolAction {
    const light = state.lights.find((item) => item.id === lightId);
    if (!light) return { label: t('light'), title: t('light') };
    const name = light.name || t('light');
    // Its signal switches it, as on the Drive page.
    const signal = state.config.signals.find((item) => Object.values(item.lights).includes(lightId));
    if (signal) {
      const title = t('inSignal', { name: signal.name || t('signal') });
      return { label: `${name}, ${title}`, title };
    }
    const { follow } = light;
    if (follow.kind === 'manual') {
      const label = `${name}, ${t(light.on ? 'on' : 'off')}`;
      return { label, title: name, onTap: sendNow({ type: 'setLight', lightId, on: !light.on }) };
    }
    const followed =
      follow.kind === 'switch'
        ? state.config.switches.find((item) => item.id === follow.switchId)
        : state.config.trains.find((item) => item.id === follow.trainId);
    const title = t('follows', { name: followed?.name || t('unnamed') });
    return { label: `${name}, ${title}`, title };
  }

  const aspects = Object.fromEntries(
    state.config.signals.map((item) => {
      const aspect = state.signals.find((shown) => shown.id === item.id)?.aspect ?? 'stop';
      // Stop and go always, caution only with a light, as in nextAspect.
      const has = ASPECTS.filter((a) => a !== 'caution' || item.lights.caution !== undefined);
      return [item.id, { aspect, has }];
    }),
  );
  function signalAction(signalId: string): SymbolAction {
    const item = state.config.signals.find((signal) => signal.id === signalId);
    if (!item) return { label: t('signal'), title: t('signal') };
    const { aspect } = aspects[signalId];
    const label = `${item.name || t('signal')}, ${t(`aspect.${aspect}`)}`;
    if (item.mode !== 'manual') return { label, title: label };
    return { label, title: label, onTap: sendNow({ type: 'setSignal', signalId, aspect: nextAspect(item, aspect) }) };
  }

  const refusedCell = refused && cellAt(layout, refused.x, refused.y);
  const askedCell = asked && cellAt(layout, asked.x, asked.y);
  const refusedItem = refusedCell && unready(refusedCell) ? switchOf(refusedCell) : undefined;
  const refusedDevice = refusedItem && findDevice(state, refusedItem.deviceId);

  const { minX, minY, maxX, maxY } = view(layout, true);
  const maxHeight = pinnedHeight(area.height, area.header);
  // All of the drawing: in the width, and in the height it may take.
  const fit = Math.min(
    fitScale(maxX - minX + 1, area.width - (grid ? ROWS_PX : 0)),
    maxHeight === null ? Infinity : fitScale(maxY - minY + 1, maxHeight - (grid ? COLUMNS_PX : 0)),
  );
  const cellPx = (zoom === 'fit' ? fit : zoom) * BASE_CELL_PX;
  const change = (next: Zoom) => {
    // Past the steps a button leaves Fit as it is; only the steps are remembered.
    if (zoom === 'fit' && next === fit) return;
    area.measure();
    setZoom(next);
    saveZoom(next);
  };

  return (
    <>
      <div className="row">
        <button type="button" aria-label={t('zoomOut')} onClick={() => change(zoomOut(zoom, fit))}>
          −
        </button>
        <button type="button" aria-label={t('zoomIn')} onClick={() => change(zoomIn(zoom, fit))}>
          +
        </button>
        <button type="button" aria-pressed={zoom === 'fit'} onClick={() => change('fit')}>
          {t('fit')}
        </button>
        <button type="button" aria-pressed={grid} onClick={onGrid}>
          {t('drive.grid')}
        </button>
      </div>
      {/* Stays below the header while the page scrolls; `contents` lets it scroll along. */}
      <div
        data-pinned={maxHeight === null ? undefined : ''}
        style={
          maxHeight === null
            ? { display: 'contents' }
            : { position: 'sticky', top: area.header, zIndex: 1, marginTop: 8, boxShadow: '0 1px 0 #767676' }
        }
      >
        <div ref={area.ref} data-area style={{ overflow: 'auto', maxHeight: maxHeight ?? undefined, background: '#f2f2f2' }}>
          {/* As wide as the drawing, so that the row numbers stick all the way. */}
          <div style={{ width: 'max-content' }}>
            {grid && <Axis axis="columns" from={minX} to={maxX} cellPx={cellPx} />}
            <div style={{ display: 'flex' }}>
              {grid && <Axis axis="rows" from={minY} to={maxY} cellPx={cellPx} />}
              <TrackDrawing
                layout={layout}
                cellPx={cellPx}
                crop
                grid={grid}
                marked={new Set(marked?.cells.map(({ x, y }) => `${x},${y}`))}
                positionOf={positionOf}
                outlined={unready}
                labelOf={labelOf}
                onCellTap={tap}
                lights={lights}
                aspects={aspects}
                // While placing, lamps and signals let a tap through to the cell.
                lampAction={placing === null ? lampAction : undefined}
                signalAction={placing === null ? signalAction : undefined}
                shades={shades}
                markers={markers}
                flashing={flashing}
                handSwitches={handSwitches}
                stopPoints={placing === null ? undefined : stopPoints}
                stopPointAction={placing === null ? undefined : placeAction}
              />
            </div>
          </div>
        </div>
        {/* Below the drawing, so that no cell moves under the finger, and kept on the screen. */}
        <div style={maxHeight === null ? { position: 'sticky', bottom: 0 } : undefined}>
          {placing === null && refusedDevice && (
            <p className="alert" role="alert">
              {t('drive.deviceNotReady', { name: deviceName(refusedDevice) })}
            </p>
          )}
          {placing === null && askedCell && positionOf(askedCell) === null && (
            <div className="card" role="group" aria-label={labelOf(askedCell)}>
              <h3>{labelOf(askedCell)}</h3>
              <div className="row">
                {(['straight', 'turn'] as const).map((position) => (
                  <button
                    key={position}
                    type="button"
                    onClick={() => choose(position)}
                  >
                    {t(askedCell.kind === 'switch' ? `drive.now.${position}` : position)}
                  </button>
                ))}
                <button type="button" onClick={() => setAsked(null)}>
                  {t('dismiss')}
                </button>
              </div>
              {askedCell.kind === 'switch' && <p>{t('drive.howIsItNow')}</p>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
