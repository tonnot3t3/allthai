"""Run: python3 scripts/build.py && python3 test/claude-app/test_claude_app.py   (needs playwright + Chrome)
Checks dist/claude (the claude.ai app) against a mocked artifact runtime (db + user + room).
1. owner plays today's puzzle (1 question, typed answer) → shared daily doc, share text without the answer
2. read-only viewer sees the owner on the board and writes nothing (map-tap answer)
3. signed-out visitor: no online play, still plays locally
4. duel 1v1: owner + invited viewer are matched, play the same 5 questions, standings agree
5. friends room: create → join by code → host starts → pause/resume keeps opened cards → results; bad code
6. owner unlimited → shared unlimited doc; credits
7. ถูกจังหวัด ✓ (right province, wrong district) and questions whose place spans districts (question.also)
no console errors anywhere."""
import asyncio, json, os, re, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
SITE = os.path.join(REPO, 'dist/claude')            # python3 scripts/build.py first
PORT = 8790
BASE = 'http://127.0.0.1:%d/' % PORT
SHOTS = os.path.join(HERE, 'shots'); os.makedirs(SHOTS, exist_ok=True)
QJ = json.load(open(os.path.join(SITE, 'data/questions.json'), encoding='utf-8'))['questions']
BY_SRC = {q['cards'][0]['src']: q for q in QJ}
N = min(5, len(QJ))                       # questions per room game
import datetime
_today = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=7)).date()
NO = (_today - datetime.date(2026, 12, 29)).days + 1   # ปริศนาวันนี้ #NO (#1 = 29 ธ.ค. 2569, Bangkok time)
MAP = json.load(open(os.path.join(SITE, 'data/map.json'), encoding='utf-8'))
DIST = {d['id']: d for d in MAP['districts']}
PROV_TH = {p['id']: p['name_th'] for p in json.load(open(os.path.join(SITE, 'data/provinces.json'), encoding='utf-8'))['provinces']}
FAR = {'bangkok': next(d['id'] for d in MAP['districts'] if d['n'] == 'เมืองเชียงราย')}
MOCK = open(os.path.join(HERE, 'mock_claude.js'), encoding='utf-8').read()

def hav(a, b):
    import math
    r = math.radians
    s = math.sin((r(b[0]) - r(a[0])) / 2) ** 2 + math.cos(r(a[0])) * math.cos(r(b[0])) * math.sin((r(b[1]) - r(a[1])) / 2) ** 2
    return 2 * 6371.0088 * math.asin(min(1, math.sqrt(s)))
# for test 7: each question also accepts the nearest district across the province line; SAME = a wrong district in the right province
ALT, SAME = {}, {}
for _q in QJ:
    _a = DIST[_q['answer']]
    ALT[_q['id']] = min((d for d in MAP['districts'] if d['p'] != _a['p']), key=lambda d: hav(_a['ll'], d['ll']))['id']
    SAME[_q['id']] = min((d for d in MAP['districts'] if d['p'] == _a['p'] and d['id'] != _a['id']), key=lambda d: hav(_a['ll'], d['ll']))['id']
_raw = json.load(open(os.path.join(SITE, 'data/questions.json'), encoding='utf-8'))
for _q in _raw['questions']:
    _q['also'] = [ALT[_q['id']]]
QJ_ALSO = json.dumps(_raw, ensure_ascii=False).encode('utf-8')
def _photo():  # stand-in for remote photos (Wikimedia) so pages never reach the network
    import io
    from PIL import Image
    b = io.BytesIO(); Image.new('RGB', (640, 400), (110, 150, 120)).save(b, 'JPEG', quality=70); return b.getvalue()
PHOTO = _photo()

errors = []
def check(c, msg):
    if not c: raise AssertionError(msg)
    print('  ok ·', msg)
def dump(): return json.load(urllib.request.urlopen(BASE + '__db/dump'))
def shot(page, name): return page.screenshot(path=os.path.join(SHOTS, name))

PT = """id => { const svg = document.querySelector('#map-panel svg'), g = svg.querySelector('g');
  const t = svg.querySelector('text[data-for="' + id + '"]'); const pt = svg.createSVGPoint();
  pt.x = +t.getAttribute('x'); pt.y = +t.getAttribute('y'); const s = pt.matrixTransform(g.getScreenCTM()); return [s.x, s.y]; }"""

