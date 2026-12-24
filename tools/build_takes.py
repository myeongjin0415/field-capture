"""Make takes.json for the capture page from the project's shot list.

  python tools/build_takes.py <sequence takes.json> [-o takes.json]

Keeps the page's own takes from the current takes.json (the test take first, the room scan T0c before T9) and attaches track_<id>.json where one exists.
Also joins T1+T2 and T4+T5 into long takes; the separate ones stay at the end of the list as spares.
"""
import argparse, copy, json, os

def join(a, b, title, prep, edit, add=()):
    """Play b from its first timed action (after the 3 s of standing still) right where a's last action ends. Film times stay."""
    end, start = a['cues'][-1], next(c for c in b['cues'] if c.get('video') is not None)
    prev = a['cues'][-2]
    assert abs(prev['video'] + end['t'] - prev['t'] - start['video']) < 1e-6, 'the two takes do not meet on the film timeline'
    shift = end['t'] - start['t']
    k = copy.deepcopy(a); tail = [c for c in copy.deepcopy(b['cues']) if c['t'] >= start['t']]
    for c in tail:
        c['t'] = round(c['t'] + shift, 3); c['tEnd'] = round(c['tEnd'] + shift, 3)
    k['cues'] = k['cues'][:-1] + tail
    for c in add:
        i = next(i for i, x in enumerate(k['cues']) if x['t'] > c['t'])
        c['tEnd'] = k['cues'][i]['t']; k['cues'][i - 1]['tEnd'] = c['t']; k['cues'].insert(i, dict(k['cues'][i - 1], **{'mark': None, 'videoEvent': None}, **c))
    for c in k['cues']: c['look'] = c['look'].replace('고개 숙여 노란 선 안에', '고개 숙여 선 안에')      # the longer id leaves less room
    for old, text in edit.items():
        hit = [c for c in k['cues'] if c['do'] == old]
        assert len(hit) == 1, old
        hit[0]['do'] = text
    k.update(id=a['id'] + '+' + b['id'], title=title, length=round(b['length'] + shift, 3), prep=prep, join=b['join'],
             used=a['used'].split('-')[0] + '-' + b['used'].split('-')[1], notes=a['notes'] + b['notes'])
    return k

ap = argparse.ArgumentParser(); ap.add_argument('src'); ap.add_argument('-o', default=os.path.join(os.path.dirname(__file__), '..', 'takes.json'))
a = ap.parse_args()
new = json.load(open(a.src, encoding='utf-8')); old = json.load(open(a.o, encoding='utf-8'))
own = {k['id']: k for k in old['takes'] if k['id'] in ('시험', 'T0c')}
new['takes'] = [own['시험']] + [k for k in new['takes'] if k['id'] not in own]
new['takes'].insert([k['id'] for k in new['takes']].index('T9'), own['T0c'])
by = {k['id']: k for k in new['takes']}
for a_, b_, args in [
    ('T1', 'T2', ('에러 화면부터 헤드폰까지', by['T1']['prep'],
                  {'움찔하고 주먹 쥔 팔을 떨기': '주먹 쥔 채 움찔하고 팔을 떨기'},
                  [{'t': 16.6, 'do': '떨리는 손으로 주먹 쥐기', 'video': 33.6}])),
    ('T4', 'T5', ('상자 발견부터 방문까지',
                  ['빈 책상(T3 상태), 의자는 T1+T2와 같은 자리', '침대 가운데 비우고 이불 펴기', '의자 뒤와 방문 앞 바닥 비우기, 방문은 닫아 두기',
                   '왼쪽 모니터 끄기, 컨트롤러는 책상에서 치우기'],
                  {'의자에서 일어나며 창문 보기': '의자를 다리로 밀며 일어나 창문 보기'}))]:
    k = join(by[a_], by[b_], *args)
    at = new['takes'].index(by[a_]); new['takes'].insert(at, k)
    for x in (a_, b_):
        new['takes'].remove(by[x]); by[x]['title'] = '(예비) ' + by[x]['title']; new['takes'].append(by[x])
for k in new['takes']:
    f = f"track_{k['id']}.json"
    if os.path.exists(os.path.join(os.path.dirname(os.path.abspath(a.o)), f)): k['track'] = f
json.dump(new, open(a.o, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(len(new['takes']), 'takes,', [k['id'] for k in new['takes'] if 'track' in k], 'with a track')
