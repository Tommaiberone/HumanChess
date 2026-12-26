// The trap of the day: one position for everybody, three tries to find the sound move that most
// opponents answer badly. This file has the rules and the texts; app.js draws the page.
// The positions are in traps.json, found ahead of time by scripts/make_traps.py.

export const TRIES = 3;
export const LEVELS = [900, 1200, 1500, 1800, 2100, 2400]; // as in scripts/make_traps.py
export const LEVEL = 1500;
const FIRST_DAY = [2026, 11, 26]; // trap number 1, in the visitor's own calendar

const dayIndex = (y, m, d) => Math.round(Date.UTC(y, m, d) / 86_400_000);

/** The number of the trap for a date, by the visitor's calendar: it changes at their midnight. */
export function trapNumber(now = new Date()) {
  return Math.max(1, dayIndex(now.getFullYear(), now.getMonth(), now.getDate()) - dayIndex(...FIRST_DAY) + 1);
}

/** The number in the address, today's when there is none or when it has not come yet. */
export function numberFromHash(hash, today) {
  const n = Number(/^#\/trap\/(\d{1,6})$/.exec(hash)?.[1]);
  return n >= 1 && n <= today ? n : today;
}

/** The list starts over when it ends, so there is always a trap. */
export const pickTrap = (traps, n) => traps[(n - 1) % traps.length];

/** What a tried move is: the trap, another sound move (`fall`: how many go wrong after it), or a bad one. */
export function judge(trap, uci) {
  const m = trap.moves[uci] || {};
  if (uci === trap.trap) return { kind: 'trap', fall: m.fall };
  if (m.fall != null) return { kind: 'sound', fall: m.fall };
  return { kind: 'bad', loss: m.loss };
}

const TILE = { trap: '🟩', sound: '🟨', bad: '🟥' };

/** One tile per try, without saying which moves they were. A trap not found ends with a white flag. */
export function tiles(trap, tries, found) {
  return tries.map(u => TILE[judge(trap, u).kind]).join('') + (found ? '' : '🏳️');
}

export const fallAt = (trap, level = LEVEL) => trap.falls[LEVELS.indexOf(level)];

export function shareText({ n, trap, tries, found, url }) {
  return `HumanChess trap #${n} ${tiles(trap, tries, found)}\n`
    + `${fallAt(trap)}% of ${LEVEL}-rated players would fall for it, Maia estimates. Can you find it?\n${url}`;
}

/** The saved results after finishing trap `n`. Only the trap of the day moves the streak. */
export function record(saved, { n, today, tries, found }) {
  const s = { done: {}, streak: 0, best: 0, last: 0, ...saved };
  if (s.done[n]) return s;
  const out = { ...s, done: { ...s.done, [n]: { t: tries, f: found } } };
  if (n === today) {
    out.streak = found ? (s.last === n - 1 ? s.streak : 0) + 1 : 0;
    out.last = n;
    out.best = Math.max(s.best, out.streak);
  }
  return out;
}

/** The streak to show: it is over if a day went by without playing. */
export const currentStreak = (saved, today) => (saved?.last >= today - 1 ? saved.streak : 0);

export function untilMidnight(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const min = Math.max(1, Math.ceil((next - now) / 60_000));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}
