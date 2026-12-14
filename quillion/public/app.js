// Runs on each player's phone. The server sends the full game state;
// this file just draws it and sends back what the player does.
const GAME_NAME = 'Quillion';

const socket = io();
const $app = document.getElementById('app');
const $toast = document.getElementById('toast');

let state = null;
let session = loadSession();   // { code, playerId } so a refresh rejoins the room
let deadline = 0;              // when the current timer hits zero (local clock)
let phaseTotal = 1;            // full length of the current timer, for the bar
let lastKey = '';
let roundsChoice = 15;

// ---------- helpers ----------
function loadSession() { try { return JSON.parse(localStorage.getItem('quillion-session')); } catch { return null; } }
function saveSession(s) { try { s ? localStorage.setItem('quillion-session', JSON.stringify(s)) : localStorage.removeItem('quillion-session'); } catch {} }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const player = id => state.players.find(p => p.id === id);
const nameOf = id => esc(player(id)?.name ?? '?');
const category = id => state.categories.find(c => c.id === id);
const isHost = () => state.hostId === state.youId;

function toast(msg) {
  $toast.textContent = msg;
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), 2600);
}

function send(event, data = {}, { quiet = false } = {}) {
  return new Promise(resolve => socket.emit(event, data, res => {
    if (res && res.error && !quiet) toast(res.error);
    resolve(res || {});
  }));
}

function leave() { saveSession(null); location.href = location.pathname; }

// ---------- connection ----------
socket.on('connect', async () => {
  if (session) {
    const res = await send('join', session);
    if (res.error) { saveSession(null); session = null; renderHome(); }
  } else if (!state) renderHome();
});
socket.on('disconnect', () => toast('Connection lost — reconnecting…'));

socket.on('state', s => {
  state = s;
  const key = [s.phase, s.round, s.current?.yourAnswer != null, s.hostId === s.youId, s.picking?.pickerId].join('|');
  if (s.remainingMs != null) {
    deadline = Date.now() + s.remainingMs;
    if (key !== lastKey) phaseTotal = s.phase === 'question' ? s.questionSeconds * 1000 : Math.max(s.remainingMs, 1);
  } else deadline = 0;

  // While typing an answer, only refresh the player strip so the input isn't wiped.
  if (key === lastKey && s.phase === 'question') updatePlayerStrip();
  else render();
  lastKey = key;
});

setInterval(() => {
  const left = Math.max(0, deadline - Date.now());
  document.querySelectorAll('[data-timer]').forEach(el => (el.textContent = Math.ceil(left / 1000)));
  document.querySelectorAll('[data-bar]').forEach(el => {
    el.style.width = `${(left / phaseTotal) * 100}%`;
    el.classList.toggle('hurry', left < 5000);
  });
}, 100);

// ---------- screens ----------
function render() {
  const screens = { lobby: renderLobby, announce: renderAnnounce, picking: renderPicking, question: renderQuestion, reveal: renderReveal, over: renderOver };
  (screens[state.phase] || renderHome)();
}

function header() {
  const round = state.phase !== 'lobby' && state.phase !== 'over' ? `<span>Round ${state.round}/${state.totalRounds}</span>` : '';
  return `<header class="top"><span class="logo">${GAME_NAME}</span>${round}<span class="code">${esc(state.code)}</span><button class="link" onclick="leave()">Leave</button></header>`;
}

function tierBadge(tierId) {
  const t = state.tiers[tierId];
  return `<span class="badge" style="--c:${t.color}">${esc(t.name)}${t.tagline ? ` <em>“${esc(t.tagline)}”</em>` : ''}</span>`;
}

function renderHome() {
  const roomFromUrl = new URLSearchParams(location.search).get('room') || '';
  $app.innerHTML = `
    <section class="home">
      <h1 class="title">${GAME_NAME}</h1>
      <p class="sub">Name it — but not the obvious one.</p>
      <label>Your name<input id="name" maxlength="16" autocomplete="nickname" placeholder="e.g. Pablo"></label>
      <button class="primary" id="create">Create a room</button>
      <div class="or">or join one</div>
      <div class="row">
        <input id="code" maxlength="4" placeholder="CODE" value="${esc(roomFromUrl)}" autocapitalize="characters">
        <button id="join">Join</button>
      </div>
      <details class="rules"><summary>How to play</summary>
        <p>Each round has a category and a prompt like “Name a country in Africa”. You get 20 seconds. Answers stay hidden until the time runs out or everyone has answered.</p>
        <p>The rarer your answer, the more points: Too Easy 10 · Mid 30 · Good Find 60 · Wonderful Shout 85 · Genius 100. If your answer isn't on the list, you can try again until time runs out. No valid answer means 0.</p>
        <p>If two people give the same answer, the slower one loses 20%. Whoever gives the best answer picks the next category, but they can't pick the same category again until they've picked all the others.</p>
      </details>
    </section>`;
  const $name = document.getElementById('name');
  $name.value = localStorage.getItem('quillion-name') || '';
  const go = async (event, extra) => {
    const name = $name.value.trim();
    if (!name) return toast('Type your name first');
    localStorage.setItem('quillion-name', name);
    const res = await send(event, { name, ...extra });
    if (!res.error) { session = { code: res.code, playerId: res.playerId }; saveSession(session); }
  };
  document.getElementById('create').onclick = () => go('create');
  document.getElementById('join').onclick = () => go('join', { code: document.getElementById('code').value });
  document.getElementById('code').onkeydown = e => { if (e.key === 'Enter') document.getElementById('join').click(); };
}

