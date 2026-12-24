'use strict';
// Shooting guide: a small head-locked panel above the line of sight that says what to do each second.
// It is drawn in the WebXR layer only. The recording is the raw camera stream (getUserMedia), which never contains that layer.

const GUIDE_LEAD = 5;        // countdown seconds (recording already runs)
const GUIDE_CHIRP = 2;       // the sync chirp plays this many seconds before the take starts
const GUIDE_TAIL = 1.5;      // keep recording after the last second

const HUD_W = 1024, HUD_H = 400;

function wrapText(c, text, maxW, maxLines){
  const lines = []; let line = '';
  for (const word of text.split(' ')){
    const probe = line ? line + ' ' + word : word;
    if (line && c.measureText(probe).width > maxW){ lines.push(line); line = word; } else line = probe;
  }
  lines.push(line);
  if (lines.length > maxLines){
    lines.length = maxLines;
    let last = lines[maxLines - 1] + '…';
    while (c.measureText(last).width > maxW && last.length > 2) last = last.slice(0, -2) + '…';
    lines[maxLines - 1] = last;
  }
  return lines;
}
// Large text, reduced until it fits in two lines.
function fitText(c, text, y, size, color, maxLines = 2){
  let lines;
  for (;; size -= 4){
    c.font = `bold ${size}px sans-serif`;
    lines = wrapText(c, text, HUD_W - 80, 9);
    if (lines.length <= maxLines || size <= 40) break;
  }
  lines = wrapText(c, text, HUD_W - 80, maxLines);
  c.fillStyle = color;
  lines.forEach((l, i) => c.fillText(l, HUD_W / 2, y + (i - (lines.length - 1) / 2) * size * 1.15));
}

/** What the panel shows, as plain data: {phase, take, t, ...} -> canvas. */
function drawHud(c, s){
  c.clearRect(0, 0, HUD_W, HUD_H);
  c.fillStyle = 'rgba(8,10,14,0.72)';
  c.beginPath(); c.roundRect(4, 4, HUD_W - 8, HUD_H - 8, 28); c.fill();
  c.textBaseline = 'middle';
  c.font = '34px sans-serif'; c.fillStyle = '#b8c0cc';
  c.textAlign = 'left'; c.fillText(`${s.take.id} · ${s.look ? '시선: ' + s.look : s.take.title}`, 36, 40);
  c.textAlign = 'right'; c.fillText(s.corner || '', HUD_W - 36, 40);
  c.textAlign = 'center';
  if (s.phase === 'run'){
    fitText(c, s.now, 158, 72, '#ffffff');
    const soon = s.nextIn !== null && s.nextIn <= 3;
    c.font = `${soon ? 'bold ' : ''}40px sans-serif`; c.fillStyle = soon ? '#ffd23f' : '#9aa4b2';
    c.fillText(wrapText(c, s.next, HUD_W - 80, 1)[0], HUD_W / 2, 296);
    // time left until the next action
    c.fillStyle = '#333b46'; c.fillRect(40, 346, HUD_W - 80, 16);
    c.fillStyle = soon ? '#ffd23f' : '#5bb974'; c.fillRect(40, 346, (HUD_W - 80) * Math.max(0, Math.min(1, s.bar)), 16);
  } else {
    fitText(c, s.now, 150, s.phase === 'count' ? 120 : 64, s.phase === 'count' ? '#ffd23f' : '#ffffff', s.phase === 'count' ? 1 : 2);
    c.font = '36px sans-serif'; c.fillStyle = '#b8c0cc';
    (s.lines || []).slice(0, 3).forEach((l, i) => c.fillText(wrapText(c, l, HUD_W - 60, 1)[0], HUD_W / 2, 250 + i * 48));
  }
}

