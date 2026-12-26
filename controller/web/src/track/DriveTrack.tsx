// The drawing on the Drive page: tap a switch to throw it, or to record one thrown by hand,
// a manual lamp to switch it and a manual signal to step through its aspects.
import { useCallback, useEffect, useState } from 'react';
import type { Position, State } from '../../../server/src/controller.ts';
import { cellAt } from '../../../server/src/layout/geometry.ts';
import type { Cell, SymbolKind } from '../../../server/src/layout/geometry.ts';
import { deviceName, findDevice, isReady } from '../device.ts';
import { t } from '../i18n/i18n.ts';
import { ASPECTS, nextAspect } from '../../../server/src/lights.ts';
import type { Send } from '../useServer.ts';
import { drawnBounds, TrackDrawing } from './TrackDrawing.tsx';
import type { SymbolAction } from './TrackDrawing.tsx';
import { BASE_CELL_PX, fitScale, loadZoom, saveZoom, zoomIn, zoomOut } from './zoom.ts';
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

/** The width of an element, or of the window while the element has none. */
function useWidth() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  const measure = useCallback(() => setWidth(element?.clientWidth || window.innerWidth), [element]);
  useEffect(() => {
    measure();
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, measure]);
  return { ref: setElement, element, width: width || window.innerWidth, measure };
}

export function DriveTrack({ state, send }: { state: State; send: Send }) {
  const { layout, switchPositions, busy } = state;
  const [zoom, setZoom] = useState<Zoom>(() => loadZoom());
  const area = useWidth();
  /** The switch whose position is being asked. */
  const [asked, setAsked] = useState<{ x: number; y: number; switchId?: string } | null>(null);
  /** The tapped switch whose device was not ready. */
  const [refused, setRefused] = useState<{ x: number; y: number } | null>(null);

  const used = drawnBounds(layout);
  if (!used) return null;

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
    if (unready(cell)) {
      setRefused({ x, y });
      return null;
    }
    return cell;
  }

  function set(cell: Cell, position: Position): void {
    if (cell.kind === 'manualSwitch') send({ type: 'setManualSwitch', x: cell.x, y: cell.y, position });
    else send({ type: 'throwSwitch', switchId: cell.switchId!, position });
  }

  function tap(x: number, y: number): void {
    const cell = target(x, y);
    if (!cell) return;
    const position = positionOf(cell);
    if (position === null) setAsked({ x, y, switchId: cell.switchId });
    else set(cell, position === 'straight' ? 'turn' : 'straight');
  }

  function choose(position: Position): void {
    const cell = target(asked!.x, asked!.y);
    // The layout may have changed while the choice was open.
    if (cell && cell.switchId === asked!.switchId) set(cell, position);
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
    if (item.mode === 'auto') return { label, title: label };
    return { label, title: label, onTap: sendNow({ type: 'setSignal', signalId, aspect: nextAspect(item, aspect) }) };
  }

  const refusedCell = refused && cellAt(layout, refused.x, refused.y);
  const askedCell = asked && cellAt(layout, asked.x, asked.y);
  const refusedItem = refusedCell && unready(refusedCell) ? switchOf(refusedCell) : undefined;
  const refusedDevice = refusedItem && findDevice(state, refusedItem.deviceId);

  // As many columns as the cropped drawing has: the cells in use and one of margin.
  const columns = Math.min(used.maxX + 1, layout.width - 1) - Math.max(used.minX - 1, 0) + 1;
  const fit = fitScale(columns, area.width);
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
      </div>
      <div ref={area.ref} style={{ overflow: 'auto', margin: '8px 0' }}>
        <TrackDrawing
          layout={layout}
          cellPx={(zoom === 'fit' ? fit : zoom) * BASE_CELL_PX}
          crop
          positionOf={positionOf}
          outlined={unready}
          labelOf={labelOf}
          onCellTap={tap}
          lights={lights}
          aspects={aspects}
          lampAction={lampAction}
          signalAction={signalAction}
        />
      </div>
      {/* Below the drawing, so that no cell moves under the finger, and kept on the screen. */}
      <div style={{ position: 'sticky', bottom: 0 }}>
        {refusedDevice && (
          <p className="alert" role="alert">
            {t('drive.deviceNotReady', { name: deviceName(refusedDevice) })}
          </p>
        )}
        {askedCell && (
          <div className="card" role="group" aria-label={labelOf(askedCell)}>
            <h3>{labelOf(askedCell)}</h3>
            <div className="row">
              {(['straight', 'turn'] as const).map((position) => (
                <button key={position} type="button" onClick={() => choose(position)}>
                  {t(position)}
                </button>
              ))}
              <button type="button" onClick={() => setAsked(null)}>
                {t('dismiss')}
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
