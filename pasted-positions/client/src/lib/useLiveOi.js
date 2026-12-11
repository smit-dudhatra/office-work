import { useEffect, useState } from 'react';

/**
 * The NIFTY options with the most open interest, from the server, updated as their OI changes.
 * Returns { status, message, source, angelLogin, upstoxProblem, oi } where `oi` is the latest update (null until
 * the first one): { expiry, atm, eachSide, from, to, strikes, updatedAt, known: { CE, PE }, CE: [{ strike, oi }],
 * PE: [...] }, each side's list most OI first.
 * status: connecting | live | closed | needs-login | error | offline
 */
export function useLiveOi() {
  const [state, setState] = useState({
    status: 'connecting',
    message: '',
    source: 'upstox',
    angelLogin: '',
    upstoxProblem: '',
    oi: null,
  });

  useEffect(() => {
    // EventSource reconnects by itself after a dropped connection
    const source = new EventSource('/api/oi/stream');
    source.addEventListener('status', (event) => {
      const { state: status, message, source: from = 'upstox', angelLogin = '', upstoxProblem = '' } = JSON.parse(event.data);
      setState((prev) => ({ ...prev, status, message, source: from, angelLogin, upstoxProblem }));
    });
    source.addEventListener('oi', (event) => {
      const oi = JSON.parse(event.data);
      setState((prev) => ({ ...prev, oi }));
    });
    source.onerror = () => {
      setState((prev) => ({ ...prev, status: 'offline', message: 'Lost the connection to the server. Retrying…' }));
    };
    return () => source.close();
  }, []);

  return state;
}
