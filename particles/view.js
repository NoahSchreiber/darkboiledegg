// The look "threads + pulls" of the engine in WebGL2.
// Threads leave every particle and follow its force field. Pulls connect a particle with the neighbours that attract it:
// they start in its own color and end in the color of the neighbour. A white end means that neighbour doesn't pull back as much.
"use strict";

class View {
  static FIELD = 96;            // points of the force field along each axis
  static TILES = 10;            // its slices lie next to each other in one flat texture
  static ROW = 1024;            // particles per row of their texture
  static PARTS = 29;            // of a thread
  static PULL_PARTS = 18;       // of a pull
  static LEVELS = 6;            // of the glow
  static GLITTER = 40000;       // pieces at the same time, new ones replace the oldest

  constructor(canvas) {
    const gl = this.gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available");
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) throw new Error("This graphics card can't draw light with enough detail");
    this.canvas = canvas; this.textures = []; this.width = 0;
    this.empty = gl.createVertexArray();
    this.programs = {
      field: this.program(FIELD_VS, FIELD_FS), haze: this.program(SCREEN_VS, HAZE_FS), particles: this.program(PARTICLE_VS, PARTICLE_FS),
      threads: this.program(THREAD_VS, THREAD_FS), pulls: this.program(PULL_VS, PULL_FS), down: this.program(SCREEN_VS, DOWN_FS), up: this.program(SCREEN_VS, UP_FS), glitter: this.program(GLITTER_VS, GLITTER_FS), post: this.program(SCREEN_VS, POST_FS),
    };
    this.field = this.target(View.FIELD * View.TILES, View.FIELD * View.TILES);
    this.data = gl.createTexture();
    this.bind(0, this.data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    this.pullBuffer = gl.createBuffer(); this.pullArray = gl.createVertexArray();
    gl.bindVertexArray(this.pullArray); gl.bindBuffer(gl.ARRAY_BUFFER, this.pullBuffer);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
    this.glitterBuffer = gl.createBuffer(); this.glitterArray = gl.createVertexArray(); this.glitterNext = 0; this.glitterEnd = -1;
    gl.bindVertexArray(this.glitterArray); gl.bindBuffer(gl.ARRAY_BUFFER, this.glitterBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(View.GLITTER * 8).fill(-1e3), gl.DYNAMIC_DRAW);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); }
    gl.bindVertexArray(null);
  }

  // Throws glitter from the particles of a cluster, in their colors
  burst(sim, list, middle, pieces, now) {
    const gl = this.gl, n = Math.min(pieces, View.GLITTER), a = new Float32Array(n * 8), W = Sim.WORLD;
    for (let k = 0; k < n; k++) {
      const i = list[k % list.length], p = [sim.x[i], sim.y[i], sim.z[i]], out = p.map((q, m) => Sim.wrap(q - middle[m], W)), far = Math.hypot(...out) || 1;
      const h = Math.random() * 2 - 1, turn = Math.random() * 2 * Math.PI, r = Math.sqrt(1 - h * h), any = [r * Math.cos(turn), h, r * Math.sin(turn)], speed = 3 + 13 * Math.random() ** 1.5;
      for (let m = 0; m < 3; m++) { a[k * 8 + m] = middle[m] + out[m]; a[k * 8 + 4 + m] = (any[m] + 0.6 * out[m] / far) * speed; }
      a[k * 8 + 3] = now; a[k * 8 + 7] = sim.type[i] + Math.random() * 0.999;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glitterBuffer);
    const first = Math.min(n, View.GLITTER - this.glitterNext);
    gl.bufferSubData(gl.ARRAY_BUFFER, this.glitterNext * 32, a.subarray(0, first * 8));
    if (first < n) gl.bufferSubData(gl.ARRAY_BUFFER, 0, a.subarray(first * 8));
    this.glitterNext = (this.glitterNext + n) % View.GLITTER; this.glitterEnd = now + 4;
  }

  program(vertex, fragment) {
    const gl = this.gl, program = gl.createProgram(), head = "#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n";
    for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, head + text); gl.compileShader(shader); gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program));
    const at = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) { const u = gl.getActiveUniform(program, i); at[u.name] = { place: gl.getUniformLocation(program, u.name), type: u.type }; }
    return { program, at };
  }

  use(name, values) {
    const gl = this.gl, { program, at } = this.programs[name];
    gl.useProgram(program);
    for (const k in values) {
      const u = at[k], v = values[k];
      if (!u) continue;
      if (k === "uColors[0]") gl.uniform3fv(u.place, v);
      else if (u.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u.place, false, v);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2fv(u.place, v);
      else if (u.type === gl.FLOAT_VEC3) gl.uniform3fv(u.place, v);
      else if (u.type === gl.FLOAT) gl.uniform1f(u.place, v);
      else gl.uniform1i(u.place, v);
    }
  }

  bind(unit, texture) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture); }

  target(width, height) {
    const gl = this.gl, texture = gl.createTexture(), frame = gl.createFramebuffer();
    this.bind(0, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, frame, width, height };
  }

  resize(width, height) {
    if (this.width === width && this.height === height) return;
    const gl = this.gl;
    for (const t of this.textures) { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.frame); }
    this.canvas.width = this.width = width; this.canvas.height = this.height = height;
    this.image = this.target(width, height);
    this.haze = this.target(Math.max(width >> 2, 1), Math.max(height >> 2, 1));      // it is soft anyway
    this.glow = Array.from({ length: View.LEVELS }, (_, i) => this.target(Math.max(width >> (i + 1), 1), Math.max(height >> (i + 1), 1)));
    this.textures = [this.image, this.haze, ...this.glow];
  }

  // colors: 4 types, threads, tips, haze as numbers 0..1. now: seconds that never jump back, for the glitter
  draw(sim, camera, seconds, colors, now) {
    const gl = this.gl, n = sim.count, { width: w, height: h } = this;
    this.upload(sim);
    const f = 1 / Math.tan(camera.angle / 2), near = 0.1, far = 300;
    const { eye, right, up, back } = camera, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const view = [right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1];
    const projection = [f * h / w, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
    const all = { view, projection, viewPos: eye, uViewport: [w, h], uTime: seconds, TYPES: sim.types, COUNT: n, uBehind: sim.behind, uReach: sim.reach * Sim.CORE, uData: 0, uField: 1, uNow: now, "uColors[0]": colors.slice(0, 4).flat(), uThread: colors[4], uTip: colors[5], uHazeColor: colors[6] };
    const rules = new Float32Array(16);
    for (let acting = 0; acting < 4; acting++) for (let on = 0; on < 4; on++) rules[acting * 4 + on] = acting < sim.types && on < sim.types ? sim.rules[on * 4 + acting] : 0;

    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.clearColor(0, 0, 0, 1);
    gl.bindVertexArray(this.empty);
    this.bind(1, null); this.bind(0, this.data);
    const slices = 2 * Math.ceil(sim.reach * Sim.CORE * View.FIELD / Sim.WORLD) + 1;
    this.into(this.field); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    this.use("field", { ...all, uRules: rules, uSlices: slices });
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n * slices);

    this.bind(1, this.field.texture);
    this.into(this.haze); gl.clear(gl.COLOR_BUFFER_BIT);
    this.use("haze", all); gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.into(this.image); gl.clear(gl.COLOR_BUFFER_BIT);
    this.use("particles", all); gl.drawArrays(gl.POINTS, 0, n);
    this.use("threads", all); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (View.PARTS + 1) * 2, n);
    if (sim.pullCount) {
      gl.bindVertexArray(this.pullArray);
      this.use("pulls", all); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (View.PULL_PARTS + 1) * 2, sim.pullCount);
      gl.bindVertexArray(this.empty);
    }

    if (now < this.glitterEnd) {
      gl.bindVertexArray(this.glitterArray);
      this.use("glitter", all); gl.drawArrays(gl.POINTS, 0, View.GLITTER);
      gl.bindVertexArray(this.empty);
    }

    // Shrinks the bright parts step by step and adds them up again: a wide, smooth glow
    gl.disable(gl.BLEND);
    const pass = (name, from, to, values) => { this.bind(0, from.texture); this.into(to); this.use(name, { uImage: 0, uTexel: [1 / from.width, 1 / from.height], ...values }); gl.drawArrays(gl.TRIANGLES, 0, 3); };
    this.glow.forEach((t, i) => pass("down", i ? this.glow[i - 1] : this.image, t, { uFirst: i ? 0 : 1 }));
    gl.enable(gl.BLEND);
    for (let i = View.LEVELS - 1; i > 0; i--) pass("up", this.glow[i], this.glow[i - 1]);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);
    this.bind(0, this.image.texture); this.bind(1, this.glow[0].texture); this.bind(2, this.haze.texture);
    this.use("post", { uImage: 0, uGlow: 1, uHaze: 2 }); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  into(target) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame); gl.viewport(0, 0, target.width, target.height); }

  // Two blocks of rows: position and color, then velocity and number of neighbours
  upload(sim) {
    const gl = this.gl, n = sim.count, rows = Math.ceil(n / View.ROW), size = rows * View.ROW * 4;
    if (!this.numbers || this.numbers.length !== size * 2) this.numbers = new Float32Array(size * 2);
    const a = this.numbers;
    for (let i = 0, k = 0; i < n; i++, k += 4) {
      a[k] = sim.x[i]; a[k + 1] = sim.y[i]; a[k + 2] = sim.z[i]; a[k + 3] = sim.type[i];
      a[size + k] = sim.vx[i]; a[size + k + 1] = sim.vy[i]; a[size + k + 2] = sim.vz[i]; a[size + k + 3] = sim.crowd[i];
    }
    this.bind(0, this.data);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, View.ROW, rows * 2, 0, gl.RGBA, gl.FLOAT, a);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pullBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, sim.pulls.subarray(0, sim.pullCount * 8), gl.DYNAMIC_DRAW);
  }
}

