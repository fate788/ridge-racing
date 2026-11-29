import { TRACK, distanceToTrack } from '../shared/race.mjs';

export const RACER_COLORS = [
  { body: '#ff784f', light: '#ffceab', dark: '#98343c' },
  { body: '#4ed1e5', light: '#c8f6fc', dark: '#1d5675' },
];

const TAU = Math.PI * 2;
const MAX_DPR = 2;
const WIDTH = TRACK.width;
const HEIGHT = TRACK.height;

function rng(seed) {
  return () => {
    seed = Math.imul(1664525, seed) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
}

function poly(ctx, points, fill) {
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function ellipse(ctx, x, y, rx, ry, color) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
}

function closedLine(ctx, points, color, width, dash = [], offset = 0) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.setLineDash(dash);
  ctx.lineDashOffset = offset;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.setLineDash([]);
}

function trackEdges(points, offset) {
  return points.map((point, i) => {
    const prev = points[(i - 1 + points.length) % points.length];
    const next = points[(i + 1) % points.length];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const length = Math.hypot(dx, dy) || 1;
    return { x: point.x - dy * offset / length, y: point.y + dx * offset / length };
  });
}

function pine(ctx, x, y, size, tint) {
  ellipse(ctx, x + size * .42, y + size * .11, size * .86, size * .39, '#1428279c');
  ctx.fillStyle = '#675445';
  ctx.fillRect(x - size * .09, y - size * .21, size * .18, size * .53);
  poly(ctx, [[x - size * .62, y + 1], [x, y - size * 1.45], [x + size * .61, y + 1]], '#28483f');
  poly(ctx, [[x - size * .57, y - size * .31], [x, y - size * 1.47], [x + size * .4, y - size * .31]], tint);
  poly(ctx, [[x - size * .4, y - size * .53], [x, y - size * 1.54], [x + size * .22, y - size * .53]], '#73907b');
}

function terrainDistance(x, y) {
  const result = distanceToTrack(x, y);
  return typeof result === 'number' ? result : result.distance;
}

