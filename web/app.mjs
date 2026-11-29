import { INPUT, TICK_MS, TRACK, makeCar, stepCar } from '../shared/race.mjs';
import { createRaceRenderer, RACER_COLORS } from './renderer.mjs';

const node = id => document.getElementById(id);
const stage = createRaceRenderer(node('race-canvas'));
const practiceOnly = document.querySelector('meta[name="race-mode"]')?.content === 'practice';
const endpoint = new URL(document.querySelector('meta[name="race-server"]')?.content || '/ws', location.href);
if (endpoint.protocol === 'https:') endpoint.protocol = 'wss:';
else if (endpoint.protocol === 'http:') endpoint.protocol = 'ws:';
const ROOM_CODE = /^\d{6}$/u;
const STORAGE_KEY = 'ridge-racing.session:' + endpoint.href;
const STAGING = [0, 1].map(slot => ({
  id: 'staging-' + slot, name: '', slot, connected: true, status: 'waiting', ...makeCar(slot),
}));
const INVITE_ROOM = new URL(location.href).searchParams.get('room') || '';
const keyboard = new Map([
  ['ArrowUp', INPUT.UP], ['KeyW', INPUT.UP], ['ArrowDown', INPUT.DOWN], ['KeyS', INPUT.DOWN],
  ['ArrowLeft', INPUT.LEFT], ['KeyA', INPUT.LEFT], ['ArrowRight', INPUT.RIGHT], ['KeyD', INPUT.RIGHT],
  ['Space', INPUT.BOOST], ['ShiftLeft', INPUT.BOOST], ['ShiftRight', INPUT.BOOST],
]);
const touchFlags = {
  left: INPUT.LEFT, right: INPUT.RIGHT, throttle: INPUT.UP, brake: INPUT.DOWN, boost: INPUT.BOOST,
};
const touchButtons = [...node('touch-controls').querySelectorAll('[data-control]')];
const pressedKeys = new Set();
const heldPointers = new Map();

let socket = null;
let membership = readMembership();
let state = null;
let network = 'connecting';
let reconnectDelay = 500;
let reconnectTimer = null;
let sequence = 0;
let entering = false;
let bound = false;
let snapshots = [];
let practice = null;
let rosterSignature = '';
let resultSignature = '';
let lastHudUpdate = 0;
let lastFrame = 0;

function createText(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function readMembership() {
  if (practiceOnly) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    return value && ROOM_CODE.test(value.room) && typeof value.token === 'string'
      && value.token.length === 32 ? value : null;
  } catch {
    return null;
  }
}

function remember(value) {
  membership = value;
  try {
    if (value) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // The open connection can still race with storage disabled.
  }
}

function status(kind, text) {
  const element = node('connection-status');
  element.dataset.kind = kind;
  updateText(element, text);
  network = kind;
  syncPanels();
}

function notice(text = '') {
  const element = node('notice');
  element.hidden = !text;
  updateText(element, text);
}

function send(packet) {
  if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 24_576) return false;
  socket.send(JSON.stringify(packet));
  return true;
}

function reconnectLater() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(6000, reconnectDelay * 1.55);
}

function connect() {
  if (practiceOnly || socket && socket.readyState < WebSocket.CLOSING) return;
  status('connecting', membership ? '正在回到房间' : '正在连接联机服务');
  const connection = new WebSocket(endpoint);
  socket = connection;

  connection.addEventListener('open', () => {
    if (socket !== connection) return;
    reconnectDelay = 500;
    sequence = 0;
    status('online', membership ? '正在恢复房间' : '联机可用');
    if (membership) {
      send({ type: 'resume', room: membership.room, token: membership.token });
    }
  });
  connection.addEventListener('message', event => {
    if (socket !== connection) return;
    try {
      applyPacket(JSON.parse(event.data));
    } catch (error) {
      console.error('读取竞速消息失败', error);
    }
  });
  connection.addEventListener('close', event => {
    if (socket !== connection) return;
    clearControls();
    entering = false;
    bound = false;
    if (event.code === 4001) {
      leaveLocal();
      notice('车辆已在另一个窗口接管。可创建新房间，或用另一名车手加入。');
    }
    status('offline', membership ? '连接中断 · 正在重连' : '联机暂时不可用');
    reconnectLater();
  });
}

