// "Find the trickiest move": a link that carries one position and the three moves, nothing else.
// The link is made only when the person presses the button; the game itself is never in it.

const ROLES = ['best', 'simple', 'tricky'];
const KEYS = { best: 'b', simple: 's', tricky: 't' };
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** The part after the # for one key moment: { fen, best, simple, tricky } (uci moves). */
export function challengeHash({ fen, best, simple, tricky }) {
  const q = new URLSearchParams({ f: fen });
  for (const [role, uci] of Object.entries({ best, simple, tricky })) if (uci) q.set(KEYS[role], uci);
  return `#/c?${q}`;
}

/** Reads a challenge hash and checks it against the rules of chess: null if anything is off.
 *  `Chess` is chess.js, passed in so this file can be tested alone. */
export function parseChallenge(hash, Chess) {
  const m = /^#\/c\?(.*)$/.exec(hash);
  if (!m) return null;
  const q = new URLSearchParams(m[1]);
  const fen = q.get('f');
  if (!fen || fen.length > 100) return null;
  let chess;
  try { chess = new Chess(fen); } catch { return null; }
  if (chess.isGameOver()) return null;
  const legal = chess.moves({ verbose: true }).map(x => x.from + x.to + (x.promotion || ''));
  const moves = {};
  for (const role of ROLES) {
    const uci = q.get(KEYS[role]);
    if (uci == null) continue;
    if (!UCI.test(uci) || !legal.includes(uci)) return null;
    moves[role] = uci;
  }
  if (!moves.best) return null;
  const san = {};
  for (const [role, uci] of Object.entries(moves)) {
    san[role] = new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san;
  }
  return { fen, side: chess.turn() === 'w' ? 'white' : 'black', moves, san };
}

/** Which of the three the played move is (a move can be two at once), best first. */
export function rolesOf(moves, uci) {
  return ROLES.filter(r => moves[r] === uci);
}

/** Worth sending only when the three moves are not all the same one. */
export function worthChallenging({ best, simple, tricky }) {
  return !!best && [simple, tricky].some(u => u && u !== best);
}
