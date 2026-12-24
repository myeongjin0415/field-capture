"""Make takes.json for the capture page from the project's shot list.

  python tools/build_takes.py <sequence takes.json> [-o takes.json]

Keeps the page's own takes from the current takes.json (the test take first, the room scan T0c before T9) and attaches track_<id>.json where one exists.
Also joins T1+T2, T4+T5 and T6+T7+T8 into long takes; the separate ones stay at the end of the list as spares.
The joined alley take gets its own creeper track: track_T7.json moved to where T7 starts in it. Run this again after make_track.py.
"""
import argparse, copy, json, os

def join(a, b, title, prep, edit, add=()):
    """Play b from its first timed action (after the 3 s of standing still) at the same film time in a: right where a's last action ends,
    or in place of the action both takes have at the seam (the fast turns in the alley). Film times stay."""
    start = next(c for c in b['cues'] if c.get('video') is not None)
    cut = next((i for i, c in enumerate(a['cues']) if c.get('video') is not None and c['video'] >= start['video'] - 1e-6), len(a['cues']) - 1)
    end, prev = a['cues'][cut], a['cues'][cut - 1]
    assert abs(prev['video'] + end['t'] - prev['t'] - start['video']) < 1e-6, 'the two takes do not meet on the film timeline'
    shift = end['t'] - start['t']
    k = copy.deepcopy(a); tail = [c for c in copy.deepcopy(b['cues']) if c['t'] >= start['t']]
    for c in tail:
        c['t'] = round(c['t'] + shift, 3); c['tEnd'] = round(c['tEnd'] + shift, 3)
    k['cues'] = k['cues'][:cut] + tail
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

def shifted(track, d):
    """The same fight d seconds later. show = when the crosshair is drawn, so that it stays away while walking."""
    at = lambda t: round(t + d, 3)
    k = copy.deepcopy(track)
    for name in ('creeper', 'player'): k[name] = [[at(r[0]), *r[1:]] for r in k[name]]
    for name in ('hits', 'anchor', 'aim'): k[name] = [at(t) for t in k[name]]
    for name in ('dead', 'hide'): k[name] = at(k[name])
    for name in ('from', 'to'): k['item'][name] = at(k['item'][name])
    k.update(shift=d, show=[round(k['creeper'][0][0] - 0.5, 3), k['item']['to']])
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
alley = join(join(by['T6'], by['T7'], '', [], {}), by['T8'], '골목 전체, 전투와 구멍까지',
             ['낮의 골목', '앞쪽 20m가 곧고 비어 있을 것', '6m 앞에서 뒷걸음질할 길에 턱이나 차가 없을 것'], {})
alley['notes'] = ['한 번에 이어 찍습니다. 뒤돌기는 두 번 모두 오른쪽입니다.', '크리퍼 표적은 6m쯤 걸어가 멈춘 자리를 기준으로 나옵니다. 멈추면 골목 안쪽을 똑바로 봅니다.',
                  *by['T7']['notes'], *by['T8']['notes']]
new['takes'].insert(new['takes'].index(by['T6']), alley)
for x in ('T6', 'T7', 'T8'):
    new['takes'].remove(by[x]); by[x]['title'] = '(예비) ' + by[x]['title']; new['takes'].append(by[x])
here = os.path.dirname(os.path.abspath(a.o))
hit = lambda k: next(c['t'] for c in k['cues'] if c.get('mark') == 'hit_1')
track = shifted(json.load(open(os.path.join(here, 'track_T7.json'), encoding='utf-8')), round(hit(alley) - hit(by['T7']), 3))
json.dump(dict(track, take=alley['id']), open(os.path.join(here, 'track_T6-T7-T8.json'), 'w', encoding='utf-8'), ensure_ascii=False)
for k in new['takes']:
    f = f"track_{k['id'].replace('+', '-')}.json"
    if os.path.exists(os.path.join(os.path.dirname(os.path.abspath(a.o)), f)): k['track'] = f
json.dump(new, open(a.o, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(len(new['takes']), 'takes,', [k['id'] for k in new['takes'] if 'track' in k], 'with a track')