const COMMON = `
uniform mat4 view, projection;
uniform vec3 viewPos;
uniform vec2 uViewport;
uniform float uTime, uBehind, uReach;
uniform int TYPES, COUNT;
uniform sampler2D uData;
const float WORLD = ${Sim.WORLD}.0, CORE = ${Sim.CORE};

vec4 placeAndType(int i) { return texelFetch(uData, ivec2(i % ${View.ROW}, i / ${View.ROW}), 0); }
vec4 velocityAndCrowd(int i) { return texelFetch(uData, ivec2(i % ${View.ROW}, i / ${View.ROW} + textureSize(uData, 0).y / 2), 0); }
vec3 drawnPlace(int i) { return placeAndType(i).xyz - velocityAndCrowd(i).xyz * uBehind; }
uniform vec3 uColors[4];
vec3 typeColor(float type, float saturation) { vec3 c = uColors[int(type + 0.5)]; return mix(vec3(max(c.r, max(c.g, c.b))), c, saturation); }
// The world wraps around. Everything fades at its edge, so nothing jumps
float inside(vec3 p) { vec3 a = abs(p); return 1.0 - smoothstep(WORLD * 0.5 - 2.5, WORLD * 0.5, max(a.x, max(a.y, a.z))); }
`;

const FIELD_READ = `
uniform sampler2D uField;
const float N = ${View.FIELD}.0, TILES = ${View.TILES}.0;
// Attraction that each of the up to four colors feels here
vec4 field(vec3 p) {
    vec3 at = clamp((p / WORLD + 0.5) * N, 0.5, N - 0.5);
    float z = at.z - 0.5, below = floor(z), above = min(below + 1.0, N - 1.0);
    vec2 a = vec2(mod(below, TILES), floor(below / TILES)), b = vec2(mod(above, TILES), floor(above / TILES));
    return mix(textureLod(uField, (a * N + at.xy) / (N * TILES), 0.0), textureLod(uField, (b * N + at.xy) / (N * TILES), 0.0), z - below);
}
`;

