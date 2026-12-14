import { useEffect, useState } from 'react';

/**
 * The NIFTY options with the most open interest, from the server, updated as their OI changes: of `expiry`
 * ("16DEC2026") while it trades, else (or with no `expiry`) of the nearest expiry.
 * Returns { status, message, source, angelLogin, upstoxProblem, oi } where `oi` is the latest update for `expiry`
 * (null until the first one): { expiry, requested, atm, eachSide, from, to, strikes, updatedAt, known: { CE, PE },
 * CE: [{ strike, oi }], PE: [...] }, each side's list most OI first. `requested` is the expiry asked for (null for
 * the nearest); when it differs from `expiry`, the one asked for isn't trading and the nearest is shown instead.
 * status: connecting | live | closed | needs-login | error | offline
 */
export function useLiveOi(expiry = null) {
  const [state, setState] = useState({
    status: 'connecting',
    message: '',
    source: 'upstox',
    angelLogin: '',
    upstoxProblem: '',
    oi: null,
    oiFor: null, // the `expiry` the `oi` update was asked for
  });

  useEffect(() => {
    // EventSource reconnects by itself after a dropped connection
    const source = new EventSource(expiry ? `/api/oi/stream?expiry=${encodeURIComponent(expiry)}` : '/api/oi/stream');
    source.addEventListener('status', (event) => {
      const { state: status, message, source: from = 'upstox', angelLogin = '', upstoxProblem = '' } = JSON.parse(event.data);
      setState((prev) => ({ ...prev, status, message, source: from, angelLogin, upstoxProblem }));
    });
    source.addEventListener('oi', (event) => {
      const oi = JSON.parse(event.data);
      setState((prev) => ({ ...prev, oi, oiFor: expiry }));
    });
    source.onerror = () => {
      setState((prev) => ({ ...prev, status: 'offline', message: 'Lost the connection to the server. Retrying…' }));
    };
    return () => source.close();
  }, [expiry]);

  // Another expiry's strikes are never shown, not even while the one now wanted is on its way
  const { oiFor, ...live } = state;
  return oiFor === expiry ? live : { ...live, oi: null };
}
