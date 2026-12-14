// All the game rules live here. The server just passes messages in and out.
const { buildIndex, matchAnswer } = require('./matcher');

const env = (name, def) => Number(process.env[name] ?? def);
const CONFIG = {
  QUESTION_SECONDS: env('QUESTION_SECONDS', 20),
  PICK_SECONDS: env('PICK_SECONDS', 15),
  ANNOUNCE_SECONDS: env('ANNOUNCE_SECONDS', 3),   // "Next category: Science!"
  REVEAL_SECONDS: env('REVEAL_SECONDS', 20),      // host can skip with Next
  DUPLICATE_PENALTY: 0.2,                         // slower duplicate loses 20%
  MAX_PLAYERS: 8,
  MAX_ANSWER_LENGTH: 60,
  RETRY_COOLDOWN_MS: 400,                         // min time between guesses
  ROUND_OPTIONS: [10, 15, 20],
  DEFAULT_ROUNDS: 15,
};

const TIERS = {
  easy:      { name: 'Too Easy',        tagline: 'Really?',        points: 10,  color: '#8a94a6' },
  mid:       { name: 'Mid',             tagline: 'Okay, I guess',  points: 30,  color: '#4f9dde' },
  good:      { name: 'Good Find',       tagline: '',               points: 60,  color: '#2fb36b' },
  wonderful: { name: 'Wonderful Shout', tagline: '',               points: 85,  color: '#a35ee0' },
  genius:    { name: 'Genius',          tagline: '',               points: 100, color: '#f2a900' },
};

const RANDOM = 'random';

function loadBank(bank) {
  const questions = bank.questions.map(q => ({ ...q, index: buildIndex(q) }));
  return { categories: bank.categories, questions };
}

const pickRandom = arr => arr[Math.floor(Math.random() * arr.length)];

class Room {
  constructor(code, bank, onChange) {
    this.code = code;
    this.bank = bank;
    this.onChange = onChange;   // called whenever everyone needs a fresh view
    this.players = new Map();   // id -> player
    this.order = [];            // join order, for display
    this.hostId = null;
    this.timer = null;
    this.resetGame();
  }

  resetGame() {
    clearTimeout(this.timer);
    this.phase = 'lobby';
    this.round = 0;
    this.totalRounds = CONFIG.DEFAULT_ROUNDS;
    this.used = new Set();      // question ids already asked this game
    this.current = null;        // the round in progress
    this.picking = null;        // { pickerId, endsAt }
    this.reveal = null;         // results of the last round
    this.phaseEndsAt = null;
    for (const p of this.players.values()) { p.score = 0; p.picked = new Set(); }
  }

  // ---------- players ----------

  addPlayer(id, name) {
    if (this.players.size >= CONFIG.MAX_PLAYERS) throw new Error('Room is full');
    const clean = String(name || '').trim().slice(0, 16);
    if (!clean) throw new Error('Pick a name');
    for (const p of this.players.values()) {
      if (p.name.toLowerCase() === clean.toLowerCase()) throw new Error('That name is taken in this room');
    }
    const player = { id, name: clean, score: 0, connected: true, picked: new Set() };
    this.players.set(id, player);
    this.order.push(id);
    if (!this.hostId) this.hostId = id;
    this.onChange();
    return player;
  }

