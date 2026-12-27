import type { Field, Settings } from '../../../server/src/drivers/types.ts';
import { t } from '../i18n/i18n.ts';

interface Props {
  /** Driver id, for the labels. */
  driver: string;
  /** Which of the driver's label groups the keys are in. */
  labels?: 'fields' | 'sensorFields';
  fields: readonly Field[];
  value: Settings;
  /** The driver's found items, for `found` fields. */
  found?: { id: string; name: string }[];
  /** Keys of the secrets that have a value on the server. */
  secretsSet?: string[];
  onChange(s: Settings): void;
}

/** Asks before a secret is cleared; the label loses its capital unless it starts the question. */
function mayClear(label: string): boolean {
  const atStart = t('clearSecretConfirm').startsWith('{label}');
  const name = atStart ? label : label.charAt(0).toLowerCase() + label.slice(1);
  return window.confirm(t('clearSecretConfirm', { label: name }));
}

/** The inputs for one field list of a driver. A secret that is cleared gets null. */
export function FieldsForm({ driver, labels = 'fields', fields, value, found = [], secretsSet = [], onChange }: Props) {
  const set = (key: string, next: Settings[string] | null) => onChange({ ...value, [key]: next } as Settings);

  return (
    <>
      {fields.map((field) => {
        const { key } = field;
        const label = t(`drivers.${driver}.${labels}.${key}`);
        const current = value[key];
        switch (field.type) {
          case 'number':
            return (
              <label key={key}>
                {field.unit ? `${label} (${field.unit})` : label}
                <input
                  type="number"
                  min={field.min}
                  max={field.max}
                  step={field.step ?? 'any'}
                  required
                  value={String(current ?? '')}
                  onChange={({ target }) => set(key, target.value === '' ? '' : Number(target.value))}
                />
              </label>
            );
          case 'boolean':
            return (
              <label className="check" key={key}>
                <input type="checkbox" checked={current === true} onChange={({ target }) => set(key, target.checked)} />
                {label}
              </label>
            );
          case 'choice':
            return (
              <label key={key}>
                {label}
                <select value={String(current ?? '')} onChange={({ target }) => set(key, target.value)}>
                  {field.options.map((option) => (
                    <option key={option} value={option}>
                      {t(`drivers.${driver}.options.${key}.${option}`)}
                    </option>
                  ))}
                </select>
              </label>
            );
          case 'text': {
            const input = (
              <label key={key}>
                {label}
                <input
                  type={field.secret ? 'password' : 'text'}
                  maxLength={field.maxLength}
                  autoComplete={field.secret ? 'new-password' : 'off'}
                  // An empty secret keeps its value; another text must be filled in if its pattern says so.
                  required={!field.secret && !new RegExp(`^(?:${field.pattern})$`, 'u').test('')}
                  value={String(current ?? '')}
                  onChange={({ target }) => set(key, target.value)}
                />
              </label>
            );
            if (!field.secret) return input;
            // null: cleared here and not saved yet.
            const isSet = secretsSet.includes(key) && current !== null;
            return (
              <div key={key}>
                {input}
                <div className="row">
                  <span>{t(isSet ? 'secretSet' : 'secretNotSet')}</span>
                  {isSet && (
                    <button type="button" onClick={() => mayClear(label) && set(key, null)}>
                      {t('clear')}
                    </button>
                  )}
                </div>
              </div>
            );
          }
          case 'found': {
            const id = String(current ?? '');
            const missing = id !== '' && !found.some((item) => item.id === id);
            return (
              <label key={key}>
                {label}
                <select required value={id} onChange={({ target }) => set(key, target.value)}>
                  {id === '' && (
                    <option value="" disabled>
                      {t('choose')}
                    </option>
                  )}
                  {missing && <option value={id}>{`${id} (${t('notFound')})`}</option>}
                  {found.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
        }
      })}
    </>
  );
}
