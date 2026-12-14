// Plays a whole game with 3 bots against a real server and checks the rules.
// Run with: npm test
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const bank = require('../questions.json');
const { buildIndex, matchAnswer } = require('../matcher');

// ---- 1. answer matching ----
const q = id => { const x = bank.questions.find(q => q.id === id); return { ...x, index: buildIndex(x) }; };
const m = (id, text) => { const x = q(id); const i = matchAnswer(x.index, text); return i < 0 ? null : x.index.entries[i].display; };
assert.equal(m('geo-africa', "cote d'ivoire"), 'Ivory Coast');
assert.equal(m('geo-africa', 'Nigera'), 'Nigeria');           // 1 typo forgiven
assert.equal(m('geo-africa', 'Mali'), 'Mali');
assert.equal(m('geo-africa', 'Bali'), null);                  // short words: no typos
assert.equal(m('geo-mx-states', 'queretaro'), 'Querétaro');   // accents optional
assert.equal(m('film-pixar', 'a bugs life'), "A Bug's Life");
assert.equal(m('film-pixar', 'Wall-E'), 'WALL-E');
assert.equal(m('food-cheese', 'cheddar cheese'), 'Cheddar');  // ignoreWords
assert.equal(m('sci-planets', 'dwarf planet ceres'), 'Ceres');
assert.equal(m('hist-roman-emperors', 'Julius Caesar'), null); // never an emperor!
assert.equal(m('sci-elements', 'asdfgh'), null);
console.log('✓ answer matching');

// ---- 2. full multiplayer game ----
const PORT = 3999;
const server = spawn('node', [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT, QUESTION_SECONDS: 2, PICK_SECONDS: 2, ANNOUNCE_SECONDS: 0.2, REVEAL_SECONDS: 0.5 },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const best = prompt => {
  const x = bank.questions.find(q => q.prompt === prompt);
  for (const t of ['genius', 'wonderful', 'good', 'mid', 'easy']) if (x.answers[t]?.length) return { text: x.answers[t][0].split('|')[0], tier: t };
};
const POINTS = { easy: 10, mid: 30, good: 60, wonderful: 85, genius: 100 };

function bot(name) {
  const s = io(`http://localhost:${PORT}`, { transports: ['websocket'] });
  const b = { name, s, state: null, id: null, log: [] };
  s.on('state', st => { b.state = st; b.onState?.(st); });
  b.emit = (ev, data = {}) => new Promise(r => s.emit(ev, data, r));
  return b;
}

(async () => {
  await new Promise(r => server.stdout.once('data', r));
  const [A, B, C] = ['Ana', 'Beto', 'Caro'].map(bot);
  const created = await A.emit('create', { name: 'Ana' });
  for (const x of [B, C]) assert.ok(!(await x.emit('join', { code: created.code, name: x.name })).error);
  assert.equal((await C.emit('join', { code: created.code, name: 'ana' })).error, 'That name is taken in this room');
  await sleep(100);
  assert.equal(A.state.players.length, 3);

  let reveals = 0, lockChecks = 0, lastPick = null;
  const answeredRound = new Set();
  const handle = async st => {
    if (st.phase === 'question' && !answeredRound.has(st.round)) {
      answeredRound.add(st.round);
      // Hidden answers: during the question nobody can see what anyone typed
      const a = best(st.current.prompt);
      await A.emit('answer', { text: a.text });
      await sleep(60);
      assert.equal(JSON.stringify(B.state).includes(`"${a.text}"`) && B.state.phase === 'question', false, 'answer leaked before reveal');
      await B.emit('answer', { text: a.text.toLowerCase() });   // same answer, slower
      const bad = await C.emit('answer', { text: 'zzqqxx' });   // nonsense: bounced, not locked in
      assert.equal(bad.code, 'invalid');
      const fast = await C.emit('answer', { text: a.text });     // too soon after last try
      assert.equal(fast.error, 'Slow down!');
      await sleep(450);
      const ok = await C.emit('answer', { text: a.text.toUpperCase() }); // valid retry, slowest duplicate
      assert.ok(!ok.error, ok.error);
    }
    if (st.phase === 'reveal' && st.round > reveals) {
      reveals = st.round;
      const r = Object.fromEntries(st.reveal.results.map(x => [x.playerId, x]));
      const ids = Object.fromEntries(st.players.map(p => [p.name, p.id]));
      const ra = r[ids.Ana], rb = r[ids.Beto], rc = r[ids.Caro];
      assert.equal(ra.points, POINTS[ra.tier]);
      assert.equal(rb.points, Math.round(POINTS[rb.tier] * 0.8), 'slower duplicate should get -20%');
      assert.equal(rb.duplicateOf, ids.Ana);
      assert.equal(rc.points, Math.round(POINTS[rc.tier] * 0.8), 'retry should score, with duplicate penalty');
      assert.deepEqual(rc.tries, ['zzqqxx'], 'failed tries shown at reveal');
      assert.equal(st.reveal.winnerId, ids.Ana, 'fastest best answer should win');
    }
    if (st.phase === 'picking' && st.picking.pickerId === st.youId && st.round !== lastPick) {
      lastPick = st.round;
      const allowed = st.picking.allowed;
      // Category lock: a category Ana already picked must be refused
      const locked = st.categories.map(c => c.id).find(c => !allowed.includes(c));
      if (locked) {
        const res = await A.emit('pick', { categoryId: locked });
        assert.ok(res.error, 'picking a locked category should fail');
        lockChecks++;
      }
      await A.emit('pick', { categoryId: allowed[0] });
    }
  };
  A.onState = st => handle(st).catch(e => { console.error('✗', e.message); process.exit(1); });

  assert.ok((await B.emit('start', { rounds: 10 })).error, 'only host can start');
  await A.emit('start', { rounds: 10 });
  const t0 = Date.now();
  while (A.state.phase !== 'over' && Date.now() - t0 < 60000) await sleep(100);

  assert.equal(A.state.phase, 'over');
  assert.equal(reveals, 10);
  assert.ok(lockChecks >= 6, `category lock tested ${lockChecks} times`);
  const scores = Object.fromEntries(A.state.players.map(p => [p.name, p.score]));
  console.log('✓ full 10-round game', scores, `(category lock checked ${lockChecks}x)`);
  assert.ok(scores.Ana > scores.Beto && scores.Beto > 0 && scores.Caro === scores.Beto);

  // Reconnect: Caro refreshes her page and keeps her seat
  const cid = A.state.players.find(p => p.name === 'Caro').id;
  C.s.disconnect(); await sleep(150);
  assert.equal(A.state.players.find(p => p.id === cid).connected, false);
  const C2 = bot('Caro');
  assert.ok(!(await C2.emit('join', { code: created.code, playerId: cid })).error);
  await sleep(150);
  assert.equal(A.state.players.find(p => p.id === cid).connected, true);
  console.log('✓ reconnect');

  await A.emit('playAgain');
  await sleep(100);
  assert.equal(A.state.phase, 'lobby');
  assert.ok(A.state.players.every(p => p.score === 0));
  console.log('✓ play again\n\nAll tests passed');
  server.kill(); process.exit(0);
})().catch(e => { console.error('✗', e); server.kill(); process.exit(1); });
