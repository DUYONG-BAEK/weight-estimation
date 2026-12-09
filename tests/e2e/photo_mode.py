"""사진 모드 E2E 테스트 (가상 사진 생성 → 헤드리스 Chrome으로 아이폰 화면 흉내)
순서: python tests/mock_vllm.py & ; (cd server && VLLM_BASE_URL=http://127.0.0.1:8001/v1 python app.py) & ;
      python tests/e2e/make_scene.py ; python tests/e2e/photo_mode.py   (pillow, playwright 필요)
"""
import os
OUT = os.environ.get('E2E_OUT', '/tmp/e2e')
os.makedirs(OUT, exist_ok=True)
import asyncio, json, math
from playwright.async_api import async_playwright
truth = json.load(open(OUT + '/truth.json'))
W, H = 1600, 1200

async def drag_all(page, handles, targets):
    """handles: {id: [x,y]} 현재 위치(사진 좌표), targets: {id: [x,y]}. 잘못 잡지 않는 순서로 끈다."""
    box = await page.locator('#photo-canvas').bounding_box()
    k = box['width'] / W
    grab = 34 / k
    to_css = lambda p: (box['x'] + p[0] * k, box['y'] + p[1] * k)
    remaining = dict(handles)
    while remaining:
        for hid, pos in remaining.items():
            others = {o: p for o, p in handles.items() if o != hid}
            nearest = min(handles, key=lambda o: math.dist(handles[o], pos))
            blocks = any(math.dist(targets[hid], p) < grab for o, p in others.items() if o in remaining)
            if nearest == hid and not blocks:
                break
        else:
            hid = next(iter(remaining))  # 피할 수 없으면 그냥 진행
        sx, sy = to_css(handles[hid]); tx, ty = to_css(targets[hid])
        await page.mouse.move(sx, sy); await page.mouse.down()
        await page.mouse.move((sx + tx) / 2, (sy + ty) / 2, steps=5)
        await page.mouse.move(tx, ty, steps=5); await page.mouse.up()
        handles[hid] = list(targets[hid]); del remaining[hid]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None, args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=3,
            user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/160.0 Mobile/15E148 Safari/604.1')
        page = await ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto('http://127.0.0.1:8080/')
        await page.wait_for_function("!document.getElementById('photo-start-btn').disabled")
        print('status:', await page.text_content('#status'))
        await page.click('#photo-start-btn')
        await page.set_input_files('#photo-mode-input', OUT + '/scene.jpg')
        await page.wait_for_selector('#photo-edit:not(.hidden)')
        await page.wait_for_timeout(300)
        init_ref = {f'r{i}': [x * W, y * H] for i, (x, y) in enumerate([(0.3, 0.62), (0.7, 0.62), (0.78, 0.86), (0.22, 0.86)])}
        await drag_all(page, init_ref, {f'r{i}': truth['ref'][i] for i in range(4)})
        await page.screenshot(path=OUT + '/step1.png')
        await page.click('#photo-next')
        await page.wait_for_timeout(200)
        init_obj = {'A': [0.5 * W, 0.5 * H], 'B': [0.66 * W, 0.44 * H], 'C': [0.34 * W, 0.44 * H], 'D': [0.5 * W, 0.28 * H]}
        await drag_all(page, init_obj, {k: truth[k] for k in 'ABCD'})
        print('live:', await page.text_content('#photo-live'))
        await page.screenshot(path=OUT + '/step2.png')
        await page.click('#photo-next')
        await page.wait_for_selector('.candidate', timeout=10000)
        await page.screenshot(path=OUT + '/candidates.png', full_page=True)
        await page.locator('.candidate').first.click()
        await page.fill('input[type=number]', '380')
        await page.fill('input[placeholder^="예: 30"]', '30 x 20 x 10')
        await page.click('text=결과 저장')
        await page.wait_for_selector('text=저장했습니다', timeout=5000)
        print('result:', (await page.text_content('#result'))[:220])
        await page.screenshot(path=OUT + '/result.png', full_page=True)
        await page.wait_for_timeout(3500)
        print('page errors:', errors)
        await b.close()
asyncio.run(main())