const sec = x => Math.max(0, Math.ceil(x - 1e-6));
/** Panel content for time t (s) of a running take. */
function runState(take, t, walked){
  let i = 0;
  while (i + 1 < take.cues.length && take.cues[i + 1].t <= t) i++;
  const cue = take.cues[i], nx = take.cues[i + 1];
  const end = nx ? nx.t : take.length, nextIn = end - t;
  let now = cue.do;
  if (cue.walk >= 1 && walked !== null) now += ` (${walked.toFixed(1)} / ${cue.walk}m)`;
  return { phase:'run', take, cue:i, now, nextIn, look:cue.look || '', corner:`남은 시간 ${sec(take.length - t)}초`,
           next: `${sec(nextIn)}초 뒤: ${nx ? nx.do : '끝'}`, bar: nextIn / Math.max(0.01, end - cue.t) };
}

function checkTakes(data){
  for (const k of data.takes){
    if (!k.id || !(k.length > 0) || !Array.isArray(k.cues) || !k.cues.length) throw new Error(`테이크 ${k.id || '?'}의 형식이 잘못됨`);
    k.cues.sort((a, b) => a.t - b.t);
    if (k.cues[0].t > 0) k.cues.unshift({ t:0, do:'그대로 기다린다' });
    k.title = k.title || ''; k.prep = k.prep || [];
  }
  return data;
}

class Guide {
  /** hooks: begin(take, attempt), cancel(), chirp(), end() -> Promise<{ok, corner, problem}>, buzz() ; all times are performance.now() ms. */
  constructor(takes, index, hooks){
    this.takes = takes; this.index = index; this.hooks = hooks;
    this.attempts = {}; this.phase = 'ready'; this.shown = []; this.since = performance.now(); this.saved = [];
  }
  get take(){ return this.takes[this.index]; }
  /** Counting down or running, and not yet complete: the part that can be dropped. */
  filming(now){ return this.phase === 'count' || (this.phase === 'run' && now < this.t0 + this.take.length * 1000); }
  abort(now){ this.attempts[this.take.id]--; this.phase = 'ready'; this.since = now; this.hooks.cancel(); }
  get busy(){ return this.phase !== 'ready' && this.phase !== 'review'; }
  /** 'go' = start, retake, or cancel the countdown; 'next' = the next take. Ignored while a take runs. */
  press(what, now){
    if (now - this.since < 800) return;
    if (this.phase === 'count'){ this.abort(now); return; }
    if (this.busy) return;
    if (what === 'next'){ this.index = (this.index + 1) % this.takes.length; this.phase = 'ready'; this.since = now; return; }
    this.attempts[this.take.id] = (this.attempts[this.take.id] || 0) + 1;
    this.phase = 'count'; this.since = now; this.shown = []; this.chirped = false; this.walkFrom = null;
    this.t0 = now + GUIDE_LEAD * 1000;
    this.hooks.begin(this.take, this.attempts[this.take.id]);
  }
  /** Call every frame. pos = head position {x,z} or null. Returns the panel content. */
  update(now, pos, inputs){
    const k = this.take, t = (now - this.t0) / 1000;
    if (this.phase === 'count'){
      if (!this.chirped && t >= -GUIDE_CHIRP){ this.chirped = true; this.hooks.chirp(); }
      if (t < 0) return { phase:'count', take:k, corner:'녹화 중', now:String(sec(-t)), lines:['첫 행동: ' + k.cues[0].do, '같은 동작을 한 번 더: 취소', '찍는 중 취소: 양손을 눈앞에 들고 함께 집기 2초'] };
      this.phase = 'run';
    }
    if (this.phase === 'run'){
      if (t < k.length + GUIDE_TAIL){
        const last = this.shown.length ? this.shown[this.shown.length - 1].i : -1;
        const i = runState(k, t, null).cue;
        if (i !== last && t < k.length){
          const c = k.cues[i];
          this.shown.push({ i, do:c.do, mark:c.mark || null, video_s:c.video ?? null, planned_ms:this.t0 + c.t * 1000, shown_ms:now });
          this.walkFrom = pos ? { x:pos.x, z:pos.z } : null;
          this.hooks.buzz();
        }
        if (t >= k.length) return { phase:'end', take:k, corner:'녹화 중', now:'끝. 잠깐 그대로', lines:[] };
        const walked = pos && this.walkFrom ? Math.hypot(pos.x - this.walkFrom.x, pos.z - this.walkFrom.z) : null;
        return runState(k, t, walked);
      }
      this.phase = 'saving'; this.since = now;
      this.hooks.end().then(r => { if (r.ok) this.saved.push(k.id); this.result = r; this.phase = 'review'; this.since = performance.now(); });
    }
    if (this.phase === 'saving') return { phase:'saving', take:k, now:'저장 중', lines:[] };
    const nx = this.takes[(this.index + 1) % this.takes.length];
    const lines = ['오른손만 집기 1초·트리거: ' + (this.phase === 'review' ? '다시 찍기' : '시작'), `왼손만 집기 1초·A: 다음 테이크 (${nx.id})`];
    const finish = '양손을 눈앞에 들고 함께 집기 2초·B 1초: 끝내기';
    if (this.phase === 'review') lines.unshift(finish); else lines.push(finish);
    if (this.phase === 'review') return { phase:'review', take:k, corner:this.result.corner || '', now:this.result.problem || `${k.id} ${this.attempts[k.id]}번째 촬영 완료`,
      lines: this.result.note ? [this.result.note, ...lines.slice(0, 2)] : lines };
    return { phase:'ready', take:k, corner:inputs || '', now:k.setup || k.prep[0] || k.cues[0].do, lines };
  }
  /** For pose.json. */
  record(){
    return { take:this.take.id, title:this.take.title, attempt:this.attempts[this.take.id], start_ms:this.t0, end_ms:this.t0 + this.take.length * 1000,
             length:this.take.length, cues:this.shown };
  }
}

