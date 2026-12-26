// Port of gameRenderers.py: scene -> resolve -> horizontal blur -> final image with bloom, lines and speedometer
const QUAD_VERTEX = `#version 300 es
  out vec2 uv;
  void main() {
    uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  }`;

const SCENE_VERTEX = `#version 300 es
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aNormal;
  layout(location = 2) in vec2 aTexCoords;
  uniform mat4 model, view, projection;
  out vec2 uv;
  out vec3 normal, position;
  void main() {
    position = vec3(model * vec4(aPos, 1.0));
    normal = mat3(model) * aNormal;
    uv = aTexCoords;
    gl_Position = projection * view * vec4(position, 1.0);
  }`;

const SCENE_FRAGMENT = `#version 300 es
  precision highp float;
  uniform sampler2D diffuseTexture;
  uniform samplerCube cubeMap;
  uniform vec3 viewPos;
  in vec2 uv;
  in vec3 normal, position;
  out vec4 color;
  void main() {
    vec3 result = texture(diffuseTexture, uv).rgb * 0.8;
    float distanceToCamera = length(position - viewPos);
    vec3 reflective = texture(cubeMap, reflect(normalize(position - viewPos), normalize(normal))).rgb;

    // reflections get stronger with the distance, pink fog on top
    float reflectionDensity = 0.01 * clamp(distanceToCamera / 500.0, 0.0, 1.0);
    float reflection = (1.0 - length(result)) * (1.0 - exp(-reflectionDensity * distanceToCamera));
    float fogDensity = 0.01 * clamp((distanceToCamera - 10.0) / 49990.0, 0.0, 1.0);
    float fog = 1.0 - exp(-fogDensity * distanceToCamera);
    result = mix(result, reflective, reflection * 0.5);
    result = mix(result, vec3(fog, 0.0, fog), fog);
    color = vec4(result, 1.0);
  }`;

const SKY_FRAGMENT = `#version 300 es
  precision highp float;
  uniform samplerCube cubeMap;
  uniform mat3 toWorld;
  uniform vec2 size;
  in vec2 uv;
  out vec4 color;
  void main() { color = vec4(texture(cubeMap, toWorld * vec3((uv * 2.0 - 1.0) * size, -1.0)).rgb, 1.0); }`;

const OVERLAY_FRAGMENT = `#version 300 es
  precision highp float;
  uniform sampler2D diffuseTexture;
  in vec2 uv;
  in vec3 normal, position;
  out vec4 color;
  void main() {
    color = texture(diffuseTexture, uv);
    if (color.a < 0.9) discard;
  }`;

const BLUR_FRAGMENT = `#version 300 es
  precision highp float;
  uniform sampler2D scene;
  in vec2 uv;
  out vec4 color;
  void main() {
    float offset = 1.0 / float(textureSize(scene, 0).x);
    vec3 result = texture(scene, uv).rgb;
    for (int i = 1; i < 15; i++) {
      float weight = exp(-4.0 * float(i * i) / 225.0);
      vec3 a = texture(scene, uv + vec2(offset * float(i), 0.0)).rgb;
      vec3 b = texture(scene, uv - vec2(offset * float(i), 0.0)).rgb;
      result += (a * a + b * b) * weight;
    }
    color = vec4(result, 1.0);
  }`;

const FINAL_FRAGMENT = `#version 300 es
  precision highp float;
  uniform sampler2D scene, bloom, overlay;
  uniform float time, drunk;
  in vec2 uv;
  out vec4 color;
  void main() {
    vec3 image = texture(scene, uv).rgb;
    float height = float(textureSize(bloom, 0).y);
    vec3 blur = texture(bloom, uv).rgb;
    for (int i = 1; i < 15; i++) {
      float weight = exp(-4.0 * float(i * i) / 225.0);
      vec2 offset = vec2(0.0, float(i) / height);
      blur += (texture(bloom, uv + offset).rgb + texture(bloom, uv - offset).rgb) * weight;
    }
    blur /= 225.0;

    const vec3 LUMINANCE = vec3(0.2126, 0.7152, 0.0722);
    float brightBlur = dot(blur, LUMINANCE), brightImage = dot(image, LUMINANCE);
    vec3 highlight = (blur + brightBlur) * (image + brightImage) * (image + brightImage);
    vec3 result = tanh((image + drunk * drunk * blur + highlight) * (1.0 - brightBlur));

    vec3 over = texture(overlay, uv).rgb;
    if (over != vec3(0.0)) result = over;

    // moving lines
    if ((int(time * 10.0 + uv.y * height) / 8) % 2 == 0) result += blur * 1.1;

    // chromatic aberration of the speedometer
    vec2 shift = (uv - 0.5) * 0.02 * length(uv - 0.5);
    result += vec3(texture(overlay, uv - shift).r, over.g, texture(overlay, uv + shift).b);
    color = vec4(pow(max(result, 0.0), vec3(1.0 / 2.2)), 1.0);
  }`;

