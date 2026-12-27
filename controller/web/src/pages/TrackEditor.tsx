// The track editor: a draft of the layout that only reaches the server on Save.
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { State } from '../../../server/src/controller.ts';
import { BLOCK_COLORS, SPEED_CLASSES, PLAIN_TRACK, SYMBOL_KINDS, cellAt, cellLabel, openEnds, points } from '../../../server/src/layout/geometry.ts';
import type { Cell, Hand, Layout, Point, SpeedClass, SymbolKind } from '../../../server/src/layout/geometry.ts';
import { ASPECTS } from '../../../server/src/lights.ts';
import { t } from '../i18n/i18n.ts';
import { TrackDrawing } from '../track/TrackDrawing.tsx';
import { apply, canRedo, canUndo, isDirty, newDraft, redo, sensorSquare, undo } from '../track/draft.ts';
import type { Draft, Edit, Tool } from '../track/draft.ts';
import type { Send } from '../useServer.ts';

const CELL_PX = 40;
const MODES = ['track', 'blocks', 'stops', 'links', 'lights'] as const;
type Mode = (typeof MODES)[number];
const MODE_KEYS: Record<Mode, string> = {
  track: 'modeTrack', blocks: 'modeBlocks', stops: 'modeStops', links: 'modeLinks', lights: 'modeLights',
};
const LIGHT_TOOLS = ['lamp', 'signal', 'sensor'] as const;
const LIGHT_TOOL_KEYS = { lamp: 'toolLamp', signal: 'toolSignal', sensor: 'toolSensor' };
/** The eight directions of travel, in the order of `Point`. */
const DIRECTIONS: ReadonlyArray<{ point: Point; key: string; arrow: string }> = [
  { point: 0, key: 'toward.up', arrow: '↑' },
  { point: 1, key: 'toward.upRight', arrow: '↗' },
  { point: 2, key: 'toward.right', arrow: '→' },
  { point: 3, key: 'toward.downRight', arrow: '↘' },
  { point: 4, key: 'toward.down', arrow: '↓' },
  { point: 5, key: 'toward.downLeft', arrow: '↙' },
  { point: 6, key: 'toward.left', arrow: '←' },
  { point: 7, key: 'toward.upLeft', arrow: '↖' },
];
const KIND_KEYS: Record<SymbolKind, string> = {
  straight: 'pieceStraight',
  curve: 'pieceCurve',
  switch: 'pieceSwitch',
  manualSwitch: 'pieceManual',
  crossing: 'pieceCrossing',
  crossingDiagonal: 'pieceCrossingDiagonal',
  buffer: 'pieceBuffer',
};
const SPEED_KEYS: Record<SpeedClass, string> = {
  fast: 'speedFast', normal: 'speedNormal', slow: 'speedSlow', crawl: 'speedCrawl',
};
// The texts that `apply` throws, which are English only.
const REFUSALS: Record<string, string> = {
  'empty cell': 'refusedEmptyCell',
  'unknown block': 'refusedUnknownBlock',
  'a block name has 1 to 40 characters': 'refusedName',
  'block id in use': 'refusedBlockId',
  'outside the grid': 'refusedOutside',
  'not in a block': 'refusedNoBlock',
  'at most 2 stop points per block': 'refusedStopPoints',
  'only a switch can be linked': 'refusedLink',
  'only a switch can be mirrored': 'refusedMirror',
  'the grid is 4 to 64 cells per side': 'refusedGridSize',
  'cells outside the new size': 'refusedShrink',
  'no track there': 'refusedNoTrack',
  'not plain track': 'refusedPlainTrack',
};
const refusalOf = (error: unknown): string => REFUSALS[(error as Error).message] ?? 'refused';
/** The server's refusal of a save that is based on an older version. */
const CHANGED_ELSEWHERE = 'the layout was changed elsewhere';