async def pick(page, did):
    """answer by tapping the map"""
    for _ in range(7):
        x, y = await page.evaluate(PT, did)
        await page.mouse.move(x, y); await page.mouse.wheel(0, -260); await page.wait_for_timeout(60)
    await page.wait_for_timeout(300)
    x, y = await page.evaluate(PT, did)
    await page.mouse.click(x, y); await page.wait_for_timeout(150)
    check(DIST[did]['n'] in await page.text_content('#a-choice'), 'map tap picked ' + DIST[did]['n'])

async def typed(page, did, query=None, quiet=False):
    """answer by typing: fill the box, choose the suggestion for this district"""
    await page.fill('#a-input', query or DIST[did]['n']); await page.wait_for_timeout(120)
    btn = page.locator('#a-sugg button[data-id="%s"]' % did)
    if not quiet: check(await btn.count() == 1, 'suggestion offered for ' + (query or DIST[did]['n']))
    await btn.click(); await page.wait_for_timeout(150)
    ch = await page.text_content('#a-choice')
    if not quiet: check(DIST[did]['n'] in ch and await page.is_hidden('#a-sugg'), 'typed answer chosen: ' + ch)

async def current_q(page):
    src = await page.get_attribute('#q-clues .clue-img img', 'src')
    return BY_SRC[src]

def wrong_for(q):
    p = DIST[q['answer']]['p']
    return FAR.get(p, 'TH1001')

async def answer(page, correct, tap=False):
    qq = await current_q(page)
    await page.click('#q-go'); await page.wait_for_timeout(350)
    did = qq['answer'] if correct else wrong_for(qq)
    await (pick(page, did) if tap else typed(page, did, quiet=True))
    await page.click('#a-confirm'); await page.wait_for_timeout(1100)
    return qq

async def wait_for(page, sel, ms=8000):
    await page.wait_for_selector(sel, state='visible', timeout=ms)

