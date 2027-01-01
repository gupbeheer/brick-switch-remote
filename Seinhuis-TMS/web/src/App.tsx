import { useCallback, useEffect, useState } from 'react';
import { SPEED_UPS } from '../../server/src/engine/scaledClock.ts';
import { EmergencyStop } from './components/EmergencyStop.tsx';
import { PageMenu } from './components/PageMenu.tsx';
import type { Page } from './components/PageMenu.tsx';
import { t } from './i18n/i18n.ts';
import { serverText } from './i18n/serverText.ts';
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
  const [page, setPage] = useState<Page>('drive');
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

  function choosePage(name: Page): void {
    // Leaving the settings can drop a track draft.
    if (name !== page && page === 'settings' && !mayLeaveEditor()) return;
    setPlanOf(null);
    setPage(name);
    // The menu is also there halfway down a page.
    if (name !== page) window.scrollTo({ top: 0 });
  }

  return (
    <>
      <header>
        <div className="bar">
          {status !== 'authRequired' && <PageMenu page={page} onChoose={choosePage} />}
          <div className="title">
            <h1>Seinhuis TMS</h1>
          </div>
          <EmergencyStop send={emergencyStop} />
        </div>
        {/* Over the page, so that they are seen wherever it is scrolled to. */}
        <div className="notices">
          {stopNotSent && <Alert text={t('stopNotSent')} />}
          {status === 'closed' && <Alert text={t('statusClosed')} />}
          {error !== null && <Alert text={t('serverError', { message: serverText(error) })} onDismiss={clearError} />}
          {status !== 'authRequired' &&
            state?.errors.map((message, index) => (
              <Alert
                key={`${index}:${message}`}
                // What the server says last, in `shutdown.ts`.
                text={message === 'shutdown' ? t('serverStopped') : serverText(message)}
                // Only the server can drop its messages.
                onDismiss={status === 'open' ? () => send({ type: 'dismissError', index }) : undefined}
              />
            ))}
        </div>
      </header>
      {/* Scrolls away, to leave room for the page. */}
      <div className="strip">
        <div className="bar">
          <p className="status" role="status">
            {t(STATUS[status])}
          </p>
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
      </div>
      <main>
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