const SCREEN_VS = `
out vec2 uv;
void main() { uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;

// Every particle adds its attraction to the slices of the field around it. The slope of the field is the engine's force
const FIELD_VS = COMMON + `
uniform int uSlices;
uniform mat4 uRules;
out vec2 at;
flat out vec3 center;
flat out float slice;
flat out vec4 rule;
const float N = ${View.FIELD}.0, TILES = ${View.TILES}.0;
void main() {
    int who = gl_InstanceID / uSlices;
    center = (drawnPlace(who) / WORLD + 0.5) * N;
    slice = floor(center.z) + float(gl_InstanceID % uSlices - uSlices / 2);
    float wide = uReach / WORLD * N;
    at = clamp(center.xy + (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * wide, 0.0, N);
    rule = uRules[int(placeAndType(who).w)];
    vec2 tile = vec2(mod(slice, TILES), floor(slice / TILES));
    bool hidden = slice < 0.0 || slice >= N || abs(slice + 0.5 - center.z) > wide;
    gl_Position = hidden ? vec4(2.0, 2.0, 2.0, 1.0) : vec4((tile * N + at) / (N * TILES) * 2.0 - 1.0, 0.0, 1.0);
}`;
const FIELD_FS = `
in vec2 at;
flat in vec3 center;
flat in float slice;
flat in vec4 rule;
uniform float uReach;
out vec4 color;
const float N = ${View.FIELD}.0, WORLD = ${Sim.WORLD}.0, CORE = ${Sim.CORE};
void main() {
    float d = distance(vec3(at, slice + 0.5), center) * WORLD / N;
    if (d >= uReach) discard;
    color = rule * (1.0 / max(d, CORE) - 1.0 / uReach) / (1.0 / CORE - 1.0 / uReach);
}`;

const HAZE_FS = COMMON + FIELD_READ + `
in vec2 uv;
out vec4 color;
uniform vec3 uHazeColor;
void main() {
    vec3 ray = normalize(transpose(mat3(view)) * vec3((uv * 2.0 - 1.0) / vec2(projection[0][0], projection[1][1]), -1.0));
    vec3 a = (-WORLD * 0.5 - viewPos) / ray, b = (WORLD * 0.5 - viewPos) / ray, low = min(a, b), high = max(a, b);
    float from = max(max(low.x, low.y), max(low.z, 0.0)), to = min(min(high.x, high.y), min(high.z, 45.0)), glow = 0.0;
    float size = 45.0 / 64.0, t = from + size * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    for (int i = 0; i < 64 && t < to; ++i, t += size) {
        float s = min(length(field(viewPos + ray * t)) / sqrt(float(TYPES)) / 18.056, 1.5);
        glow += s * s * s * size * (1.0 - t / 45.0);
    }
    color = vec4(glow * uHazeColor * 0.281, 1.0);
}`;

const PARTICLE_VS = COMMON + `
flat out vec3 color;
void main() {
    vec3 p = drawnPlace(gl_VertexID);
    vec4 c = view * vec4(p, 1.0);
    float across = 0.1 * 0.442 * projection[1][1] * uViewport.y / max(-c.z, 1e-4);
    vec3 own = typeColor(placeAndType(gl_VertexID).w, 0.75);
    color = own * own * 0.982 * min(across * across / 9.0, 1.0) * smoothstep(2.0, 6.0, -c.z) * inside(p);
    gl_Position = projection * c;
    gl_PointSize = clamp(across, 3.0, 60.0);
}`;
const PARTICLE_FS = `
flat in vec3 color;
out vec4 result;
void main() {
    float r = length(gl_PointCoord * 2.0 - 1.0);
    if (r > 1.0) discard;
    result = vec4(color * (1.0 - r) * (1.0 - r) + dot(color, vec3(0.33)) * exp(-r * r * 30.0), 1.0);
}`;

const THREAD_VS = COMMON + FIELD_READ + `
out vec2 at;
flat out float bright, phase;
flat out vec3 threadColor, tipColor;
uniform vec3 uThread, uTip;
const int PARTS = ${View.PARTS};
float hash(int n) { uint x = uint(n) * 747796405u + 2891336453u; x = ((x >> ((x >> 28) + 4u)) ^ x) * 277803737u; return float((x >> 22) ^ x) / 4294967295.0; }
vec3 slope(vec3 p, int t) {
    const float h = 0.35; const vec2 k = vec2(1, -1);
    return (k.xyy * field(p + h * k.xyy)[t] + k.yyx * field(p + h * k.yyx)[t] + k.yxy * field(p + h * k.yxy)[t] + k.xxx * field(p + h * k.xxx)[t]) / (4.0 * h);
}
vec3 wave(vec3 p, float shift) {
    float t = uTime * 2.428;
    return sin(p.yzx * 2.3 + shift + t * vec3(1.0, 1.3, 0.8)) + 0.5 * sin(p.zxy * 5.1 - t * 1.7 + shift) + 0.25 * sin(p * 11.0 + t * 3.1 - shift);
}
void main() {
    int who = gl_InstanceID, end = gl_VertexID / 2;
    float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
    int t = int(placeAndType(who).w);
    vec3 p = drawnPlace(who);
    float own = hash(who * 2 + 900001) * 40.0, wavy = hash(who * 2 + 1) * 40.0, far = distance(p, viewPos);
    float strength = smoothstep(0.3, 5.274, abs(field(p)[t]));
    phase = own;
    bright = strength * (1.0 - 0.642 * (0.5 + 0.5 * sin(uTime * 7.0 + own * 9.0) * sin(uTime * 4.3 + own * 5.0))) * inside(p);
    // In a crowd and far away only some of the threads are drawn. Each has its own random number, so it fades instead of flickering
    float keep = pow(min(10.0 / max(velocityAndCrowd(who).w, 1.0), 1.0), 0.305) * mix(0.35, 1.0, 1.0 - smoothstep(15.0, 50.0, far));
    bright *= smoothstep(0.0, 0.12, keep - hash(who + 330007) * 0.98 + 0.02) * mix(0.185, 1.0, 1.0 - smoothstep(12.0, 55.0, far)) * smoothstep(2.5, 8.0, far);
    at = vec2(0.0); threadColor = tipColor = vec3(0.0);
    if (bright < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

    float z = hash(who * 3 + 70001) * 2.0 - 1.0, turn = hash(who * 3 + 70002) * 6.2831853;
    vec3 dir = vec3(sqrt(1.0 - z * z) * vec2(cos(turn), sin(turn)), z), now = p, before = p;
    float len = 1.663 * mix(0.45, 1.0, strength) * mix(0.7, 1.1, hash(who + 500001)) / float(PARTS);
    for (int s = 0; s <= end; ++s) {
        dir = normalize(dir * 1.8 - slope(now, t) * 0.3 + wave(now, wavy) * 0.363 * 0.5);
        before = now; now += dir * len;
    }
    float along = float(end) / float(PARTS), away = distance(before, viewPos), pixel = 2.0 * away / (projection[1][1] * uViewport.y);
    float wide = 0.052 * mix(1.0, 0.45, along) * mix(0.6, 1.0, strength) * (1.0 + 2.2 * smoothstep(0.86, 0.95, along)), drawn = max(wide, pixel * 1.5);
    vec3 across = cross(dir, viewPos - before), color = typeColor(float(t), 0.85);
    at = vec2(along, side);
    bright *= smoothstep(1.0, 4.0, away) * pow(wide / drawn, 0.6);
    threadColor = mix(uThread, color * color, 0.34); tipColor = mix(uTip, color * color, 0.506);
    gl_Position = projection * view * vec4(before + across / max(length(across), 1e-6) * side * drawn, 1.0);
}`;
const THREAD_FS = `
in vec2 at;
flat in float bright, phase;
flat in vec3 threadColor, tipColor;
uniform float uTime;
out vec4 result;
void main() {
    float d = abs(at.y), sheath = (1.0 - d * d) * (1.0 - d * d), core = exp(-d * d * 28.0), end = smoothstep(0.55, 0.95, at.x);
    vec3 c = mix(threadColor, tipColor, end) * (sheath * 0.407 + core * 0.5) + mix(vec3(0.62, 0.68, 1.0), tipColor, end) * core * 1.6 * (1.0 - 0.75 * at.x);
    float ball = length(vec2((at.x - 0.94) / 0.06, at.y));
    c += tipColor * 1.6 * exp(-ball * ball * 4.0) * 0.7;
    float run = fract(at.x * 0.8 - uTime * 0.5 + phase);
    c *= 1.0 + 1.2 * (1.0 - smoothstep(0.0, 0.12, abs(run - 0.5))) * 1.5;
    result = vec4(c * bright * 0.27 * (1.0 - smoothstep(0.95, 1.0, at.x)), 1.0);
}`;

const PULL_VS = COMMON + `
layout(location = 0) in vec4 about;      // particle, neighbour, force, fade
layout(location = 1) in vec4 bend;       // offset, one-sidedness
out vec2 at;
flat out float bright, strength, share;
out vec3 color;
const int PARTS = ${View.PULL_PARTS};
float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
// First along the common arm, then to the neighbour. It swings around that line, but starts and ends exactly at the two particles
vec3 place(vec3 a, vec3 b, vec3 c, float t) {
    vec3 q = mix(a, b, 0.6), ab = mix(a, q, t), bc = mix(q, b, t), cd = mix(b, c, t), p = mix(mix(ab, bc, t), mix(bc, cd, t), t);
    vec3 way = normalize(c - a), u = normalize(cross(way, abs(way.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), v = cross(way, u);
    float seed = hash(about.x * 0.137 + about.y * 0.311) * 40.0, now = uTime * 0.8, swing = sin(3.14159265 * t) * 0.16 * 0.35;
    return p + swing * (u * (sin(t * 5.0 + seed + now) + 0.4 * sin(t * 12.0 - now * 1.7 + seed * 3.0)) + v * (cos(t * 4.3 + seed * 1.7 - now * 0.8) + 0.4 * cos(t * 11.0 + now * 1.3 + seed)));
}
void main() {
    int me = int(about.x), other = int(about.y);
    float t = float(gl_VertexID / 2) / float(PARTS), side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
    vec3 a = drawnPlace(me), way = drawnPlace(other) - a;
    way -= WORLD * round(way / WORLD);
    vec3 b = a + bend.xyz, c = a + way, p = place(a, b, c, t), along = place(a, b, c, min(t + 0.02, 1.0)) - place(a, b, c, max(t - 0.02, 0.0)), sideways = cross(along, viewPos - p);
    strength = about.z; share = bend.w;
    float away = distance(p, viewPos), home = distance(a, viewPos), pixel = 2.0 * away / (projection[1][1] * uViewport.y), thick = 0.045 * sqrt(min(strength, 4.0));
    float drawn = max(thick * (0.55 + 1.8 * share * smoothstep(0.8, 0.93, t)), pixel * 1.5);
    at = vec2(t, side);
    bright = about.w * min(strength, 4.0) * pow(min(thick / (pixel * 1.5), 1.0), 0.6) * mix(0.105, 1.0, 1.0 - smoothstep(12.0, 55.0, home)) * smoothstep(2.0, 7.0, home) * inside(a) * inside(c);
    vec3 mine = typeColor(placeAndType(me).w, 0.8), theirs = typeColor(placeAndType(other).w, 0.8);
    color = mix(mine * mine, theirs * theirs, smoothstep(0.25, 0.75, t));
    gl_Position = projection * view * vec4(p + sideways / max(length(sideways), 1e-9) * side * drawn, 1.0);
}`;
const PULL_FS = `
in vec2 at;
flat in float bright, strength, share;
in vec3 color;
uniform float uTime;
out vec4 result;
void main() {
    float d2 = at.y * at.y, sheath = (1.0 - d2) * (1.0 - d2), core = exp(-d2 * 28.0);
    vec3 c = color * (sheath * 0.35 + core * 0.7) + mix(vec3(0.7, 0.75, 1.0), color, 0.5) * core * 1.165 * 0.7;
    // Pulses run the way the particle is pulled, faster for a stronger force
    float run = fract(at.x * 0.7 - uTime * 0.8 * strength);
    c *= 0.75 + 2.5 * (1.0 - smoothstep(0.0, 0.1, abs(run - 0.5)));
    float ball = length(vec2((at.x - 0.93) / 0.07, at.y));
    c = c * (1.0 - smoothstep(0.9, 1.0, at.x)) + vec3(1.0, 0.95, 0.8) * share * 5.0 * exp(-ball * ball * 4.0);
    result = vec4(c * bright * 2.484, 1.0);
}`;

// Flakes that are slowed down by the air, sink and turn. Whenever one faces the camera, it flashes
const GLITTER_VS = COMMON + `
layout(location = 0) in vec4 from;      // place, time
layout(location = 1) in vec4 speed;     // velocity, type + random number
uniform float uNow;
flat out vec3 color;
flat out float flash;
float hash(float n) { return fract(sin(n * 78.233) * 43758.5453); }
void main() {
    float age = uNow - from.w, own = fract(speed.w), life = 1.4 + 2.2 * hash(own + 0.31), left = 1.0 - age / life;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; color = vec3(0.0); flash = 0.0;
    if (age < 0.0 || left <= 0.0) return;
    vec3 p = from.xyz + speed.xyz * (1.0 - exp(-1.7 * age)) / 1.7 - vec3(0.0, 0.35 * age * age, 0.0);
    p += 0.12 * age * sin(age * (2.0 + 3.0 * own) + vec3(0.0, 2.1, 4.2) + own * 40.0);
    flash = pow(abs(sin(age * mix(3.0, 9.0, hash(own + 0.77)) + own * 60.0)), 14.0);
    vec4 c = view * vec4(p, 1.0);
    float wide = mix(0.018, 0.045, hash(own + 0.11)) * (0.8 + 2.0 * flash) * projection[1][1] * uViewport.y / max(-c.z, 0.1);
    vec3 mine = typeColor(floor(speed.w), 0.85);
    color = mix(mine * mine, vec3(1.0, 0.97, 0.9), 0.45 * flash) * (0.5 + 8.0 * flash) * smoothstep(0.0, 0.35, left) * min(wide * wide / 5.0, 1.0) * smoothstep(0.5, 2.0, -c.z);
    gl_Position = projection * c;
    gl_PointSize = clamp(wide, 2.5, 32.0);
}`;
const GLITTER_FS = `
flat in vec3 color;
flat in float flash;
out vec4 result;
void main() {
    vec2 p = abs(gl_PointCoord * 2.0 - 1.0);
    float r = length(p), flake = exp(-r * r * 9.0), star = exp(-p.x * p.y * 110.0) * max(1.0 - r, 0.0);
    if (r > 1.0) discard;
    result = vec4(color * (flake + 0.8 * flash * star), 1.0);
}`;

const DOWN_FS = `
in vec2 uv;
uniform sampler2D uImage;
uniform vec2 uTexel;
uniform int uFirst;
out vec4 color;
void main() {
    vec3 c = texture(uImage, uv).rgb * 4.0;
    for (int i = 0; i < 4; ++i) c += texture(uImage, uv + uTexel * vec2(i % 2 == 0 ? -1 : 1, i < 2 ? -1 : 1)).rgb;
    c /= 8.0;
    if (uFirst == 1) { c = min(c, vec3(50.0)); c *= smoothstep(0.86, 1.36, max(c.r, max(c.g, c.b))); }
    color = vec4(c, 1.0);
}`;
const UP_FS = `
in vec2 uv;
uniform sampler2D uImage;
uniform vec2 uTexel;
out vec4 color;
void main() {
    vec3 c = vec3(0.0);
    for (int x = -1; x <= 1; ++x) for (int y = -1; y <= 1; ++y) c += texture(uImage, uv + uTexel * vec2(x, y)).rgb * float((2 - abs(x)) * (2 - abs(y)));
    color = vec4(c / 16.0 * 0.8, 1.0);
}`;
const POST_FS = `
in vec2 uv;
uniform sampler2D uImage, uGlow, uHaze;
out vec4 color;
float noise(vec2 pixel) { return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715)))); }
void main() {
    vec3 c = texture(uImage, uv).rgb + texture(uGlow, uv).rgb * 0.053 + texture(uHaze, uv).rgb;
    // Between compressing each color (turns white) and all together (stays colored)
    float most = max(max(c.r, max(c.g, c.b)), 1e-5);
    c = mix(1.0 - exp(-c * 2.92), c / most * (1.0 - exp(-most * 2.92)), 0.661);
    color = vec4(pow(c, vec3(1.0 / 2.2)) + (noise(gl_FragCoord.xy + 7.0) - 0.5) / 255.0, 1.0);
}`;
