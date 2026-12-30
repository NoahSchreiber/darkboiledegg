// Click to look around, WASD to fly, space/shift for up/down, mouse wheel for speed.
// Touch: drag to look around, hold a second finger to fly forward.
const FOV = 70, SENSITIVITY = 0.1, SMOOTHING = 12;
const SPEED_MIN = 0.2, SPEED_MAX = 200, SCROLL_FACTOR = 1.15;
const SUN_SPEED = 0.0007;                       // As on the desktop
const TILE = 256;                               // The terrain is made in tiles, so the browser never hangs
const SLOW_FRAME = 24, FAST_FRAME = 18;         // Milliseconds. Between them, the resolution stays
const SCALE_MIN = 0.25, SCALE_MAX = 1;

const canvas = document.getElementById('view');
const info = document.getElementById('info');
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
const camera = { pos: [1, 14, 1], vel: [0, 0, 0], yaw: 90, pitch: -5, speed: 3 };
const quality = { scale: 0.4, ceiling: SCALE_MAX, time: 0, frames: 0 };
const keys = new Set(), fingers = new Map();
const touch = matchMedia('(pointer: coarse)').matches;
const rad = (degrees) => degrees * Math.PI / 180;
let sunTime = 300;

// ---- input ----
function look(dx, dy) {
  camera.yaw += dx * SENSITIVITY;
  camera.pitch = Math.max(-89, Math.min(89, camera.pitch - dy * SENSITIVITY));
}
canvas.addEventListener('click', async () => {
  if (touch || document.pointerLockElement === canvas) return;
  try { await canvas.requestPointerLock(); } catch { /* the next click tries again */ }
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === canvas) look(e.movementX, e.movementY);
});
canvas.addEventListener('pointerdown', (e) => {
  hideInfo();
  if (e.pointerType !== 'mouse') fingers.set(e.pointerId, [e.clientX, e.clientY]);
});
canvas.addEventListener('pointermove', (e) => {
  const last = fingers.get(e.pointerId);
  if (!last) return;
  if (e.pointerId === fingers.keys().next().value) look((last[0] - e.clientX) * 2, (last[1] - e.clientY) * 2);
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
});
for (const name of ['pointerup', 'pointercancel']) canvas.addEventListener(name, (e) => fingers.delete(e.pointerId));
window.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!e.deltaY || e.ctrlKey) return;
  // about 100 pixels are one wheel step, trackpads send many small ones
  const pixels = e.deltaMode === 0 ? e.deltaY : e.deltaY * 33;
  const steps = Math.max(-1, Math.min(1, pixels / 100));
  camera.speed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, camera.speed * SCROLL_FACTOR ** -steps));
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space') e.preventDefault();
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); fingers.clear(); });

let ready = false;
function hideInfo() {
  if (ready) info.classList.add('done');
}

function cameraAxes() {
  const cy = Math.cos(rad(camera.yaw)), sy = Math.sin(rad(camera.yaw));
  const cp = Math.cos(rad(camera.pitch)), sp = Math.sin(rad(camera.pitch));
  return { forward: [cy * cp, sp, sy * cp], right: [-sy, 0, cy], up: [-cy * sp, cp, -sy * sp] };
}

function moveCamera(dt, { forward, right }) {
  const ahead = (keys.has('KeyW') || fingers.size > 1 ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  const aside = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const rise = (keys.has('Space') ? 1 : 0) - (keys.has('ShiftLeft') ? 1 : 0);
  const blend = 1 - Math.exp(-SMOOTHING * dt);
  for (let i = 0; i < 3; i++) {
    const target = forward[i] * ahead + right[i] * aside + (i === 1 ? rise : 0);
    camera.vel[i] += (target * camera.speed - camera.vel[i]) * blend;
    camera.pos[i] += camera.vel[i] * dt;
  }
}

// ---- WebGL helpers ----
const nextFrame = () => new Promise(requestAnimationFrame);

// Big shaders take a while to compile. Waiting for them this way keeps the page alive
async function createProgram(source, defines = '') {
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const program = gl.createProgram();
  const shaders = [[gl.VERTEX_SHADER, FULLSCREEN], [gl.FRAGMENT_SHADER, '#version 300 es\n' + defines + source]];
  const compiled = shaders.map(([type, code]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  while (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) await nextFrame();
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(compiled.map((s) => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(program));
  }
  return program;
}

function filter(target, min, mag) {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag);
  for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(target, p, gl.CLAMP_TO_EDGE);
}

async function loadStars() {
  const images = await Promise.all(['px', 'nx', 'py', 'ny', 'pz', 'nz'].map(async (name) => {
    const image = new Image();
    image.src = 'planet/' + name + '.webp';
    await image.decode();
    return image;
  }));
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  images.forEach((image, i) => gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image));
  filter(gl.TEXTURE_CUBE_MAP, gl.LINEAR, gl.LINEAR);
}

// Draws the sunlight table into texture unit 1
async function makeSunlight() {
  const program = await createProgram(SUNLIGHT);
  const width = 64, height = 256;
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
  filter(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR);
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.useProgram(program);
  gl.uniform2f(gl.getUniformLocation(program, 'size'), width, height);
  gl.viewport(0, 0, width, height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.deleteFramebuffer(framebuffer);
  gl.deleteProgram(program);
}

// Draws the terrain heights into texture unit 0. Every mip level is made on its own, without grain
async function makeTerrain(size, levels, fullFloat) {
  const program = await createProgram(TERRAIN, fullFloat ? '' : '#define SPLIT_HEIGHT\n');
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
  gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, fullFloat ? gl.R32F : gl.RG16F, size, size);
  filter(gl.TEXTURE_CUBE_MAP, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);

  const tiles = [];
  for (let level = 0; level < levels; level++) {
    const width = size >> level;
    for (let face = 0; face < 6; face++) {
      for (let y = 0; y < width; y += TILE) for (let x = 0; x < width; x += TILE) tiles.push({ level, face, width, x, y });
    }
  }
  const framebuffer = gl.createFramebuffer();
  const faceAt = gl.getUniformLocation(program, 'face'), widthAt = gl.getUniformLocation(program, 'width');
  let perFrame = 1, last = await nextFrame();
  for (let done = 0; done < tiles.length;) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.useProgram(program);
    gl.enable(gl.SCISSOR_TEST);
    for (const tile of tiles.slice(done, done + perFrame)) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + tile.face, texture, tile.level);
      gl.viewport(0, 0, tile.width, tile.width);
      gl.scissor(tile.x, tile.y, TILE, TILE);
      gl.uniform1i(faceAt, tile.face);
      gl.uniform1i(widthAt, tile.width);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
    done += perFrame;
    info.textContent = 'making the planet ' + Math.min(100, Math.round(done / tiles.length * 100)) + '%';
    const now = await nextFrame();
    perFrame = now - last < 30 ? Math.min(perFrame + 1, 24) : Math.max(1, perFrame >> 1);
    last = now;
  }
  gl.deleteFramebuffer(framebuffer);
  gl.deleteProgram(program);
}