  setConnected(id, connected) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = connected;
    if (!connected && this.hostId === id) {
      const next = this.order.map(i => this.players.get(i)).find(x => x.connected);
      if (next) this.hostId = next.id;
    }
    if (connected && !this.players.get(this.hostId)?.connected) this.hostId = id;
    // Don't let a disconnected player stall the game.
    if (this.phase === 'question' && this.everyoneAnswered()) this.endQuestion();
    else if (this.phase === 'picking' && !connected && this.picking.pickerId === id) this.autoPick();
    else this.onChange();
  }

  connectedPlayers() { return [...this.players.values()].filter(p => p.connected); }

  // ---------- flow ----------

  start(byId, rounds) {
    if (byId !== this.hostId) throw new Error('Only the host can start');
    if (this.phase !== 'lobby') throw new Error('Game already started');
    if (this.connectedPlayers().length < 2) throw new Error('Need at least 2 players');
    this.totalRounds = CONFIG.ROUND_OPTIONS.includes(rounds) ? rounds : CONFIG.DEFAULT_ROUNDS;
    this.beginRound(this.randomCategory(), { via: 'random' }); // round 1 is random
  }

  categoriesWithQuestions() {
    return this.bank.categories
      .filter(c => this.bank.questions.some(q => q.category === c.id && !this.used.has(q.id)))
      .map(c => c.id);
  }

  randomCategory() { return pickRandom(this.categoriesWithQuestions()); }

  // Rule: once you pick a category you can't pick it again
  // until you've picked every other category.
  allowedFor(player) {
    const available = this.categoriesWithQuestions();
    let allowed = available.filter(c => !player.picked.has(c));
    if (allowed.length === 0) { player.picked.clear(); allowed = available; }
    return allowed;
  }

  beginPicking(pickerId) {
    this.phase = 'picking';
    this.picking = { pickerId };
    this.setTimer(CONFIG.PICK_SECONDS, () => this.autoPick());
    this.onChange();
  }

  pick(byId, categoryId) {
    if (this.phase !== 'picking' || byId !== this.picking.pickerId) throw new Error("It's not your pick");
    const player = this.players.get(byId);
    if (categoryId === RANDOM) {
      return this.beginRound(this.randomCategory(), { via: 'random-pick', by: byId });
    }
    if (!this.allowedFor(player).includes(categoryId)) throw new Error('You already picked that one — try another');
    player.picked.add(categoryId);
    this.beginRound(categoryId, { via: 'pick', by: byId });
  }

  autoPick() {
    if (this.phase !== 'picking') return;
    this.beginRound(this.randomCategory(), { via: 'timeout', by: this.picking.pickerId });
  }

  beginRound(categoryId, chosen) {
    const pool = this.bank.questions.filter(q => q.category === categoryId && !this.used.has(q.id));
    const question = pickRandom(pool);
    this.used.add(question.id);
    this.round += 1;
    this.picking = null;
    this.reveal = null;
    this.current = { question, categoryId, chosen, answers: new Map(), tries: new Map(), startedAt: null };
    this.phase = 'announce';
    this.setTimer(CONFIG.ANNOUNCE_SECONDS, () => {
      this.phase = 'question';
      this.current.startedAt = Date.now();
      this.setTimer(CONFIG.QUESTION_SECONDS, () => this.endQuestion());
      this.onChange();
    });
    this.onChange();
  }

  answer(byId, text) {
    if (this.phase !== 'question') throw new Error('Not accepting answers right now');
    const player = this.players.get(byId);
    if (!player) throw new Error('Not in this room');
    if (this.current.answers.has(byId)) throw new Error('You already answered');
    const clean = String(text || '').trim().slice(0, CONFIG.MAX_ANSWER_LENGTH);
    if (!clean) throw new Error('Type an answer first');

    // Small cooldown so nobody can paste a list of guesses
    const now = Date.now();
    if (player.lastTry && now - player.lastTry < CONFIG.RETRY_COOLDOWN_MS) throw new Error('Slow down!');
    player.lastTry = now;

    // Not on the list? Don't lock it in, let them try again.
    const idx = matchAnswer(this.current.question.index, clean);
    if (idx < 0) {
      const tries = this.current.tries.get(byId) || [];
      tries.push(clean);
      this.current.tries.set(byId, tries);
      const err = new Error(`"${clean}" isn't on the list. Try again!`);
      err.code = 'invalid';
      throw err;
    }

    this.current.answers.set(byId, { text: clean, ms: now - this.current.startedAt, idx });
    if (this.everyoneAnswered()) this.endQuestion();
    else this.onChange();
  }

  everyoneAnswered() {
    const live = this.connectedPlayers();
    return live.length > 0 && live.every(p => this.current.answers.has(p.id));
  }

  // ---------- scoring ----------

  endQuestion() {
    if (this.phase !== 'question') return;
    const { question, answers } = this.current;
    const results = [];

    for (const [playerId, a] of answers) {
      const idx = a.idx;
      const entry = question.index.entries[idx];
      results.push({
        playerId, text: a.text, ms: a.ms, entryIdx: idx,
        matched: entry ? entry.display : null,
        tier: entry ? entry.tier : null,
        base: entry ? TIERS[entry.tier].points : 0,
      });
    }
    // Players who didn't answer in time
    for (const p of this.connectedPlayers()) {
      if (!answers.has(p.id)) results.push({ playerId: p.id, text: null, ms: null, entryIdx: -1, matched: null, tier: null, base: 0 });
    }
    for (const r of results) r.tries = this.current.tries.get(r.playerId) || [];

    // Same answer as someone faster? You get 20% less.
    const byEntry = new Map();
    for (const r of results) {
      if (r.entryIdx < 0) continue;
      if (!byEntry.has(r.entryIdx)) byEntry.set(r.entryIdx, []);
      byEntry.get(r.entryIdx).push(r);
    }
    for (const r of results) r.points = r.base;
    for (const group of byEntry.values()) {
      group.sort((a, b) => a.ms - b.ms);
      group.slice(1).forEach(r => {
        r.points = Math.round(r.base * (1 - CONFIG.DUPLICATE_PENALTY));
        r.duplicateOf = group[0].playerId;
      });
    }
    for (const r of results) this.players.get(r.playerId).score += r.points;

    // Best answer picks next. Ties go to whoever answered first.
    const scored = results.filter(r => r.points > 0).sort((a, b) => b.points - a.points || a.ms - b.ms);
    const winnerId = scored.length ? scored[0].playerId : null;

    // Show a few great answers nobody said
    const said = new Set(results.map(r => r.entryIdx));
    const missed = [];
    for (const tier of ['genius', 'wonderful']) {
      const opts = question.index.entries
        .map((e, i) => ({ e, i }))
        .filter(({ e, i }) => e.tier === tier && !said.has(i))
        .sort(() => Math.random() - 0.5);
      for (const { e } of opts) {
        if (missed.length >= 3) break;
        missed.push({ name: e.display, tier: e.tier });
      }
    }

    results.sort((a, b) => b.points - a.points || (a.ms ?? 1e9) - (b.ms ?? 1e9));
    this.reveal = { results, winnerId, missed };
    this.phase = 'reveal';
    this.setTimer(CONFIG.REVEAL_SECONDS, () => this.afterReveal());
    this.onChange();
  }

  next(byId) {
    if (byId !== this.hostId) throw new Error('Only the host can skip ahead');
    if (this.phase === 'reveal') this.afterReveal();
  }

  afterReveal() {
    if (this.phase !== 'reveal') return;
    const outOfQuestions = this.categoriesWithQuestions().length === 0;
    if (this.round >= this.totalRounds || outOfQuestions) {
      clearTimeout(this.timer);
      this.phase = 'over';
      this.phaseEndsAt = null;
      return this.onChange();
    }
    const winner = this.players.get(this.reveal.winnerId);
    if (winner && winner.connected) this.beginPicking(winner.id);
    else this.beginRound(this.randomCategory(), { via: 'random' }); // nobody scored
  }

  playAgain(byId) {
    if (byId !== this.hostId) throw new Error('Only the host can restart');
    this.resetGame();
    this.onChange();
  }

  setTimer(seconds, fn) {
    clearTimeout(this.timer);
    this.phaseEndsAt = Date.now() + seconds * 1000;
    this.timer = setTimeout(fn, seconds * 1000);
  }

  destroy() { clearTimeout(this.timer); }

  // ---------- what each player gets to see ----------

  viewFor(playerId) {
    const me = this.players.get(playerId);
    const cur = this.current;
    const showRound = ['announce', 'question', 'reveal'].includes(this.phase) && cur;
    return {
      code: this.code,
      phase: this.phase,
      round: this.round,
      totalRounds: this.totalRounds,
      roundOptions: CONFIG.ROUND_OPTIONS,
      questionSeconds: CONFIG.QUESTION_SECONDS,
      remainingMs: this.phaseEndsAt ? Math.max(0, this.phaseEndsAt - Date.now()) : null,
      hostId: this.hostId,
      youId: playerId,
      tiers: TIERS,
      categories: this.bank.categories,
      players: this.order.map(id => this.players.get(id)).map(p => ({
        id: p.id, name: p.name, score: p.score, connected: p.connected,
        answered: this.phase === 'question' && cur.answers.has(p.id), // only *whether*, never *what*
      })),
      picking: this.phase === 'picking' ? {
        pickerId: this.picking.pickerId,
        allowed: me && me.id === this.picking.pickerId ? this.allowedFor(me) : [],
      } : null,
      current: showRound ? {
        categoryId: cur.categoryId,
        chosen: cur.chosen,
        prompt: this.phase === 'announce' ? null : cur.question.prompt,
        yourAnswer: cur.answers.get(playerId)?.text ?? null,
      } : null,
      reveal: this.phase === 'reveal' ? this.reveal : null,
    };
  }
}

module.exports = { Room, loadBank, CONFIG, TIERS, RANDOM };
