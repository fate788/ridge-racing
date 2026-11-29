import { INPUT, nearestTrackPosition, trackPointAt } from '../shared/race.mjs';

// Test driver follows the published course geometry using the same input bits as a browser.
export function steeringMask(car, cruiseSpeed = 205) {
  const { distance } = nearestTrackPosition(car.x, car.y);
  const lookAhead = Math.max(28, Math.abs(car.speed) * 0.25);
  const goal = trackPointAt(distance + lookAhead);
  const heading = Math.atan2(goal.y - car.y, goal.x - car.x);
  const error = (heading - car.angle + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  const targetSpeed = Math.max(77, cruiseSpeed - Math.abs(error) * 115);
  let mask = error < -0.035 ? INPUT.LEFT : error > 0.035 ? INPUT.RIGHT : 0;
  if (car.speed < targetSpeed - 3) mask |= INPUT.UP;
  if (car.speed > targetSpeed + 13) mask |= INPUT.DOWN;
  return mask;
}