const TOOLS: Tool[] = [
  ...SYMBOL_KINDS.flatMap((kind): Tool[] =>
    kind === 'switch' || kind === 'manualSwitch' ? [{ kind, hand: 'left' }, { kind, hand: 'right' }] : [{ kind }],
  ),
  'eraser',
];

function pieceName(kind: SymbolKind, hand?: Hand): string {
  const name = t(KIND_KEYS[kind]);
  return hand ? `${name} ${t(hand === 'left' ? 'handLeft' : 'handRight')}` : name;
}

const toolName = (tool: Tool): string => (tool === 'eraser' ? t('eraser') : pieceName(tool.kind, tool.hand));

// Not randomUUID: browsers only have that on https and localhost.
export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface Session {
  /** The saved layout the draft started from. */
  base: Layout;
  draft: Draft;
  /** What the last Save sent. */
  sent: Layout | null;
  /** Whether the answer to that is still to come. */
  pending: boolean;
}

const fresh = (saved: Layout): Session => ({ base: saved, draft: newDraft(saved), sent: null, pending: false });

/** Manual positions are the server's: throwing a switch by hand is not an edit. */
const withoutPositions = (layout: Layout): Layout => ({
  ...layout,
  cells: layout.cells.map(({ manualPosition: _, ...cell }) => cell),
});

const differs = (a: Layout, b: Layout): boolean => isDirty(newDraft(withoutPositions(a)), withoutPositions(b));

// A draft with changes is kept while the editor is not shown, as when the PIN is asked
// again. The browser asks before it is closed or reloaded.
let kept: Session | null = null;
const warn = (event: BeforeUnloadEvent) => event.preventDefault();

function keep(session: Session | null): void {
  kept = session;
  if (session) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
}

export const forgetDraft = (): void => keep(null);

/** Asks before unsaved changes are dropped; false when the user wants to stay. */
export function mayLeaveEditor(): boolean {
  if (kept && !window.confirm(t('leaveConfirm'))) return false;
  forgetDraft();
  return true;
}

/** A small drawing of what a palette button places. */
function ToolIcon({ tool }: { tool: Tool }) {
  if (tool === 'eraser') {
    return (
      <svg width={32} height={32} viewBox="0 0 32 32" aria-hidden="true">
        <path d="M 8 8 L 24 24 M 24 8 L 8 24" stroke="#b00020" strokeWidth={4} />
      </svg>
    );
  }
  const cell: Cell = { x: 0, y: 0, rotation: 0, ...tool };
  return (
    <span aria-hidden="true">
      <TrackDrawing layout={{ version: 0, width: 1, height: 1, cells: [cell], blocks: [], lamps: [], signals: [], sensors: [] }} cellPx={32} crop={false} />
    </span>
  );
}

interface Choice {
  id: string;
  name: string;
}

/** What can go on the selected square, or none; items on another square say so. */
function Choices(props: {
  label: string;
  unnamed: string;
  items: Choice[];
  here: string | undefined;
  placed: Array<string>;
  onChoose: (id: string | null) => void;
}) {
  const { label, unnamed, items, here, placed, onChoose } = props;
  return (
    <div role="group" aria-label={label}>
      <Row>
        {[undefined, ...items].map((item) => (
          <button key={item?.id ?? ''} type="button" aria-pressed={here === item?.id} onClick={() => onChoose(item?.id ?? null)}>
            {item ? item.name || unnamed : t('none')}
            {item && item.id !== here && placed.includes(item.id) && ` ${t('placedElsewhere')}`}
          </button>
        ))}
      </Row>
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '8px 0' }}>{children}</div>;
}

interface Props {
  state: State;
  send: Send;
  serverError: string | null;
  connected?: boolean;
}

