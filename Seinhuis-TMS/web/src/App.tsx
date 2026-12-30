import { useCallback, useEffect, useState } from 'react';
import { SPEED_UPS } from '../../server/src/engine/scaledClock.ts';
import { EmergencyStop } from './components/EmergencyStop.tsx';
import { t } from './i18n/i18n.ts';
import { Drive } from './pages/Drive.tsx';
import { Settings } from './pages/Settings.tsx';
import { mayLeaveEditor } from './pages/TrackEditor.tsx';
import { useServer } from './useServer.ts';
import type { Send, Status } from './useServer.ts';

const STATUS: Record<Status, string> = {
  connecting: 'statusConnecting',
  open: 'statusOpen',
  closed: 'statusClosed',
  authRequired: 'statusAuthRequired',
};

function Alert({ text, onDismiss }: { text: string; onDismiss?: () => void }) {
  return (
    <div className="alert" role="alert">
      <span>{text}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss}>
          {t('dismiss')}
        </button>
      )}
    </div>
  );
}

export function App() {
  const { state, receivedAt, status, send, error, clearError, pinChanged } = useServer();
  const [page, setPage] = useState<'drive' | 'settings'>('drive');
  /** The train whose plan Settings opens at; null for its first page. */
  const [planOf, setPlanOf] = useState<string | null>(null);
  const [stops, setStops] = useState(0);
  const [stopNotSent, setStopNotSent] = useState(false);

  const emergencyStop = useCallback<Send>(
    (message) => {
      send(message);
      setStops((count) => count + 1);
      // On the PIN screen there is a connection, and the server takes a stop without the PIN.
      setStopNotSent(status !== 'open' && status !== 'authRequired');
    },
    [send, status],
  );

  // Or the warning would come back at the next lost connection, without a new press.
  useEffect(() => {
    if (status === 'open' || status === 'authRequired') setStopNotSent(false);
  }, [status]);

  return (
    <>
      <header>
        <div className="bar">
          <div className="title">
            <h1>Seinhuis TMS</h1>
          </div>
          <EmergencyStop send={emergencyStop} />
          <p className="status" role="status">
            {t(STATUS[status])}
          </p>
          {status !== 'authRequired' && (
            <nav>
              {(['drive', 'settings'] as const).map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={page === name}
                  onClick={() => {
                    // Leaving the settings can drop a track draft.
                    if (name !== page && page === 'settings' && !mayLeaveEditor()) return;
                    setPlanOf(null);
                    setPage(name);
                  }}
                >
                  {t(name)}
                </button>
              ))}
            </nav>
          )}
          {state?.simulation && status !== 'authRequired' && (
            <div className="testmode">
              <p>{t('testMode')}</p>
              <div role="group" aria-label={t('speedUp')}>
                {SPEED_UPS.map((factor) => (
                  <button
                    key={factor}
                    type="button"
                    aria-pressed={state.simulation?.speedUp === factor}
                    disabled={status !== 'open'}
                    onClick={() => send({ type: 'setSpeedUp', factor })}
                  >
                    {factor}×
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </header>
      <main>
        {stopNotSent && <Alert text={t('stopNotSent')} />}
        {error !== null && <Alert text={t('serverError', { message: error })} onDismiss={clearError} />}
        {status === 'authRequired' ? (
          <form
            className="card"
            onSubmit={(event) => {
              event.preventDefault();
              send({ type: 'auth', pin: String(new FormData(event.currentTarget).get('pin')) });
            }}
          >
            {pinChanged && <p>{t('pinChanged')}</p>}
            <label>
              {t('pin')}
              <input name="pin" type="password" inputMode="numeric" autoComplete="current-password" required />
            </label>
            <div className="row">
              <button type="submit">{t('unlock')}</button>
            </div>
          </form>
        ) : (
          state && (
            <>
              {state.errors.map((message, index) => (
                <Alert key={`${index}:${message}`} text={message} onDismiss={() => send({ type: 'dismissError', index })} />
              ))}
              <fieldset disabled={status !== 'open'}>
                {page === 'drive' ? (
                  <Drive
                    state={state}
                    send={send}
                    stops={stops}
                    receivedAt={receivedAt}
                    onPlan={(trainId) => {
                      setPlanOf(trainId);
                      setPage('settings');
                    }}
                  />
                ) : (
                  <Settings state={state} send={send} serverError={error} connected={status === 'open'} planOf={planOf} />
                )}
              </fieldset>
            </>
          )
        )}
      </main>
    </>
  );
}
