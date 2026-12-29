"""Team site (demo mode in dist/preview): add an extra accepted district to a question, save, see it in the list,
reopen and remove it. Run: python3 scripts/build.py && python3 test/admin_also_smoke.py (needs playwright + Chrome)"""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(HERE, '..', 'dist', 'preview')
PORT = 8792
errors = []

def check(c, msg):
    if not c: raise AssertionError(msg)
    print('  ok ·', msg)

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1'], cwd=SITE,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                                        args=['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--no-first-run'])
            ctx = await b.new_context(viewport={'width': 1280, 'height': 900}, locale='th-TH', timezone_id='Asia/Bangkok')
            await ctx.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=''))
            await ctx.route('https://*.wikimedia.org/**', lambda r: r.fulfill(status=200, content_type='image/svg+xml', body='<svg xmlns="http://www.w3.org/2000/svg"/>'))
            pg = await ctx.new_page()
            pg.on('console', lambda m: errors.append(m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
            pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
            await pg.goto('http://127.0.0.1:%d/index.html#admin' % PORT, wait_until='load'); await pg.wait_for_timeout(1500)
            await pg.click('#ad-tabs button[data-view="questions"]'); await pg.wait_for_timeout(500)
            await pg.click('.ad-table tr.click >> nth=0'); await pg.wait_for_timeout(500)
            also = pg.locator('.ad-also')
            check(await also.count() == 1 and 'ไม่มี' in await also.text_content(), 'editor shows the นับว่าถูกด้วย field, empty')
            sels = also.locator('select')
            await sels.nth(0).select_option(label='เพชรบุรี'); await pg.wait_for_timeout(100)
            await sels.nth(1).select_option(label='อ.ชะอำ'); await also.get_by_role('button', name='เพิ่ม').click(); await pg.wait_for_timeout(200)
            check('อ.ชะอำ จ.เพชรบุรี' in await also.text_content(), 'chip added')
            await also.locator('select').nth(1).select_option(label='อ.ชะอำ')      # province choice is kept after an add
            await also.get_by_role('button', name='เพิ่ม').click(); await pg.wait_for_timeout(200)
            check('นับว่าถูกอยู่แล้ว' in await pg.text_content('#ad-toast'), 'adding it twice is refused')
            # a content change on a checked question clears the check (published needs it again before saving)
            if await pg.locator('button.ad-btn.ok:has-text("ฉันตรวจครบแล้ว")').count():
                await pg.click('button.ad-btn.ok:has-text("ฉันตรวจครบแล้ว")'); await pg.wait_for_timeout(200)
            await pg.click('button.ad-btn.primary:has-text("บันทึก")'); await pg.wait_for_timeout(800)
            await pg.click('#ad-tabs button[data-view="questions"]'); await pg.wait_for_timeout(400)
            row = pg.locator('.ad-table tr.click >> nth=0')
            check('+1' in await row.text_content(), 'list shows +1 accepted district')
            await row.click(); await pg.wait_for_timeout(400)
            check('อ.ชะอำ จ.เพชรบุรี' in await pg.locator('.ad-also').text_content(), 'saved and reopened with the chip')
            await pg.click('.ad-also .ad-x'); await pg.wait_for_timeout(200)
            check('ไม่มี' in await pg.locator('.ad-also').text_content(), 'chip removed')
            await pg.screenshot(path=os.path.join(HERE, 'claude-app', 'shots', 'admin-also.png'), full_page=False)
            await b.close()
    finally:
        srv.terminate()
    print('console errors/warnings:', errors or 'none')
    if errors: sys.exit(1)
    print('ADMIN ALSO SMOKE PASSED')

asyncio.run(main())
