// Port of carPhysics.py and gamePhysics.py. The car only moves on the x/z plane.
const CAR_STEP = 1 / 2500, GAME_STEP = 1 / 250;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const radians = (degrees) => degrees * Math.PI / 180;
const degrees = (radians) => radians * 180 / Math.PI;

const CG_HEIGHT = 0.7, WHEEL_RADIUS = 0.75, WHEEL_BASE = 6.8, MASS = 380;
const MOMENT_OF_INERTIA = 0.5 * MASS * (WHEEL_BASE / 2) ** 2;
const CORNERING = 0.8, DRIFT = 0.5, ROLLING_DRAG = 1.3, SLIP_THRESHOLD = 1.2, SLIP_REDUCTION = 0.13;

class Car {
  constructor() {
    this.x = 1; this.y = 2; this.z = 1;
    this.vx = 0; this.vz = 0;
    this.dx = 1; this.dz = 0; // direction the car points to
    this.input = { gas: false, brake: false, left: false, right: false, boost: false };
    this.engineForce = 0;
    this.rotation = 90;
    this.steeringAngle = 0;
    this.steerMultiplier = 0;
    this.angularVelocity = 0;
    this.slipFront = 0; this.slipRear = 0;
    this.aeroDrag = 0.5; this.traction = 1;
    this.drunk = 0; this.coins = 0;
    this.gameTime = 0;
    this.roll = 0; // rolling angle of the tires
    this.wheels = [[-1.56, 2.27, true], [1.56, 2.27, true], [-1.59, -2.35, false], [1.59, -2.35, false]]
      .map(([x, z, front]) => ({ x, z, front, vx: 0, vz: 0, slipping: false, rx: x, rz: z }));
  }

  get speed() { return Math.hypot(this.vx, this.vz); }

  step() {
    const input = this.input;

    // steering, the multiplier makes it non linear
    if (input.left) { this.steerMultiplier += 0.0001; this.steeringAngle += 0.0001 * this.steerMultiplier; }
    if (input.right) { this.steerMultiplier += 0.0001; this.steeringAngle -= 0.0001 * this.steerMultiplier; }
    if (!input.left && !input.right) { this.steeringAngle *= 0.999; this.steerMultiplier = 1; }
    this.steeringAngle = clamp(this.steeringAngle, -1, 1);
    this.rotation += clamp(this.steeringAngle, -0.0005, 0.0005) + degrees(this.angularVelocity) * CAR_STEP;
    const dx = this.dx = Math.sin(radians(this.rotation));
    const dz = this.dz = Math.cos(radians(this.rotation));

    // engine
    if (input.gas) this.engineForce += 1000 * CAR_STEP;
    else if (this.engineForce > 0) this.engineForce -= 500 * CAR_STEP;
    if (input.brake && this.engineForce > 0) this.engineForce -= 1500 * CAR_STEP;
    this.engineForce = Math.min(12000, this.engineForce);

    // whiskey
    if (this.drunk > 0) {
      this.steeringAngle += clamp(this.drunk / 2 * Math.sin(this.gameTime * this.drunk / 15) * CAR_STEP, -0.00002, 0.00002);
      this.rotation += clamp(this.drunk * 2 * Math.sin(this.gameTime * this.drunk) * CAR_STEP, -0.00001, 0.00001);
    }

    // boost
    const change = input.boost ? -0.0001 : 0.0001;
    this.aeroDrag = clamp(this.aeroDrag + change, 0.15, 0.5);
    this.traction = clamp(this.traction + change, 0.15, 1);

    // forces, the torque is the sum over all wheels
    const { vx, vz } = this;
    const speed = Math.hypot(vx, vz);
    const along = vx * dx + vz * dz;
    const drag = -this.aeroDrag * speed - ROLLING_DRAG + 1;
    const baseX = vx * drag - dx * along, baseZ = vz * drag - dz * along;
    const angle = radians(this.rotation) + this.angularVelocity * DRIFT;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let tx = 0, ty = 0, tz = 0, totalX = 0, totalZ = 0;
    for (const wheel of this.wheels) {
      const slip = wheel.slipping ? this.traction * (wheel.front ? this.slipFront : this.slipRear) : 0;
      const force = slip + (wheel.front ? 0 : this.engineForce);
      wheel.ax = baseX + dx * force;
      wheel.az = baseZ + dz * force;
      totalX += wheel.ax;
      totalZ += wheel.az;
      wheel.rx = cos * wheel.x + sin * wheel.z;
      wheel.rz = -sin * wheel.x + cos * wheel.z;
      const fx = baseX + dx * (slip + this.engineForce), fz = baseZ + dz * (slip + this.engineForce);
      tx += CG_HEIGHT * fz;
      ty += wheel.rz * fx - wheel.rx * fz;
      tz -= CG_HEIGHT * fx;
    }

    this.updateSlip(speed);

    this.angularVelocity *= 0.999;
    if (this.steeringAngle !== 0) {
      const acceleration = Math.hypot(tx, ty, tz) * CAR_STEP / MOMENT_OF_INERTIA;
      this.angularVelocity += acceleration / (WHEEL_BASE / degrees(this.steeringAngle));
    }

    for (const wheel of this.wheels) {
      wheel.vx += wheel.ax / MASS * CAR_STEP;
      wheel.vz += wheel.az / MASS * CAR_STEP;
    }
    this.vx += totalX / MASS;
    this.vz += totalZ / MASS;
    this.x += this.vx * CAR_STEP;
    this.z += this.vz * CAR_STEP;
    this.roll += this.speed * CAR_STEP / WHEEL_RADIUS;
  }

