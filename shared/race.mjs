export const TICK_RATE = 30;
export const TICK_MS = 1000 / TICK_RATE;
export const INPUT = Object.freeze({ UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, BOOST: 16 });

const WORLD = { width: 1200, height: 760, roadWidth: 102 };
const DT = 1 / TICK_RATE;
const HALF_ROAD = WORLD.roadWidth / 2;
const ANCHORS = [
  [265, 585], [464, 626], [698, 632], [919, 598], [1039, 511],
  [1041, 367], [966, 218], [844, 157], [751, 200], [688, 318],
  [587, 361], [507, 309], [490, 199], [408, 142], [264, 159],
  [165, 250], [137, 392], [171, 515],
];
const SUBDIVISIONS = 10;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const wrap = (n, limit) => ((n % limit) + limit) % limit;

// A closed Catmull–Rom spline passes through each control point with a continuous tangent.
function interpolate(a, b, c, d, t) {
  return b + t * (0.5 * (c - a) + t * (a - 2.5 * b + 2 * c - 0.5 * d
    + t * (-0.5 * a + 1.5 * b - 1.5 * c + 0.5 * d)));
}

const points = [];
for (let index = 0; index < ANCHORS.length; index += 1) {
  const a = ANCHORS.at(index - 1);
  const b = ANCHORS[index];
  const c = ANCHORS[(index + 1) % ANCHORS.length];
  const d = ANCHORS[(index + 2) % ANCHORS.length];
  for (let step = 0; step < SUBDIVISIONS; step += 1) {
    const t = step / SUBDIVISIONS;
    points.push(Object.freeze({ x: interpolate(a[0], b[0], c[0], d[0], t), y: interpolate(a[1], b[1], c[1], d[1], t) }));
  }
}

let totalLength = 0;
const segments = points.map((point, index) => {
  const next = points[(index + 1) % points.length];
  const dx = next.x - point.x;
  const dy = next.y - point.y;
  const length = Math.hypot(dx, dy);
  const segment = { ...point, dx, dy, length, reciprocalSquaredLength: 1 / (length * length), start: totalLength };
  totalLength += length;
  return segment;
});

const gateMarkers = new Set([0, 4, 8, 12, 15]);
const gates = ANCHORS.map((_, index) => {
  const pointIndex = index * SUBDIVISIONS;
  const previous = points.at(pointIndex - 1);
  const point = points[pointIndex];
  const next = points[(pointIndex + 1) % points.length];
  return Object.freeze({
    ...point,
    angle: Math.atan2(next.y - previous.y, next.x - previous.x),
    halfWidth: HALF_ROAD + 5,
    distance: segments[pointIndex].start,
    marker: gateMarkers.has(index),
  });
});

export const TRACK = Object.freeze({ ...WORLD, points: Object.freeze(points), gates: Object.freeze(gates), length: totalLength });

function projection(x, y) {
  let nearest = Infinity;
  let distance = 0;
  for (const segment of segments) {
    const px = x - segment.x;
    const py = y - segment.y;
    const fraction = clamp((px * segment.dx + py * segment.dy) * segment.reciprocalSquaredLength, 0, 1);
    const vx = px - segment.dx * fraction;
    const vy = py - segment.dy * fraction;
    const squared = vx * vx + vy * vy;
    if (squared < nearest) {
      nearest = squared;
      distance = segment.start + segment.length * fraction;
    }
  }
  return { distance, offset: Math.sqrt(nearest) };
}

export function nearestTrackPosition(x, y) {
  return projection(x, y);
}

export function distanceToTrack(x, y) {
  return projection(x, y).offset;
}

export function trackPointAt(distance) {
  const wrapped = wrap(distance, totalLength);
  let min = 0;
  let max = segments.length - 1;
  while (min < max) {
    const middle = Math.ceil((min + max) / 2);
    if (segments[middle].start <= wrapped) min = middle;
    else max = middle - 1;
  }
  const segment = segments[min];
  const fraction = (wrapped - segment.start) / segment.length;
  return { x: segment.x + segment.dx * fraction, y: segment.y + segment.dy * fraction };
}

