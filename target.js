'use strict';
// A life-size moving creeper to look at while shooting, drawn only in the headset (WebXR layer).
//
// Track file: metres and seconds of the take. Origin = where the head was and the way it faced at the start,
// x = right, y = forward, z = up from the floor; yaw 0 = facing forward, + to the right (deg).
//   creeper: [[t, x, y, z, yaw, swell 0..1], ...]   hits: [t, ...]   dead: t   hide: t
//   item: {x, y, from, to}   player: [[t, x, y], ...] where the person should be   aim: [from, to] for the score
//   show: [from, to] when to draw the crosshair (default: always)   shift: seconds this track was moved to fit a joined take

const V = {
  /** Linear interpolation in a table sorted by its first column; angle = index of a column in degrees. */
  at(rows, t, angle = -1){
    if (t <= rows[0][0]) return rows[0];
    let lo = 0, hi = rows.length - 1;
    if (t >= rows[hi][0]) return rows[hi];
    while (hi - lo > 1){ const m = (lo + hi) >> 1; if (rows[m][0] <= t) lo = m; else hi = m; }
    const a = rows[lo], b = rows[hi], k = (t - a[0]) / (b[0] - a[0]);
    return a.map((v, i) => v + k * (i === angle ? ((b[i] - v + 540) % 360 + 360) % 360 - 180 : b[i] - v));
  },
  mul(a, b){ const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; },
  move(x, y, z){ return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1]); },
  size(x, y, z){ return new Float32Array([x,0,0,0, 0,y,0,0, 0,0,z,0, 0,0,0,1]); },
  rotX(a){ const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]); },
  rotY(a){ const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]); },
  rotZ(a){ const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,s,0,0, -s,c,0,0, 0,0,1,0, 0,0,0,1]); },
  chain(...m){ return m.reduce((a, b) => V.mul(a, b)); },
};
const RAD = Math.PI / 180;
const CAMERA_PITCH = CAMERA.pitch * RAD;        // the camera looks this much below the head