function playerList() {
  return `<ul class="players">${state.players.map(p => `
    <li class="${p.connected ? '' : 'off'}">
      <span>${p.id === state.hostId ? '👑 ' : ''}${esc(p.name)}${p.id === state.youId ? ' <small>(you)</small>' : ''}</span>
      ${state.phase !== 'lobby' ? `<b>${p.score}</b>` : ''}
    </li>`).join('')}</ul>`;
}

function renderLobby() {
  const link = `${location.origin}${location.pathname}?room=${state.code}`;
  const enough = state.players.filter(p => p.connected).length >= 2;
  $app.innerHTML = `${header()}
    <section>
      <p class="muted center">Room code</p>
      <div class="bigcode">${esc(state.code)}</div>
      <button class="link center-block" id="copy">Copy invite link</button>
      <h3>Players (${state.players.length}/8)</h3>
      ${playerList()}
      ${isHost() ? `
        <label>Rounds
          <select id="rounds">${state.roundOptions.map(n => `<option ${n === roundsChoice ? 'selected' : ''}>${n}</option>`).join('')}</select>
        </label>
        <button class="primary" id="start" ${enough ? '' : 'disabled'}>${enough ? 'Start game' : 'Waiting for at least 2 players…'}</button>`
      : `<p class="muted center">Waiting for the host to start…</p>`}
      <div class="legend">${Object.keys(state.tiers).map(tierBadge).join('')}</div>
    </section>`;
  document.getElementById('copy').onclick = () => navigator.clipboard?.writeText(link).then(() => toast('Link copied'), () => toast(link));
  if (isHost()) {
    document.getElementById('rounds').onchange = e => (roundsChoice = Number(e.target.value));
    document.getElementById('start').onclick = () => send('start', { rounds: roundsChoice });
  }
}

function chosenLine(chosen) {
  if (chosen.via === 'pick') return `${nameOf(chosen.by)} picked this one`;
  if (chosen.via === 'random-pick') return `${nameOf(chosen.by)} rolled the dice 🎲`;
  if (chosen.via === 'timeout') return `${nameOf(chosen.by)} took too long, so it's random`;
  return 'Random category';
}

function renderAnnounce() {
  const c = category(state.current.categoryId);
  $app.innerHTML = `${header()}
    <section class="announce" style="--c:${c.color}">
      <div class="cat-big"><span>${c.emoji}</span>${esc(c.name)}</div>
      <p class="muted">${chosenLine(state.current.chosen)}</p>
      <p class="get-ready">Get ready…</p>
    </section>`;
}

function renderPicking() {
  const pickerId = state.picking.pickerId;
  if (pickerId !== state.youId) {
    $app.innerHTML = `${header()}
      <section class="center">
        <p class="muted">Best answer last round</p>
        <h2>${nameOf(pickerId)} is choosing the next category…</h2>
        <div class="timer-num"><span data-timer></span></div>
        <div class="bar"><div data-bar></div></div>
        ${playerList()}
      </section>`;
    return;
  }
  const allowed = new Set(state.picking.allowed);
  $app.innerHTML = `${header()}
    <section>
      <h2 class="center">⭐ Best answer! Pick the next category</h2>
      <div class="bar"><div data-bar></div></div>
      <div class="grid">
        ${state.categories.map(c => `
          <button class="cat" style="--c:${c.color}" data-cat="${c.id}" ${allowed.has(c.id) ? '' : 'disabled'}>
            <span>${c.emoji}</span>${esc(c.name)}${allowed.has(c.id) ? '' : '<small>🔒 used</small>'}
          </button>`).join('')}
        <button class="cat" style="--c:#555" data-cat="random"><span>🔀</span>Random</button>
      </div>
    </section>`;
  document.querySelectorAll('[data-cat]').forEach(b => (b.onclick = () => send('pick', { categoryId: b.dataset.cat })));
}