function leaveLocal() {
  remember(null);
  bound = false;
  entering = false;
  state = null;
  snapshots = [];
  rosterSignature = '';
  resultSignature = '';
  clearControls();
  syncPanels();
}

function applyPacket(packet) {
  switch (packet.type) {
    case 'welcome':
      remember({ room: packet.room, token: packet.token, playerId: packet.playerId, slot: packet.slot });
      bound = true;
      entering = false;
      status('online', '已连接房间');
      notice();
      break;
    case 'state': {
      if (!membership || membership.room !== packet.room) return;
      const phaseChanged = state?.phase !== packet.phase;
      if (phaseChanged) {
        snapshots = [];
        if (packet.phase !== 'racing') clearControls();
      }
      state = packet;
      snapshots.push({ at: performance.now(), players: state.players });
      while (snapshots.length > 8) snapshots.shift();
      syncPanels();
      if (phaseChanged && state.phase === "countdown") focusRace();
      if (phaseChanged && state.phase === "results") showResults();
      break;
    }
    case 'left':
      leaveLocal();
      status('online', '联机可用');
      notice('已退出房间。');
      break;
    case 'error':
      if (packet.code === 'resume_invalid' || packet.code === 'room_closed') leaveLocal();
      entering = false;
      if (!membership && network === 'online') status('online', '联机可用');
      syncPanels();
      notice(packet.message);
      break;
    default:
      break;
  }
}

function openRoom(event, type) {
  event.preventDefault();
  const name = node(type === 'create' ? 'create-name' : 'join-name').value.trim();
  const room = type === 'join' ? node('join-code').value.trim() : '';
  if (!name) {
    notice('填写你的车手昵称。');
    return;
  }
  if (type === 'join' && !ROOM_CODE.test(room)) {
    notice('填写 6 位数字房间码。');
    return;
  }
  const packet = type === 'create' ? { type, name } : { type, room, name };
  if (entering || !send(packet)) {
    notice('联机服务正在连接，可以先进入单人练习。');
    return;
  }
  entering = true;
  notice();
  syncPanels();
}

function updateText(element, text) {
  if (element && element.textContent !== String(text)) element.textContent = String(text);
}

function timeText(value) {
  if (value == null) return '–';
  const ms = Math.max(0, Math.floor(value));
  const pad = (n, size) => String(n).padStart(size, '0');
  return pad(Math.floor(ms / 60_000), 2) + ':' + pad(Math.floor(ms / 1000) % 60, 2) + '.' + pad(ms % 1000, 3);
}

function playerStatus(player) {
  if (!player) return '等待加入';
  if (player.status === 'finished') return '已完赛';
  if (player.status === 'dnf') return '未完赛';
  if (!player.connected) return '等待重连';
  if (state?.phase === 'racing') return '竞速中';
  if (state?.phase === 'results' && player.rematch) return '请求再赛';
  return player.ready ? '已准备' : '未准备';
}

function renderRoster() {
  const players = state?.players ?? [];
  const signature = JSON.stringify({
    phase: state?.phase,
    players: players.map(({ id, name, slot, connected, status, ready, rematch }) => ({ id, name, slot, connected, status, ready, rematch })),
  });
  if (signature === rosterSignature) return;
  rosterSignature = signature;
  const contents = [];
  for (const slot of [0, 1]) {
    const player = players.find(candidate => candidate.slot === slot);
    const row = createText('div', 'roster-item', '');
    const swatch = createText('span', 'roster-swatch', '');
    swatch.style.backgroundColor = RACER_COLORS[slot].body;
    swatch.setAttribute('aria-hidden', 'true');
    const isSelf = player?.id === membership?.playerId && Boolean(player);
    const name = player ? player.name + (isSelf ? '（你）' : '') : '空车位';
    row.append(swatch, createText('span', 'roster-detail', name), createText('span', 'roster-state', playerStatus(player)));
    contents.push(row);
  }
  node('player-list').replaceChildren(...contents);
}