export function makeCar(slot) {
  const start = TRACK.gates[0];
  const lateral = slot === 0 ? -19 : 19;
  const x = start.x - Math.cos(start.angle) * 26 - Math.sin(start.angle) * lateral;
  const y = start.y - Math.sin(start.angle) * 26 + Math.cos(start.angle) * lateral;
  return { x, y, angle: start.angle, speed: 0, nextGate: 1, progress: 0, offroad: false, boost: 1, boosting: false, finishTick: null };
}

function approach(value, target, delta) {
  return value < target ? Math.min(value + delta, target) : Math.max(value - delta, target);
}

function crossesGate(x, y, nextX, nextY, gate) {
  const dx = nextX - x;
  const dy = nextY - y;
  const gx = x - gate.x;
  const gy = y - gate.y;
  const forwardX = Math.cos(gate.angle);
  const forwardY = Math.sin(gate.angle);
  const before = gx * forwardX + gy * forwardY;
  const step = dx * forwardX + dy * forwardY;
  if (before > 0 || step <= 0 || before + step <= 0) return false;
  const crossing = -before / step;
  return Math.abs(-(gx + dx * crossing) * forwardY + (gy + dy * crossing) * forwardX) <= gate.halfWidth;
}

function updateLap(car, x, y, tick, track) {
  const gate = gates[car.nextGate % gates.length];
  if (crossesGate(x, y, car.x, car.y, gate)) {
    if (car.nextGate === gates.length) {
      car.finishTick = tick;
      car.progress = 1;
      car.boosting = false;
      return;
    }
    car.nextGate += 1;
  }

  const last = gates[car.nextGate - 1].distance;
  const next = car.nextGate === gates.length ? totalLength : gates[car.nextGate].distance;
  const midpoint = (last + next) / 2;
  const distance = midpoint + wrap(track.distance - midpoint + totalLength / 2, totalLength) - totalLength / 2;
  car.progress = clamp(distance, last, next) / totalLength;
}

export function stepCar(car, mask, tick) {
  if (car.finishTick !== null) return car;

  const accelerate = Boolean(mask & INPUT.UP) && !(mask & INPUT.DOWN);
  const brake = Boolean(mask & INPUT.DOWN);
  const turn = Number(Boolean(mask & INPUT.RIGHT)) - Number(Boolean(mask & INPUT.LEFT));
  const roadLimit = car.offroad ? 120 : 292;
  car.boosting = Boolean(mask & INPUT.BOOST) && accelerate && !car.offroad && car.speed >= 55 && car.boost >= 0.02;
  const speedLimit = car.boosting ? 370 : roadLimit;
  const x = car.x;
  const y = car.y;

  if (accelerate) car.speed += (car.boosting ? 330 : car.offroad ? 105 : 188) * DT;
  else if (brake) car.speed -= (car.speed > 0 ? 430 : 150) * DT;
  else car.speed = approach(car.speed, 0, (car.offroad ? 96 : 72) * DT);

  if (car.speed > speedLimit) car.speed = approach(car.speed, speedLimit, (car.offroad ? 480 : 330) * DT);
  car.speed = Math.max(car.speed, -64);
  if (car.boosting) car.boost = Math.max(0, car.boost - 0.64 * DT);
  else if (!car.offroad && !(mask & INPUT.BOOST)) car.boost = Math.min(1, car.boost + 0.1 * DT);

  const movement = Math.abs(car.speed);
  const steering = 2.9 * Math.min(movement / 84, 1) / (1 + Math.max(0, movement - 110) / 310);
  // Reverse steering follows the front wheels. Stationary cars cannot pivot in place.
  car.angle = wrap(car.angle + steering * turn * Math.sign(car.speed) * DT + Math.PI, 2 * Math.PI) - Math.PI;
  car.x = clamp(x + Math.cos(car.angle) * car.speed * DT, 10, WORLD.width - 10);
  car.y = clamp(y + Math.sin(car.angle) * car.speed * DT, 10, WORLD.height - 10);

  const track = projection(car.x, car.y);
  car.offroad = track.offset > HALF_ROAD;
  updateLap(car, x, y, tick, track);
  return car;
}
