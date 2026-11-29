import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createRaceServer } from '../server/index.mjs';
import { steeringMask } from './track-driver.mjs';

async function start(t, limits = {}) {
  const { server, close } = createRaceServer({ limits });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(close);
  return 'http://127.0.0.1:' + server.address().port;
}

async function connect(base) {
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/ws', { origin: base });
  const packets = [];
  socket.on('message', bytes => packets.push(JSON.parse(bytes.toString())));
  socket.on('error', () => {});
  await once(socket, 'open');
  return {
    socket, packets,
    send(packet) { socket.send(JSON.stringify(packet)); },
    latest() {
      return packets.findLast(packet => packet.type === 'state');
    },
    async until(predicate, after = 0, timeout = 4_000) {
      const ends = Date.now() + timeout;
      while (Date.now() < ends) {
        const message = packets.slice(after).find(predicate);
        if (message) return message;
        await delay(12);
      }
      assert.fail('Timed out. Last packet: ' + JSON.stringify(packets.at(-1)));
    },
  };
}

async function pair(base) {
  const first = await connect(base);
  first.send({ type: 'create', name: '秦岭' });
  const owner = await first.until(message => message.type === 'welcome');
  assert.match(owner.room, /^\d{6}$/);
  const second = await connect(base);
  second.send({ type: 'join', room: owner.room, name: '苍松' });
  const guest = await second.until(message => message.type === 'welcome');
  assert.equal(guest.room, owner.room);
  assert.notEqual(guest.token, owner.token);
  return { owner, guest, first, second };
}

test('two players finish one authoritative race after reconnect and return to the lobby', { timeout: 50_000 }, async t => {
  const base = await start(t, { countdownMs: 200, resumeMs: 3_000 });
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true, service: 'ridge-racing' });
  assert.equal((await fetch(base + '/package.json')).status, 404);
  assert.equal((await fetch(base + '/shared/race.mjs')).status, 200);
  const { owner, guest, first, second } = await pair(base);
  let currentGuest = second;

  const third = await connect(base);
  third.send({ type: 'join', room: owner.room, name: '候补' });
  assert.equal((await third.until(message => message.type === 'error')).code, 'room_full');
  third.socket.close();

  first.send({ type: 'ready', ready: true });
  second.send({ type: 'ready', ready: true });
  await first.until(message => message.phase === 'countdown');
  const startState = await first.until(message => message.phase === 'racing');
  assert.equal(startState.players.length, 2);
  assert.ok(startState.players.every(player => !Object.hasOwn(player, 'token')));

  const sequences = [0, 0];
  const driver = setInterval(() => {
    for (const [index, peer] of [first, currentGuest].entries()) {
      if (peer.socket.readyState !== WebSocket.OPEN) continue;
      const snapshot = peer.latest();
      if (snapshot?.phase !== 'racing') continue;
      const car = snapshot.players.find(player => player.slot === index);
      if (car?.status !== 'racing') continue;
      const mask = steeringMask(car, index === 0 ? 220 : 180);
      peer.send({ type: 'input', mask, seq: sequences[index]++ });
    }
  }, 33);
  t.after(() => clearInterval(driver));

  const active = await first.until(message => message.phase === 'racing'
    && message.players.some(player => player.slot === 1 && player.progress >= .18), 0, 12_000);
  const disconnectIndex = first.packets.length;
  second.socket.terminate();
  const paused = await first.until(message => message.phase === 'racing'
    && message.players.some(player => player.slot === 1 && !player.connected), disconnectIndex);
  assert.ok(paused.elapsedMs >= active.elapsedMs);

  currentGuest = await connect(base);
  currentGuest.send({ type: 'resume', room: guest.room, token: guest.token });
  const resumed = await currentGuest.until(message => message.type === 'welcome');
  assert.deepEqual(resumed, guest);
  const continued = await currentGuest.until(message => message.phase === 'racing');
  const pausedCar = paused.players.find(player => player.slot === 1);
  const continuedCar = continued.players.find(player => player.slot === 1);
  assert.equal(continuedCar.nextGate, pausedCar.nextGate);
  assert.ok(Math.hypot(continuedCar.x - pausedCar.x, continuedCar.y - pausedCar.y) < 30);

  const result = await first.until(message => message.phase === 'results', 0, 26_000);
  const peerResult = await currentGuest.until(message => message.phase === 'results');
  assert.deepEqual(result.results, peerResult.results);
  assert.deepEqual(result.results.map(player => [player.rank, player.name, player.status]),
    [[1, '秦岭', 'finished'], [2, '苍松', 'finished']]);
  assert.ok(result.results[0].timeMs < result.results[1].timeMs);

  const rematchIndex = first.packets.length;
  first.send({ type: 'rematch' });
  currentGuest.send({ type: 'rematch' });
  const lobby = await first.until(message => message.phase === 'lobby', rematchIndex);
  assert.equal(lobby.room, owner.room);
  assert.deepEqual(lobby.results, []);
  assert.ok(lobby.players.every(player => !player.ready && player.status === 'waiting'));
  currentGuest.send({ type: 'leave' });
  await currentGuest.until(message => message.type === 'left');
  await first.until(message => message.phase === 'lobby' && message.players.length === 1, rematchIndex);
});

test('countdown is canceled when one player leaves, and race timeout records non-finish', { timeout: 9_000 }, async t => {
  const base = await start(t, { countdownMs: 400, raceMs: 300 });
  const { guest, first, second } = await pair(base);
  first.send({ type: 'ready', ready: true });
  second.send({ type: 'ready', ready: true });
  await first.until(message => message.phase === 'countdown');
  const canceledIndex = first.packets.length;
  second.socket.terminate();
  const lobby = await first.until(message => message.phase === 'lobby', canceledIndex);
  assert.ok(lobby.players.every(player => !player.ready));
  const returned = await connect(base);
  returned.send({ type: 'resume', room: guest.room, token: guest.token });
  await returned.until(message => message.type === 'welcome');
  first.send({ type: 'ready', ready: true });
  returned.send({ type: 'ready', ready: true });
  const result = await first.until(message => message.phase === 'results', canceledIndex);
  assert.ok(result.results.every(player => player.rank === null && player.timeMs === null && player.status === 'dnf'));
});