// ---------- drawing in the headset ----------
/** The passthrough camera, measured from a real take (tools/calibrate.py): pixels of the 1728x1728 image, and where the
 *  camera sits and looks relative to the head (m, deg; WebXR axes). Lens distortion is negligible. */
const CAMERA = {
  size:1728, f:1170.2, cx:877.4, cy:863.0, pitch:-11.46, yaw:-0.75, roll:-0.07, pos:[-0.014, -0.015, -0.063],
  /** Point in the camera frame -> head frame. */
  at(x, y, z){
    const r = Math.PI / 180, [cp, sp, cy, sy, cr, sr] = [this.pitch, this.yaw, this.roll].flatMap(a => [Math.cos(a * r), Math.sin(a * r)]);
    [y, z] = [y * cp - z * sp, y * sp + z * cp]; [x, z] = [x * cy + z * sy, -x * sy + z * cy]; [x, y] = [x * cr - y * sr, x * sr + y * cr];
    return [x + this.pos[0], y + this.pos[1], z + this.pos[2]];
  },
};

class HudLayer {
  constructor(gl){
    this.gl = gl;
    this.canvas = document.createElement('canvas'); this.canvas.width = HUD_W; this.canvas.height = HUD_H;
    this.c = this.canvas.getContext('2d'); this.key = '';
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = this.p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
      in vec3 a; in vec2 uv; uniform mat4 proj, view, head; out vec2 v;
      void main(){ v = uv; gl_Position = proj * view * head * vec4(a, 1.0); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
      precision mediump float; in vec2 v; uniform sampler2D tex; uniform vec4 color; out vec4 o;
      void main(){ o = color.a > 0.0 ? color : texture(tex, v); }`));
    gl.bindAttribLocation(p, 0, 'a'); gl.bindAttribLocation(p, 1, 'uv'); gl.linkProgram(p);
    this.u = Object.fromEntries(['proj','view','head','color'].map(n => [n, gl.getUniformLocation(p, n)]));
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, HUD_W, HUD_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.vao = gl.createVertexArray(); this.vbo = gl.createBuffer();
  }
  /** elevation: centre of the panel above the line of sight (deg);
   *  dim: darkness 0..1 of what the 16:9 crop cuts off, null = don't show the crop at all. */
  layout(elevation, dim){
    const D = 1.3, v = [], rad = Math.PI / 180;
    // panel: 40 deg wide, facing the eyes
    const hw = D * Math.tan(20 * rad), hh = hw * HUD_H / HUD_W, e = elevation * rad;
    const P = (x, y) => [x, y * Math.cos(e) + D * Math.sin(e), y * Math.sin(e) - D * Math.cos(e)];
    const quad = (a, b, c, d) => { for (const [p, uv] of [[a,[0,1]],[b,[1,1]],[c,[1,0]],[a,[0,1]],[c,[1,0]],[d,[0,0]]]) v.push(...p, ...uv); };
    quad(P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh));
    // the picture: what a centred 16:9 crop leaves of the camera image, on a plane in front of the camera
    this.parts = [];
    if (dim !== null){
      const C = CAMERA, d = 0.8, W = 0.0022, far = 4;
      const F = (x, y) => C.at((x - C.cx) / C.f * d, (C.cy - y) / C.f * d, -d);               // pixel -> head frame
      const H = C.size * 9 / 16, l = 0, r = C.size, t = (C.size - H) / 2, b = t + H, px = W * C.f / d, o = far * C.size;
      const part = (color, ...boxes) => { const from = v.length / 5; for (const [x0, y0, x1, y1] of boxes) quad(F(x0, y1), F(x1, y1), F(x1, y0), F(x0, y0)); this.parts.push([color, from, v.length / 5 - from]); };
      // the eight fields around the picture; they share corners, so no gaps show between them
      if (dim > 0) part([0, 0, 0, dim], ...[[-o, t], [t, b], [b, o]].flatMap(([y0, y1], i) => [[-o, l], [l, r], [r, o]].filter((_, k) => i !== 1 || k !== 1).map(([x0, x1]) => [x0, y0, x1, y1])));
      part([1, 0.82, 0.25, 1], [l - px, t - px, r + px, t + px], [l - px, b - px, r + px, b + px]);
      part([0.35, 0.29, 0.09, 0.35], [l - px, t, l + px, b], [r - px, t, r + px, b]);
    }
    const gl = this.gl;
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    gl.bindVertexArray(null);
  }
  /** panel: a model matrix for the panel when it should not follow the head. */
  draw(state, pose, layer, panel = null){
    const gl = this.gl;
    const key = JSON.stringify([state.phase, state.take.id, state.now, state.next, state.corner, state.lines, Math.round((state.bar || 0) * 60)]);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (key !== this.key){
      this.key = key; drawHud(this.c, state);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas);
    }
    gl.useProgram(this.p); gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const view of pose.views){
      const p = layer.getViewport(view); gl.viewport(p.x, p.y, p.width, p.height);
      gl.uniformMatrix4fv(this.u.proj, false, view.projectionMatrix); gl.uniformMatrix4fv(this.u.view, false, view.transform.inverse.matrix);
      gl.uniformMatrix4fv(this.u.head, false, pose.transform.matrix);
      for (const [color, from, count] of this.parts){ gl.uniform4fv(this.u.color, color); gl.drawArrays(gl.TRIANGLES, from, count); }
      gl.uniformMatrix4fv(this.u.head, false, panel || pose.transform.matrix);
      gl.uniform4f(this.u.color, 0, 0, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    gl.bindVertexArray(null);
  }
}

// ---------- takes are kept in IndexedDB until they are downloaded, so a crash does not lose them ----------
const shelf = {
  open(){ return new Promise((res, rej) => { const r = indexedDB.open('qfa', 1); r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async run(mode, f){ const db = await this.open(); try { return await new Promise((res, rej) => { const tx = db.transaction('files', mode), q = f(tx.objectStore('files'));
    tx.oncomplete = () => res(q.result); tx.onabort = tx.onerror = () => rej(tx.error); }); } finally { db.close(); } },
  put(name, blob){ return this.run('readwrite', s => s.put(blob, name)); },
  get(name){ return this.run('readonly', s => s.get(name)); },
  names(){ return this.run('readonly', s => s.getAllKeys()); },
  clear(){ return this.run('readwrite', s => s.clear()); },
};
