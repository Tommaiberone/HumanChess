import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from 'chess.js';
import {
  LEVELS, currentStreak, judge, numberFromHash, pickTrap, record, shareText, tiles, trapNumber, untilMidnight,
} from '../src/smartchess/web/static/trap.js';

const TRAPS = JSON.parse(readFileSync(new URL('../src/smartchess/web/static/traps.json', import.meta.url), 'utf-8'));
const uciOf = m => m.from + m.to + (m.promotion || '');
const play = (chess, uci) => chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

test('there are enough traps for a month, all different', () => {
  assert.ok(TRAPS.length >= 30);
  assert.equal(new Set(TRAPS.map(t => t.fen.split(' ')[0])).size, TRAPS.length);
});

test('every trap is a legal position with a verdict on every move, and its line can be played', () => {
  for (const t of TRAPS) {
    const chess = new Chess(t.fen);
    const legal = chess.moves({ verbose: true }).map(uciOf);
    assert.deepEqual(Object.keys(t.moves).sort(), [...new Set(legal)].sort(), t.fen);
    assert.ok(t.moves[t.best].fall != null, `the best move is sound: ${t.fen}`);
    for (const uci of legal) {
      const j = judge(t, uci);
      assert.ok(j.kind === 'bad' ? j.loss > 0 : j.fall >= 0 && j.fall <= 100, `${t.fen} ${uci}`);
    }
    play(chess, t.trap);
    assert.ok(chess.moves({ verbose: true }).map(uciOf).includes(t.right));
    play(chess, t.bait);
    assert.ok(t.punish.length);
    for (const san of t.punish) chess.move(san);
  }
});

test('the trap catches far more players than any other sound move', () => {
  for (const t of TRAPS) {
    const others = Object.entries(t.moves).filter(([u, m]) => u !== t.trap && m.fall != null).map(([, m]) => m.fall);
    assert.ok(others.length >= 2, t.fen);
    assert.ok(t.moves[t.trap].fall >= Math.max(...others) + 11, t.fen);
    assert.equal(t.falls.length, LEVELS.length);
    assert.equal(t.falls[LEVELS.indexOf(1500)], t.moves[t.trap].fall);
    assert.notEqual(t.right, t.bait);
  }
});

test('the number follows the visitor’s own calendar, also when the clocks change', () => {
  assert.equal(trapNumber(new Date(2026, 11, 26, 0, 1)), 1);
  assert.equal(trapNumber(new Date(2026, 11, 26, 23, 59)), 1);
  assert.equal(trapNumber(new Date(2026, 11, 27, 0, 0)), 2);
  assert.equal(trapNumber(new Date(2027, 2, 29, 0, 30)), 94);
  assert.equal(trapNumber(new Date(2020, 0, 1)), 1);
  assert.equal(untilMidnight(new Date(2026, 11, 26, 22, 30)), '1 h 30 min');
  assert.equal(untilMidnight(new Date(2026, 11, 26, 23, 59, 50)), '1 min');
});

test('a link opens its own trap, never one of the future', () => {
  assert.equal(numberFromHash('#/trap/3', 9), 3);
  assert.equal(numberFromHash('#/trap/10', 9), 9);
  assert.equal(numberFromHash('#/trap/0', 9), 9);
  assert.equal(numberFromHash('#/trap/3x', 9), 9);
  assert.equal(numberFromHash('', 9), 9);
  assert.equal(pickTrap(['a', 'b'], 3), 'a');
});

const T = { trap: 'a2a4', falls: [70, 65, 60, 50, 40, 30], moves: { a2a4: { fall: 60 }, b2b3: { fall: 5 }, c2c4: { loss: 20 } } };

test('the text to share has the result and no move', () => {
  assert.equal(tiles(T, ['b2b3', 'c2c4', 'a2a4'], true), '🟨🟥🟩');
  assert.equal(tiles(T, ['b2b3'], false), '🟨🏳️');
  const text = shareText({ n: 4, trap: T, tries: ['b2b3', 'a2a4'], found: true, url: 'https://x/trap.html#/trap/4' });
  assert.match(text, /trap #4 🟨🟩\n60% of 1500-rated/);
  assert.doesNotMatch(text, /a4|b3/);
});

test('the streak grows with the traps of the day only, and ends with a missed day', () => {
  let s = record(null, { n: 5, today: 5, tries: ['a2a4'], found: true });
  s = record(s, { n: 6, today: 6, tries: ['a2a4'], found: true });
  assert.deepEqual([s.streak, s.best, s.last], [2, 2, 6]);
  s = record(s, { n: 2, today: 6, tries: [], found: true });
  assert.equal(s.streak, 2);
  assert.equal(record(s, { n: 6, today: 6, tries: [], found: false }).streak, 2); // played already: nothing changes
  assert.equal(currentStreak(s, 7), 2);
  assert.equal(currentStreak(s, 8), 0);
  assert.equal(record(s, { n: 8, today: 8, tries: ['a2a4'], found: true }).streak, 1);
  assert.equal(record(s, { n: 7, today: 7, tries: [], found: false }).streak, 0);
});
