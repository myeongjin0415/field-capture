"""Make track_T7.json: the creeper the person looks at during the fight, in the frame of the take (see target.js).

  python tools/make_track.py temp                       provisional path, from the table in the 3rd sequence
  python tools/make_track.py d1 D1A.json D1B.json       from the fight recorded in the game

With "d1" the two recordings are joined at their first hits, which is placed at the hit_1 cue. The cues of T7 in takes.json
are moved so that hit_1..hit_4 fall on the recorded hits.
"""
import argparse, json, math, os
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
ap = argparse.ArgumentParser(); ap.add_argument('mode', choices=['temp', 'd1']); ap.add_argument('files', nargs='*')
ap.add_argument('--takes', default=os.path.join(HERE, 'takes.json')); ap.add_argument('-o', default=os.path.join(HERE, 'track_T7.json'))
a = ap.parse_args()
doc = json.load(open(a.takes, encoding='utf-8')); take = next(k for k in doc['takes'] if k['id'] == 'T7')
mark = {c['mark']: c['t'] for c in take['cues'] if c.get('mark')}
cue_hits = [mark[f'hit_{i}'] for i in range(1, 5)]
r3 = lambda row: [round(v, 3) for v in row]


def lerp(rows, t):
    if t <= rows[0][0]: return rows[0][1:]
    for p, q in zip(rows, rows[1:]):
        if t <= q[0]:
            k = (t - p[0]) / (q[0] - p[0]); return [u + k * (v - u) for u, v in zip(p[1:], q[1:])]
    return rows[-1][1:]


if a.mode == 'temp':
    h1, h2, h3, h4 = cue_hits; turn = mark['turn_back']
    # y: the person starts at 0 facing +y, the creeper comes from behind (-y)
    player = [[0, 0, 0], [h1 - .6, 0, 0], [h1, 0, .4], [h1 + .8, 0, .4], [h2 - .3, .1, 1.2], [h2 + 1, .1, 1.2], [h3 - .2, .2, 1.6], [h4, .2, 1.6],
              [h4 + .8, .2, 1.0], [h4 + 2.4, .2, 1.0], [h4 + 4.4, .2, -2.0]]
    path = [[turn - .2, 0, -2.3], [turn + .6, 0, -2.0], [h1, 0, -1.9], [h1 + .45, .1, -3.2], [h1 + .8, .1, -3.2], [h2, .2, -.7], [h2 + .45, 0, -1.9],
            [h2 + .8, 0, -1.9], [h3, .3, -.3], [h3 + .4, .25, .1], [h4, .2, .1], [h4 + .4, .3, -.4], [h4 + 1, .3, -.4]]
    fuses = [(turn - .2, h1), (h3 + .4, h4)]
    rows, t = [], path[0][0]
    while t <= path[-1][0] + 1e-6:
        x, y = lerp(path, t); px, py = lerp(player, t)
        z = max([0] + [0.35 * math.sin(math.pi * (t - h) / .45) for h in (h1, h2) if 0 < t - h < .45])
        swell = max([0] + [min(1, (t - f) / 1.5) for f, e in fuses if f <= t < e])
        rows.append(r3([t, x, y, z, math.degrees(math.atan2(px - x, py - y)), swell])); t += .05
    out = dict(source='임시 궤적 (3차 시퀀스의 전투 표)', provisional=True, creeper=rows, hits=cue_hits, dead=h4, hide=h4 + 1,
               item=dict(x=.3, y=-1.3, **{'from': h4 + 1, 'to': h4 + 3.6}), player=player)
else:
    A, B = (json.load(open(f, encoding='utf-8')) for f in a.files)
    hits = lambda d: [k['time'] for k in d['ticks'] if k['hit']]
    hA, hB = hits(A), hits(B)
    if not hA or len(hB) < 2: raise SystemExit(f'not enough hits: D1a {len(hA)}, D1b {len(hB)}')
    # D1a: the person starts facing away, like the take. D1b: the person faces the creeper, so it is turned round.
    def read(d, flip):
        s = -1 if flip else 1; out = []
        for k in d['ticks']:
            c, p = k.get('creeper'), k['player']['pos']
            # a dead creeper leaves the recording: no row for it
            out.append((k['time'], [s * p[0], s * p[1]], c and [s * c['pos'][0], s * c['pos'][1], c['pos'][2], c['yaw'] + (180 if flip else 0), c.get('swell_0_1', 0)]))
        return out
    ra, rb = read(A, False), read(B, True); t1 = cue_hits[0]
    at = lambda r, t: min((x for x in r if x[2]), key=lambda x: abs(x[0] - t))
    a1, b1 = at(ra, hA[0]), at(rb, hB[0])
    shift = [a1[2][i] - b1[2][i] for i in (0, 1)]                                # the creeper is continuous at the join
    jump = [a1[1][i] - (b1[1][i] + shift[i]) for i in (0, 1)]                    # the person's difference fades out in 1 s
    rows, player = [], []
    for t, p, c in ra:
        if t < hA[0]:
            player.append(r3([t - hA[0] + t1, *p])); c and rows.append(r3([t - hA[0] + t1, *c]))
    for t, p, c in rb:
        if t >= hB[0]:
            f = max(0, 1 - (t - hB[0])); T = t - hB[0] + t1
            player.append(r3([T, *(p[i] + shift[i] + f * jump[i] for i in (0, 1))])); c and rows.append(r3([T, c[0] + shift[0], c[1] + shift[1], *c[2:]]))
    rows = [r for r in rows if r[0] >= mark['turn_back'] - .2]; player = [r for r in player if r[0] >= 0]
    new = [round(h - hB[0] + t1, 2) for h in hB]
    if len(new) != 4: print(f'warning: D1b has {len(new)} hits, the cues expect 4')
    dead = new[-1]; last = rows[-1]
    out = dict(source=' + '.join(os.path.basename(f) for f in a.files), provisional=False, creeper=rows, hits=new, dead=dead, hide=round(dead + 1, 2),
               item=dict(x=last[1], y=last[2], **{'from': round(dead + 1, 2), 'to': round(dead + 3.6, 2)}), player=player)
    end = player[-1]                                                             # afterwards: walk to the item as in the shot list
    out['player'] = [p for p in player if p[0] <= dead + 1] + [r3([dead + 2.4, *end[1:]]), r3([dead + 4.4, last[1], last[2] - .7])]
    n = min(4, len(new)); src = [0, *cue_hits[:n]]; dst = [0, *new[:n]]
    def moved(t):
        if t >= src[-1]: return round(t - src[-1] + dst[-1], 2)
        for i in range(n):
            if t <= src[i + 1]: return round(dst[i] + (t - src[i]) * (dst[i + 1] - dst[i]) / (src[i + 1] - src[i]), 2)
    for c in take['cues']:
        for f in ('t', 'tEnd'):
            if f in c: c[f] = moved(c[f])
    take['length'] = moved(take['length'])
    json.dump(doc, open(a.takes, 'w', encoding='utf-8'), ensure_ascii=False, indent=1); print('T7 hits', cue_hits, '->', new, 'length', take['length'])
out.update(take='T7', turn='right', anchor=[1.0, round(mark['turn_back'] - .4, 2)], aim=[round(cue_hits[0] - .2, 2), round(out['dead'], 2)])
json.dump(out, open(a.o, 'w', encoding='utf-8'), ensure_ascii=False); print(os.path.basename(a.o), len(out['creeper']), 'samples, hits', out['hits'])
