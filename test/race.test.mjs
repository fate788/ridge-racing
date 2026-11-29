import assert from 'node:assert/strict';
import test from 'node:test';
import { INPUT, TRACK, TICK_RATE, distanceToTrack, makeCar, stepCar } from '../shared/race.mjs';
import { steeringMask } from './track-driver.mjs';

function driveLap(slot, speed) {
  const car = makeCar(slot);
  const crossed = [];
  for (let tick = 1; tick <= TICK_RATE * 45 && car.finishTick === null; tick += 1) {
    const next = car.nextGate;
    stepCar(car, steeringMask(car, speed), tick);
    if (car.nextGate !== next) crossed.push(next);
  }
  return { car, crossed };
}

function approaching(car, gate, side = 0) {
  return {
    ...car,
    x: gate.x - Math.cos(gate.angle) * 3 - Math.sin(gate.angle) * side,
    y: gate.y - Math.sin(gate.angle) * 3 + Math.cos(gate.angle) * side,
    angle: gate.angle,
    speed: 180,
  };
}

test('independent input sequences finish only after crossing the gates in order', () => {
  const first = driveLap(0, 220);
  const second = driveLap(1, 180);
  const expected = TRACK.gates.slice(1).map((_, index) => index + 1);
  assert.deepEqual(first.crossed, expected);
  assert.deepEqual(second.crossed, expected);
  assert.equal(first.car.progress, 1);
  assert.equal(second.car.progress, 1);
  assert.ok(first.car.finishTick > 0 && second.car.finishTick > first.car.finishTick);
  assert.deepEqual(driveLap(0, 220), first);
  const atFinish = { ...first.car };
  stepCar(first.car, INPUT.UP | INPUT.BOOST, first.car.finishTick + 1);
  assert.deepEqual(first.car, atFinish);
});

test('reverse direction, out-of-road movement and a skipped checkpoint do not qualify', () => {
  const initial = makeCar(0);
  const gate = TRACK.gates[1];
  const wrongDirection = approaching(initial, gate);
  wrongDirection.x += Math.cos(gate.angle) * 6;
  wrongDirection.y += Math.sin(gate.angle) * 6;
  wrongDirection.angle += Math.PI;
  stepCar(wrongDirection, INPUT.UP, 1);
  assert.equal(wrongDirection.nextGate, 1);

  const outside = approaching(initial, gate, gate.halfWidth + 15);
  stepCar(outside, INPUT.UP, 1);
  assert.equal(outside.nextGate, 1);

  const skipping = approaching(initial, TRACK.gates[2]);
  stepCar(skipping, INPUT.UP, 1);
  assert.equal(skipping.nextGate, 1);

  const prematureFinish = approaching(initial, TRACK.gates[0]);
  stepCar(prematureFinish, INPUT.UP, 1);
  assert.equal(prematureFinish.finishTick, null);
  assert.equal(prematureFinish.nextGate, 1);
});

test('boost increases speed and spends charge, offroad accelerates to a lower cap', () => {
  const regular = makeCar(0);
  const boosted = makeCar(0);
  for (let tick = 1; tick <= 23; tick += 1) {
    stepCar(regular, INPUT.UP, tick);
    stepCar(boosted, INPUT.UP | INPUT.BOOST, tick);
  }
  assert.ok(boosted.speed > regular.speed);
  assert.ok(boosted.boost < regular.boost);
  assert.ok(distanceToTrack(20, 720) > TRACK.roadWidth / 2);
  const offroad = { ...makeCar(0), x: 20, y: 720, angle: 0, speed: 200, offroad: true };
  for (let tick = 1; tick <= 30; tick += 1) stepCar(offroad, INPUT.UP | INPUT.BOOST, tick);
  assert.ok(offroad.offroad);
  assert.ok(offroad.speed <= 120);
  assert.equal(offroad.boost, 1);
});
