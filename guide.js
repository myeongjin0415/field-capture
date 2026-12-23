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
  get busy(){ return this.phase !== 'ready' && this.phase !== 'review'; }
  /** 'go' = start, retake, or cancel the countdown; 'next' = the next take. Ignored while a take runs. */
  press(what, now){
    if (now - this.since < 800) return;
    if (this.phase === 'count'){ this.attempts[this.take.id]--; this.phase = 'ready'; this.since = now; this.hooks.cancel(); return; }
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
      if (t < 0) return { phase:'count', take:k, corner:'녹화 중', now:String(sec(-t)), lines:['첫 행동: ' + k.cues[0].do, '같은 동작을 한 번 더: 취소'] };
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
    const lines = ['오른손 집기 1초·트리거: ' + (this.phase === 'review' ? '다시 찍기' : '시작'),
                   `왼손 집기 1초·A: 다음 테이크 (${nx.id})`, '양손 집기 3초·B 1초: 끝내기'];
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
      precision mediump float; in vec2 v; uniform sampler2D tex; uniform float line; out vec4 o;
      void main(){ o = line > 0.5 ? vec4(0.5, 0.5, 0.5, 0.5) : texture(tex, v); }`));
    gl.bindAttribLocation(p, 0, 'a'); gl.bindAttribLocation(p, 1, 'uv'); gl.linkProgram(p);
    this.u = Object.fromEntries(['proj','view','head','line'].map(n => [n, gl.getUniformLocation(p, n)]));
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, HUD_W, HUD_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.vao = gl.createVertexArray(); this.vbo = gl.createBuffer();
  }
  /** elevation: centre of the panel above the line of sight (deg); frame: draw the corners of the 16:9 picture. */
  layout(elevation, frame){
    const D = 1.3, v = [], rad = Math.PI / 180;
    // panel: 40 deg wide, facing the eyes
    const hw = D * Math.tan(20 * rad), hh = hw * HUD_H / HUD_W, e = elevation * rad;
    const P = (x, y) => [x, y * Math.cos(e) + D * Math.sin(e), y * Math.sin(e) - D * Math.cos(e)];
    const quad = (a, b, c, d) => { for (const [p, uv] of [[a,[0,1]],[b,[1,1]],[c,[1,0]],[a,[0,1]],[c,[1,0]],[d,[0,0]]]) v.push(...p, ...uv); };
    quad(P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh));
    // corners of the picture: camera 73 deg wide, looking 10.5 deg down
    if (frame){
      const X = D * Math.tan(36.5 * rad), Y = X * 9 / 16, L = 0.09, W = 0.004, q = -10.5 * rad;
      const F = (x, y) => [x, y * Math.cos(q) + D * Math.sin(q), y * Math.sin(q) - D * Math.cos(q)];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]){
        const box = (x0, y0, x1, y1) => quad(F(x0, y0), F(x1, y0), F(x1, y1), F(x0, y1));
        box(sx * X, sy * Y - W, sx * (X - L), sy * Y + W); box(sx * X - W, sy * Y, sx * X + W, sy * (Y - L));
      }
    }
    const gl = this.gl; this.n = v.length / 5;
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
      gl.uniformMatrix4fv(this.u.head, false, panel || pose.transform.matrix);
      gl.uniform1f(this.u.line, 0); gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (this.n > 6){ gl.uniformMatrix4fv(this.u.head, false, pose.transform.matrix); gl.uniform1f(this.u.line, 1); gl.drawArrays(gl.TRIANGLES, 6, this.n - 6); }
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