  updateSlip(speed) {
    if (speed === 0) return;
    for (const i of [2, 3, 0, 1]) {
      const wheel = this.wheels[i];
      const velocity = Math.hypot(wheel.vx, wheel.vz);
      if (velocity === 0) continue;
      const slipAngle = Math.acos(clamp((wheel.vx * this.dx + wheel.vz * this.dz) / velocity, -1, 1));
      const lateral = CORNERING * slipAngle;
      this.slipFront = Math.atan((lateral + this.angularVelocity) / velocity) - this.steeringAngle;
      this.slipRear = Math.atan((lateral - this.angularVelocity) / velocity);
      wheel.slipping = slipAngle > SLIP_THRESHOLD;
      if (wheel.slipping) {
        const factor = Math.abs(1 - SLIP_REDUCTION * (1 / WHEEL_RADIUS - 1));
        wheel.vx *= factor;
        wheel.vz *= factor;
      }
    }
  }
}

// Points of a road border, sorted into chunks so that only the close ones have to be checked
class Border {
  constructor(points, size = 50) {
    this.size = size;
    this.chunks = new Map();
    for (const point of points) {
      const key = this.key(Math.floor(point[0] / size), Math.floor(point[1] / size));
      if (!this.chunks.has(key)) this.chunks.set(key, []);
      this.chunks.get(key).push(point);
    }
  }
  key(i, j) { return i * 10000 + j; }

  // closest point that is less than 10 away
  closest(x, z) {
    const ci = Math.floor(x / this.size), cj = Math.floor(z / this.size);
    let best = null, bestDistance = 10;
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const point of this.chunks.get(this.key(i, j)) || []) {
          const distance = Math.hypot(point[0] - x, point[1] - z);
          if (distance < bestDistance) { best = point; bestDistance = distance; }
        }
      }
    }
    return best;
  }

  push(car, x, z) {
    const point = this.closest(x, z);
    if (!point) return;
    car.x += car.x - point[0];
    car.z += car.z - point[1];
    car.vx *= 0.9;
    car.vz *= 0.9;
    car.input.boost = false;
  }
}

const touches = (car, thing, width, height, depth) =>
  Math.abs(car.x - thing.x) < (4 + width) / 2 && Math.abs(car.y - thing.y) < (2 + height) / 2 && Math.abs(car.z - thing.z) < (6 + depth) / 2;

if (typeof module !== 'undefined') module.exports = { Car, Border, touches, CAR_STEP, GAME_STEP };