// ---- resolution follows the speed of the graphics card ----
function adaptQuality(ms) {
  if (ms > 500) return;                         // The tab was in the background
  quality.time += ms;
  quality.frames++;
  if (quality.time < 600) return;
  const average = quality.time / quality.frames;
  quality.time = quality.frames = 0;
  if (average > SLOW_FRAME && quality.scale > SCALE_MIN) {
    quality.ceiling = Math.max(SCALE_MIN, quality.scale * 0.95);   // Do not try this size again soon
    quality.scale = Math.max(SCALE_MIN, quality.scale * Math.max(0.6, Math.sqrt(SLOW_FRAME * 0.75 / average)));
  } else if (average < FAST_FRAME) {
    quality.ceiling = Math.min(SCALE_MAX, quality.ceiling * 1.005);
    quality.scale = Math.min(quality.ceiling, quality.scale * 1.15);
  }
}

async function start() {
  if (!gl) throw new Error('This page needs WebGL 2.');
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
    throw new Error('This graphics card can not draw the planet.');
  }
  gl.bindVertexArray(gl.createVertexArray());
  const fullFloat = !!(gl.getExtension('OES_texture_float_linear') && gl.getExtension('EXT_color_buffer_float'));
  const size = touch ? 1024 : 2048, levels = touch ? 3 : 4;

  // LEVEL_OFFSET: mip level 0 of a smaller terrain is as coarse as level 1 of the big one
  const planet = createProgram(PLANET, '#define LEVEL_OFFSET ' + (touch ? '1.0' : '0.0') + '\n');
  planet.catch(() => {});                       // Reported below
  await makeSunlight();
  await makeTerrain(size, levels, fullFloat);
  info.textContent = 'compiling shaders';
  const [program] = await Promise.all([planet, loadStars()]);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.useProgram(program);
  const at = Object.fromEntries(['viewPos', 'lightPos', 'camRight', 'camUp', 'camForward', 'time', 'terrain', 'sunlight', 'stars']
    .map((name) => [name, gl.getUniformLocation(program, name)]));
  gl.uniform1i(at.terrain, 0);
  gl.uniform1i(at.sunlight, 1);
  gl.uniform1i(at.stars, 2);

  let last = performance.now();
  function frame(now) {
    const ms = Math.max(0, now - last), dt = Math.min(ms / 1000, 0.1);
    last = now;
    sunTime += dt;
    adaptQuality(ms);
    const axes = cameraAxes();
    moveCamera(dt, axes);

    const ratio = Math.min(devicePixelRatio, 1.5) * quality.scale;
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    const tall = Math.tan(rad(FOV) / 2), wide = tall * width / height, angle = sunTime * SUN_SPEED;
    gl.uniform3fv(at.viewPos, camera.pos);
    gl.uniform3f(at.lightPos, 1500 * Math.sin(angle), 300 * Math.sin(angle), 1500 * Math.cos(angle));
    gl.uniform3fv(at.camForward, axes.forward);
    gl.uniform3fv(at.camRight, axes.right.map((v) => v * wide));
    gl.uniform3fv(at.camUp, axes.up.map((v) => v * tall));
    gl.uniform1f(at.time, sunTime);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  ready = true;
  info.textContent = touch
    ? 'drag to look around, hold a second finger to fly'
    : 'click to look around, WASD to fly, space/shift for up/down, mouse wheel for speed';
}

start().catch((error) => {
  console.error(error);
  info.textContent = error.message.length < 80 ? error.message : 'The planet could not be loaded on this graphics card.';
});
