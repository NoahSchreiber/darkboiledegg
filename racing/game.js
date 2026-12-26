// Port of controlHub.py, userInputs.py and soundStuff.py
const BOTTLES = [[-1198, 996], [-1313, 674], [-1632, 537], [-622, 163], [-985, -459], [-586, 107]];
const COINS = [[475, -26], [475, -52], [475, -75], [1100, -47], [1110, 254], [984, 810], [-1607, 157], [-1150, -63], [-1250, -63],
  [-1040, -63], [-641, -97], [-160, 819], [-1188, -481], [-855, -778], [-623, -660], [-398, -576], [-82, -704], [210, -595],
  [927, -536], [326, -431], [-711, 683]];
const STAR = { x: 10, y: 0.5, z: 0 };
const LAPS = 2, MIN_LAP_TIME = 35, SPIN = 17.2; // SPIN in radians per second
const MAPS = {
  race: { ground: 'tack_v3', borders: ['pathLineRight', 'pathLineLeft'], models: ['car1', 'tire1', 'tempometerOverlay', 'arrowOverlay', 'bottle', 'retro_star', 'coin'] },
  drift: { ground: 'driftTrack', borders: ['driftPathLine'], models: ['car1', 'tire1', 'tempometerOverlay', 'arrowOverlay'] },
};
const KEYS = {
  KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake', KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right', Space: 'boost',
};

const $ = (id) => document.getElementById(id);
const menu = $('menu'), hud = $('hud'), message = $('message'), touch = $('touch');
const buttons = [...document.querySelectorAll('[data-map]')];
const pressed = new Set();
let view, world, game = null, playing = false, loading = false;

// ---- sound ----
const sound = {
  buffers: {}, loops: {}, sources: new Set(),
  start() {
    if (this.context) return this.context.resume();
    this.context = new AudioContext();
    for (const name of ['wind', 'star', 'coin', 'drinking', 'siren', 'siren2', 'win']) {
      get(`racing/${name}.mp3`).then((r) => r.arrayBuffer()).then((data) => this.context.decodeAudioData(data)).then((buffer) => {
        this.buffers[name] = buffer;
        if (name === 'wind' || name === 'star') this.loops[name] = this.play(name, 0, true);
      }).catch((error) => console.warn('sound', name, error));
    }
  },
  play(name, volume, loop = false) {
    if (!this.buffers[name]) return null;
    const source = this.context.createBufferSource(), gain = this.context.createGain();
    source.buffer = this.buffers[name];
    source.loop = loop;
    gain.gain.value = volume;
    source.connect(gain).connect(this.context.destination);
    source.start();
    if (!loop) {
      this.sources.add(source);
      source.onended = () => this.sources.delete(source);
    }
    return gain.gain;
  },
  level(name, volume) {
    if (this.loops[name]) this.loops[name].setTargetAtTime(volume, this.context.currentTime, 0.05);
  },
  quiet() {
    for (const name in this.loops) this.level(name, 0);
    for (const source of this.sources) source.stop();
  },
};

// ---- game ----
const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;

async function newGame(name) {
  const map = MAPS[name];
  const names = [map.ground, ...map.models];
  const loaded = await Promise.all(names.map((model) => view.model(model, world.models[model])));
  const race = name === 'race';
  return {
    name, race, car: new Car(), ground: loaded[0],
    models: Object.fromEntries(names.map((model, i) => [model, loaded[i]])),
    borders: map.borders.map((border) => new Border(world.paths[border])),
    coins: race ? COINS.map(([x, z]) => ({ x, y: 0, z })) : [],
    bottles: race ? BOTTLES.map(([x, z]) => ({ x, y: 0, z })) : [],
    front: [1, 0, 0], time: 0, carTime: 0, gameTime: 0,
    started: false, lapTime: 0, laps: [], over: 0,
  };
}

function readInput(car) {
  for (const key in car.input) car.input[key] = pressed.has(key);
}

function end(text) {
  game.over = 2.5; // seconds until the menu opens
  game.result = text;
  for (const key in game.car.input) game.car.input[key] = false;
}

// takes the touched things out of the list
function collect(things, action) {
  for (let i = things.length - 1; i >= 0; i--) {
    if (touches(game.car, things[i], 4.2, 6, 4.2)) { things.splice(i, 1); action(); }
  }
}

function gameStep() {
  const { car, borders } = game;
  if (game.race && !game.over) {
    collect(game.coins, () => { car.coins++; sound.play('coin', 0.25); });
    collect(game.bottles, () => {
      car.drunk++;
      sound.play('drinking', 0.25);
      if (car.drunk === 3) {
        sound.play('siren', 0.25);
        sound.play('siren2', 0.25);
        end('GAME OVER\nThree whiskeys are too many.');
      }
    });
    if (!game.over && touches(car, STAR, 20, 10, 20)) {
      if (!game.started) game.started = true;
      else if (game.lapTime > MIN_LAP_TIME) finishLap();
    }
  }
  const { x, z } = car;
  for (const border of borders) border.push(car, x, z);
}

function finishLap() {
  game.laps.push(game.lapTime);
  game.lapTime = 0;
  if (game.laps.length < LAPS) return;
  sound.play('win', 0.5);
  const { car, laps } = game;
  end(`FINISH! Total time ${formatTime(laps.reduce((a, b) => a + b))}\n` + laps.map((lap, i) => `Lap ${i + 1}: ${formatTime(lap)}`).join('\n')
    + `\nCoins: ${car.coins} of ${COINS.length}` + (car.drunk ? `\nWhiskeys: ${car.drunk}` : ''));
}