async def new_page(browser, tag, mock, questions=None):
    ctx = await browser.new_context(locale='th-TH', timezone_id='Asia/Bangkok', viewport={'width': 390, 'height': 844})
    if questions is not None:   # serve a changed questions.json (e.g. with `also`) instead of the built one
        await ctx.route('**/data/questions.json*', lambda r: r.fulfill(status=200, content_type='application/json', body=questions))
    await ctx.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=''))
    await ctx.route('https://*.wikimedia.org/**', lambda r: r.fulfill(status=200, content_type='image/jpeg', body=PHOTO))
    await ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE.rstrip('/'))
    await ctx.add_init_script('window.__MOCK = ' + json.dumps(mock) + ';')
    await ctx.add_init_script(MOCK)
    page = await ctx.new_page()
    page.on('console', lambda m: errors.append(tag + ' ' + m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: errors.append(tag + ' pageerror: ' + str(e)))
    await page.goto(BASE + 'index.html', wait_until='load'); await page.wait_for_timeout(1200)
    return page

async def play_room(page, correct, n=N, tag=''):
    for i in range(n):
        await wait_for(page, '#s-question')
        if i == 0: check('ข้อ 1/%d' % n in await page.text_content('#q-pill'), tag + ' room pill: ' + await page.text_content('#q-pill'))
        await answer(page, correct)
        nxt = page.locator('#rv-next')
        if i == n - 1: check((await nxt.text_content()).strip() == 'ดูผลในห้อง', tag + ' last reveal goes to the room')
        await nxt.click(); await page.wait_for_timeout(250)
    await wait_for(page, '#s-room')

async def main():
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, 'mockserver.py'), SITE, str(PORT)])
    time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--disable-sync'])

            print("1. owner plays today's puzzle")
            own = await new_page(b, '[owner]', {'uid': 'u-owner', 'write': True, 'owner': True})
            check(await own.title() == 'ออลไทย V2 — เกมทายที่เที่ยวระดับอำเภอ', 'title')
            check(await own.locator('meta[name="claude:search"]').count() == 1, 'claude:search meta')
            check(await own.locator('claude-header.home-tools').count() == 1, 'claude-header slot on home')
            a = own.locator('#btn-submit')
            check(await a.evaluate('e => e.tagName') == 'A' and await a.get_attribute('href') == 'https://tonnot3t3.github.io/allthai/#submit'
                  and await a.get_attribute('target') == '_blank', 'photo tile links to the real site')
            check((await own.text_content('#daily-title')).strip() == 'ปริศนาวันนี้ #%d' % NO, 'puzzle number on home')
            check((await own.text_content('#daily-badge')).strip() == 'เล่นเลย', 'daily badge before playing')
            await wait_for(own, '#online-row', 3000)
            check(await own.is_hidden('#online-note'), 'online row shown once the room connects')
            await own.fill('#nick', 'เจ้าของ'); await own.wait_for_timeout(100)
            await shot(own, 'c01-home.png')
            await own.click('#btn-daily'); await own.wait_for_timeout(400)
            qq = await current_q(own)
            check((await own.text_content('#q-pill')).strip() == 'ปริศนาวันนี้ #%d' % NO, 'question pill shows the puzzle number')
            await shot(own, 'c02-question.png')
            await own.click('#q-go'); await own.wait_for_timeout(400)
            d = DIST[qq['answer']]
            # Enter takes the top suggestion; Escape closes the list
            await own.fill('#a-input', 'เมือง'); await own.wait_for_timeout(120)
            check(await own.locator('#a-sugg button[data-id]').count() == 6, 'six suggestions for a common prefix')
            await own.press('#a-input', 'Escape'); check(await own.is_hidden('#a-sugg'), 'Escape closes suggestions')
            await own.fill('#a-input', 'zzzz'); await own.wait_for_timeout(120)
            check('ไม่พบ' in await own.text_content('#a-sugg'), 'no-match message')
            await own.fill('#a-input', 'หล่มสัก'); await own.wait_for_timeout(120)
            await own.press('#a-input', 'Enter'); await own.wait_for_timeout(200)
            check('หล่มสัก' in await own.text_content('#a-choice'), 'Enter picks the top suggestion')
            await own.fill('#a-input', d['n']); await own.wait_for_timeout(120)
            await shot(own, 'c03-typed.png')
            await typed(own, d['id'])
            await own.click('#a-confirm'); await own.wait_for_timeout(1300)
            check((await own.text_content('#rv-km')).strip() == 'ถูกอำเภอ', 'typed answer scores as correct (%s)' % qq['topic'])
            check((await own.text_content('#rv-next')).strip() == 'ดูสรุปปริศนา', 'reveal leads to the puzzle summary')
            await own.click('#rv-next'); await own.wait_for_timeout(500)
            check(await own.is_visible('#s-summary'), 'summary after the one question')
            check((await own.text_content('#sum-title')).strip() == 'ถูกอำเภอ!', 'summary title')
            share = await own.text_content('#share-text')
            check(share.startswith('ออลไทย #%d' % NO) and '🎯' in share and 'การ์ด 🟦⬜' in share, 'share text: ' + share.replace('\n', ' | '))
            check(d['n'] not in share and qq['topic'] not in share, 'share text does not reveal the answer')
            await shot(own, 'c04-summary.png')
            await own.wait_for_timeout(1500)
            st = dump()
            dd = st.get('daily/u-owner')
            check(dd and dd['score'] == 1000 and dd['no'] == NO and dd['name'] == 'เจ้าของ' and len(dd['scores']) == 1, 'shared daily doc: %s' % dd)
            s = st.get('stats/u-owner') or {}
            check(len(s.get('answers', {})) == 1 and s.get('dailyFinished'), 'test metrics written')
            await own.click('#sum-board') if await own.locator('#sum-board').count() else await own.click('#sum-home')
            if not await own.is_visible('#s-board'):
                await own.click('#btn-board')
            await own.wait_for_timeout(800)
            check('shared' in (await own.get_attribute('#b-src', 'class') or ''), 'leaderboard reads the shared store')
            check('เจ้าของ' in await own.text_content('#b-table') and ('ปริศนาวันนี้ #%d' % NO) in await own.text_content('#b-rule'), 'owner row + puzzle rule on the board')
            await own.click('#b-back'); await own.wait_for_timeout(200)
            check('เล่นแล้ว 1,000 คะแนน' in await own.text_content('#daily-sub') and (await own.text_content('#daily-badge')).strip() == 'ดูผล', 'home shows today is done')

            print('2. read-only viewer')
            vw = await new_page(b, '[viewer]', {'uid': 'u-viewer', 'write': False})
            await vw.click('#btn-board'); await vw.wait_for_timeout(1200)
            check('เจ้าของ' in await vw.text_content('#b-table'), 'viewer sees the owner on the shared board')
            await vw.click('#b-back')
            await vw.click('#btn-unl'); await vw.wait_for_timeout(400)
            await answer(vw, True, tap=True)
            check((await vw.text_content('#rv-km')).strip() == 'ถูกอำเภอ', 'map tap still works')
            await vw.click('#rv-next'); await vw.wait_for_timeout(400)
            q2 = await current_q(vw); d2 = DIST[q2['answer']]
            await vw.click('#q-go'); await vw.wait_for_timeout(350)
            await typed(vw, d2['id'], 'อ.' + d2['n'] + ' ' + PROV_TH.get(d2['p'], ''))
            await vw.click('#a-confirm'); await vw.wait_for_timeout(1100)
            check((await vw.text_content('#rv-km')).strip() == 'ถูกอำเภอ', 'typed "อ.<name> <province>" works')
            await vw.get_by_role('button', name='เล่นแค่นี้').click(); await vw.wait_for_timeout(800)
            check(not any(k.endswith('/u-viewer') for k in dump()), 'viewer wrote nothing to the shared store')
            check(await vw.evaluate('window.__writes || 0') == 0, 'viewer page attempted no writes')
            await vw.click('#b-back') if await vw.is_visible('#s-board') else None
            await vw.fill('#nick', 'เพื่อน'); await vw.wait_for_timeout(100)

            print('3. signed-out visitor')
            so = await new_page(b, '[signed-out]', {'signedOut': True})
            check(await so.is_hidden('#online-row'), 'no online buttons without the runtime')
            await so.click('#btn-unl'); await so.wait_for_timeout(400)
            await answer(so, True)
            check((await so.text_content('#rv-km')).strip() == 'ถูกอำเภอ', 'plays without the store')
            nr = await new_page(b, '[no-room]', {'uid': 'u-public', 'write': False, 'noRoom': True})
            await nr.wait_for_timeout(300)
            check(await nr.is_hidden('#online-row') and 'เชิญ' in await nr.text_content('#online-note'), 'no room → invite note: ' + await nr.text_content('#online-note'))

            print('4. duel 1v1')
            await own.click('#btn-duel'); await own.wait_for_timeout(300)
            check(await own.is_visible('#on-seeking'), 'owner is seeking')
            await shot(own, 'c05-seeking.png')
            await vw.click('#btn-duel')
            await wait_for(own, '#s-room'); await wait_for(vw, '#s-room')
            check((await own.text_content('#rm-title')).strip() == 'ดวล 1v1' and await own.is_hidden('#rm-code-box'), 'matched into a duel room')
            await wait_for(own, '#countdown', 4000)
            await shot(own, 'c06-countdown.png')
            await wait_for(own, '#s-question'); await wait_for(vw, '#s-question')
            q_own = (await current_q(own))['id']; q_vw = (await current_q(vw))['id']
            check(q_own == q_vw, 'both play the same first question')
            if len(QJ) > N: check(q_own != qq['id'], "today's puzzle is kept out of the duel")
            check('ดวล 1v1' in await own.text_content('#q-pill'), 'duel pill')
            await asyncio.gather(play_room(own, True, tag='[owner]'), play_room(vw, False, tag='[viewer]'))
            await own.wait_for_timeout(700); await vw.wait_for_timeout(300)
            so_ = await own.text_content('#rm-status'); sv = await vw.text_content('#rm-status')
            check('จบเกมแล้ว' in so_ and 'คุณชนะ' in so_, 'owner standings: ' + so_)
            check('ผู้ชนะ: เจ้าของ' in sv, 'viewer standings: ' + sv)
            t = await own.text_content('#rm-table')
            check('{:,}'.format(N * 1000) in t and 'เพื่อน' in t and t.count('ครบ') == 2, 'table has both players, both done')
            hosts = [pg for pg in (own, vw) if await pg.is_visible('#rm-start')]
            check(len(hosts) == 1 and (await hosts[0].text_content('#rm-start')).strip() == 'ดวลอีกรอบ', 'rematch button on exactly one page (the duel host)')
            await shot(own, 'c07-duel-result.png')
            for pg in (own, vw):
                await pg.click('#rm-leave'); await pg.locator('#modal button.primary').click(); await pg.wait_for_timeout(300)
                check(await pg.is_visible('#s-online'), 'left the duel room')

            print('5. friends room')
            await own.click('#on-create'); await wait_for(own, '#s-room')
            code = (await own.text_content('#rm-code')).strip()
            check(re.fullmatch(r'[A-Z0-9]{5}', code) is not None and await own.is_visible('#rm-start'), 'room created with code ' + code)
            await own.click('#rm-copy'); await own.wait_for_timeout(200)
            await vw.fill('#on-code', code.lower()); await vw.click('#on-join button[type="submit"]')
            await wait_for(vw, '#s-room'); await vw.wait_for_timeout(900)
            check('รอเจ้าของห้องกดเริ่ม · ในห้อง 2 คน' in await vw.text_content('#rm-status'), 'joiner waits for the host')
            check('เจ้าของห้อง' in await vw.text_content('#rm-table') and await vw.is_hidden('#rm-start'), 'joiner sees the host, no start button')
            await shot(vw, 'c08-room-lobby.png')
            await own.click('#rm-start')
            await wait_for(own, '#s-question'); await wait_for(vw, '#s-question')
            check(('ห้อง ' + code) in await own.text_content('#q-pill'), 'room pill shows the code')
            # pause mid-question with a second card open, come back: the card stays open (no free multiplier reset)
            await own.click('#q-clues .clue.locked:not([disabled])'); await own.wait_for_timeout(150)
            mult = (await own.text_content('#q-mult')).strip()
            await own.click('#q-back'); await wait_for(own, '#s-room')
            check((await own.text_content('#rm-play')).strip() == 'กลับไปเล่นต่อ', 'resume button while a question is open')
            await own.click('#rm-play'); await wait_for(own, '#s-question')
            check((await own.text_content('#q-mult')).strip() == mult and mult != '1.0', 'opened cards kept after resume (×%s)' % mult)
            check('ในห้อง 2 คน · ยังไม่มีใครตอบ' in await own.text_content('#q-meta'), 'live line on the question: ' + await own.text_content('#q-meta'))
            await asyncio.gather(play_room(own, True, tag='[owner]'), play_room(vw, True, tag='[viewer]'))
            await own.wait_for_timeout(700)
            check('จบเกมแล้ว' in await own.text_content('#rm-status'), 'room game over: ' + await own.text_content('#rm-status'))
            check((await own.text_content('#rm-start')).strip() == 'เล่นอีกรอบ', 'host can start another round')
            await shot(own, 'c09-room-result.png')
            await vw.click('#rm-leave'); await vw.locator('#modal button.primary').click(); await vw.wait_for_timeout(1200)
            check('เพื่อน' not in await own.text_content('#rm-table'), 'leaver disappears from the host table')
            await vw.fill('#on-code', 'zzzzz'); await vw.click('#on-join button[type="submit"]')
            await vw.wait_for_timeout(9000)
            check(await vw.is_visible('#s-online') and 'ไม่พบห้อง ZZZZZ' in await vw.text_content('#on-msg'), 'unknown code → not found')
            await own.click('#rm-leave'); await own.locator('#modal button.primary').click(); await own.wait_for_timeout(200)
            await own.click('#on-back'); await own.wait_for_timeout(200)

            print('7. ถูกจังหวัด ✓ + อำเภอที่นับว่าถูกด้วย')
            pg = await new_page(b, '[also]', {'signedOut': True}, questions=QJ_ALSO)
            await pg.click('#btn-daily'); await pg.wait_for_timeout(400)
            q7 = await current_q(pg); a7 = DIST[q7['answer']]; alt7 = DIST[ALT[q7['id']]]
            await pg.click('#q-go'); await pg.wait_for_timeout(350)
            await typed(pg, SAME[q7['id']])
            await pg.click('#a-confirm'); await pg.wait_for_timeout(1300)
            check(await pg.is_visible('#rv-provok') and (await pg.text_content('#rv-provok')).strip() == 'ถูกจังหวัด ✓', 'right province, wrong district → ถูกจังหวัด ✓')
            check('ถูกจังหวัด ✓ · ห่างจากคำตอบ' in await pg.text_content('#rv-lines'), 'breakdown line says ถูกจังหวัด')
            check(await pg.is_visible('#rv-also') and alt7['n'] in await pg.text_content('#rv-also'), 'extra accepted district listed: ' + await pg.text_content('#rv-also'))
            check(await pg.locator('#rv-map path.is-answer').count() == 2, 'mini map lights both accepted districts')
            await shot(pg, 'c10-provok.png')
            await pg.click('#rv-next'); await pg.wait_for_timeout(500)
            check((await pg.text_content('#sum-title')).strip() == 'ถูกจังหวัด ✓', 'summary title says ถูกจังหวัด ✓')
            check('และอีก 1 อำเภอ' in await pg.text_content('#sum-cats'), 'summary notes the extra accepted district')
            share = await pg.text_content('#share-text')
            check('ถูกจังหวัด ✓' in share and a7['n'] not in share and PROV_TH.get(a7['p'], '~') not in share, 'share: ' + share.replace('\n', ' | '))
            await pg.click('#sum-home'); await pg.wait_for_timeout(300)
            await pg.click('#btn-unl'); await pg.wait_for_timeout(400)
            q8 = await current_q(pg)
            await pg.click('#q-go'); await pg.wait_for_timeout(350)
            await typed(pg, ALT[q8['id']])
            await pg.click('#a-confirm'); await pg.wait_for_timeout(1200)
            check((await pg.text_content('#rv-km')).strip() == 'ถูกอำเภอ' and 'นับว่าถูก' in await pg.text_content('#rv-you'), 'the district across the line counts as correct: ' + await pg.text_content('#rv-you'))
            check(await pg.is_hidden('#rv-provok'), 'no ถูกจังหวัด chip on a correct answer')
            await shot(pg, 'c11-also-correct.png')
            await pg.click('#rv-next'); await pg.wait_for_timeout(400)
            q9 = await current_q(pg); far = wrong_for(q9)
            if DIST[far]['p'] in (DIST[q9['answer']]['p'], DIST[ALT[q9['id']]]['p']): far = 'TH1001' if DIST[q9['answer']]['p'] != 'bangkok' else FAR['bangkok']
            await pg.click('#q-go'); await pg.wait_for_timeout(350)
            await typed(pg, far)
            await pg.click('#a-confirm'); await pg.wait_for_timeout(1200)
            near = min((q9['answer'], ALT[q9['id']]), key=lambda i: hav(DIST[far]['ll'], DIST[i]['ll']))
            km = hav(DIST[far]['ll'], DIST[near]['ll'])
            shown = (await pg.text_content('#rv-km')).strip()
            check(await pg.is_hidden('#rv-provok') and shown == '{:,} กม.'.format(round(km)) if km >= 10 else True, 'wrong province: no chip, distance to the nearest accepted district (%s, expected %.0f กม.)' % (shown, km))
            check('ถึงอำเภอที่ถูกที่ใกล้ที่สุด' in await pg.text_content('#rv-km-sub'), 'distance note names the nearest accepted district')

            print('6. owner unlimited → shared unlimited doc; credits')
            await own.click('#btn-unl'); await own.wait_for_timeout(400)
            await answer(own, True)
            await own.get_by_role('button', name='เล่นแค่นี้').click(); await own.wait_for_timeout(1200)
            u = dump().get('unlimited/u-owner')
            check(u and u['rounds'] == 1 and u['total'] == 1000, 'shared unlimited doc: %s' % u)
            await own.click('#b-back'); await own.click('#btn-credits'); await own.wait_for_timeout(300)
            imgs = await own.text_content('#cr-images')
            check('Kriengsak' in imgs or 'Commons' in imgs, 'credits list image sources')
            await b.close()
    finally:
        srv.terminate()
    print('console errors/warnings:', errors or 'none')
    if errors: sys.exit(1)
    print('CLAUDE APP TEST PASSED')

asyncio.run(main())