// ---- matrices (column major) ----
function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
}
// move, then turn around y, then around x
function place(x, y, z, yaw = 0, roll = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(roll), b = Math.sin(roll);
  return [c, 0, -s, 0, s * b, a, c * b, 0, s * a, -b, c * a, 0, x, y, z, 1];
}
function lookAlong(eye, forward) {
  const length = Math.hypot(...forward), f = forward.map((v) => v / length);
  const side = Math.hypot(f[0], f[2]);
  const r = [-f[2] / side, 0, f[0] / side];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const dot = (a) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
  return {
    view: [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r), -dot(u), dot(f), 1],
    toWorld: [...r, ...u, -f[0], -f[1], -f[2]],
  };
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(url + ': ' + response.status);
  return response;
}

class View {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This game needs WebGL 2.');
    this.format = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float') ? gl.RGBA16F : gl.RGBA8;
    this.samples = Math.min(4, gl.getInternalformatParameter(gl.RENDERBUFFER, this.format, gl.SAMPLES)[0] || 0);
    this.scene = this.program(SCENE_VERTEX, SCENE_FRAGMENT);
    this.sky = this.program(QUAD_VERTEX, SKY_FRAGMENT);
    this.overlay = this.program(SCENE_VERTEX, OVERLAY_FRAGMENT);
    this.blur = this.program(QUAD_VERTEX, BLUR_FRAGMENT);
    this.final = this.program(QUAD_VERTEX, FINAL_FRAGMENT);
    this.quad = gl.createVertexArray();
    this.textures = new Map();
    this.models = new Map();
    this.width = this.height = 0;
  }

  program(vertex, fragment) {
    const gl = this.gl, program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    const at = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(program, i);
      at[name] = gl.getUniformLocation(program, name);
    }
    return { program, at };
  }

  async image(name) {
    const image = new Image();
    image.src = 'racing/' + name;
    await image.decode();
    return image;
  }

  texture(name) {
    if (!this.textures.has(name)) {
      this.textures.set(name, this.image(name).then((image) => {
        const gl = this.gl, texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
        return texture;
      }));
    }
    return this.textures.get(name);
  }

  async loadSky() {
    const images = await Promise.all(['px', 'nx', 'py', 'ny', 'pz', 'nz'].map((name) => this.image(name + '.jpg')));
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    images.forEach((image, i) => gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image));
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, p, gl.CLAMP_TO_EDGE);
  }

  model(name, info) {
    if (!this.models.has(name)) this.models.set(name, this.loadModel(name, info));
    return this.models.get(name);
  }

  async loadModel(name, info) {
    const [data, ...textures] = await Promise.all([
      get(`racing/${name}.bin.gz`).then((r) => new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()),
      ...info.parts.map((part) => this.texture(part.texture)),
    ]);
    const gl = this.gl, vao = gl.createVertexArray(), vertexBytes = info.vertices * 28;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(data, 0, vertexBytes), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(data, vertexBytes), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.vertexAttribPointer(1, 3, gl.SHORT, true, 28, 12);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 28, 20);
    for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i);
    gl.bindVertexArray(null);
    return { vao, parts: info.parts.map((part, i) => ({ ...part, texture: textures[i] })) };
  }

  target(width, height) {
    const gl = this.gl, texture = gl.createTexture(), fbo = gl.createFramebuffer();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.format, width, height);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, fbo };
  }

  resize() {
    const gl = this.gl, { clientWidth, clientHeight } = this.canvas;
    const ratio = Math.min(devicePixelRatio, 1080 / Math.max(1, clientHeight));
    const width = Math.max(1, Math.round(clientWidth * ratio)), height = Math.max(1, Math.round(clientHeight * ratio));
    if (width === this.width && height === this.height) return;
    this.canvas.width = this.width = width;
    this.canvas.height = this.height = height;
    for (const { texture, fbo } of this.targets || []) { gl.deleteTexture(texture); gl.deleteFramebuffer(fbo); }
    this.targets = [this.target(width, height), this.target(width, height), this.target(width, height)];

    if (this.multisampled) {
      gl.deleteFramebuffer(this.multisampled);
      this.buffers.forEach((buffer) => gl.deleteRenderbuffer(buffer));
    }
    this.multisampled = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.multisampled);
    this.buffers = [[this.format, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]].map(([format, attachment]) => {
      const buffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
      return buffer;
    });
  }

  drawModel(shader, model, matrix) {
    const gl = this.gl;
    gl.bindVertexArray(model.vao);
    gl.uniformMatrix4fv(shader.at.model, false, matrix);
    for (const part of model.parts) {
      gl.bindTexture(gl.TEXTURE_2D, part.texture);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, part.first * 4);
    }
  }

  // speedometer in the lower right corner, always in 16:9 proportions
  overlayMatrix(x, y, angle, squeeze) {
    const c = Math.cos(angle) * 0.15, s = Math.sin(angle) * 0.15;
    return [c * squeeze, s, 0, 0, -s * squeeze, c, 0, 0, 0, 0, 0.15, 0, 1 - (1 - x) * squeeze, y, 0, 1];
  }

  bind(unit, texture) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
  }

  // objects: [[model, matrix], ...]
  render({ eye, forward, viewPos, objects, dial, arrow, speed, time, drunk }) {
    this.resize();
    const gl = this.gl, { width, height } = this, aspect = width / height;
    const [scene, bloom, over] = this.targets;
    const { view, toWorld } = lookAlong(eye, forward);
    const fov = Math.PI / 3, tan = Math.tan(fov / 2);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.multisampled);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.sky.program);
    gl.uniform1i(this.sky.at.cubeMap, 1);
    gl.uniformMatrix3fv(this.sky.at.toWorld, false, toWorld);
    gl.uniform2f(this.sky.at.size, tan * aspect, tan);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.scene.program);
    gl.uniform1i(this.scene.at.diffuseTexture, 0);
    gl.uniform1i(this.scene.at.cubeMap, 1);
    gl.uniformMatrix4fv(this.scene.at.projection, false, perspective(fov, aspect, 0.1, 2000));
    gl.uniformMatrix4fv(this.scene.at.view, false, view);
    gl.uniform3fv(this.scene.at.viewPos, viewPos);
    gl.activeTexture(gl.TEXTURE0);
    for (const [model, matrix] of objects) this.drawModel(this.scene, model, matrix);
    gl.disable(gl.DEPTH_TEST);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.multisampled);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scene.fbo);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);

    gl.bindFramebuffer(gl.FRAMEBUFFER, over.fbo);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.overlay.program);
    const identity = place(0, 0, 0), squeeze = (16 / 9) / aspect;
    gl.uniform1i(this.overlay.at.diffuseTexture, 0);
    gl.uniformMatrix4fv(this.overlay.at.projection, false, identity);
    gl.uniformMatrix4fv(this.overlay.at.view, false, identity);
    this.drawModel(this.overlay, dial, this.overlayMatrix(0.63, -0.55, 0, squeeze));
    const zero = Math.fround(Math.fround(-92 * 180 / Math.PI) * 180 / Math.PI);
    this.drawModel(this.overlay, arrow, this.overlayMatrix(0.62, -0.65, zero - speed / 3900 * 180 / Math.PI, squeeze));

    gl.bindVertexArray(this.quad);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloom.fbo);
    gl.useProgram(this.blur.program);
    this.bind(0, scene.texture);
    gl.uniform1i(this.blur.at.scene, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.final.program);
    this.bind(2, bloom.texture);
    this.bind(3, over.texture);
    gl.uniform1i(this.final.at.scene, 0);
    gl.uniform1i(this.final.at.bloom, 2);
    gl.uniform1i(this.final.at.overlay, 3);
    gl.uniform1f(this.final.at.time, time);
    gl.uniform1f(this.final.at.drunk, drunk);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // a texture must not be bound while it is drawn to
    for (const unit of [3, 2, 0]) this.bind(unit, null);
  }
}