function update(dt) {
  const { car } = game;
  game.time += dt;
  game.carTime += dt;
  game.gameTime += dt;
  car.gameTime = game.time;
  if (!game.over) readInput(car);
  for (; game.carTime >= CAR_STEP; game.carTime -= CAR_STEP) car.step();
  for (; game.gameTime >= GAME_STEP; game.gameTime -= GAME_STEP) gameStep();
  if (game.started && !game.over) game.lapTime += dt;

  sound.level('wind', Math.min(1, car.speed / 200 + 0.05) * (car.speed > 0.2));
  sound.level('star', game.race ? Math.min(1, 1 / Math.hypot(car.x - STAR.x, car.y - STAR.y, car.z - STAR.z)) : 0);
  if (game.over && (game.over -= dt) <= 0) {
    message.textContent = game.result;
    openMenu();
  }
}

function draw(dt) {
  const { car, models } = game, speed = car.speed;
  // the camera looks where the car moves to and sits behind where it points to
  const moving = speed > 0.5, blend = 1 - 0.9 ** (dt * 300);
  const heading = moving ? [car.vx / speed, 0, car.vz / speed] : [car.dx, 0, car.dz];
  game.front = game.front.map((value, i) => value + (heading[i] - value) * blend);
  if (Math.hypot(game.front[0], game.front[2]) < 0.05) game.front = heading;
  const back = 6 + Math.min(300, Math.sqrt(speed));

  const yaw = radians(car.rotation) + car.angularVelocity * DRIFT, spin = game.time * SPIN;
  const objects = [[game.ground, place(0, 0, 0)], [models.car1, place(car.x, car.y, car.z, yaw)]];
  for (const wheel of car.wheels) {
    objects.push([models.tire1, place(car.x + wheel.rx, car.y, car.z + wheel.rz, yaw + (wheel.front ? car.steeringAngle * 1.1 : 0), car.roll)]);
  }
  if (game.race) objects.push([models.retro_star, place(STAR.x, STAR.y, STAR.z, spin)]);
  for (const coin of game.coins) objects.push([models.coin, place(coin.x, coin.y, coin.z, spin)]);
  for (const bottle of game.bottles) objects.push([models.bottle, place(bottle.x, bottle.y, bottle.z)]);

  view.render({
    eye: [car.x - car.dx * back, car.y + 3, car.z - car.dz * back], forward: game.front, viewPos: [car.x, car.y, car.z],
    objects, dial: models.tempometerOverlay, arrow: models.arrowOverlay, speed, time: game.time, drunk: car.drunk,
  });
  if (game.race) {
    hud.textContent = `Lap ${Math.min(game.laps.length + 1, LAPS)}/${LAPS}  ${formatTime(game.lapTime)}\nCoins ${car.coins}/${COINS.length}`
      + (car.drunk ? `\nWhiskeys ${car.drunk}` : '');
  }
}

// ---- menu and input ----
function openMenu() {
  playing = false;
  pressed.clear();
  sound.quiet();
  menu.hidden = false;
  hud.hidden = touch.hidden = true;
}

async function play(name) {
  if (loading) return;
  loading = true;
  buttons.forEach((button) => { button.disabled = true; });
  message.textContent = 'Loading...';
  try {
    sound.start();
    sound.quiet();
    game = await newGame(name);
    message.textContent = '';
    menu.hidden = true;
    hud.hidden = !game.race;
    touch.hidden = !matchMedia('(pointer: coarse)').matches;
    document.activeElement?.blur();
    playing = true;
  } catch (error) {
    fail(error);
  }
  buttons.forEach((button) => { button.disabled = false; });
  loading = false;
}

function fail(error) {
  console.error(error);
  message.textContent = 'Could not load the game: ' + error.message;
}

buttons.forEach((button) => button.addEventListener('click', () => play(button.dataset.map)));
window.addEventListener('keydown', (e) => {
  if (!playing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (KEYS[e.code]) { e.preventDefault(); pressed.add(KEYS[e.code]); }
  else if (e.code === 'Escape') { message.textContent = ''; openMenu(); }
  else if (e.code === 'KeyR' && !e.repeat) play(game.name);
});
window.addEventListener('keyup', (e) => pressed.delete(KEYS[e.code]));
window.addEventListener('blur', () => pressed.clear());
for (const button of touch.querySelectorAll('button')) {
  button.addEventListener('pointerdown', (e) => { e.preventDefault(); pressed.add(button.dataset.key); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(type, () => pressed.delete(button.dataset.key));
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

async function start() {
  message.textContent = 'Loading...';
  view = new View($('game'));
  [world] = await Promise.all([get('racing/world.json').then((r) => r.json()), view.loadSky()]);
  game = await newGame('race');
  message.textContent = '';
  buttons.forEach((button) => { button.disabled = false; });

  let last = performance.now();
  requestAnimationFrame(function frame(now) {
    const dt = Math.max(0, Math.min((now - last) / 1000, 0.1));
    last = now;
    if (playing) update(dt);
    draw(dt);
    requestAnimationFrame(frame);
  });
}
start().catch(fail);
