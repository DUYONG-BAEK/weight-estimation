"""사진 모드 E2E 테스트 (가상 사진 생성 → 헤드리스 Chrome으로 아이폰 화면 흉내)
순서: python tests/mock_vllm.py & ; (cd server && VLLM_BASE_URL=http://127.0.0.1:8001/v1 python app.py) & ;
      python tests/e2e/make_scene.py ; python tests/e2e/photo_mode.py   (pillow, playwright 필요)
"""
import os
OUT = os.environ.get('E2E_OUT', '/tmp/e2e')
os.makedirs(OUT, exist_ok=True)
import json, math
from PIL import Image, ImageDraw
W, H = 1600, 1200
f = 26 / 43.27 * math.hypot(W, H)
def norm(a): l = math.sqrt(sum(x*x for x in a)); return [x/l for x in a]
def sub(a, b): return [x-y for x, y in zip(a, b)]
def dot(a, b): return sum(x*y for x, y in zip(a, b))
def cross(a, b): return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
C, T = [0.3, -0.45, 0.45], [0.35, 0.15, 0.05]
z = norm(sub(T, C)); x = norm(cross(z, [0, 0, 1])); y = cross(z, x)
def cam(P):
    d = sub(P, C); pc = [dot(x, d), dot(y, d), dot(z, d)]
    return (f*pc[0]/pc[2] + W/2, f*pc[1]/pc[2] + H/2)
a = math.radians(20)
P0 = [0.38, 0.02, 0]; e1 = [0.30*math.cos(a), 0.30*math.sin(a), 0]; e2 = [-0.20*math.sin(a), 0.20*math.cos(a), 0]; h = 0.10
add = lambda *v: [sum(c) for c in zip(*v)]
base = [P0, add(P0, e1), add(P0, e1, e2), add(P0, e2)]
top = [add(p, [0, 0, h]) for p in base]
img = Image.new('RGB', (W, H), (70, 60, 50))
d = ImageDraw.Draw(img)
d.polygon([cam([X, Y, 0]) for X, Y in [(-0.4, -0.2), (1.2, -0.2), (1.2, 1.0), (-0.4, 1.0)]], fill=(150, 140, 125))  # 책상
d.polygon([cam(p) for p in [[0, 0, 0], [0.297, 0, 0], [0.297, 0.21, 0], [0, 0.21, 0]]], fill=(245, 245, 240))  # A4
faces = [[base[i], base[(i+1) % 4], top[(i+1) % 4], top[i]] for i in range(4)]
faces.sort(key=lambda fc: -dot(sub([sum(p[k] for p in fc)/4 for k in range(3)], C), z))
for i, fc in enumerate(faces):
    d.polygon([cam(p) for p in fc], fill=(160 - 15*i, 110 - 10*i, 60), outline=(60, 40, 20))
d.polygon([cam(p) for p in top], fill=(185, 135, 80), outline=(60, 40, 20))
exif = Image.Exif(); exif.get_ifd(0x8769)[0xA405] = 26
img.save(OUT + '/scene.jpg', quality=92, exif=exif)
truth = {'ref': [cam(p) for p in [[0, 0, 0], [0.297, 0, 0], [0.297, 0.21, 0], [0, 0.21, 0]]],
         'A': cam(P0), 'B': cam(add(P0, e1)), 'C': cam(add(P0, e2)), 'D': cam(top[0])}
json.dump(truth, open(OUT + '/truth.json', 'w'))
print('scene ok', {k: [round(v[0]), round(v[1])] if k != 'ref' else len(v) for k, v in truth.items()})
