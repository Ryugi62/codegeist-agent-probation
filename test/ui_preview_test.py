"""승인 화면 실브라우저 시험 — 미리보기(실제 애플리케이션 로직 + 메모리 저장소)를 Playwright로 조작한다.
실행: npm run ui && python3 test/ui_preview_test.py  (SPEC 「관문 3」 UI 수용기준 · UX 3차 막힘 2건의 회귀 시험)"""
import pathlib, sys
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
    check('승인 결과에도 남은 승인 전·후 숫자', '→' in st.split('\n')[0])
    check('쓰인 초안의 옛 Undone 줄은 지워짐', 'Undone' not in st)
    check('결과 줄 누적(앞 결과가 남음)', pg.locator(f'{LANE} .card-status .status-line').count() >= 2)
    check('콘솔 오류 0 (390)', not errs)
    pg.close()

    pg, errs = open_page(b, {'width': 390, 'height': 844})
    w0 = writes(pg)
    pg.locator('li.item[data-draft="draft-1"] .btn.primary, li.item[data-draft="draft-1"] .btn.tonal').first.dblclick()
    pg.wait_for_timeout(5500)
    check('승인 두 번 탭이 Undo를 누르지 않음 → 쓰기 1', writes(pg) == w0 + 1)
    pg.locator('li.item.conflict').get_by_role('button', name='Keep decision').click(); pg.wait_for_timeout(5500)
    st = pg.locator('section.card[data-lane="triage-bot/transition/PAY"] .card-status').inner_text()
    check('결정 유지 결과에 남은 승인 변화(→) 표시', '→' in st)
    check('콘솔 오류 0 (390 두 번 탭)', not errs)
    pg.close()

    for vp in ({'width': 1280, 'height': 900}, {'width': 390, 'height': 844}):
        pg, errs = open_page(b, vp)
        ov = pg.locator('li.item.conflict').get_by_role('button', name='Override')
        y0 = ov.bounding_box()['y']; ov.click(); pg.wait_for_timeout(100)
        y1 = pg.locator('li.item.conflict .btn.danger').bounding_box()['y']
        check(f'Override 확정 대기 때 버튼이 제자리({vp["width"]})', abs(y1 - y0) < 2)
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
    b.close()
sys.exit(1 if fails else 0)
