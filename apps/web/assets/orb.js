"use strict";
// The ring of light behind the sign-in card. Plain WebGL, no library. It turns slowly, ripples while the pointer
// is over the card, sits still for reduced motion, and stops drawing whenever the sign-in screen is not showing.
(() => {
  const box = document.getElementById("g-orb");
  if (!box) return;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) return;
  box.append(canvas);

  const vert = `
    attribute vec2 position;
    varying vec2 vUv;
    void main() { vUv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }`;
  const frag = `
    precision highp float;
    uniform float iTime;
    uniform vec2 iResolution;
    uniform float hover;
    uniform float rot;
    varying vec2 vUv;

    vec3 hash33(vec3 p3) {
      p3 = fract(p3 * vec3(0.1031, 0.11369, 0.13787));
      p3 += dot(p3, p3.yxz + 19.19);
      return -1.0 + 2.0 * fract(vec3(p3.x + p3.y, p3.x + p3.z, p3.y + p3.z) * p3.zyx);
    }
    float snoise3(vec3 p) {
      const float K1 = 0.333333333;
      const float K2 = 0.166666667;
      vec3 i = floor(p + (p.x + p.y + p.z) * K1);
      vec3 d0 = p - (i - (i.x + i.y + i.z) * K2);
      vec3 e = step(vec3(0.0), d0 - d0.yzx);
      vec3 i1 = e * (1.0 - e.zxy);
      vec3 i2 = 1.0 - e.zxy * (1.0 - e);
      vec3 d1 = d0 - (i1 - K2);
      vec3 d2 = d0 - (i2 - K1);
      vec3 d3 = d0 - 0.5;
      vec4 h = max(0.6 - vec4(dot(d0, d0), dot(d1, d1), dot(d2, d2), dot(d3, d3)), 0.0);
      vec4 n = h * h * h * h * vec4(dot(d0, hash33(i)), dot(d1, hash33(i + i1)), dot(d2, hash33(i + i2)), dot(d3, hash33(i + 1.0)));
      return dot(vec4(31.316), n);
    }
    const vec3 color1 = vec3(0.611765, 0.262745, 0.996078);
    const vec3 color2 = vec3(0.298039, 0.760784, 0.913725);
    const vec3 color3 = vec3(0.062745, 0.078431, 0.600000);
    const float innerRadius = 0.6;
    const float noiseScale = 0.65;
    float light1(float i, float a, float d) { return i / (1.0 + d * a); }
    float light2(float i, float a, float d) { return i / (1.0 + d * d * a); }

    vec4 draw(vec2 uv) {
      float ang = atan(uv.y, uv.x);
      float len = length(uv);
      float invLen = len > 0.0 ? 1.0 / len : 0.0;
      float n0 = snoise3(vec3(uv * noiseScale, iTime * 0.5)) * 0.5 + 0.5;
      float r0 = mix(mix(innerRadius, 1.0, 0.4), mix(innerRadius, 1.0, 0.6), n0);
      float d0 = distance(uv, (r0 * invLen) * uv);
      float v0 = light1(1.0, 10.0, d0);
      v0 *= smoothstep(r0 * 1.05, r0, len);
      float cl = cos(ang + iTime * 2.0) * 0.5 + 0.5;
      float a = iTime * -1.0;
      vec2 pos = vec2(cos(a), sin(a)) * r0;
      float d = distance(uv, pos);
      float v1 = light2(1.5, 5.0, d);
      v1 *= light1(1.0, 50.0, d0);
      float v2 = smoothstep(1.0, mix(innerRadius, 1.0, n0 * 0.5), len);
      float v3 = smoothstep(innerRadius, mix(innerRadius, 1.0, 0.5), len);
      vec3 col = mix(color1, color2, cl);
      col = mix(color3, col, v0);
      col = clamp((col + v1) * v2 * v3, 0.0, 1.0);
      float al = max(max(col.r, col.g), col.b);
      return vec4(col / (al + 1e-5), al);
    }
    void main() {
      vec2 fragCoord = vUv * iResolution;
      float size = min(iResolution.x, iResolution.y);
      vec2 uv = (fragCoord - iResolution * 0.5) / size * 2.0;
      float s = sin(rot), c = cos(rot);
      uv = vec2(c * uv.x - s * uv.y, s * uv.x + c * uv.y);
      uv.x += hover * 0.03 * sin(uv.y * 10.0 + iTime);
      uv.y += hover * 0.03 * sin(uv.x * 10.0 + iTime);
      vec4 col = draw(uv);
      gl_FragColor = vec4(col.rgb * col.a, col.a);
    }`;

  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, vert), fs = shader(gl.FRAGMENT_SHADER, frag);
  if (!vs || !fs) { canvas.remove(); return; }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.remove(); return; }
  gl.useProgram(prog);
  // One triangle that covers the whole canvas.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "position");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n) => gl.getUniformLocation(prog, n);
  const uTime = u("iTime"), uRes = u("iResolution"), uHover = u("hover"), uRot = u("rot");
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  const fit = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(box.clientWidth * dpr), h = Math.round(box.clientHeight * dpr);
    if (!w || !h) return false;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(uRes, w, h);
    return true;
  };
  const paint = (t, hover, rot) => {
    if (!fit()) return;
    gl.uniform1f(uTime, t);
    gl.uniform1f(uHover, hover);
    gl.uniform1f(uRot, rot);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const card = box.parentElement;
  let over = false, hover = 0, rot = 0, last = 0, raf = 0, seen = false;
  card.addEventListener("pointerenter", () => { over = true; });
  card.addEventListener("pointerleave", () => { over = false; });

  const frame = (now) => {
    raf = 0;
    if (!seen || document.hidden) return;
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    hover += ((over ? 1 : 0) - hover) * Math.min(dt * 3, 1);
    rot += dt * (0.15 + hover * 0.6);
    paint(now / 1000, hover, rot);
    raf = requestAnimationFrame(frame);
  };
  const run = () => {
    if (still.matches) { paint(4, 0, 0); return; }
    if (!raf && seen && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); }
  };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; run(); }).observe(box);
  document.addEventListener("visibilitychange", run);
  addEventListener("resize", () => { if (still.matches) run(); });
  still.addEventListener("change", run);
})();
