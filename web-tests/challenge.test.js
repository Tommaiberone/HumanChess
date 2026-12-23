import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { challengeHash, parseChallenge, rolesOf, worthChallenging } from '../src/smartchess/web/static/challenge.js';

const FEN = 'rnb1k1nr/ppp2ppp/3p2q1/2b3B1/2B1P3/2N2N2/PP3PPP/R2QK2R w KQkq - 2 8';

test('a challenge link round-trips and carries only the position and the moves', () => {
  const hash = challengeHash({ fen: FEN, best: 'e1g1', simple: 'h2h3', tricky: 'h2h4' });
  assert.ok(hash.startsWith('#/c?'));
  const c = parseChallenge(hash, Chess);
  assert.equal(c.side, 'white');
  assert.deepEqual(c.moves, { best: 'e1g1', simple: 'h2h3', tricky: 'h2h4' });
  assert.deepEqual(c.san, { best: 'O-O', simple: 'h3', tricky: 'h4' });
});

test('anything that is not a legal position or move is refused', () => {
  const ok = { fen: FEN, best: 'e1g1', tricky: 'h2h4' };
  assert.ok(parseChallenge(challengeHash(ok), Chess));
  assert.equal(parseChallenge(challengeHash({ ...ok, tricky: 'h2h6' }), Chess), null);
  assert.equal(parseChallenge(challengeHash({ ...ok, tricky: '<img>' }), Chess), null);
  assert.equal(parseChallenge(challengeHash({ ...ok, fen: 'nonsense' }), Chess), null);
  assert.equal(parseChallenge(challengeHash({ fen: FEN, tricky: 'h2h4' }), Chess), null);
  assert.equal(parseChallenge('#/c?f=' + 'x'.repeat(200), Chess), null);
  assert.equal(parseChallenge('#/about', Chess), null);
});

test('roles of a played move and when a challenge is worth sending', () => {
  assert.deepEqual(rolesOf({ best: 'e1g1', simple: 'e1g1', tricky: 'h2h4' }, 'e1g1'), ['best', 'simple']);
  assert.deepEqual(rolesOf({ best: 'e1g1' }, 'a2a3'), []);
  assert.equal(worthChallenging({ best: 'e1g1', simple: 'e1g1', tricky: 'e1g1' }), false);
  assert.equal(worthChallenging({ best: 'e1g1', tricky: 'h2h4' }), true);
});
