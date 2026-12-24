"""Receive takes from the headset over the home Wi-Fi, without a cable.

  python receive.py --dir C:\\path\\to\\takes [--port 8790]

On the headset: open the capture page, enter this PC's address once, press "PC로 보내기". That opens the page served
here, which is handed the files by the capture page and uploads them. Nothing goes through the internet, and only
devices on the local network are answered. The page can add files to the folder; it cannot read, change or delete any.
"""
import argparse, ipaddress, json, logging, os, re, shutil, socket, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

CAPTURE = 'https://myeongjin0415.github.io'
NAME = re.compile(r'[\w\-][\w\-. ()]{0,180}\.(mp4|webm|json)', re.I)
MAX = 20 * 2**30
busy, lock = set(), threading.Lock()

PAGE = '''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PC로 보내기</title><style>:root{color-scheme:dark}body{font:20px/1.5 system-ui,sans-serif;background:#111;color:#eee;margin:0;padding:24px;max-width:860px}
progress{width:100%;height:18px}.f{margin:14px 0}.ok{color:#7d7}.bad{color:#f88}#sum{font-size:26px;font-weight:bold}input{font-size:18px}.muted{color:#999;font-size:16px}</style>
<h1>PC로 보내기</h1><p id="sum">PC에 연결되었습니다.</p><div id="list"></div>
<p class="muted">다른 파일을 보내려면 여기서 직접 고릅니다 (Download 폴더의 mp4, webm, json).</p><input type="file" id="pick" multiple>
<script>
const CAPTURE = __CAPTURE__, sum = document.getElementById('sum'), say = m => { if (opener) opener.postMessage(m, CAPTURE); };
let queue = Promise.resolve(), total = 0, done = 0, bad = 0;
const put = (f, on) => new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('PUT', '/files?name=' + encodeURIComponent(f.name));
  x.setRequestHeader('X-Take', '1'); x.upload.onprogress = e => on(e.loaded);
  x.onload = () => x.status === 200 ? res(JSON.parse(x.responseText)) : rej(Object.assign(new Error(x.responseText || x.status), { final: x.status < 500 }));
  x.onerror = () => rej(new Error('연결 끊김')); x.send(f.blob); });
function state(){ sum.className = bad ? 'bad' : done === total ? 'ok' : '';
  sum.textContent = done + bad < total ? `보내는 중: ${done + bad + 1} / ${total}. 이 창을 닫지 마세요.`
    : bad ? `${bad}개를 보내지 못했습니다. 이 창을 닫고 다시 보내 주세요. 원본은 헤드셋에 있습니다.` : `${done}개를 모두 PC로 보냈습니다. 이 창을 닫아도 됩니다.`; }
function add(files){ total += files.length; state();
  for (const f of files){ const d = document.createElement('div'), t = document.createElement('div'), p = document.createElement('progress');
    d.className = 'f'; p.max = f.blob.size || 1; p.value = 0; t.textContent = `${f.name} (${(f.blob.size / 1e6).toFixed(1)} MB)`; d.append(t, p); document.getElementById('list').append(d);
    queue = queue.then(async () => {
      for (let i = 1; ; i++) try { const r = await put(f, n => { p.value = n; }); p.value = p.max; t.className = 'ok'; t.textContent += r.already ? ' · 이미 PC에 있음' : ' · 완료'; done++; say({ take:'saved', name:f.name, size:f.blob.size }); break; }
        catch(e){ if (i < 3 && !e.final){ await new Promise(r => setTimeout(r, 1500 * i)); continue; } t.className = 'bad'; t.textContent += ' · 실패: ' + e.message; bad++; break; }
      state(); }); } }
addEventListener('message', e => { if (e.origin === CAPTURE && e.source === opener && e.data && e.data.take === 'files') add(e.data.files); });
document.getElementById('pick').onchange = e => { add([...e.target.files].map(b => ({ name:b.name, blob:b }))); e.target.value = ''; };
addEventListener('beforeunload', e => { if (done + bad < total) e.preventDefault(); });
say({ take:'ready' });
</script></html>'''


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    timeout = 60                                   # a headset that went away must not hold its file for ever
    folder = capture = None

    def log_message(self, f, *a): logging.info('%s ' + f, self.client_address[0], *a)

    def answer(self, code, body, kind='text/plain'):
        body = body.encode(); self.send_response(code)
        for k, v in (('Content-Type', kind + '; charset=utf-8'), ('Content-Length', str(len(body))), ('Cache-Control', 'no-store')): self.send_header(k, v)
        if code != 200: self.send_header('Connection', 'close'); self.close_connection = True
        self.end_headers(); self.wfile.write(body)

    def allowed(self):
        """Local devices only, addressed by IP or by this PC's own name (a web site can't pose as either)."""
        ip = ipaddress.ip_address(self.client_address[0]); host = urlsplit('//' + self.headers.get('Host', '')).hostname or ''
        me = socket.gethostname().lower()
        try: named = ipaddress.ip_address(host).is_private
        except ValueError: named = host in ('localhost', me, me + '.local')
        return (ip.is_private or ip.is_loopback) and named

    def do_GET(self):
        if not self.allowed(): return self.answer(403, 'local network only')
        if urlsplit(self.path).path != '/': return self.answer(404, 'not found')
        self.answer(200, PAGE.replace('__CAPTURE__', json.dumps(self.capture)), 'text/html')

    def do_PUT(self):
        u = urlsplit(self.path); name = (parse_qs(u.query).get('name') or [''])[0]
        # the extra header makes other web sites ask first, and this server never says yes
        if not self.allowed() or self.headers.get('X-Take') != '1' or self.headers.get('Origin') != 'http://' + self.headers.get('Host', ''):
            return self.answer(403, '허용되지 않은 요청')
        if u.path != '/files' or not NAME.fullmatch(name): return self.answer(400, '받을 수 없는 파일 이름')
        try: size = int(self.headers.get('Content-Length', ''))
        except ValueError: return self.answer(411, '크기를 알 수 없음')
        if not 0 < size <= MAX: return self.answer(413, '빈 파일이거나 너무 큼')
        if shutil.disk_usage(self.folder).free < size + 2**30: return self.answer(413, 'PC의 남은 용량이 부족함')
        with lock:
            if name.lower() in busy: return self.answer(503, '같은 파일을 받는 중')
            busy.add(name.lower())
        try: self.receive(name, size)
        finally:
            with lock: busy.discard(name.lower())

    def receive(self, name, size):
        stem, ext = os.path.splitext(name); path = os.path.join(self.folder, name); part = path + '.part'
        try:
            with open(part, 'wb') as f:
                left = size
                while left:
                    b = self.rfile.read(min(left, 1 << 20))
                    if not b: raise ConnectionError(f'{left} bytes missing')
                    f.write(b); left -= len(b)
                f.flush(); os.fsync(f.fileno())
            # never replace a file: the same content is kept once, other content under the same name gets a number
            n = 1
            while os.path.exists(path):
                if same(path, part):
                    os.remove(part); return self.answer(200, json.dumps({'already': True, 'name': os.path.basename(path)}), 'application/json')
                n += 1; path = os.path.join(self.folder, f'{stem}_{n}{ext}')
            os.rename(part, path)
        except OSError as e:
            logging.warning('%s failed: %s', name, e); self.close_connection = True
            if os.path.exists(part): os.remove(part)
            try: self.answer(500, '저장 실패')
            except OSError: pass
            return
        logging.info('saved %s, %d bytes', os.path.basename(path), size)
        self.answer(200, json.dumps({'already': False, 'name': os.path.basename(path)}), 'application/json')


def same(a, b):
    if os.path.getsize(a) != os.path.getsize(b): return False
    with open(a, 'rb') as f, open(b, 'rb') as g:
        while True:
            x, y = f.read(1 << 20), g.read(1 << 20)
            if x != y: return False
            if not x: return True


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != 'nt'          # on Windows this would let two copies share the port


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--dir', required=True); ap.add_argument('--port', type=int, default=8790)
    ap.add_argument('--log'); ap.add_argument('--capture', default=CAPTURE, help='origin of the capture page'); a = ap.parse_args()
    os.makedirs(a.dir, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(message)s', **({'filename': a.log, 'encoding': 'utf-8'} if a.log else {'stream': sys.stdout}))
    Handler.folder, Handler.capture = os.path.abspath(a.dir), a.capture
    server = Server(('0.0.0.0', a.port), Handler)
    logging.info('receiving into %s on port %d', Handler.folder, a.port)
    server.serve_forever()