function renderResults(results, ownId, training) {
  const signature = JSON.stringify([results, ownId, training]);
  if (signature === resultSignature) return;
  resultSignature = signature;
  updateText(node('result-heading'), training ? '练习成绩' : '比赛结果');
  const contents = results.map(result => {
    const row = createText('div', 'result-row', '');
    const number = result.rank ? '#' + result.rank : '—';
    const text = result.name + (result.id === ownId && !training ? '（你）' : '');
    const resultTime = result.timeMs == null ? '未完赛' : timeText(result.timeMs);
    row.append(createText('span', 'result-rank', number), createText('span', 'roster-detail', text),
      createText('span', 'result-time', resultTime));
    return row;
  });
  node('result-list').replaceChildren(...contents);
}

function syncPanels() {
  const active = practice ?? state;
  const own = state?.players.find(player => player.id === membership?.playerId);
  const connected = network === 'online';
  const roomVisible = Boolean(membership && !practice);
  const lobby = node('lobby');
  lobby.hidden = Boolean(practice || membership);
  node('room-panel').hidden = !roomVisible;
  updateText(node('room-code'), roomVisible ? membership.room : '');
  if (roomVisible) renderRoster();
  const ready = node('ready-button');
  ready.hidden = active?.phase !== 'lobby';
  ready.disabled = !connected || !bound || !own;
  ready.setAttribute('aria-pressed', String(Boolean(own?.ready)));
  updateText(ready, own?.ready ? '取消准备' : '准备');

  for (const form of [node('create-form'), node('join-form')]) {
    form.querySelector('[type="submit"]').disabled = !connected || entering;
  }
  node('copy-invite').disabled = !roomVisible;
  node('race-hud').hidden = !active || active.phase === 'lobby';
  node('practice-exit').hidden = !practice;
  node('touch-controls').hidden = active?.phase !== 'racing'
    || (practice ? practice.car.status !== 'racing' : own?.status !== 'racing' || !bound);
  const finished = active?.phase === 'results';
  node('results').hidden = !finished;
  if (finished) {
    renderResults(active.results, practice ? practice.car.id : membership?.playerId, Boolean(practice));
    const rematch = node('rematch-button');
    rematch.disabled = !practice && (!bound || !connected || Boolean(own?.rematch));
    updateText(rematch, practice ? '再跑一圈' : own?.rematch ? '已同意，等待队友' : '再跑一局');
  }
}

async function copyInvite() {
  if (!membership) return;
  const url = new URL(location.href);
  url.searchParams.set('room', membership.room);
  url.hash = '';
  try {
    await navigator.clipboard.writeText(url.href);
    notice('邀请链接已复制，发给另一名车手即可进房。');
  } catch {
    notice('请把房间码 ' + membership.room + ' 发给另一名车手。');
  }
}

function racingInputAvailable() {
  if (practice) return practice.phase === 'racing';
  return bound && state?.phase === 'racing'
    && state.players.some(player => player.id === membership?.playerId && player.status === 'racing');
}

function inputMask() {
  let result = 0;
  for (const key of pressedKeys) result |= keyboard.get(key);
  for (const button of heldPointers.values()) result |= touchFlags[button.dataset.control];
  return result;
}

function sendInput() {
  if (practice || !racingInputAvailable()) return;
  send({ type: 'input', seq: sequence += 1, mask: inputMask() });
}

