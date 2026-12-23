"""Make takes.json for the capture page from the project's shot list.

  python tools/build_takes.py <sequence takes.json> [-o takes.json]

Keeps the page's own test take (first in the current takes.json) and attaches track_<id>.json where one exists.
"""
import argparse, json, os
ap = argparse.ArgumentParser(); ap.add_argument('src'); ap.add_argument('-o', default=os.path.join(os.path.dirname(__file__), '..', 'takes.json'))
a = ap.parse_args()
new = json.load(open(a.src, encoding='utf-8')); old = json.load(open(a.o, encoding='utf-8'))
new['takes'] = [k for k in old['takes'] if k['id'] == '시험'] + [k for k in new['takes'] if k['id'] != '시험']
for k in new['takes']:
    f = f"track_{k['id']}.json"
    if os.path.exists(os.path.join(os.path.dirname(os.path.abspath(a.o)), f)): k['track'] = f
json.dump(new, open(a.o, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(len(new['takes']), 'takes,', [k['id'] for k in new['takes'] if 'track' in k], 'with a track')
