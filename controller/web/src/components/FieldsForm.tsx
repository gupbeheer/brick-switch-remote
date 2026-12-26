import type { Field, Settings } from '../../../server/src/drivers/types.ts';
import { t } from '../i18n/i18n.ts';

interface Props {
  /** Driver id, for the labels. */
  driver: string;
  fields: readonly Field[];
  value: Settings;
  /** The driver's found items, for `found` fields. */
  found?: { id: string; name: string }[];
  /** Keys of the secrets that have a value on the server. */
  secretsSet?: string[];
  onChange(s: Settings): void;
}

/** The inputs for one field list of a driver. A secret that is cleared gets null. */
export function FieldsForm({ driver, fields, value, found = [], secretsSet = [], onChange }: Props) {
  const set = (key: string, next: Settings[string] | null) => onChange({ ...value, [key]: next } as Settings);

  return (
    <>
      {fields.map((field) => {
        const { key } = field;
        const label = t(`drivers.${driver}.fields.${key}`);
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
                    <button type="button" onClick={() => set(key, null)}>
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