function clearControls() {
  pressedKeys.clear();
  heldPointers.clear();
  for (const button of touchButtons) button.setAttribute('aria-pressed', 'false');
  sendInput();
}

function attachControls() {
  window.addEventListener('keydown', event => {
    if (!racingInputAvailable() || !keyboard.has(event.code) || event.ctrlKey || event.altKey || event.metaKey
      || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    if (pressedKeys.has(event.code)) return;
    pressedKeys.add(event.code);
    sendInput();
  });
  window.addEventListener('keyup', event => {
    if (!pressedKeys.delete(event.code)) return;
    event.preventDefault();
    sendInput();
  });
  window.addEventListener('blur', clearControls);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearControls();
    else {
      lastFrame = performance.now();
      if (!practiceOnly && !socket) connect();
    }
  });
  for (const button of touchButtons) {
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('pointerdown', event => {
      if (!racingInputAvailable() || event.button !== 0 || !touchFlags[button.dataset.control]) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      heldPointers.set(event.pointerId, button);
      button.setAttribute('aria-pressed', 'true');
      sendInput();
    });
    const release = event => {
      if (heldPointers.get(event.pointerId) !== button) return;
      heldPointers.delete(event.pointerId);
      button.setAttribute('aria-pressed', String([...heldPointers.values()].includes(button)));
      sendInput();
    };
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
    button.addEventListener('contextmenu', event => event.preventDefault());
  }
}

function focusRace() {
  node('race-viewport').scrollIntoView({ block: 'nearest' });
}

function showResults() {
  node('results').scrollIntoView({ block: 'nearest' });
}

function startPractice() {
  clearControls();
  const car = { ...makeCar(0), id: 'practice', name: '练习车手', slot: 0, connected: true, status: 'waiting' };
  practice = { phase: 'countdown', car, startsAt: performance.now() + 1900, tick: 0, stepLeft: 0, results: [] };
  notice();
  syncPanels();
  focusRace();
  node('practice-exit').focus({ preventScroll: true });
}

function endPractice() {
  clearControls();
  practice = null;
  syncPanels();
  node('practice-button').focus({ preventScroll: true });
}

function stepPractice(now, delta) {
  if (practice.phase === 'countdown' && now >= practice.startsAt) {
    practice.phase = 'racing';
    practice.car.status = 'racing';
    syncPanels();
    return;
  }
  if (practice.phase !== 'racing') return;
  practice.stepLeft += Math.min(delta, 100);
  while (practice.stepLeft >= TICK_MS) {
    practice.stepLeft -= TICK_MS;
    practice.tick += 1;
    stepCar(practice.car, inputMask(), practice.tick);
    if (practice.car.finishTick !== null) {
      practice.phase = 'results';
      practice.car.status = 'finished';
      practice.results = [{ rank: 1, id: practice.car.id, slot: 0, name: '本次练习', timeMs: Math.round(practice.tick * TICK_MS) }];
      clearControls();
      syncPanels();
      showResults();
      break;
    }
  }
}

function framesAt(time) {
  if (!snapshots.length) return state?.players ?? STAGING;
  const latest = snapshots.at(-1);
  const target = time - 55;
  if (target >= latest.at) return latest.players;
  let previous = snapshots[0];
  for (const next of snapshots.slice(1)) {
    if (next.at < target) {
      previous = next;
      continue;
    }
    const fraction = Math.max(0, Math.min(1, (target - previous.at) / Math.max(1, next.at - previous.at)));
    return next.players.map(racer => {
      const older = previous.players.find(player => player.id === racer.id);
      if (!older || older.status !== racer.status || Math.hypot(racer.x - older.x, racer.y - older.y) > 200) return racer;
      const angleDifference = Math.atan2(Math.sin(racer.angle - older.angle), Math.cos(racer.angle - older.angle));
      return { ...racer, x: older.x + (racer.x - older.x) * fraction, y: older.y + (racer.y - older.y) * fraction,
        angle: older.angle + angleDifference * fraction };
    });
  }
  return latest.players;
}

