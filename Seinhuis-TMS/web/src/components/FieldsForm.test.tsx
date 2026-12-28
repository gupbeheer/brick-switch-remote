import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Field, Settings } from '../../../server/src/drivers/types.ts';
import { FieldsForm } from './FieldsForm.tsx';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Props = Parameters<typeof FieldsForm>[0];

function form(driver: string, fields: Field[], value: Settings, extra: Partial<Props> = {}) {
  const onChange = vi.fn();
  render(<FieldsForm driver={driver} fields={fields} value={value} onChange={onChange} {...extra} />);
  return onChange;
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const options = (label: string) => [...select(label).options].map((option) => [option.value, option.textContent]);
const change = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });

describe('FieldsForm', () => {
  beforeEach(() => void vi.spyOn(navigator, 'language', 'get').mockReturnValue('en'));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('draws a number with its range, step and unit', () => {
    const fields: Field[] = [{ key: 'ms', type: 'number', min: 10, max: 2000, step: 5, unit: 'ms', default: 50 }];
    const onChange = form('aseries', fields, { ms: 50 });
    const field = input('Run time (ms)');
    expect([field.type, field.min, field.max, field.step, field.value]).toEqual(['number', '10', '2000', '5', '50']);
    change('Run time (ms)', '60');
    expect(onChange).toHaveBeenLastCalledWith({ ms: 60 });
    // Not 0: the server refuses an empty number.
    change('Run time (ms)', '');
    expect(onChange).toHaveBeenLastCalledWith({ ms: '' });
  });

  it('takes labels from sensorFields', () => {
    const fields: Field[] = [{ key: 'index', type: 'number', min: 0, max: 31, step: 1, default: 0 }];
    form('mqtt', fields, { index: 0 }, { labels: 'sensorFields' });
    expect(input('Sensor number').value).toBe('0');
    expect(screen.queryByLabelText('Switch number')).toBeNull();
  });

  it('draws a boolean as a checkbox', () => {
    const fields: Field[] = [{ key: 'reverse', type: 'boolean', default: false }];
    const onChange = form('aseries', fields, { reverse: false });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reverse' }));
    expect(onChange).toHaveBeenCalledWith({ reverse: true });
  });

  it('draws a choice as a select with translated options', () => {
    const fields: Field[] = [{ key: 'port', type: 'choice', options: ['A', 'B', 'C'], default: 'A' }];
    const onChange = form('poweredUp', fields, { port: 'A' });
    // An option without a label shows its key.
    expect(options('Port')).toEqual([['A', 'A'], ['B', 'B'], ['C', 'drivers.poweredUp.options.port.C']]);
    change('Port', 'B');
    expect(onChange).toHaveBeenCalledWith({ port: 'B' });
  });

  it('draws a text input and keeps the other values', () => {
    const fields: Field[] = [{ key: 'board', type: 'text', pattern: '.*', maxLength: 32, default: '' }];
    const onChange = form('mqtt', fields, { board: 'b1', answerMs: 2000 });
    expect([input('Board name').type, input('Board name').maxLength]).toEqual(['text', 32]);
    change('Board name', 'b2');
    expect(onChange).toHaveBeenCalledWith({ board: 'b2', answerMs: 2000 });
  });

  const secret: Field[] = [{ key: 'boardPassword', type: 'text', pattern: '.{8,64}', maxLength: 64, default: '', secret: true }];

  it('draws a set secret as a password input with a Clear button that sends null', () => {
    const onChange = form('mqtt', secret, { boardPassword: '' }, { secretsSet: ['boardPassword'] });
    expect([input('Board password').type, input('Board password').value]).toEqual(['password', '']);
    expect(screen.getByText('Set')).toBeTruthy();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledWith({ boardPassword: null });
  });

  it('says a secret is not set, in Dutch too', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('nl');
    form('mqtt', secret, { boardPassword: '' });
    expect(screen.getByLabelText('Bordwachtwoord')).toBeTruthy();
    expect(screen.getByText('Niet ingesteld')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  const hub: Field[] = [{ key: 'hubId', type: 'found', default: '' }];
  const found = [{ id: 'h1', name: 'Red hub' }];

  it('draws a found field as a select of what was found', () => {
    const onChange = form('poweredUp', hub, { hubId: '' }, { found });
    expect(options('Hub')).toEqual([['', 'Choose…'], ['h1', 'Red hub']]);
    expect(select('Hub').required).toBe(true);
    change('Hub', 'h1');
    expect(onChange).toHaveBeenCalledWith({ hubId: 'h1' });
  });

  it('keeps a current value that is not found as a choice', () => {
    form('poweredUp', hub, { hubId: 'h9' }, { found });
    expect(options('Hub')).toEqual([['h9', 'h9 (not found)'], ['h1', 'Red hub']]);
    expect(select('Hub').value).toBe('h9');
  });
});
