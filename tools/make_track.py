"""Make track_T7.json: the creeper the person looks at during the fight, in the frame of the take (see target.js).

  python tools/make_track.py D1A.json D1B.json

D1A is the recording up to the first hit, D1B from the first hit to the kill; they are joined at that hit. The player in the
game backs off far too fast for a real street, so the person's path comes from the walking cues of T7 in takes.json. The
creeper keeps its recorded knock-backs and steps, shifted slowly between the hits so that at every hit it is exactly as far
from the person as it was from the player. The hit_1..hit_4 cues must sit on the recorded hits.
"""
import argparse, json, math, os
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
ap = argparse.ArgumentParser(); ap.add_argument('d1a'); ap.add_argument('d1b')
ap.add_argument('--takes', default=os.path.join(HERE, 'takes.json')); ap.add_argument('-o', default=os.path.join(HERE, 'track_T7.json'))
a = ap.parse_args()
take = next(k for k in json.load(open(a.takes, encoding='utf-8'))['takes'] if k['id'] == 'T7')
A, B = (json.load(open(f, encoding='utf-8')) for f in (a.d1a, a.d1b))
mark = {c['mark']: c['t'] for c in take['cues'] if c.get('mark')}
r3 = lambda row: [round(v, 3) for v in row]


def lerp(rows, t):
    if t <= rows[0][0]: return rows[0][1]
    for p, q in zip(rows, rows[1:]):
        if t <= q[0]: return p[1] + (t - p[0]) / (q[0] - p[0]) * (q[1] - p[1])
    return rows[-1][1]


# the person, along the street: starts at 0 facing +y, the creeper comes from behind (-y)
y, player, turned = 0, [[0, 0]], False
for c in take['cues']:
    turned |= c.get('mark') == 'turn_back'
    if c.get('walk'):
        back = '뒤' in c['walkDir']; player.append([c['t'], y])
        y += c['walk'] * (1 if back == turned else -1); player.append([c['tEnd'], y])
player.append([take['length'], y])

hits = [k['time'] for k in B['ticks'] if k['hit']]; h0 = hits[0]; t1 = mark['hit_1']
T = [round(h - h0 + t1, 2) for h in hits]
cues = [mark[f'hit_{i + 1}'] for i in range(len(T))]
if max(abs(p - q) for p, q in zip(T, cues)) > 0.051: raise SystemExit(f'recorded hits {T} but cues at {cues}: fix takes.json')
at = lambda d, t: min((k for k in d['ticks'] if k.get('creeper')), key=lambda k: abs(k['time'] - t))
dist = [math.dist(at(B, h)['player']['pos'][:2], at(B, h)['creeper']['pos'][:2]) for h in hits]
# D1b was recorded facing the creeper: turned round, its forward axis is -y here
want = [lerp(player, t) - d for t, d in zip(T, dist)]
shift = [[t, w + at(B, h)['creeper']['pos'][1]] for t, w, h in zip(T, want, hits)]

rows = []
fuse, first = A['summary']['fuse_start'] * A['tick_seconds'], next(k['time'] for k in A['ticks'] if k['hit'])
start = mark['turn_back'] - 0.2                                                    # the hiss, 0.2 s before turning
for i in range(int((t1 - start) / 0.05 + .5)):                                      # the fuse, stretched to fill the time until the hit
    t = start + i * .05; c = at(A, fuse + (t - start) / (t1 - start) * (first - fuse))['creeper']
    rows.append(r3([t, 0, want[0], 0, 0, c['swell_0_1']]))
jump = at(A, first)['creeper']['swell_0_1'] - at(B, h0)['creeper']['swell_0_1']           # the two recordings differ here: fades in 0.2 s
for k in B['ticks']:
    c = k.get('creeper'); t = k['time'] - h0 + t1
    if c and k['time'] >= h0 - 1e-6: rows.append(r3([t, -c['pos'][0], lerp(shift, t) - c['pos'][1], c['pos'][2], c['yaw'] + 180, c['swell_0_1'] + max(0, 1 - (t - t1) / .2) * jump]))
dead = T[-1]; drop = rows[-1]                                                       # what it leaves lies where it vanished
event = next(c for c in take['cues'] if c.get('mark') == 'pick_up')                  # its videoEvent says when, in time of the film
m, sec = event['videoEvent'].split()[0].split(':'); picked = round(int(m) * 60 + float(sec) - event['video'] + event['t'], 2)
out = dict(source=f'게임 전투 기록 {os.path.basename(a.d1a)[:-5]}, {os.path.basename(a.d1b)[:-5]}', provisional=False, creeper=rows, hits=T, dead=dead,
           hide=round(rows[-1][0] + .05, 2), item=dict(x=drop[1], y=drop[2], **{'from': round(drop[0] + .05, 2), 'to': picked}),
           player=[r3([t, 0, y]) for t, y in player], take='T7', turn='right', anchor=[1.0, round(mark['turn_back'] - .4, 2)], aim=[round(T[0] - .2, 2), dead])
json.dump(out, open(a.o, 'w', encoding='utf-8'), ensure_ascii=False)
for t, d in zip(T, dist): print(f'hit {t}: person {lerp(player, t):+.2f} m, creeper {d:.2f} m away')
v = [abs(q[2] - p[2]) / (q[0] - p[0]) for p, q in zip(rows, rows[1:]) if q[3] == p[3] == 0]
print(len(rows), 'samples, walking speed up to', round(max(v), 2), 'm/s; person ends at', round(y, 2), 'item', out['item'])