function countdownText(ms) {
  return String(Math.max(1, Math.ceil(ms / 1000)));
}

function overlay(kind, message) {
  const element = node('race-overlay');
  element.hidden = !message;
  element.dataset.kind = kind;
  updateText(element, message);
}

function hud(now) {
  const active = practice ?? state;
  if (!active) {
    overlay('', membership && network !== 'online' ? '正在重新连接' : '');
    return;
  }
  const own = practice ? practice.car : state.players.find(player => player.id === membership?.playerId);
  if (!practice && !bound && membership) overlay('paused', '正在重连房间');
  else if (active.phase === 'countdown') {
    const last = snapshots.at(-1)?.at ?? now;
    const remaining = practice ? practice.startsAt - now : Math.max(0, active.remainingMs - Math.min(150, now - last));
    overlay('countdown', countdownText(remaining));
  } else if (active.phase === 'racing' && own?.status === 'finished') {
    overlay('finish', '已冲线 · 等待队友');
  } else if (active.phase === 'results') {
    overlay('finish', practice ? '练习完成' : '比赛结束');
  } else {
    overlay('', '');
  }
  if (active.phase === 'lobby' || !own) return;
  const completed = own.finishTick === null ? own.nextGate - 1 : TRACK.gates.length;
  const elapsed = practice ? Math.round(practice.tick * TICK_MS) : own.finishedMs ?? active.elapsedMs;
  const rank = practice ? '练习' : active.phase === 'results'
    ? active.results.find(result => result.id === own.id)?.rank ?? '–'
    : 1 + active.players.filter(player => player.progress > own.progress).length;
  updateText(node('hud-place'), rank);
  updateText(node('hud-time'), timeText(elapsed));
  updateText(node('hud-checkpoints'), completed + '/' + TRACK.gates.length);
  updateText(node('hud-speed'), String(Math.round(Math.abs(own.speed) * .75)));
  updateText(node('hud-boost'), Math.round(own.boost * 100) + '%');
}

function frame(now) {
  const delta = lastFrame ? now - lastFrame : 0;
  lastFrame = now;
  if (practice) stepPractice(now, delta);
  const active = practice ?? state;
  const players = practice ? [practice.car] : active?.phase === 'racing' ? framesAt(now) : state?.players ?? STAGING;
  stage.draw(players, practice ? practice.car.id : membership?.playerId, active?.phase, now);
  if (now - lastHudUpdate >= 48) {
    lastHudUpdate = now;
    hud(now);
  }
  requestAnimationFrame(frame);
}

node('online-forms').hidden = practiceOnly;
node('practice-only-note').hidden = !practiceOnly;
if (ROOM_CODE.test(INVITE_ROOM)) node('join-code').value = INVITE_ROOM;
node('join-code').addEventListener('input', event => {
  event.target.value = event.target.value.replace(/\D/gu, '').slice(0, 6);
});
node('create-form').addEventListener('submit', event => openRoom(event, 'create'));
node('join-form').addEventListener('submit', event => openRoom(event, 'join'));
node('copy-invite').addEventListener('click', copyInvite);
node('leave-button').addEventListener('click', () => {
  if (bound && send({ type: 'leave' })) return;
  leaveLocal();
  notice('已退出房间。');
});
node('ready-button').addEventListener('click', () => {
  const own = state?.players.find(player => player.id === membership?.playerId);
  if (own) send({ type: 'ready', ready: !own.ready });
});
node('rematch-button').addEventListener('click', () => {
  if (practice) startPractice();
  else send({ type: 'rematch' });
});
node('practice-button').addEventListener('click', startPractice);
node('practice-exit').addEventListener('click', endPractice);
attachControls();
if (practiceOnly) status('practice', '离线练习');
else {
  connect();
  setInterval(sendInput, 58);
}
requestAnimationFrame(frame);