export function TrackEditor({ state, send, serverError, connected = true }: Props) {
  const saved = state.layout;
  const [session, setSession] = useState<Session>(() => kept ?? fresh(saved));
  const [mode, setMode] = useState<Mode>('track');
  const [tool, setTool] = useState<Tool>({ kind: 'straight' });
  const [selected, setSelected] = useState<{ x: number; y: number } | null>(null);
  const [blockId, setBlockId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [lightTool, setLightTool] = useState<(typeof LIGHT_TOOLS)[number]>('lamp');
  const [direction, setDirection] = useState<Point | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const { base, draft, sent } = session;
  const { layout } = draft;
  const dirty = differs(layout, base);

  // The saved layout changed: take it over when nothing is lost by that.
  if (saved.version !== base.version) {
    if (!dirty || !differs(layout, saved)) setSession(fresh(saved));
    // Our own save arrived, with more edits made since.
    else if (sent && !differs(sent, saved)) setSession({ base: saved, draft, sent: null, pending: false });
  }
  // The refusal stays the last error until the next send; without a save of this draft it is an old one.
  const refused = sent !== null && serverError === CHANGED_ELSEWHERE;
  const changedElsewhere = dirty && (saved.version !== base.version || refused);
  // One save at a time: a second one has the same base and is refused. A refusal, or a lost
  // connection (which loses the answer), allows the next.
  const saving = session.pending && saved.version === base.version;
  if (saving && (serverError !== null || !connected)) setSession({ ...session, pending: false });

  useEffect(() => keep(dirty ? session : null), [dirty, session]);

  function edit(change: Edit): boolean {
    try {
      const next = apply(draft, change);
      setSession({ ...session, draft: next });
      setRefusal(null);
      return true;
    } catch (error) {
      setRefusal(refusalOf(error));
      return false;
    }
  }

  const block = layout.blocks.find(({ id }) => id === blockId);
  const selectedCell = selected ? cellAt(layout, selected.x, selected.y) : undefined;
  const switchOf = (id: string | undefined) => state.config.switches.find((item) => item.id === id);
  // The server refuses a layout that links to a switch it does not have.
  const isBroken = (cell: Cell) => cell.switchId !== undefined && !switchOf(cell.switchId);
  const broken = layout.cells.filter(isBroken).length;
  // Lamps and signals likewise: theirs can be deleted in Settings while the draft is unsaved.
  const brokenLamps = layout.lamps.filter((lamp) => !state.config.lights.some((l) => l.id === lamp.lightId)).length;
  const brokenSignals = layout.signals.filter((item) => !state.config.signals.some((s) => s.id === item.signalId)).length;
  const brokenSensors = layout.sensors.filter((item) => !state.config.sensors.some((s) => s.id === item.sensorId)).length;
  const hasStopPoint = layout.blocks.some((b) => b.stopPoints.some((s) => s.x === selected?.x && s.y === selected.y));

  const lampHere = layout.lamps.find((item) => item.x === selected?.x && item.y === selected.y);
  const signalHere = layout.signals.find((item) => item.x === selected?.x && item.y === selected.y);
  const sensorHere = layout.sensors.find((item) => item.x === selected?.x && item.y === selected.y);
  const sensorFits =
    selectedCell !== undefined &&
    PLAIN_TRACK.includes(selectedCell.kind) &&
    layout.blocks.some((b) => b.cells.some((c) => c.x === selectedCell.x && c.y === selectedCell.y));
  // A new signal takes the direction last chosen, or else one the track of its square has.
  const toward: Point = signalHere?.toward ?? direction ?? (selectedCell ? points(selectedCell)[0]! : 2);
  const lights = Object.fromEntries(state.lights.map((light) => [light.id, light.on]));
  const aspects = Object.fromEntries(
    state.config.signals.map((item) => {
      const aspect = state.signals.find((shown) => shown.id === item.id)?.aspect ?? 'stop';
      // Stop and go always, caution only with a light, as when driving.
      const has = ASPECTS.filter((a) => a !== 'caution' || item.lights.caution !== undefined);
      return [item.id, { aspect, has }];
    }),
  );

  function turnSignal(next: Point): void {
    setDirection(next);
    if (selected && signalHere) edit({ type: 'signal', ...selected, signalId: signalHere.signalId, toward: next });
  }

  function tapSensor(x: number, y: number): void {
    const again = selected?.x === x && selected.y === y;
    if (again && sensorHere) edit({ type: 'sensor', x, y, sensorId: null });
    else {
      try {
        sensorSquare(layout, x, y);
      } catch (error) {
        setRefusal(refusalOf(error));
      }
    }
  }

  function tap(x: number, y: number): void {
    // A disabled fieldset does not stop clicks on the drawing.
    if (grid.current?.closest('fieldset:disabled')) return;
    setSelected({ x, y });
    setRefusal(null);
    if (mode === 'track') edit({ type: 'tap', x, y, tool });
    else if (mode === 'stops') edit({ type: 'tapStopPoint', x, y });
    else if (mode === 'blocks') {
      if (block) edit({ type: 'toggleBlockCell', blockId: block.id, x, y });
      else setRefusal('chooseBlock');
    } else if (mode === 'lights') {
      if (lightTool === 'signal' && !cellAt(layout, x, y)) setRefusal('refusedNoTrack');
      if (lightTool === 'sensor') tapSensor(x, y);
    } else {
      const cell = cellAt(layout, x, y);
      if (cell?.kind !== 'switch') setRefusal(cell ? 'refusedLink' : 'refusedEmptyCell');
    }
  }

  function addBlock(): void {
    let number = 1;
    while (layout.blocks.some((b) => b.name === t('blockName', { number }))) number++;
    const id = newId();
    if (edit({ type: 'addBlock', id, name: t('blockName', { number }) })) setBlockId(id);
  }

  function save(): void {
    setSession({ ...session, sent: layout, pending: true });
    send({ type: 'saveLayout', layout, baseVersion: base.version });
  }

  function load(): void {
    setSession(fresh(saved));
    setRefusal(null);
  }

  function resize(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    edit({ type: 'resize', width: Number(fields.get('width')), height: Number(fields.get('height')) });
  }

  function positionOf(cell: Cell) {
    if (cell.kind === 'manualSwitch') {
      // The saved position is the newest one; a draft may be older than the last throw.
      const now = cellAt(saved, cell.x, cell.y);
      return now?.manualPosition ?? null;
    }
    return (cell.switchId !== undefined && state.switchPositions[cell.switchId]) || null;
  }

  function labelOf(cell: Cell): string {
    const item = switchOf(cell.switchId);
    const name = item ? `, ${item.name || t('switch')}` : isBroken(cell) ? `, ${t('missingLink')}` : '';
    return `${pieceName(cell.kind, cell.hand)}, ${cellLabel(cell)}${name}`;
  }

  const refusalAlert = refusal && (
    <div className="alert" role="alert">
      <span>{t(refusal)}</span>
    </div>
  );

  return (
    <>
      {changedElsewhere && (
        <div className="alert">
          <span>{t('changedElsewhere')}</span>
          <button type="button" onClick={load}>
            {t('loadSaved')}
          </button>
        </div>
      )}
      <Row>
        {MODES.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={mode === name}
            onClick={() => {
              setMode(name);
              setRefusal(null);
            }}
          >
            {t(MODE_KEYS[name])}
          </button>
        ))}
      </Row>
      <Row>
        <button type="button" disabled={!canUndo(draft)} onClick={() => setSession({ ...session, draft: undo(draft) })}>
          {t('undo')}
        </button>
        <button type="button" disabled={!canRedo(draft)} onClick={() => setSession({ ...session, draft: redo(draft) })}>
          {t('redo')}
        </button>
        <button type="button" disabled={!dirty || saving || broken + brokenLamps + brokenSignals + brokenSensors > 0} onClick={save}>
          {t('save')}
        </button>
        <button
          type="button"
          disabled={!dirty}
          onClick={() => {
            if (window.confirm(t('discardConfirm'))) load();
          }}
        >
          {t('discard')}
        </button>
        <span>{t('openEnds', { count: openEnds(layout).length })}</span>
        {broken > 0 && <span>{t('missingSwitches', { count: broken })}</span>}
        {brokenLamps > 0 && <span>{t('missingLights', { count: brokenLamps })}</span>}
        {brokenSignals > 0 && <span>{t('missingSignals', { count: brokenSignals })}</span>}
        {brokenSensors > 0 && <span>{t('missingSensors', { count: brokenSensors })}</span>}
      </Row>
      {broken > 0 && <p>{t('fixMissingFirst')}</p>}
      {brokenLamps + brokenSignals + brokenSensors > 0 && <p>{t('fixMissingLightsFirst')}</p>}

      {mode === 'track' && (
        <Row>
          {TOOLS.map((item) => {
            const name = toolName(item);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={name === toolName(tool)}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 72 }}
                onClick={() => setTool(item)}
              >
                <ToolIcon tool={item} />
                <span>{name}</span>
              </button>
            );
          })}
          <button
            type="button"
            disabled={!selected}
            onClick={() => selected && edit({ type: 'mirror', ...selected })}
          >
            {t('mirror')}
          </button>
        </Row>
      )}

      {mode === 'blocks' && (
        <>
          <Row>
            {layout.blocks.map((item) => (
              <button key={item.id} type="button" aria-pressed={item.id === blockId} onClick={() => setBlockId(item.id)}>
                <span
                  aria-hidden="true"
                  style={{ display: 'inline-block', width: 16, height: 16, marginRight: 8, background: item.color }}
                />
                {item.name}
              </button>
            ))}
            <button type="button" onClick={addBlock}>
              {t('addBlock')}
            </button>
          </Row>
          {block && (
            <div className="card">
              {/* Committed on leaving the field, so that typing is one undo step. */}
              <form
                key={`${block.id}:${block.name}`}
                onSubmit={(event) => {
                  event.preventDefault();
                  (document.activeElement as HTMLElement | null)?.blur();
                }}
              >
                <label>
                  {t('name')}
                  <input
                    defaultValue={block.name}
                    maxLength={40}
                    autoComplete="off"
                    onBlur={({ target }) => {
                      if (!edit({ type: 'updateBlock', id: block.id, name: target.value })) target.value = block.name;
                    }}
                  />
                </label>
              </form>
              <Row>
                {BLOCK_COLORS.map((color, index) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={t('colorNumber', { number: index + 1 })}
                    aria-pressed={block.color === color}
                    style={{ width: 44, background: color, border: block.color === color ? '4px solid #111' : undefined }}
                    onClick={() => edit({ type: 'updateBlock', id: block.id, color })}
                  />
                ))}
              </Row>
              <label>
                {t('speedClass')}
                <select
                  value={block.speedClass}
                  onChange={({ target }) =>
                    edit({ type: 'updateBlock', id: block.id, speedClass: target.value as SpeedClass })
                  }
                >
                  {SPEED_CLASSES.map((speedClass) => (
                    <option key={speedClass} value={speedClass}>
                      {t(SPEED_KEYS[speedClass])}
                    </option>
                  ))}
                </select>
              </label>
              <Row>
                <button type="button" onClick={() => edit({ type: 'deleteBlock', id: block.id })}>
                  {t('deleteBlock')}
                </button>
              </Row>
            </div>
          )}
        </>
      )}

      {mode === 'stops' && (
        <Row>
          <button
            type="button"
            disabled={!hasStopPoint}
            onClick={() => selected && edit({ type: 'deleteStopPoint', ...selected })}
          >
            {t('deleteStopPoint')}
          </button>
        </Row>
      )}

      {mode === 'links' &&
        (selected && selectedCell?.kind === 'switch' ? (
          <div role="group" aria-label={t('cellSwitch')}>
            <Row>
              {[undefined, ...state.config.switches].map((item) => {
                const elsewhere =
                  item && layout.cells.some((cell) => cell !== selectedCell && cell.switchId === item.id);
                return (
                  <button
                    key={item?.id ?? ''}
                    type="button"
                    aria-pressed={selectedCell.switchId === item?.id}
                    onClick={() => edit({ type: 'link', ...selected, switchId: item?.id ?? null })}
                  >
                    {item ? item.name || t('switch') : t('noLink')}
                    {elsewhere && ` ${t('linkedElsewhere')}`}
                  </button>
                );
              })}
            </Row>
          </div>
        ) : (
          <p>{t('chooseSwitchCell')}</p>
        ))}

      {mode === 'lights' && (
        <Row>
          {LIGHT_TOOLS.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={lightTool === name}
              onClick={() => {
                setLightTool(name);
                setRefusal(null);
              }}
            >
              {t(LIGHT_TOOL_KEYS[name])}
            </button>
          ))}
        </Row>
      )}

      {mode !== 'lights' && refusalAlert}

      <div ref={grid} role="group" aria-label={t('trackDrawing')} style={{ overflow: 'auto', maxHeight: '70vh' }}>
        <TrackDrawing
          layout={layout}
          cellPx={CELL_PX}
          crop={false}
          markOpenEnds
          outlined={isBroken}
          selected={selected}
          positionOf={positionOf}
          labelOf={labelOf}
          stopPoints={layout.blocks.flatMap((item) => item.stopPoints)}
          onCellTap={tap}
          lights={lights}
          aspects={aspects}
        />
      </div>

      {/* Below the grid: these rows come and go with what is picked, and would push it around. */}
      {mode === 'lights' && (
        <>
          {refusalAlert}
          {lightTool === 'lamp' &&
            (selected ? (
              <Choices
                label={t('light')}
                unnamed={t('light')}
                items={state.config.lights}
                here={lampHere?.lightId}
                placed={layout.lamps.map((item) => item.lightId)}
                onChoose={(lightId) => edit({ type: 'lamp', ...selected, lightId })}
              />
            ) : (
              <p>{t('chooseLight')}</p>
            ))}
          {lightTool === 'signal' &&
            (selected && selectedCell ? (
              <>
                <Choices
                  label={t('signal')}
                  unnamed={t('signal')}
                  items={state.config.signals}
                  here={signalHere?.signalId}
                  placed={layout.signals.map((item) => item.signalId)}
                  onChoose={(signalId) => edit({ type: 'signal', ...selected, signalId, toward })}
                />
                <div role="group" aria-label={t('direction')}>
                  <Row>
                    <span aria-hidden="true">{t('direction')}</span>
                    {DIRECTIONS.map(({ point, key, arrow }) => (
                      <button
                        key={point}
                        type="button"
                        aria-label={t(key)}
                        aria-pressed={toward === point}
                        style={{ width: 44 }}
                        onClick={() => turnSignal(point)}
                      >
                        {arrow}
                      </button>
                    ))}
                  </Row>
                </div>
              </>
            ) : (
              <p>{t('chooseSignal')}</p>
            ))}
          {lightTool === 'sensor' &&
            (selected && sensorFits ? (
              <Choices
                label={t('sensor')}
                unnamed={t('sensor')}
                items={state.config.sensors}
                here={sensorHere?.sensorId}
                placed={layout.sensors.map((item) => item.sensorId)}
                onChoose={(sensorId) => edit({ type: 'sensor', ...selected, sensorId })}
              />
            ) : (
              <p>{t('chooseSensor')}</p>
            ))}
        </>
      )}

      {/* The key shows the new size after a resize, undo or load. */}
      <form key={`${layout.width}x${layout.height}`} className="row" noValidate onSubmit={resize}>
        <label>
          {t('gridWidth')}
          <input name="width" type="number" defaultValue={layout.width} />
        </label>
        <label>
          {t('gridHeight')}
          <input name="height" type="number" defaultValue={layout.height} />
        </label>
        <button type="submit">{t('apply')}</button>
      </form>
    </>
  );
}
