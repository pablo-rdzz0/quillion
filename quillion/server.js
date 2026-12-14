// Starts the web server and keeps every phone in a room in sync.
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Room, loadBank } = require('./game');

const PORT = Number(process.env.PORT || 3000);
const bank = loadBank(require('./questions.json'));

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map();          // code -> Room
const sockets = new Map();        // playerId -> socket id

function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)
  let code;
  do { code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join(''); }
  while (rooms.has(code));
  return code;
}

function broadcast(room) {
  for (const id of room.players.keys()) {
    const sid = sockets.get(id);
    if (sid) io.to(sid).emit('state', room.viewFor(id));
  }
}

function cleanupLater(room) {
  setTimeout(() => {
    if (rooms.get(room.code) === room && room.connectedPlayers().length === 0) {
      room.destroy();
      rooms.delete(room.code);
    }
  }, 10 * 60 * 1000); // empty rooms disappear after 10 minutes
}

io.on('connection', socket => {
  // Every handler replies through `reply(err?)` so the phone can show errors.
  const handle = (event, fn) => socket.on(event, (data = {}, reply = () => {}) => {
    try { fn(data, reply); } catch (e) { reply({ error: e.message, code: e.code }); }
  });
  const me = () => {
    const room = rooms.get(socket.data.code);
    if (!room || !room.players.has(socket.data.playerId)) throw new Error('You are not in a room');
    return { room, id: socket.data.playerId };
  };
  const attach = (room, playerId) => {
    socket.data.code = room.code;
    socket.data.playerId = playerId;
    sockets.set(playerId, socket.id);
  };

  handle('create', ({ name }, reply) => {
    const code = newCode();
    const room = new Room(code, bank, () => broadcast(room));
    rooms.set(code, room);
    const id = crypto.randomUUID();
    try { room.addPlayer(id, name); } catch (e) { rooms.delete(code); throw e; }
    attach(room, id);
    broadcast(room);
    reply({ code, playerId: id });
  });

  handle('join', ({ code, name, playerId }, reply) => {
    const room = rooms.get(String(code || '').trim().toUpperCase());
    if (!room) throw new Error('No room with that code');
    if (playerId && room.players.has(playerId)) {          // coming back after a refresh
      attach(room, playerId);
      room.setConnected(playerId, true);
      return reply({ code: room.code, playerId });
    }
    const id = crypto.randomUUID();
    room.addPlayer(id, name);   // throws if the name is taken / room is full
    attach(room, id);           // only link this connection once the join succeeded
    broadcast(room);
    reply({ code: room.code, playerId: id });
  });

  handle('start', ({ rounds }, reply) => { const { room, id } = me(); room.start(id, Number(rounds)); reply({}); });
  handle('pick', ({ categoryId }, reply) => { const { room, id } = me(); room.pick(id, categoryId); reply({}); });
  handle('answer', ({ text }, reply) => { const { room, id } = me(); room.answer(id, text); reply({}); });
  handle('next', (_, reply) => { const { room, id } = me(); room.next(id); reply({}); });
  handle('playAgain', (_, reply) => { const { room, id } = me(); room.playAgain(id); reply({}); });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.code);
    const id = socket.data.playerId;
    if (!room || sockets.get(id) !== socket.id) return; // already reconnected elsewhere
    sockets.delete(id);
    room.setConnected(id, false);
    if (room.connectedPlayers().length === 0) cleanupLater(room);
  });
});

server.listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .find(i => i && i.family === 'IPv4' && !i.internal)?.address;
  console.log(`\n  Game running!`);
  console.log(`  On this computer:      http://localhost:${PORT}`);
  if (lan) console.log(`  Phones on same Wi-Fi:  http://${lan}:${PORT}\n`);
});