function renderQuestion() {
  const c = category(state.current.categoryId);
  const mine = state.current.yourAnswer;
  $app.innerHTML = `${header()}
    <section class="question" style="--c:${c.color}">
      <div class="chip">${c.emoji} ${esc(c.name)}</div>
      <h2 class="prompt">${esc(state.current.prompt)}</h2>
      <div class="timer-num"><span data-timer></span></div>
      <div class="bar"><div data-bar></div></div>
      ${mine == null ? `
        <form id="ans" class="row">
          <input id="text" maxlength="60" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Your answer" autofocus>
          <button class="primary">Lock in</button>
        </form>
        <p id="ansmsg" class="ansmsg"></p>` : `
        <div class="locked">Locked in: <b>${esc(mine)}</b><br><small>Waiting for the others…</small></div>`}
      <div id="strip" class="strip"></div>
    </section>`;
  updatePlayerStrip();
  const form = document.getElementById('ans');
  if (form) {
    const input = document.getElementById('text');
    input.focus();
    const msg = document.getElementById('ansmsg');
    form.onsubmit = async e => {
      e.preventDefault();
      if (!input.value.trim()) return;
      const res = await send('answer', { text: input.value }, { quiet: true });
      if (res.code === 'invalid') {
        // Not on the list: say so, clear the box, let them go again
        msg.textContent = res.error;
        input.value = '';
        input.focus();
        form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
      } else if (res.error) msg.textContent = res.error;
    };
  }
}

function updatePlayerStrip() {
  const el = document.getElementById('strip');
  if (!el) return;
  el.innerHTML = state.players.filter(p => p.connected)
    .map(p => `<span class="${p.answered ? 'done' : ''}">${p.answered ? '✓' : '…'} ${esc(p.name)}</span>`).join('');
}

function renderReveal() {
  const { results, winnerId, missed } = state.reveal;
  const c = category(state.current.categoryId);
  const last = state.round >= state.totalRounds;
  const rows = results.map(r => {
    let verdict;
    verdict = r.text == null ? `<span class="badge none">No answer</span>` : tierBadge(r.tier);
    const shownAs = r.matched && r.matched.toLowerCase() !== r.text.toLowerCase() ? `<small class="muted"> → ${esc(r.matched)}</small>` : '';
    const dup = r.duplicateOf ? `<div class="dup">Same as ${nameOf(r.duplicateOf)} but slower: −20%</div>` : '';
    const tried = r.tries && r.tries.length ? `<div class="tried">Also tried: ${r.tries.map(t => `<s>${esc(t)}</s>`).join(', ')}</div>` : '';
    return `
      <li class="${r.playerId === winnerId ? 'winner' : ''}">
        <div class="who">${nameOf(r.playerId)}${r.playerId === winnerId ? ' ⭐' : ''}</div>
        <div class="what">${r.text == null ? '—' : `“${esc(r.text)}”`}${shownAs}</div>
        <div class="how">${verdict}<b class="pts">+${r.points}</b></div>
        ${dup}${tried}
      </li>`;
  }).join('');
  const standings = [...state.players].sort((a, b) => b.score - a.score);
  $app.innerHTML = `${header()}
    <section style="--c:${c.color}">
      <div class="chip">${c.emoji} ${esc(c.name)}</div>
      <h2 class="prompt small">${esc(state.current.prompt)}</h2>
      <ul class="results">${rows}</ul>
      ${winnerId && !last ? `<p class="center">⭐ <b>${nameOf(winnerId)}</b> had the best answer and picks next</p>` : ''}
      ${!winnerId ? `<p class="center muted">Nobody scored, so the next category is random</p>` : ''}
      ${missed.length ? `<div class="missed"><span class="muted">Nobody said:</span> ${missed.map(m => `<b>${esc(m.name)}</b> <small>(${esc(state.tiers[m.tier].name)})</small>`).join(' · ')}</div>` : ''}
      <h3>Scores</h3>
      <ol class="scores">${standings.map(p => `<li><span>${esc(p.name)}</span><b>${p.score}</b></li>`).join('')}</ol>
      ${isHost() ? `<button class="primary" id="next">${last ? 'See final results' : 'Next round'} →</button>`
        : `<p class="muted center">${last ? 'Final results' : 'Next round'} in <span data-timer></span>s</p>`}
    </section>`;
  if (isHost()) document.getElementById('next').onclick = () => send('next');
}

function renderOver() {
  const standings = [...state.players].sort((a, b) => b.score - a.score);
  const medals = ['🥇', '🥈', '🥉'];
  $app.innerHTML = `${header()}
    <section class="center">
      <p class="muted">Game over</p>
      <h1 class="title">${esc(standings[0]?.name)} wins!</h1>
      <ol class="scores final">${standings.map((p, i) => `<li><span>${medals[i] || `${i + 1}.`} ${esc(p.name)}</span><b>${p.score}</b></li>`).join('')}</ol>
      ${isHost() ? `<button class="primary" id="again">Play again</button>` : `<p class="muted">Waiting for the host…</p>`}
    </section>`;
  if (isHost()) document.getElementById('again').onclick = () => send('playAgain');
}
