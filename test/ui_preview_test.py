"""승인 화면 실브라우저 시험 — 미리보기(실제 애플리케이션 로직 + 메모리 저장소)를 Playwright로 조작한다.
실행: npm run ui && python3 test/ui_preview_test.py  (SPEC 「관문 3」 UI 수용기준 · UX 3차 막힘 2건의 회귀 시험)"""
import pathlib, re, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent / 'static/approval/preview'
TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css'}
LANE = 'section.card[data-lane="triage-bot/comment/PAY"]'

def open_page(b, vp):
    pg = b.new_page(viewport=vp); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    def handle(route):
        f = ROOT / (route.request.url.split('preview.local/')[1] or 'index.html')
        route.fulfill(status=200, body=f.read_bytes(), headers={'content-type': TYPES.get(f.suffix, 'text/plain')})
    pg.route('http://preview.local/**', handle); pg.goto('http://preview.local/'); pg.wait_for_selector('.stat-value')
    return pg, errs

waiting = lambda pg: pg.locator('.stat-value[data-k=waiting]').inner_text()
writes = lambda pg: pg.evaluate('__probation.jiraWrites.length')
fails = []
def check(name, ok):
    print(('ok   ' if ok else 'FAIL ') + name); ok or fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg, errs = open_page(b, {'width': 390, 'height': 844})
    w0 = writes(pg)
    row = pg.locator('li.item[data-draft="draft-1"]')
    row.get_by_role('button', name='Approve').click()
    check('단건 승인 → Undo 표시 · 쓰기 0', row.get_by_role('button', name='Undo').count() == 1 and writes(pg) == w0)
    pg.wait_for_timeout(500); row.get_by_role('button', name='Undo').click(); pg.wait_for_timeout(4500)
    check('Undo → 4.5초 뒤에도 쓰기 0 · 대기 4', writes(pg) == w0 and waiting(pg) == '4')
    check('Undo 뒤 확인 문장 「Undone」', 'Undone' in pg.locator(f'{LANE} .card-status').inner_text())
    pg.locator('li.item[data-draft="draft-1"]').get_by_role('button', name='Approve').click(); pg.wait_for_timeout(1500)
    pg.locator('li.item[data-draft="draft-2"]').get_by_role('button', name='Approve').click(); pg.wait_for_timeout(7000)
    check('1.5초 간격 연속 승인 2건 → 둘 다 쓰임(막힘 1 회귀)', writes(pg) == w0 + 2 and waiting(pg) == '2')
    check('결과 한 줄은 칸 카드 안 · 화면 안', pg.locator(f'{LANE} .card-status').count() == 1)
    st = pg.locator(f'{LANE} .card-status').inner_text()
    check('승인 결과는 남은 승인 앞뒤 숫자(approvals to go 4 → 3 — 부호 없음, UX 9차)', bool(re.search(r'approvals to go \d+\s→\s\d+', st.split('\n')[0])) and 'to autonomy' not in st)
    check('쓰인 초안의 옛 Undone 줄은 지워짐', 'Undone' not in st)
    check('결과 줄 누적(앞 결과가 남음)', pg.locator(f'{LANE} .card-status .status-line').count() >= 2)
    check('콘솔 오류 0 (390)', not errs)
    pg.close()

    pg, errs = open_page(b, {'width': 390, 'height': 844})
    w0 = writes(pg)
    pg.locator('li.item[data-draft="draft-1"] .btn.primary, li.item[data-draft="draft-1"] .btn.tonal').first.dblclick()
    pg.wait_for_timeout(5500)
    check('승인 두 번 탭이 Undo를 누르지 않음 → 쓰기 1', writes(pg) == w0 + 1)
    pg.locator('li.item.conflict').get_by_role('button', name='Keep decision').click(); pg.wait_for_timeout(300)
    ub = pg.locator('li.item.conflict button[data-undo]').bounding_box(); ct = pg.locator('li.item.conflict').inner_text()
    check(f'10-1 390 대기 행 Undo 버튼 폭 ≥88·화면 안(폭 {ub["width"]:.0f}, 오른쪽 {ub["x"] + ub["width"]:.0f})', ub['width'] >= 88 and ub['x'] + ub['width'] <= 390 - 16)
    check('10-1 대기 행에 남은 승인 숫자는 한 번만', len(re.findall(r'\d+\s→\s\d+', ct)) == 1)
    check('10-1 390 가로 스크롤 0(대기 중)', pg.evaluate('document.documentElement.scrollWidth') <= 390)
    pg.wait_for_timeout(5200)
    st = pg.locator('section.card[data-lane="triage-bot/transition/PAY"] .card-status').inner_text()
    check('결정 유지 결과에 남은 승인 앞뒤 숫자(approvals to go 22 → 33 — +N 부호 없음)', bool(re.search(r'approvals to go \d+\s→\s\d+', st)) and '+' not in st)
    check('콘솔 오류 0 (390 두 번 탭)', not errs)
    pg.close()

    for vp in ({'width': 1280, 'height': 900}, {'width': 390, 'height': 844}):
        pg, errs = open_page(b, vp)
        ov = pg.locator('li.item.conflict').get_by_role('button', name='Override')
        b0 = ov.bounding_box(); y0 = b0['y']; ov.click(); pg.wait_for_timeout(100)
        b1 = pg.locator('li.item.conflict .btn.danger').bounding_box(); y1 = b1['y']
        check(f'Override 확정 대기 때 버튼이 제자리({vp["width"]})', abs(y1 - y0) < 2)
        check(f'9-2 Override 확정 대기 때 폭·가로 위치 그대로({vp["width"]}: {b0["width"]:.0f}→{b1["width"]:.0f})', abs(b1['width'] - b0['width']) < 1 and abs(b1['x'] - b0['x']) < 1)
        pg.close()
    pg, errs = open_page(b, {'width': 1280, 'height': 900})
    w0 = writes(pg)
    pg.locator('li.item[data-draft="draft-1"]').get_by_role('button', name='Reject').click()
    bulk = pg.locator(f'{LANE} .card-foot .btn')
    check('거절 대기 중 일괄 버튼에서 그 초안이 빠짐', bulk.inner_text() == 'Approve 2 held writes')
    bulk.click(); check('일괄 첫 누름은 쓰기 0', writes(pg) == w0)
    check('확정 대기 안내는 되돌릴 수 없음을 말함', "can't be undone" in pg.locator(f'{LANE} .arm-hint').inner_text())
    pg.wait_for_timeout(500); bulk.click(); pg.wait_for_timeout(5000)
    written = pg.evaluate('__probation.jiraWrites')
    check('일괄 확정 → 2건만 쓰이고 거절한 PAY-12는 안 쓰임(막힘 2 회귀)', len(written) == w0 + 2 and not any('PAY-12' in x for x in written))
    order = pg.eval_on_selector_all('section.card[data-lane]', 'e => e.map(x => x.dataset.lane)')
    check('판정 뒤 칸 카드 순서 유지', order[0] == 'triage-bot/transition/PAY')
    check('대기 건을 「not included」로 세지 않음', 'not included' not in pg.locator(f'{LANE}').inner_text())
    check('채운 파란 주 버튼은 하나', pg.locator('.btn.primary').count() <= 1)
    check('콘솔 오류 0 (1280)', not errs)
    # ── UX 8차(검수 r3 고칠 것 5) ──
    pg, errs = open_page(b, {'width': 1280, 'height': 800})
    hint = pg.locator('li.item.conflict .item-hint').inner_text()
    check('8-1 충돌 행: 누르기 전에 유지 대가를 숫자로(22 → 33 꼴)', bool(re.search(r'\d+\s→\s\d+', hint)))
    why = pg.locator('li.item.conflict .item-why').inner_text()
    check('8-5 충돌 사유는 한 줄(결정 id) · 원문은 펼치기', len(why) <= 48 and 'WF-1' in why and pg.locator('li.item.conflict details.rule').count() == 1)
    vis = pg.evaluate("() => [...document.querySelectorAll('li.item')].filter(e => { const r = e.getBoundingClientRect(); return r.bottom <= innerHeight; }).length")
    check(f'8-5 PC 1280×800 첫 화면 초안 ≥3 (실측 {vis})', vis >= 3)
    row = pg.locator('li.item.conflict'); h0 = row.bounding_box()['height']
    row.get_by_role('button', name='Override').click(); pg.wait_for_timeout(100)
    h1 = row.bounding_box()['height']
    check(f'8-5 확정 안내가 아래를 밀지 않음(행 높이 {h0:.0f}→{h1:.0f})', abs(h1 - h0) < 2)
    pg.wait_for_timeout(5300)
    pg.locator('li.item[data-draft="draft-1"]').get_by_role('button', name='Reject').click()
    check('8-1 거절 대기 문장에도 숫자(4 → 15 꼴)', bool(re.search(r'\d+\s→\s\d+', pg.locator('li.item[data-draft="draft-1"] .pending-text').inner_text())))
    pg.locator('li.item[data-draft="draft-1"]').get_by_role('button', name='Undo').click(force=True); pg.wait_for_timeout(600)
    pg.locator('li.item[data-draft="draft-1"]').get_by_role('button', name='Undo').click(); pg.wait_for_timeout(300)
    pg.locator('li.item.conflict').get_by_role('button', name='Keep decision').click(); pg.wait_for_timeout(5500)
    check('8-4 다른 칸을 판정하면 지나간 Undone 줄은 지워짐', 'Undone' not in pg.locator(LANE).inner_text())
    check('8-2 충돌이 끝나도 일괄 승인은 주 버튼이 아님', pg.locator('.card-foot .btn.primary').count() == 0)
    check('8-2 주 버튼 1개는 되돌릴 수 있는 단건 판정', pg.locator('li.item .btn.primary').count() == 1 and pg.locator('.btn.primary').count() == 1)
    bg = pg.locator('.card-status').first.evaluate('e => getComputedStyle(e).backgroundColor')
    check(f'8-4 결과 줄은 회색 상자가 아님({bg})', bg in ('rgba(0, 0, 0, 0)', 'transparent', 'rgb(255, 255, 255)'))
    bulk = pg.locator(f'{LANE} .card-foot .btn'); bw0 = bulk.bounding_box()['width']; bulk.click(); pg.wait_for_timeout(1200)
    bt = bulk.inner_text(); foot = pg.locator(f'{LANE} .card-foot')
    check(f'8-2 일괄 확정 대기는 초읽기({bt})', bool(re.search(r'Confirm · \ds', bt)))
    check('9-2 확정 대기에도 버튼 폭 그대로(손가락 아래 버튼이 밀리지 않음)', abs(bulk.bounding_box()['width'] - bw0) < 1)
    check('8-2 확정 대기 모양이 바뀜(흰 바탕·테두리)', bulk.evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(255, 255, 255)')
    check('8-2 확정 안내에 대상 이슈 키', all(k in foot.inner_text() for k in ('PAY-12', 'PAY-15', 'PAY-18')))
    check('8-5 일괄 확정 대기 때 보조 문장은 한 줄만', foot.locator('p').count() == 1)
    pg.wait_for_timeout(4500)
    summ = pg.locator('.lanes-summary')
    check('8-3 접힘 칸 표에 펼침 표시·한 줄 요약', summ.locator('.chev').count() == 1 and 'autonomous' in summ.inner_text())
    check('콘솔 오류 0 (8차 1280)', not errs)
    pg.close()
    pg, errs = open_page(b, {'width': 390, 'height': 844})
    vis = pg.evaluate("() => [...document.querySelectorAll('li.item')].filter(e => { const r = e.getBoundingClientRect(); return r.bottom <= innerHeight; }).length")
    check(f'8-5 390×844 첫 화면 초안 ≥2 (실측 {vis})', vis >= 2)
    check('8-3 390에서 접힌 칸 표 요약 보임', 'lanes' in pg.locator('.lanes-summary').inner_text())
    check('콘솔 오류 0 (8차 390)', not errs)
    pg.close()
    b.close()
sys.exit(1 if fails else 0)
