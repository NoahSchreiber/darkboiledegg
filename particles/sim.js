// 3D Particle Life on the CPU. Acceleration of a particle of type i by one of type j at distance d, K = STRENGTH, c = CORE:
//   c < d < R:  K * M[i][j] / d^2 towards it      d < c:  K * beta * c / d^3 away from it
// M need not be symmetric, so momentum is not conserved. The same seed and settings always give the same run.
"use strict";

class Sim {
  static WORLD = 48;            // width of the world, it wraps around at the edges
  static CORE = 0.605;          // closer than this, particles push each other away
  static STRENGTH = 131072;     // force of a rule with the value 1
  static RATE = 96;             // steps per second
  static STEP = (1 / 144) * 0.05 / 2;
  static DAMPING = Math.sqrt(0.9);
  static PUSH = 0.9 * (1 / 144) * 0.05 * (1 - Math.sqrt(0.9)) / (1 - 0.9);
  static MOST_PULLS = 12;       // drawn per particle
  static WEAKEST = 0.1;         // weaker pulls are not drawn
  static DENSITY = 5000 / 30 ** 3;

  // Random numbers from a seed (mulberry32)
  static random(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  constructor() {
    this.types = 4;
    this.reach = 4.9;           // in core radii
    this.repulsion = 4.38;      // of the core, in units of the strongest rule
    this.rules = new Float32Array(16);    // [receiving * 4 + acting], -1 pushes away to 1 pulls
    this.clock = 0;
    this.behind = 0;            // how far the picture is behind the last step, for smooth motion
  }

  // Uniform random places in a cube of fixed density, uniform random types, at rest
  start(count, seed) {
    const random = Sim.random(seed), n = this.count = count, half = Math.cbrt(n / Sim.DENSITY) / 2, make = (k = 1) => new Float32Array(n * k);
    this.x = make(); this.y = make(); this.z = make();
    this.vx = make(); this.vy = make(); this.vz = make();
    this.type = new Uint8Array(n); this.crowd = make();
    this.ax = make(); this.ay = make(); this.az = make();
    // Copies in the order of the cells, so that neighbours lie next to each other in memory
    this.sx = make(); this.sy = make(); this.sz = make();
    this.su = make(); this.sv = make(); this.sw = make();
    this.st = new Uint8Array(n); this.who = new Int32Array(n); this.cell = new Int32Array(n);
    const keep = Sim.MOST_PULLS + 1;
    this.found = new Uint8Array(n); this.near = new Int32Array(n * keep); this.force = make(keep); this.way = make(keep * 3);
    this.pulls = new Float32Array(n * Sim.MOST_PULLS * 8); this.pullCount = 0;
    for (let i = 0; i < n; i++) {
      this.x[i] = (random() * 2 - 1) * half; this.y[i] = (random() * 2 - 1) * half; this.z[i] = (random() * 2 - 1) * half;
      this.type[i] = random() * this.types;
    }
    this.clock = this.steps = 0;
    this.findPulls();
  }

  // Runs the steps that fit into the elapsed time. A slow computer gets slow motion instead of a frozen page
  advance(seconds) {
    this.clock = Math.min(this.clock + seconds, 3.99 / Sim.RATE);
    const begin = performance.now();
    let steps = 0;
    while (this.clock >= 1 / Sim.RATE) {
      this.step(); steps++; this.steps++;
      this.clock -= 1 / Sim.RATE;
      if (performance.now() - begin > 14) this.clock = Math.min(this.clock, 0.99 / Sim.RATE);
    }
    if (steps) this.findPulls();
    this.behind = Sim.STEP * (1 - this.clock * Sim.RATE);
  }

  // Sorts the particles into cells a little wider than the reach
  sort() {
    const n = this.count, W = Sim.WORLD, side = this.side = Math.max(3, Math.floor(W / (this.reach * Sim.CORE + 0.2))), cells = side ** 3, scale = side / W;
    if (!this.first || this.first.length !== cells + 1) { this.first = new Int32Array(cells + 1); this.fill = new Int32Array(cells); }
    const { x, y, z, cell, first, fill, who } = this, last = side - 1;
    first.fill(0);
    for (let i = 0; i < n; i++) {
      const cx = Math.max(0, Math.min(last, (x[i] + W / 2) * scale | 0)), cy = Math.max(0, Math.min(last, (y[i] + W / 2) * scale | 0)), cz = Math.max(0, Math.min(last, (z[i] + W / 2) * scale | 0));
      first[(cell[i] = (cz * side + cy) * side + cx) + 1]++;
    }
    for (let c = 0; c < cells; c++) { first[c + 1] += first[c]; fill[c] = first[c]; }
    for (let i = 0; i < n; i++) {
      const k = fill[cell[i]]++;
      who[k] = i; this.st[k] = this.type[i];
      this.sx[k] = x[i]; this.sy[k] = y[i]; this.sz[k] = z[i];
      this.su[k] = this.vx[i]; this.sv[k] = this.vy[i]; this.sw[k] = this.vz[i];
    }
  }

  // Calls visit(from, to, from2, to2, shift x, y, z) for every two neighbouring cells once, and for each cell with itself
  cellPairs(visit) {
    const { side, first } = this, W = Sim.WORLD;
    for (let cz = 0, c = 0; cz < side; cz++) for (let cy = 0; cy < side; cy++) for (let cx = 0; cx < side; cx++, c++) {
      const a = first[c], b = first[c + 1];
      if (a === b) continue;
      visit(a, b, a, b, 0, 0, 0);
      for (let k = 14; k < 27; k++) {
        let nx = cx + k % 3 - 1, ny = cy + ((k / 3 | 0) % 3) - 1, nz = cz + (k / 9 | 0) - 1, dx = 0, dy = 0, dz = 0;
        if (nx < 0) { nx += side; dx = -W; } else if (nx >= side) { nx -= side; dx = W; }
        if (ny < 0) { ny += side; dy = -W; } else if (ny >= side) { ny -= side; dy = W; }
        if (nz < 0) { nz += side; dz = -W; } else if (nz >= side) { nz -= side; dz = W; }
        const d = (nz * side + ny) * side + nx;
        if (first[d] !== first[d + 1]) visit(a, b, first[d], first[d + 1], dx, dy, dz);
      }
    }
  }

  step() {
    this.sort();
    const { sx, sy, sz, su, sv, sw, st, ax, ay, az, rules, who } = this, n = this.count, W = Sim.WORLD;
    const inner = Sim.CORE, outer = this.reach * inner, F = Sim.STRENGTH, core = this.repulsion * F * inner, dt = Sim.STEP, far = (outer + 0.2) ** 2;
    ax.fill(0); ay.fill(0); az.fill(0);
    this.cellPairs((a, b, a2, b2, dx, dy, dz) => {
      for (let i = a; i < b; i++) {
        const xi = sx[i] - dx, yi = sy[i] - dy, zi = sz[i] - dz, ui = su[i], vi = sv[i], wi = sw[i], ti = st[i];
        let fx = 0, fy = 0, fz = 0;
        for (let j = a === a2 ? i + 1 : a2; j < b2; j++) {
          let rx = sx[j] - xi, ry = sy[j] - yi, rz = sz[j] - zi;
          const d2 = rx * rx + ry * ry + rz * rz;
          if (d2 > far) continue;
          let d = Math.sqrt(d2);
          if (d < 1e-6) { rx = 1e-6; ry = rz = 0; d = 1e-6; }      // at the same place: any direction, opposite for the two
          // The shell is so thin that particles can cross much of it in one step. So this is the average force on the way
          const qx = rx + (su[j] - ui) * dt, qy = ry + (sv[j] - vi) * dt, qz = rz + (sw[j] - wi) * dt, after = Math.sqrt(qx * qx + qy * qy + qz * qz), way = after - d;
          let shell = 0;
          if (Math.abs(way) < 1e-4) { if (d > inner && d < outer) shell = 1 / (d * d); }
          else {
            const from = d < inner ? inner : d > outer ? outer : d, to = after < inner ? inner : after > outer ? outer : after;
            shell = (to - from) / (from * to * way);
          }
          const push = d < inner ? core / (d * d * d + 1e-5) : 0;
          if (shell === 0 && push === 0) continue;
          const tj = st[j], onI = (rules[ti * 4 + tj] * F * shell - push) / d, onJ = (rules[tj * 4 + ti] * F * shell - push) / d;
          fx += rx * onI; fy += ry * onI; fz += rz * onI;
          ax[j] -= rx * onJ; ay[j] -= ry * onJ; az[j] -= rz * onJ;
        }
        ax[i] += fx; ay[i] += fy; az[i] += fz;
      }
    });
    const { x, y, z, vx, vy, vz } = this, half = W / 2, damp = Sim.DAMPING, push = Sim.PUSH;
    for (let k = 0; k < n; k++) {
      const i = who[k];
      x[i] += (vx[i] = su[k] * damp + ax[k] * push) * dt;
      y[i] += (vy[i] = sv[k] * damp + ay[k] * push) * dt;
      z[i] += (vz[i] = sw[k] * damp + az[k] * push) * dt;
      if (x[i] >= half) x[i] -= W; else if (x[i] < -half) x[i] += W;
      if (y[i] >= half) y[i] -= W; else if (y[i] < -half) y[i] += W;
      if (z[i] >= half) z[i] -= W; else if (z[i] < -half) z[i] += W;
    }
  }

  // All particles connected to this one by steps of at most 1.5 core radii
  cluster(from, seen = new Uint8Array(this.count)) {
    const { x, y, z, count } = this, W = Sim.WORLD, link = (1.5 * Sim.CORE) ** 2, list = [from];
    seen[from] = 1;
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      for (let j = 0; j < count; j++) {
        if (seen[j]) continue;
        const dx = Sim.wrap(x[j] - x[i], W), dy = Sim.wrap(y[j] - y[i], W), dz = Sim.wrap(z[j] - z[i], W);
        if (dx * dx + dy * dy + dz * dz < link) { seen[j] = 1; list.push(j); }
      }
    }
    return list;
  }
  static wrap(d, W) { return d > W / 2 ? d - W : d < -W / 2 ? d + W : d; }

