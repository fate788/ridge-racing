import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { INPUT, TICK_MS, makeCar, stepCar } from '../shared/race.mjs';

const MAX_INPUT_MASK = Object.values(INPUT).reduce((combined, flag) => combined | flag, 0);
const ROOM_CODE = /^\d{6}$/u;
const STOPPED = 0;
const LIMITS = {
  countdownMs: 3_000,
  raceMs: 150_000,
  resumeMs: 30_000,
  roomIdleMs: 12 * 60_000,
  resultIdleMs: 4 * 60_000,
  unboundIdleMs: 45_000,
  inputStaleMs: 400,
  rooms: 160,
  sockets: 420,
};
const WEB_FILES = new Map([
  ['/', ['../web/index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['../web/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['../web/styles.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['../web/app.mjs', 'text/javascript; charset=utf-8']],
  ['/renderer.mjs', ['../web/renderer.mjs', 'text/javascript; charset=utf-8']],
  ['/shared/race.mjs', ['../shared/race.mjs', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['../web/favicon.svg', 'image/svg+xml']],
]);
const HEADERS = {
  'Cache-Control': 'no-cache',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function send(ws, payload, replaceable = false) {
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 512 * 1024) {
    ws.terminate();
    return;
  }
  if (replaceable && ws.bufferedAmount > 32 * 1024) return;
  ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

function error(ws, code, message) {
  send(ws, { type: 'error', code, message });
}

function playerName(value, slot) {
  if (typeof value !== 'string') return '车手 ' + (slot + 1);
  const cleaned = value.normalize('NFC').replace(/\p{C}/gu, '').trim();
  return [...cleaned].slice(0, 16).join('') || '车手 ' + (slot + 1);
}

function makePlayer(name, slot) {
  return {
    id: randomUUID(), token: randomBytes(24).toString('base64url'), name: playerName(name, slot),
    slot, socket: null, ready: false, rematch: false, disconnectedAt: null,
    status: 'waiting', car: makeCar(slot), mask: STOPPED, seq: -1, inputAt: 0,
  };
}

function elapsed(ticks) {
  return Math.round(ticks * TICK_MS);
}

function playerView(player) {
  const car = player.car;
  return {
    id: player.id, slot: player.slot, name: player.name,
    connected: player.socket?.readyState === WebSocket.OPEN,
    ready: player.ready, rematch: player.rematch, status: player.status,
    x: car.x, y: car.y, angle: car.angle, speed: car.speed, nextGate: car.nextGate,
    progress: car.progress, offroad: car.offroad, boost: car.boost, boosting: car.boosting, finishTick: car.finishTick,
    finishedMs: car.finishTick === null ? null : elapsed(car.finishTick),
  };
}

function ranked(players) {
  const ordered = [...players].sort((a, b) => {
    const left = a.car.finishTick ?? Number.POSITIVE_INFINITY;
    const right = b.car.finishTick ?? Number.POSITIVE_INFINITY;
    return left === right ? a.slot - b.slot : left - right;
  });
  let previousTick = null;
  let previousRank = null;
  return ordered.map((player, index) => {
    const tick = player.car.finishTick;
    const rank = tick === null ? null : tick === previousTick ? previousRank : index + 1;
    previousTick = tick;
    previousRank = rank;
    return {
      rank, id: player.id, slot: player.slot, name: player.name,
      status: player.status, timeMs: tick === null ? null : elapsed(tick),
    };
  });
}

function originAllowed(request, explicit) {
  if (!request.headers.origin) return true;
  try {
    const origin = new URL(request.headers.origin);
    if (origin.origin !== request.headers.origin) return false;
    return (origin.protocol === 'https:' || origin.protocol === 'http:')
      && (origin.host === request.headers.host?.toLowerCase() || explicit.has(origin.origin));
  } catch {
    return false;
  }
}

async function serve(request, response) {
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { ...HEADERS, Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = request.url?.split('?')[0];
  if (path === '/healthz') {
    const body = JSON.stringify({ ok: true, service: 'ridge-racing' });
    response.writeHead(200, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    response.end(method === 'GET' ? body : undefined);
    return;
  }
  const entry = WEB_FILES.get(path);
  if (!entry) {
    response.writeHead(404, HEADERS).end(method === 'GET' ? 'Not found' : undefined);
    return;
  }
  try {
    const body = await readFile(new URL(entry[0], import.meta.url));
    response.writeHead(200, { ...HEADERS, 'Content-Type': entry[1], 'Content-Length': body.length });
    response.end(method === 'GET' ? body : undefined);
  } catch {
    response.writeHead(404, HEADERS).end(method === 'GET' ? 'Not found' : undefined);
  }
}

export function createRaceServer({ limits = {}, origins = [] } = {}) {
  const config = { ...LIMITS, ...limits };
  const rooms = new Map();
  const socketData = new WeakMap();
  const allowed = new Set(origins);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 8 * 1024 }, serve);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2_048, perMessageDeflate: false });

  function broadcast(room, now = performance.now(), replaceable = false) {
    let remainingMs = 0;
    if (room.phase === 'countdown') remainingMs = Math.max(0, Math.ceil(room.countdownAt - now));
    if (room.phase === 'racing') remainingMs = Math.max(0, config.raceMs - elapsed(room.tick));
    const state = JSON.stringify({
      type: 'state', room: room.code, phase: room.phase, remainingMs, elapsedMs: elapsed(room.tick),
      players: room.players.map(playerView), results: room.results,
    });
    for (const player of room.players) send(player.socket, state, replaceable);
  }

  function attach(ws, room, player, now) {
    const prior = player.socket;
    const data = socketData.get(ws);
    data.room = room;
    data.player = player;
    player.socket = ws;
    player.disconnectedAt = null;
    player.mask = STOPPED;
    player.seq = -1;
    player.inputAt = 0;
    room.lastActivity = now;
    if (prior && prior !== ws) prior.close(4001, 'Session moved');
    send(ws, { type: 'welcome', room: room.code, playerId: player.id, slot: player.slot, token: player.token });
    broadcast(room, now);
  }

  function beginLobby(room, now) {
    room.phase = 'lobby';
    room.tick = 0;
    room.results = [];
    room.lastActivity = now;
    for (const player of room.players) {
      player.ready = false;
      player.rematch = false;
      player.status = 'waiting';
      player.mask = STOPPED;
      player.car = makeCar(player.slot);
    }
  }

  function beginRace(room, now) {
    room.phase = 'racing';
    room.tick = 0;
    for (const player of room.players) {
      player.status = 'racing';
      player.car = makeCar(player.slot);
      player.mask = STOPPED;
    }
    broadcast(room, now);
  }

  function finishRace(room, now) {
    if (room.phase !== 'racing' || room.players.some(player => player.status === 'racing')) return false;
    room.phase = 'results';
    room.lastActivity = now;
    room.results = ranked(room.players);
    broadcast(room, now);
    return true;
  }

  function forgetRoom(room) {
    rooms.delete(room.code);
    for (const player of room.players) {
      if (!player.socket) continue;
      const data = socketData.get(player.socket);
      data.room = null;
      data.player = null;
      data.unboundAt = performance.now();
      error(player.socket, 'room_closed', '房间已结束，可以创建新房间。');
      player.socket = null;
    }
  }

  function detach(ws, explicit, now) {
    const data = socketData.get(ws);
    const room = data?.room;
    const player = data?.player;
    if (!room || !player || player.socket !== ws) return;
    data.room = null;
    data.player = null;
    data.unboundAt = now;
    player.socket = null;
    player.mask = STOPPED;
    player.disconnectedAt = now;
    room.lastActivity = now;
    if (room.phase === 'countdown') beginLobby(room, now);
    if (explicit) {
      player.token = null;
      if (room.phase === 'lobby') room.players = room.players.filter(other => other !== player);
      if (player.status === 'racing') player.status = 'dnf';
    } else if (room.phase === 'lobby') {
      player.ready = false;
    }
    if (room.players.length === 0) {
      forgetRoom(room);
      return;
    }
    if (!finishRace(room, now)) broadcast(room, now);
  }

  function enter(ws, packet, now) {
    const data = socketData.get(ws);
    if (data.room) {
      error(ws, 'already_joined', '请先退出当前房间。');
      return;
    }
    let room;
    if (packet.type === 'create') {
      if (rooms.size >= config.rooms) {
        error(ws, 'server_busy', '房间已满，请稍后再试。');
        return;
      }
      let code;
      do {
        code = String(randomInt(100_000, 1_000_000));
      } while (rooms.has(code));
      room = { code, phase: 'lobby', players: [], tick: 0, results: [], countdownAt: 0, lastActivity: now };
      rooms.set(code, room);
    } else {
      room = typeof packet.room === 'string' && ROOM_CODE.test(packet.room) ? rooms.get(packet.room) : null;
      if (packet.type === 'resume') {
        const player = typeof packet.token === 'string' && packet.token.length === 32
          ? room?.players.find(candidate => candidate.token === packet.token) : null;
        if (!player || (player.disconnectedAt !== null && now - player.disconnectedAt >= config.resumeMs)) {
          error(ws, 'resume_invalid', '原房间或重连时间已过，可以重新加入房间。');
          return;
        }
        attach(ws, room, player, now);
        return;
      }
      if (!room) {
        error(ws, 'room_missing', '未找到这个房间，请检查房间码。');
        return;
      }
      if (room.phase !== 'lobby') {
        error(ws, 'room_started', '本局已开始，请等车手返回大厅。');
        return;
      }
    }
    if (room.players.length === 2) {
      error(ws, 'room_full', '这个房间已有两位车手。');
      return;
    }
    const slot = room.players.some(player => player.slot === 0) ? 1 : 0;
    const player = makePlayer(packet.name, slot);
    room.players.push(player);
    room.players.sort((a, b) => a.slot - b.slot);
    attach(ws, room, player, now);
  }

  function maybeRematch(room, now) {
    const available = room.players.filter(player => player.socket !== null);
    const waiting = room.players.some(player => player.socket === null && player.token
      && now - player.disconnectedAt < config.resumeMs);
    if (available.length && !waiting && available.every(player => player.rematch)) {
      room.players = available;
      beginLobby(room, now);
      return true;
    }
    return false;
  }

  function dispatch(ws, packet, now) {
    if (packet.type === 'create' || packet.type === 'join' || packet.type === 'resume') {
      enter(ws, packet, now);
      return;
    }
    const data = socketData.get(ws);
    const { room, player } = data;
    if (!room || !player || player.socket !== ws) return;
    switch (packet.type) {
      case 'input': {
        if (room.phase !== 'racing' || player.status !== 'racing') return;
        if (!Number.isSafeInteger(packet.seq) || packet.seq <= player.seq || !Number.isInteger(packet.mask)
          || packet.mask < 0 || packet.mask > MAX_INPUT_MASK) return;
        player.seq = packet.seq;
        player.mask = packet.mask;
        player.inputAt = now;
        return;
      }
      case 'ready': {
        if (room.phase !== 'lobby' || typeof packet.ready !== 'boolean') return;
        if (player.ready === packet.ready) return;
        player.ready = packet.ready;
        room.lastActivity = now;
        if (room.players.length === 2 && room.players.every(other => other.socket && other.ready)) {
          room.phase = 'countdown';
          room.countdownAt = now + config.countdownMs;
        }
        broadcast(room, now);
        return;
      }
      case 'rematch': {
        if (room.phase !== 'results' || player.rematch) return;
        player.rematch = true;
        room.lastActivity = now;
        maybeRematch(room, now);
        broadcast(room, now);
        return;
      }
      case 'leave':
        detach(ws, true, now);
        send(ws, { type: 'left' });
        return;
      default:
        error(ws, 'invalid_message', '无法识别这条房间消息。');
    }
  }

  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/ws' || !originAllowed(request, allowed) || wss.clients.size >= config.sockets) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    const now = performance.now();
    const data = { alive: true, room: null, player: null, budget: 75, budgetAt: now, unboundAt: now };
    socketData.set(ws, data);
    ws.on('pong', () => { data.alive = true; });
    ws.on('close', () => detach(ws, false, performance.now()));
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw, binary) => {
      const received = performance.now();
      data.budget = Math.min(75, data.budget + (received - data.budgetAt) * .050);
      data.budgetAt = received;
      if (data.budget < 1) {
        ws.close(1008, 'Too many messages');
        return;
      }
      data.budget -= 1;
      if (binary) {
        error(ws, 'invalid_message', '房间消息需要使用文本。');
        return;
      }
      let packet;
      try {
        packet = JSON.parse(raw.toString());
      } catch {
        error(ws, 'invalid_message', '房间消息格式有误。');
        return;
      }
      if (packet && typeof packet.type === 'string') dispatch(ws, packet, received);
    });
  });

  function stepRooms(now, serial) {
    for (const room of rooms.values()) {
      let changed = false;
      if (room.phase === 'lobby') {
        const total = room.players.length;
        room.players = room.players.filter(player => player.disconnectedAt === null || now - player.disconnectedAt < config.resumeMs);
        changed = total !== room.players.length;
      }
      const expires = room.phase === 'results' ? config.resultIdleMs : config.roomIdleMs;
      if (room.players.length === 0 || (room.phase !== 'racing' && now - room.lastActivity >= expires)) {
        forgetRoom(room);
        continue;
      }
      if (room.phase === 'countdown') {
        if (now >= room.countdownAt) beginRace(room, now);
        else if (serial % 3 === 0) broadcast(room, now, true);
        continue;
      }
      if (room.phase === 'racing') {
        room.tick += 1;
        for (const player of room.players) {
          if (player.status !== 'racing') continue;
          const expired = player.disconnectedAt !== null && now - player.disconnectedAt >= config.resumeMs;
          if (expired) {
            player.token = null;
            player.status = 'dnf';
            continue;
          }
          const mask = now - player.inputAt <= config.inputStaleMs ? player.mask : STOPPED;
          stepCar(player.car, mask, room.tick);
          if (player.car.finishTick !== null) player.status = 'finished';
          else if (elapsed(room.tick) >= config.raceMs) player.status = 'dnf';
        }
        if (!finishRace(room, now) && room.tick % 2 === 0) broadcast(room, now, true);
        continue;
      }
      if (room.phase === 'results' && maybeRematch(room, now)) changed = true;
      if (changed) broadcast(room, now);
    }
  }

  let target = performance.now() + TICK_MS;
  let serial = 0;
  const tickTimer = setInterval(() => {
    const now = performance.now();
    const maxSteps = 4;
    for (let step = 0; target <= now && step < maxSteps; step += 1) {
      serial += 1;
      stepRooms(target, serial);
      target += TICK_MS;
    }
    if (target <= now) target = now + TICK_MS;
  }, Math.floor(TICK_MS / 2));
  const heartbeat = setInterval(() => {
    const now = performance.now();
    for (const ws of wss.clients) {
      const data = socketData.get(ws);
      if (!data.alive || (!data.room && now - data.unboundAt >= config.unboundIdleMs)) {
        ws.terminate();
        continue;
      }
      data.alive = false;
      ws.ping();
    }
  }, 10_000);
  tickTimer.unref();
  heartbeat.unref();

  async function close() {
    clearInterval(tickTimer);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  return { server, close };
}

function launch() {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || '8788');
  const origins = (process.env.ALLOWED_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean);
  const { server, close } = createRaceServer({ origins });
  server.listen(port, host, () => {
    console.log('山脊竞速 ' + JSON.stringify(server.address()));
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => close().catch(failure => {
      console.error(failure);
      process.exitCode = 1;
    }));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) launch();