class Target {
  constructor(gl, track){
    this.gl = gl; this.k = track; this.reset();
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = this.p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
      in vec3 a, n; uniform mat4 proj, view, model; out float light;
      void main(){ vec3 w = normalize(mat3(model) * n); light = 0.72 + 0.28 * w.y + 0.12 * w.x; gl_Position = proj * view * model * vec4(a, 1.0); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
      precision mediump float; in float light; uniform vec4 color; uniform float flat_; out vec4 o;
      void main(){ o = vec4(color.rgb * mix(light, 1.0, flat_) * color.a, color.a); }`));
    gl.bindAttribLocation(p, 0, 'a'); gl.bindAttribLocation(p, 1, 'n'); gl.linkProgram(p);
    this.u = Object.fromEntries(['proj','view','model','color','flat_'].map(n => [n, gl.getUniformLocation(p, n)]));
    const v = [], range = {};
    const add = (name, f) => { const from = v.length / 6; f(); range[name] = [from, v.length / 6 - from]; };
    const tri = (n, ...pts) => pts.forEach(q => v.push(...q, ...n));
    add('box', () => { for (let ax = 0; ax < 3; ax++) for (const s of [-0.5, 0.5]){        // unit cube around the origin
      const P = (i, j) => { const q = [0, 0, 0]; q[ax] = s; q[(ax + 1) % 3] = i; q[(ax + 2) % 3] = j; return q; }, n = [0, 0, 0]; n[ax] = s * 2;
      tri(n, P(-.5,-.5), P(.5,-.5), P(.5,.5), P(-.5,-.5), P(.5,.5), P(-.5,.5)); } });
    add('ring', () => { for (let i = 0; i < 48; i++){ const A = i / 48 * 2 * Math.PI, B = (i + 1) / 48 * 2 * Math.PI, q = (r, a) => [r * Math.cos(a), r * Math.sin(a), 0];
      tri([0,0,1], q(1,A), q(1,B), q(.88,B), q(1,A), q(.88,B), q(.88,A)); } });
    add('arrow', () => tri([0,0,1], [1,0,0], [0,.6,0], [.35,0,0], [1,0,0], [.35,0,0], [0,-.6,0]));     // chevron pointing right
    this.range = range;
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
  }
  reset(){ this.sum = [0, 0, 0, 0, 0, 0]; this.anchor = null; this.log = []; this.lastLog = -1; }

  world(x, y, z){ const a = this.anchor; return [a.x + x * -a.fz + y * a.fx, a.floor + z, a.z + x * a.fx + y * a.fz]; }

  /** t = seconds of the take, m = head matrix. Works out what to show; null before the start position is known. */
  update(t, m){
    const hx = m[12], hy = m[13], hz = m[14], k = this.k, [from, to] = k.anchor;
    if (!this.anchor){
      if (t >= from && t <= to){
        const L = Math.hypot(m[8], m[10]) || 1, s = this.sum;
        s[0] += hx; s[1] += hy; s[2] += hz; s[3] -= m[8] / L; s[4] -= m[10] / L; s[5]++;
      }
      if (t <= to || !this.sum[5]) return this.now = null;
      const [x, y, z, fx, fz, n] = this.sum, L = Math.hypot(fx, fz) || 1, eye = y / n;
      // the headset's own floor was 0.34 m too low in the room scan (T0c), so measure down from the standing eye height instead
      this.anchor = { x:x / n, z:z / n, fx:fx / L, fz:fz / L, eye, floor: eye - 1.56 };
    }
    const first = k.creeper[0][0], alive = t >= first && t < k.hide, item = k.item && t >= k.item.from && t < k.item.to;
    if (!alive && !item) return this.now = null;
    const c = V.at(k.creeper, t, 4), p = V.at(k.player, t);
    const pos = alive ? this.world(c[1], c[2], c[3]) : this.world(k.item.x, k.item.y, 0.15);
    const aim = alive ? [pos[0], pos[1] + 0.95, pos[2]] : pos;
    // direction of the aim point seen from the camera axis: right and up, deg
    const d = [aim[0] - hx, aim[1] - hy, aim[2] - hz], dot = i => d[0] * m[i] + d[1] * m[i + 1] + d[2] * m[i + 2];
    const X = dot(0), Y0 = dot(4), Z0 = dot(8), cp = Math.cos(-CAMERA_PITCH), sp = Math.sin(-CAMERA_PITCH);
    const Y = Y0 * cp - Z0 * sp, Z = Y0 * sp + Z0 * cp;         // rotate the head frame down to the camera
    const right = Math.atan2(X, -Z) / RAD, up = Math.atan2(Y, Math.hypot(X, Z)) / RAD;
    const off = this.world(p[1], p[2], 0), a = this.anchor, ex = off[0] - hx, ez = off[2] - hz;
    const step = ex * a.fx + ez * a.fz;                         // how far the person should still go, + = away from the creeper
    if (t - this.lastLog >= 0.05){ this.lastLog = t; this.log.push([t, right, up, step, Math.hypot(d[0], d[2])].map(x => +x.toFixed(3))); }
    return this.now = { t, alive, c, pos, aim, right, up, step, head:[hx, hy, hz] };
  }
  /** Left/right error at each hit (deg, + = creeper is right of the crosshair; null = not measured),
   *  and over the whole fight the mean angle to the creeper (deg) and mean position error (m). */
  score(){
    const [a, b] = this.k.aim, r = this.log.filter(x => x[0] >= a && x[0] <= b);
    if (!r.length) return null;
    const mean = f => r.reduce((s, x) => s + f(x), 0) / r.length;
    const hits_deg = this.k.hits.map(h => {
      const n = this.log.reduce((p, x) => Math.abs(x[0] - h) < Math.abs(p[0] - h) ? x : p);
      return Math.abs(n[0] - h) < 0.15 ? +n[1].toFixed(1) : null;
    });
    return { hits_deg, aim_deg:+mean(x => Math.min(180, Math.hypot(x[1], x[2]))).toFixed(1), position_m:+mean(x => Math.abs(x[3])).toFixed(2) };
  }
  /** What the review panel says. Past 20 deg at a hit the picture cannot be repaired well. */
  verdict(){
    const s = this.score(); if (!s) return null;
    const bad = s.hits_deg.map((d, i) => d === null || Math.abs(d) > 20 ? i + 1 : 0).filter(Boolean);
    return { text:'타격 때 좌우 오차 ' + s.hits_deg.map(d => d === null ? '?' : Math.abs(Math.round(d)) + '°').join(' · '),
             problem: bad.length ? `${bad.join(', ')}번 타격이 크게 빗나감. 다시 찍기` : '' };
  }
  record(){
    return { source:this.k.source, provisional:!!this.k.provisional, track_shift_s:this.k.shift || 0, anchor:this.anchor, score:this.score(),
             log:{ columns:['t_s','right_deg','up_deg','step_m','distance_m'], rows:this.log } };
  }
  /** While the creeper is in view, the panel stands above its head instead of above the line of sight. */
  panel(elevation){
    const s = this.now; if (!s || !s.alive || Math.abs(s.right) > 35) return null;
    const dx = s.pos[0] - s.head[0], dz = s.pos[2] - s.head[2], D = Math.max(0.5, Math.hypot(dx, dz));
    const top = Math.atan2(s.pos[1] + 1.75 - s.head[1], D) / RAD;
    return V.chain(V.move(...s.head), V.rotY(Math.atan2(-dx, -dz)), V.rotX((Math.min(24, Math.max(6, top + 10)) - elevation) * RAD));
  }
  hint(){ const s = this.now; return s && s.alive && Math.abs(s.step) > 0.35 ? (s.step > 0 ? '뒤로 ' : '앞으로 ') + Math.abs(s.step).toFixed(1) + 'm' : ''; }

  draw(pose, layer, t){
    const s = this.now, gl = this.gl, items = [], head = pose.transform.matrix;
    const put = (shape, model, color, flat = 0, depth = true) => items.push({ shape, model, color, flat, depth });
    if (s && s.alive) this.creeper(s, put);
    else if (s) for (let i = 0; i < 2; i++) put('box', V.chain(V.move(...s.pos), V.rotY(s.t * 2 + i * 1.57), V.size(0.25, 0.25, 0.04)), [0.6, 0.6, 0.62, 1]);
    // crosshair of the final picture: the camera axis
    const [from, to] = this.k.show || [-Infinity, Infinity]; if (!(t >= from && t <= to)) return;
    const cam = V.mul(head, V.rotX(CAMERA_PITCH)), on = s && Math.hypot(s.right, s.up) < 8;
    const col = on ? [0.45, 1, 0.55, 0.95] : [1, 1, 1, 0.8];
    put('box', V.chain(cam, V.move(0, 0, -1.5), V.size(0.07, 0.007, 0.001)), col, 1, false);
    put('box', V.chain(cam, V.move(0, 0, -1.5), V.size(0.007, 0.07, 0.001)), col, 1, false);
    if (s && Math.abs(s.right) > 30){
      // straight behind: turn the way the script says
      const dir = Math.abs(s.right) > 120 && this.k.turn ? (this.k.turn === 'right' ? 1 : -1) : Math.sign(s.right);
      const pulse = 0.5 + 0.5 * Math.sin(s.t * 14);
      for (let i = 0; i < 3; i++) put('arrow', V.chain(cam, V.move(dir * (0.22 + i * 0.13), 0, -1.5), V.size(dir * 0.12, 0.16, 1)), [1, 0.82, 0.25, 0.55 + 0.4 * pulse], 1, false);
    }
    gl.useProgram(this.p); gl.bindVertexArray(this.vao);
    gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const view of pose.views){
      const p = layer.getViewport(view); gl.viewport(p.x, p.y, p.width, p.height);
      gl.uniformMatrix4fv(this.u.proj, false, view.projectionMatrix); gl.uniformMatrix4fv(this.u.view, false, view.transform.inverse.matrix);
      for (const it of items){
        if (it.depth) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
        gl.uniformMatrix4fv(this.u.model, false, it.model); gl.uniform4fv(this.u.color, it.color); gl.uniform1f(this.u.flat_, it.flat);
        gl.drawArrays(gl.TRIANGLES, ...this.range[it.shape]);
      }
    }
    gl.disable(gl.DEPTH_TEST); gl.bindVertexArray(null);
  }
  creeper(s, put){
    const k = this.k, t = s.t, [, , , , yaw, swell] = s.c, a = this.anchor, y = yaw * RAD;
    const dx = Math.sin(y) * -a.fz + Math.cos(y) * a.fx, dz = Math.sin(y) * a.fx + Math.cos(y) * a.fz;
    const fall = t > k.dead ? Math.min(1, (t - k.dead) / 0.8) : 0;
    const hurt = k.hits.some(h => t >= h && t < h + 0.45) || fall > 0, blink = swell > 0 && Math.floor(t * 8) % 2 === 0;
    const tint = c => hurt ? [Math.min(1, c[0] + 0.55), c[1] * 0.45, c[2] * 0.45, 0.9] : blink ? c.map(x => 0.5 + x / 2).slice(0, 3).concat(0.9) : [...c, 0.9];
    const green = tint([0.36, 0.72, 0.32]), dark = tint([0.05, 0.08, 0.05]);
    const base = V.chain(V.move(...s.pos), V.rotY(Math.atan2(-dx, -dz)), V.rotZ(fall * Math.PI / 2), V.size(1 + 0.3 * swell, 1 + 0.08 * swell, 1 + 0.3 * swell));
    const U = 1 / 16, box = (x, y, z, w, h, d, c, extra) => put('box', V.chain(...[base, extra, V.move(x * U, y * U, z * U), V.size(w * U, h * U, d * U)].filter(Boolean)), c);
    const before = V.at(k.creeper, t - 0.05), speed = Math.hypot(s.c[1] - before[1], s.c[2] - before[2]) / 0.05;
    const swing = Math.sin(t * 13) * Math.min(0.6, speed * 0.35);
    for (const [x, z, sgn] of [[-2, -4, 1], [2, -4, -1], [-2, 4, -1], [2, 4, 1]])
      box(x, -3, z, 4, 6, 4, green, V.chain(V.move(0, 6 * U, z * U), V.rotX(sgn * swing), V.move(0, 0, -z * U)));
    box(0, 12, 0, 8, 12, 4, green);
    box(0, 22, 0, 8, 8, 8, green);
    for (const [x, y, w, h] of [[-2, 23, 2, 2], [2, 23, 2, 2], [0, 20.5, 2, 3], [-1.5, 19.5, 1, 3], [1.5, 19.5, 1, 3]]) box(x, y, -4.05, w, h, 0.2, dark);
    put('box', V.chain(V.move(s.pos[0], a.floor + 0.005, s.pos[2]), V.size(0.7, 0.002, 0.7)), [0, 0, 0, 0.4], 1);     // contact shadow
    // timing ring: closes on the body at the moment of the hit
    const hit = k.hits.find(h => t < h + 0.2 && t > h - 1.2);
    if (hit !== undefined){
      const left = Math.max(0, hit - t), face = V.chain(V.move(...s.aim), V.rotY(Math.atan2(s.head[0] - s.aim[0], s.head[2] - s.aim[2])), V.move(0, 0, 0.45));
      const r = 0.22 + 0.75 * left / 1.2;
      put('ring', V.mul(face, V.size(0.22, 0.22, 1)), [1, 1, 1, 0.7], 1, false);
      put('ring', V.mul(face, V.size(r, r, 1)), left > 0 ? [1, 0.82, 0.25, 0.95] : [1, 0.3, 0.25, 1], 1, false);
    }
  }
}