  // An impulse away from the middle of the cluster. The forces stay as they are. Returns the middle
  explode(list) {
    const { x, y, z, vx, vy, vz } = this, W = Sim.WORLD, a = list[0], middle = [0, 0, 0], at = [x, y, z], v = [vx, vy, vz];
    for (const i of list) for (let k = 0; k < 3; k++) middle[k] += Sim.wrap(at[k][i] - at[k][a], W) / list.length;
    for (let k = 0; k < 3; k++) middle[k] += at[k][a];
    for (const i of list) {
      const out = at.map((p, k) => Sim.wrap(p[i] - middle[k], W)), far = Math.hypot(...out) || 1, speed = 2000 + 2500 * Math.random();
      for (let k = 0; k < 3; k++) {
        const kick = (out[k] / far + (Math.random() - 0.5) * 0.9) * speed;
        v[k][i] += kick;
        at[k][i] += kick * this.behind;       // so that the drawn place doesn't jump
      }
    }
    return middle;
  }

  // The strongest pulls on each particle, for the picture. 8 numbers each: particle, neighbour, force, fade, bend x, y, z, one-sidedness
  findPulls() {
    this.sort();
    const { sx, sy, sz, st, who, rules, found, near, force, way, crowd, pulls } = this, n = this.count, keep = Sim.MOST_PULLS + 1;
    const inner = Sim.CORE, outer = this.reach * inner, far = outer * outer, unit = inner * inner, weakest = Sim.WEAKEST;
    found.fill(0); crowd.fill(0);
    const add = (i, j, f, rx, ry, rz) => {
      const base = i * keep;
      let at = found[i];
      if (at < keep) found[i]++;
      else if (f <= force[base + keep - 1]) return;
      else at = keep - 1;
      for (; at > 0 && force[base + at - 1] < f; at--) {
        const t = base + at, s = t - 1;
        near[t] = near[s]; force[t] = force[s]; way[t * 3] = way[s * 3]; way[t * 3 + 1] = way[s * 3 + 1]; way[t * 3 + 2] = way[s * 3 + 2];
      }
      const t = base + at;
      near[t] = j; force[t] = f; way[t * 3] = rx; way[t * 3 + 1] = ry; way[t * 3 + 2] = rz;
    };
    this.cellPairs((a, b, a2, b2, dx, dy, dz) => {
      for (let i = a; i < b; i++) {
        const xi = sx[i] - dx, yi = sy[i] - dy, zi = sz[i] - dz, ti = st[i], wi = who[i];
        for (let j = a === a2 ? i + 1 : a2; j < b2; j++) {
          const rx = sx[j] - xi, ry = sy[j] - yi, rz = sz[j] - zi, d2 = rx * rx + ry * ry + rz * rz;
          if (d2 >= far || d2 < 1e-10) continue;
          const d = Math.sqrt(d2), wj = who[j], tj = st[j];
          crowd[wi]++; crowd[wj]++;
          if (d < inner) continue;      // there they only push
          const onI = rules[ti * 4 + tj] * unit / d2, onJ = rules[tj * 4 + ti] * unit / d2;
          if (onI >= weakest) add(wi, wj, onI, rx, ry, rz);
          if (onJ >= weakest) add(wj, wi, onJ, -rx, -ry, -rz);
        }
      }
    });
    let out = 0;
    const length = new Float32Array(keep);
    for (let i = 0; i < n; i++) {
      const base = i * keep, shown = Math.min(found[i], keep - 1), cut = found[i] === keep ? force[base + keep - 1] : weakest, ti = this.type[i];
      for (let a = 0; a < shown; a++) { const t = (base + a) * 3; length[a] = Math.hypot(way[t], way[t + 1], way[t + 2]); }
      for (let a = 0; a < shown; a++) {
        // It leaves towards the average of all pulls with a similar direction
        const t = (base + a) * 3, f = force[base + a], j = near[base + a], tj = this.type[j];
        let bx = 0, by = 0, bz = 0, all = 0;
        for (let b = 0; b < shown; b++) {
          const s = (base + b) * 3, same = (way[t] * way[s] + way[t + 1] * way[s + 1] + way[t + 2] * way[s + 2]) / (length[a] * length[b]);
          if (same <= 0.2) continue;
          const e = Math.min((same - 0.2) / 0.65, 1), w = force[base + b] * e * e * (3 - 2 * e);
          bx += w * way[s]; by += w * way[s + 1]; bz += w * way[s + 2]; all += w;
        }
        const onMe = rules[ti * 4 + tj], onOther = rules[tj * 4 + ti], fade = Math.min(Math.max((f - cut) / 0.08, 0), 1);
        pulls[out] = i; pulls[out + 1] = j; pulls[out + 2] = f; pulls[out + 3] = fade * fade * (3 - 2 * fade);
        pulls[out + 4] = 0.7 * (0.2 * way[t] + 0.8 * bx / all); pulls[out + 5] = 0.7 * (0.2 * way[t + 1] + 0.8 * by / all); pulls[out + 6] = 0.7 * (0.2 * way[t + 2] + 0.8 * bz / all);
        pulls[out + 7] = Math.abs(onMe - onOther) / Math.max(Math.abs(onMe) + Math.abs(onOther), 1e-9);
        out += 8;
      }
    }
    this.pullCount = out / 8;
  }

  // Every entry uniform in -1..1, rounded to two digits
  randomRules(seed) {
    const random = Sim.random(seed);
    for (let i = 0; i < 16; i++) this.rules[i] = Math.round((random() * 2 - 1) * 100) / 100;
  }

  // Share of M that breaks action = reaction: |M - M^T|^2 / (4 |M|^2), 0 symmetric to 1 antisymmetric
  oneSidedness() {
    let odd = 0, all = 0;
    for (let i = 0; i < this.types; i++) for (let j = 0; j < this.types; j++) { const m = this.rules[i * 4 + j]; odd += (m - this.rules[j * 4 + i]) ** 2; all += m * m; }
    return all ? odd / (4 * all) : 0;
  }

  meanNeighbours() { let sum = 0; for (let i = 0; i < this.count; i++) sum += this.crowd[i]; return sum / this.count; }
}

if (typeof module !== "undefined") module.exports = Sim;