function lakePath(ctx, originX, originY, rx, ry) {
  ctx.beginPath();
  for (let i = 0; i < 88; i += 1) {
    const angle = TAU * i / 88;
    const wobble = 1 + .075 * Math.cos(angle * 3 + .9) + .036 * Math.sin(angle * 7 + 1.8);
    const x = originX + Math.cos(angle) * rx * wobble;
    const y = originY + Math.sin(angle) * ry * wobble;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawLake(ctx) {
  const x = 850;
  const y = 414;
  lakePath(ctx, x, y, 78, 68);
  ctx.fillStyle = '#71938a';
  ctx.fill();
  ctx.lineWidth = 9;
  ctx.strokeStyle = '#507770';
  ctx.stroke();
  lakePath(ctx, x, y, 71, 61);
  const water = ctx.createLinearGradient(x - 62, y - 38, x + 35, y + 63);
  water.addColorStop(0, '#37636b');
  water.addColorStop(1, '#1a444e');
  ctx.fillStyle = water;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = '#9bc1b356';
  for (let band = -47; band < 46; band += 12) {
    ctx.beginPath();
    ctx.moveTo(x - 71, y + band);
    ctx.bezierCurveTo(x - 28, y + band + 6, x + 22, y + band - 4, x + 69, y + band + 1.5);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = '#ab8e6b';
  ctx.fillRect(x - 58, y + 19, 35, 8);
  ctx.fillRect(x - 26, y + 16, 8, 14);
}

function drawRidges(ctx) {
  const areas = [
    { x: 349, y: 427, rx: 108, ry: 101, r: -.28 },
    { x: 93, y: 75, rx: 120, ry: 89, r: -.15 },
    { x: 1004, y: 59, rx: 179, ry: 111, r: .27 },
    { x: 1064, y: 745, rx: 184, ry: 81, r: -.23 },
    { x: 44, y: 736, rx: 159, ry: 127, r: .35 },
  ];
  ctx.lineWidth = 1.15;
  for (const area of areas) {
    ctx.save();
    ctx.translate(area.x, area.y);
    ctx.rotate(area.r);
    for (let j = 2; j <= 9; j += 1) {
      const ring = j / 9;
      ctx.beginPath();
      for (let i = 0; i <= 80; i += 1) {
        const angle = TAU * i / 80;
        const wobble = 1 + .084 * Math.cos(angle * 3 + 1.7) + .04 * Math.sin(angle * 5 + ring * 4);
        const x = Math.cos(angle) * area.rx * ring * wobble;
        const y = Math.sin(angle) * area.ry * ring * wobble;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = j % 3 === 0 ? '#8c9f873d' : '#a9b49a21';
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawGround(ctx) {
  const terrain = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  terrain.addColorStop(0, '#485e51');
  terrain.addColorStop(.46, '#3a544a');
  terrain.addColorStop(1, '#263c3e');
  ctx.fillStyle = terrain;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const sun = ctx.createRadialGradient(271, 144, 40, 271, 144, 620);
  sun.addColorStop(0, '#c1b27f48');
  sun.addColorStop(1, '#142d3438');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const random = rng(904113);
  for (let i = 0; i < 6100; i += 1) {
    const x = random() * WIDTH;
    const y = random() * HEIGHT;
    const size = 1 + random() * 5;
    ctx.fillStyle = i % 3 === 0 ? '#b2b18b18' : '#14232520';
    ctx.fillRect(x, y, size, .65);
  }
  drawRidges(ctx);
  drawLake(ctx);

  const trees = [];
  for (let i = 0; i < 2500 && trees.length < 180; i += 1) {
    const x = 12 + random() * (WIDTH - 24);
    const y = 15 + random() * (HEIGHT - 22);
    const size = 6 + random() * 12;
    const coastal = Math.hypot((x - 850) / 91, (y - 414) / 79) < 1.06;
    if (coastal || terrainDistance(x, y) < TRACK.roadWidth / 2 + size + 7) continue;
    if (trees.some(tree => Math.hypot(tree.x - x, tree.y - y) < (size + tree.size) * .75)) continue;
    trees.push({ x, y, size, tint: i % 3 === 0 ? '#5c806c' : '#4e7461' });
  }
  for (const tree of trees.sort((a, b) => a.y - b.y)) {
    pine(ctx, tree.x, tree.y, tree.size, tree.tint);
  }

  for (let i = 0; i < 250; i += 1) {
    const x = random() * WIDTH;
    const y = random() * HEIGHT;
    const size = random() * 10 + 3;
    if (terrainDistance(x, y) < TRACK.roadWidth / 2 + 9 || Math.hypot((x - 850) / 89, (y - 414) / 77) < 1) continue;
    poly(ctx, [[x - size, y], [x - size * .20, y - size * .73], [x + size * .64, y - size * .44], [x + size, y + size * .11]], '#62736c');
    poly(ctx, [[x - size, y], [x + size * .1, y + size * .44], [x + size, y + size * .11]], '#2c4745');
  }
}

function drawStart(ctx) {
  const gate = TRACK.gates[0];
  ctx.save();
  ctx.translate(gate.x, gate.y);
  ctx.rotate(gate.angle);
  const band = TRACK.roadWidth / 2 - 6;
  const rows = 12;
  const cell = band * 2 / rows;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < 2; col += 1) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#eaf4ed' : '#232d35';
      ctx.fillRect(-cell + col * cell, -band + row * cell, cell, cell + .2);
    }
  }
  for (const y of [-27, 27]) {
    ctx.strokeStyle = '#c0d2cf8b';
    ctx.lineWidth = 1.7;
    ctx.strokeRect(-57, y - 13, 37, 26);
    ctx.strokeStyle = '#fcbe927c';
    ctx.beginPath();
    ctx.moveTo(-24, y - 7);
    ctx.lineTo(-16, y);
    ctx.lineTo(-24, y + 7);
    ctx.stroke();
  }
  for (const y of [-band - 17, band + 17]) {
    ctx.fillStyle = '#1c282b';
    ctx.fillRect(-7, y - 7, 14, 14);
    ctx.fillStyle = '#f8c383';
    ctx.fillRect(-4, y - 4, 8, 8);
  }
  ctx.restore();
}

function drawRoad(ctx) {
  const width = TRACK.roadWidth;
  const points = TRACK.points;
  closedLine(ctx, points.map(point => ({ x: point.x + 4, y: point.y + 6 })), '#132826a8', width + 28);
  closedLine(ctx, points, '#526458', width + 23);
  closedLine(ctx, points, '#a29881', width + 10);
  closedLine(ctx, points, '#2c353b', width);
  closedLine(ctx, points, '#343d44', width - 9);
  closedLine(ctx, points, '#3e474e', width - 30);
  closedLine(ctx, points, '#b9c8c48e', 1.7, [12, 18]);

  const curbGap = width / 2 - 2;
  for (const side of [-1, 1]) {
    const edge = trackEdges(points, curbGap * side);
    closedLine(ctx, edge, '#dde2d0', 5);
    closedLine(ctx, edge, '#bf6858', 5, [11, 11], side === 1 ? 0 : 4);
    closedLine(ctx, trackEdges(points, (curbGap - 7) * side), '#a5b3b05e', 1.2);
  }
  drawStart(ctx);
}

function trackTexture() {
  const surface = document.createElement('canvas');
  surface.width = WIDTH;
  surface.height = HEIGHT;
  const ctx = surface.getContext('2d', { alpha: false });
  drawGround(ctx);
  drawRoad(ctx);
  return surface;
}

function drawCheckpoint(ctx, gate, time) {
  if (!gate) return;
  ctx.save();
  ctx.translate(gate.x, gate.y);
  ctx.rotate(gate.angle);
  const limit = TRACK.roadWidth / 2 - 7;
  ctx.fillStyle = '#f7bc5f35';
  ctx.fillRect(-2, -limit, 4, limit * 2);
  ctx.beginPath();
  ctx.setLineDash([5, 6]);
  ctx.moveTo(0, -limit);
  ctx.lineTo(0, limit);
  ctx.strokeStyle = '#ffc880';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.setLineDash([]);
  for (const side of [-1, 1]) {
    const y = side * (limit + 5);
    ellipse(ctx, 0, y, 8, 8, '#293433');
    ellipse(ctx, 0, y, 4 + Math.sin(time * .008) * 1.2, 4, '#ffca84');
  }
  ctx.restore();
}

function drawRacer(ctx, racer, own) {
  const color = RACER_COLORS[racer.slot] ?? RACER_COLORS[0];
  ctx.save();
  ctx.translate(racer.x, racer.y);
  ctx.rotate(racer.angle);
  if (!racer.connected) ctx.globalAlpha = .42;
  if (own) {
    ctx.strokeStyle = color.light + 'aa';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(0, 1, 22, 16, 0, 0, TAU);
    ctx.stroke();
  }
  ellipse(ctx, -2, 3.5, 21, 11.5, '#0b141ab4');
  ctx.fillStyle = '#151d24';
  for (const x of [-11, 8]) {
    ctx.fillRect(x - 3, -11, 7, 5);
    ctx.fillRect(x - 3, 6, 7, 5);
  }
  poly(ctx, [[-17, -8], [-7, -10], [10, -9], [17, -5], [17, 5], [10, 9], [-7, 10], [-17, 8]], color.dark);
  poly(ctx, [[-14, -7], [-6, -8], [9, -7.5], [16, -4], [16, 4], [9, 7.5], [-6, 8], [-14, 7]], color.body);
  poly(ctx, [[-4, -6], [5, -5.5], [9, -4], [9, 4], [5, 5.5], [-4, 6], [-9, 4], [-9, -4]], '#23343e');
  poly(ctx, [[5, -5], [9, -4], [9, 4], [5, 5], [4, 2], [4, -2]], '#86a6a8');
  poly(ctx, [[-8, -3.5], [-5, -5], [-5, 5], [-8, 3.5]], '#5d7481');
  ctx.fillStyle = color.light;
  ctx.fillRect(15, -5.5, 3, 2.2);
  ctx.fillRect(15, 3.3, 3, 2.2);
  ctx.fillStyle = '#ff6d77';
  ctx.fillRect(-16.5, -6.5, 2.4, 2.5);
  ctx.fillRect(-16.5, 4, 2.4, 2.5);
  ctx.restore();
}

function drawLabel(ctx, racer, own, scale) {
  if (!own && !racer.name) return;
  const color = RACER_COLORS[racer.slot] ?? RACER_COLORS[0];
  ctx.save();
  ctx.translate(racer.x, racer.y - 16);
  const fontScale = Math.max(.72, 1 / scale);
  ctx.scale(fontScale, fontScale);
  const label = own ? '你' : racer.name;
  ctx.font = '600 12px "Microsoft YaHei UI", "PingFang SC", sans-serif';
  const width = Math.min(125, ctx.measureText(label).width + 14);
  ctx.beginPath();
  ctx.roundRect(-width / 2, -18, width, 18, 4);
  ctx.fillStyle = '#121e25e6';
  ctx.fill();
  ctx.fillStyle = color.light;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, -8.5, width - 10);
  ctx.restore();
}

function miniMap(ctx, players, ownId, width, height) {
  if (width < 270 || height < 154) return;
  const mapWidth = width < 510 ? 88 : 112;
  const mapHeight = mapWidth * HEIGHT / WIDTH;
  const inset = 12;
  const x = width - inset - mapWidth;
  const y = height - inset - mapHeight;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x - 4, y - 3, mapWidth + 8, mapHeight + 6, 7);
  ctx.fillStyle = '#101b23dd';
  ctx.fill();
  ctx.translate(x, y);
  ctx.scale(mapWidth / WIDTH, mapWidth / WIDTH);
  closedLine(ctx, TRACK.points, '#899b9e', 28);
  for (const player of players) {
    const color = RACER_COLORS[player.slot] ?? RACER_COLORS[0];
    ellipse(ctx, player.x, player.y, player.id === ownId ? 37 : 27, player.id === ownId ? 37 : 27, color.body);
  }
  ctx.restore();
}

function lerp(a, b, scale) {
  return a + (b - a) * scale;
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export function createRaceRenderer(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const texture = trackTexture();
  const labelMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const random = rng(5181);
  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let focusX = WIDTH / 2;
  let focusY = HEIGHT / 2;
  let zoom = 1;
  let previousTime = 0;
  let lastTrail = 0;
  const particles = [];

  function resize() {
    const rect = canvas.getBoundingClientRect();
    cssWidth = Math.max(1, rect.width);
    cssHeight = Math.max(1, rect.height);
    dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));
  }

  new ResizeObserver(resize).observe(canvas);
  resize();

  function draw(players, ownId, phase, time) {
    const elapsed = Math.min(50, time - (previousTime || time));
    previousTime = time;
    const own = players.find(player => player.id === ownId);
    const following = own && (phase === 'racing' || phase === 'countdown');
    const zoomTarget = following ? (cssWidth < 560 ? 2.2 : 1.65) : 1;
    const transition = labelMotion.matches ? 1 : 1 - Math.exp(-elapsed / 100);
    zoom = lerp(zoom, zoomTarget, transition);
    const baseScale = Math.min(cssWidth / WIDTH, cssHeight / HEIGHT);
    const scale = baseScale * zoom;
    const visibleWidth = cssWidth / scale;
    const visibleHeight = cssHeight / scale;
    const x = following ? own.x + Math.cos(own.angle) * 54 : WIDTH / 2;
    const y = following ? own.y + Math.sin(own.angle) * 54 : HEIGHT / 2;
    const targetX = visibleWidth >= WIDTH ? WIDTH / 2 : clamp(x, visibleWidth / 2, WIDTH - visibleWidth / 2);
    const targetY = visibleHeight >= HEIGHT ? HEIGHT / 2 : clamp(y, visibleHeight / 2, HEIGHT - visibleHeight / 2);
    focusX = lerp(focusX, targetX, transition);
    focusY = lerp(focusY, targetY, transition);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#182931';
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    ctx.save();
    ctx.translate(cssWidth / 2, cssHeight / 2);
    ctx.scale(scale, scale);
    ctx.translate(-focusX, -focusY);
    ctx.drawImage(texture, 0, 0);
    if (following && own.status !== 'finished') {
      const gate = TRACK.gates[own.nextGate % TRACK.gates.length];
      drawCheckpoint(ctx, gate, time);
    }

    if (!labelMotion.matches && phase === 'racing' && time - lastTrail > 36) {
      lastTrail = time;
      for (const racer of players) {
        if (Math.abs(racer.speed) < 100 || (!racer.offroad && !racer.boosting)) continue;
        particles.push({
          x: racer.x - Math.cos(racer.angle) * 17 + (random() - .5) * 8,
          y: racer.y - Math.sin(racer.angle) * 17 + (random() - .5) * 8,
          born: time, tint: racer.boosting ? '#ffad6e' : '#d5bd93', size: 2 + random() * 5,
        });
      }
    }

    while (particles.length && time - particles[0].born > 385) particles.shift();
    for (const particle of particles) {
      const age = (time - particle.born) / 385;
      ctx.globalAlpha = (1 - age) * .58;
      ellipse(ctx, particle.x, particle.y, particle.size * (1 + age), particle.size * (.75 + age), particle.tint);
    }
    ctx.globalAlpha = 1;
    const sorted = [...players].sort((a, b) => a.y - b.y);
    for (const player of sorted) drawRacer(ctx, player, player.id === ownId);
    for (const player of sorted) drawLabel(ctx, player, player.id === ownId, scale);
    ctx.restore();
    if (following) miniMap(ctx, players, ownId, cssWidth, cssHeight);
  }

  return { draw };
}
