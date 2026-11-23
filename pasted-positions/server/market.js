// NSE trading hours and dates in IST (holidays aren't known here).

const IST_OFFSET_MS = 330 * 60_000;

/** Weekdays 09:15–15:40 IST. */
export function marketOpen(now = Date.now()) {
  const ist = new Date(Number(now) + IST_OFFSET_MS);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const day = ist.getUTCDay();
  return day >= 1 && day <= 5 && minutes >= 555 && minutes <= 940;
}

const SESSION_START = (9 * 60 + 15) * 60; // 9:15:00 AM, in seconds of the day
const SESSION_END = (15 * 60 + 40) * 60; // 3:40:00 PM

/**
 * Whether `time` (ms) is in the session, 9:15:00 AM to 3:40:00 PM IST (both included): the window today's high and
 * low are taken from, so the pre-open (9:00–9:08) doesn't count.
 */
export function inSession(time) {
  const ist = new Date(Number(time) + IST_OFFSET_MS);
  const seconds = ist.getUTCHours() * 3600 + ist.getUTCMinutes() * 60 + ist.getUTCSeconds();
  return seconds >= SESSION_START && seconds <= SESSION_END;
}

/** "2026-10-30", the IST date of a time in milliseconds. */
export function istDate(time = Date.now()) {
  return new Date(Number(time) + IST_OFFSET_MS).toISOString().slice(0, 10);
}
