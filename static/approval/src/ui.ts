// 승인 화면 DOM — 화면 모델(toScreen 결과)을 그리고 판정을 api로 보낸다. 데이터 출처(Forge bridge·메모리)는 모른다.
import type { Screen, ScreenGroup, ScreenItem } from '../../../src/adapters/approvalView.ts';

export interface ApprovalApi {
  screen(): Promise<Screen>;
  judge(draftId: string, verdict: 'approved' | 'rejected'): Promise<unknown>;
  judgeMany(draftIds: string[], verdict: 'approved' | 'rejected'): Promise<unknown>;
  openIssue?(issueKey: string): string | void; // 문자열을 돌려주면 결과 한 줄로 보인다(미리보기)
}
export interface MountOptions { undoMs?: number; }
const MAX_BATCH = 10;
const ARM_MS = 5000;      // 두 번 누름 확정 대기
const ARM_GUARD_MS = 400; // 이 안의 연타는 확정으로 치지 않는다

interface Pending { verb: string; what: string; at: number; deadline: number; timer: ReturnType<typeof setTimeout>; }
interface Said { text: string; lane?: string; before?: number; }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const pct = (g: ScreenGroup) => (g.needed > 0 ? Math.min(100, Math.round((g.approved / g.needed) * 100)) : 100);
const secsLeft = (p: Pending) => Math.max(1, Math.ceil((p.deadline - Date.now()) / 1000));

export function mount(root: HTMLElement, api: ApprovalApi, opts: MountOptions = {}): { refresh(): Promise<void> } {
  const undoMs = opts.undoMs ?? 4000;
  let chain: Promise<void> = Promise.resolve(); // 쓰기는 들어온 순서대로 하나씩 — 처리 중에 온 판정도 버리지 않는다
  let result: Said | null = null;
  const log = new Map<string, string[]>();    // 칸별 최근 결과 3줄 — 연달아 판정해도 앞 결과가 남는다
  const armedAt = new Map<string, number>();  // 두 번 누름 대기 — 다시 그려도 남는다
  let focusLane: string | undefined;
  let last: Screen | undefined;
  let order: string[] = [];                  // 칸 카드 순서를 판정 사이에 고정한다
  const lastPct = new Map<string, number>(); // 진행 막대를 이전 값에서 움직인다
  const pending = new Map<string, Pending>(); // 되돌리기 창 안의 단건 판정 — 다시 그려도 남는다
  // 사용자가 펼치고 접은 상태 — 다시 그려도 그대로(UX 11차, 검수 r10·r11: 판정·링크 뒤 펼침이 초기화됐다)
  let lanesOpen: boolean | undefined;
  const openRules = new Set<string>();
  setInterval(() => root.querySelectorAll<HTMLElement>('[data-undo]').forEach(b => {
    const p = pending.get(b.dataset.undo!); if (p) b.textContent = `Undo · ${secsLeft(p)}s`;
  }), 250);

  const toGo = (lane?: string) => { const l = last?.lanes.find(x => x.lane === lane); return l ? l.needed - l.approved : undefined; };
  function act(label: string, run: () => Promise<unknown>, lane?: string, done?: string) {
    chain = chain.then(async () => {
      root.setAttribute('aria-busy', 'true');
      const before = toGo(lane);
      try {
        await run();
        // 판정이 하나 끝나면 지나간 「Undone」 줄은 모든 칸에서 지운다(UX 8차 — 지난 취소가 남아 쌓이지 않게)
        void done;
        for (const [k, lines] of log) log.set(k, lines.filter(t => !t.startsWith('Undone — ')));
        result = { text: label, lane, before }; focusLane = lane;
      }
      catch (e) { result = { text: `Could not save: ${(e as Error).message}. Nothing was written — try again.`, lane }; }
      root.removeAttribute('aria-busy');
      await refresh();
    });
    return chain;
  }

  // 되돌릴 수 없는 쓰기(덮어쓰기·일괄 승인)는 두 번 눌러야 실행된다.
  // 확정 안내는 같은 자리의 보조 문장을 바꿔 쓴다(새 줄을 붙이지 않아 아래가 밀리지 않는다 — UX 8차) · 버튼에 남은 초.
  function armed(btn: HTMLButtonElement, key: string, confirmText: string, cls: string, hint: HTMLElement, hintText: string, run: () => void) {
    const original = btn.textContent ?? '';
    const originalHint = hint.textContent ?? '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    // 확정 대기 동안 버튼 폭을 고정한다 — 글자가 길어져 두 번째 누를 자리가 밀리던 결함(UX 9차)
    const label = (at: number) => { btn.textContent = `${confirmText} · ${Math.max(1, Math.ceil((ARM_MS - (Date.now() - at)) / 1000))}s`; };
    const disarm = () => {
      armedAt.delete(key); clearInterval(tick); btn.dataset.armed = ''; btn.classList.remove(cls); btn.textContent = original; btn.style.width = '';
      hint.textContent = originalHint; hint.classList.remove('arm-hint'); hint.removeAttribute('role');
    };
    const arm = (at: number) => {
      if (!btn.style.width) btn.style.width = `${btn.offsetWidth}px`; // 눌림 축소(scale) 전 폭
      btn.dataset.armed = 'true'; btn.classList.add(cls); label(at);
      hint.textContent = hintText; hint.classList.add('arm-hint'); hint.setAttribute('role', 'status');
      tick = setInterval(() => { if (btn.isConnected) label(at); else clearInterval(tick); }, 250);
      timer = setTimeout(disarm, ARM_MS - (Date.now() - at));
    };
    const prev = armedAt.get(key);
    if (prev && Date.now() - prev < ARM_MS) queueMicrotask(() => arm(prev)); // 다시 그려도 확정 대기가 풀리지 않는다
    btn.addEventListener('click', () => {
      const at = armedAt.get(key);
      if (btn.dataset.armed === 'true' && at) {
        if (Date.now() - at < ARM_GUARD_MS) return;
        clearTimeout(timer); clearInterval(tick); armedAt.delete(key); run(); return;
      }
      const now = Date.now(); armedAt.set(key, now); arm(now);
    });
  }

  // 단건 판정은 되돌리기 창을 두고 쓴다 — 그동안 행에는 「Undo」만 보이고 일괄 승인에서 빠진다.
  function hold(i: ScreenItem, lane: string, verdict: 'approved' | 'rejected', verb: string, label: string) {
    if (pending.has(i.id)) return;
    const timer = setTimeout(() => {
      pending.delete(i.id);
      void act(label, () => api.judge(i.id, verdict), lane, i.what);
    }, undoMs);
    pending.set(i.id, { verb, what: i.what, at: Date.now(), deadline: Date.now() + undoMs, timer });
    focusLane = lane;
    redraw(`[data-undo="${CSS.escape(i.id)}"]`);
  }
  function undo(id: string) {
    const p = pending.get(id); if (!p) return;
    if (Date.now() - p.at < ARM_GUARD_MS) return; // 승인 버튼 두 번 탭이 같은 자리 Undo를 누르지 않게
    clearTimeout(p.timer); pending.delete(id);
    const lane = last?.groups.find(g => g.items.some(i => i.id === id))?.lane;
    result = { text: `Undone — ${p.what} is back and nothing was written`, lane };
    redraw(`li.item[data-draft="${CSS.escape(id)}"] .btn`);
  }

  function stat(value: number, k: string, label: string, warn = false) {
    const s = el('span', 'stat');
    const v = el('strong', `stat-value${warn ? ' warn' : ''}`, String(value));
    v.dataset.k = k;
    s.append(v, ` ${label}`);
    return s;
  }

  function progressBar(g: ScreenGroup) {
    const wrap = el('div', 'progress');
    const bar = el('div', `progress-bar ${g.state}`);
    const fill = el('div', 'progress-fill');
    const to = pct(g);
    const from = lastPct.get(g.lane) ?? to;
    fill.style.width = `${from}%`;
    if (from !== to) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${to}%`; }));
    lastPct.set(g.lane, to);
    bar.append(fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(g.needed));
    bar.setAttribute('aria-valuenow', String(g.approved));
    bar.setAttribute('aria-label', g.progress);
    const text = el('p', 'progress-text');
    const m = g.progress.match(/^(\d+)( .*)$/);
    if (m) text.append(el('strong', 'progress-num', m[1]), m[2]); else text.textContent = g.progress;
    wrap.append(bar, text);
    return wrap;
  }

  const cost = (g: ScreenGroup) => (g.afterReject !== undefined ? `${g.toGo} → ${g.afterReject}` : '');
  function item(i: ScreenItem, g: ScreenGroup, primaryLeft: { v: boolean }) {
    const lane = g.lane;
    const main = primaryLeft.v && !pending.has(i.id) ? (primaryLeft.v = false, 'primary') : 'tonal';
    const row = el('li', `item${i.conflict ? ' conflict' : ''}`);
    row.dataset.draft = i.id;
    const body = el('div', 'item-body');
    const whatLine = el('p', 'item-what');
    const key = i.issueKey;
    if (key && api.openIssue && i.what.endsWith(key)) {
      const link = el('a', 'issue-link', key);
      link.href = `/browse/${key}`;
      link.addEventListener('click', ev => {
        ev.preventDefault();
        const msg = api.openIssue!(key);
        if (msg) { result = { text: msg, lane }; redraw(); }
      });
      whatLine.append(i.what.slice(0, -key.length), link);
    } else whatLine.textContent = i.what;
    body.append(whatLine);
    if (i.preview) body.append(el('p', 'item-preview', i.preview));
    // 충돌 사유는 결정 id 한 줄, 규칙 원문은 펼치기(첫 화면 밀도 — UX 8차)
    let hint: HTMLElement | undefined;
    if (i.conflict) {
      const why = el('div', 'item-why warn');
      const rule = el('details', 'rule');
      rule.open = openRules.has(i.id);
      rule.addEventListener('toggle', () => { if (rule.open) openRules.add(i.id); else openRules.delete(i.id); });
      rule.append(el('summary', undefined, `Conflicts with decision ${i.decisionId ?? ''}`.trim()), el('p', 'rule-text', i.rule ?? i.why));
      why.append(rule);
      body.append(why);
      // 안전한 버튼의 대가를 누르기 전에 숫자로(UX 8차 — 결과를 보고서야 22 → 33을 알던 것)
      hint = el('p', 'item-hint', cost(g) ? `Keeping is safe · approvals to go ${cost(g)}` : 'Keeping it is safe. It counts as a rejection.');
      body.append(hint);
    } else if (i.why) body.append(el('p', 'item-why', i.why));
    const actions = el('div', 'item-actions');
    const p = pending.get(i.id);
    if (p) {
      row.classList.add('pending');
      const u = el('button', 'btn secondary', `Undo · ${secsLeft(p)}s`);
      u.dataset.undo = i.id;
      u.addEventListener('click', () => undo(i.id));
      // 충돌 행은 위 안내에 이미 숫자가 있다 — 같은 행에 두 번 말하지 않는다(UX 10차)
      actions.append(el('span', 'pending-text', p.verb === 'Approving' || i.conflict ? `${p.verb}…` : `${p.verb}… ${cost(g) ? `approvals to go ${cost(g)}` : 'this lane will need more approvals'}`), u);
      row.append(body, actions);
      return row;
    }
    // 충돌 초안은 안전한 쪽(결정 유지 = 거절)이 주 버튼, 덮어쓰기는 두 번 눌러야 한다.
    const reject = el('button', `btn ${i.conflict ? main : 'secondary'}`, i.conflict ? 'Keep decision' : 'Reject');
    reject.addEventListener('click', () => hold(i, lane, 'rejected', i.conflict ? 'Keeping the decision' : 'Rejecting',
      `${i.conflict ? 'Kept the decision' : 'Rejected'} — ${i.what} was not written`));
    const approve = el('button', `btn ${i.conflict ? 'secondary' : main}`, i.conflict ? 'Override' : 'Approve');
    if (i.conflict) {
      const decisionId = i.decisionId ?? 'decision';
      armed(approve, `override:${i.id}`, 'Confirm', 'danger', hint!, `Confirm overrides ${decisionId}. Can't be undone.`, () => void act(`Overrode ${decisionId} — ${i.what} written to Jira`,
        () => api.judge(i.id, 'approved'), lane, i.what));
      actions.append(approve, reject);
    } else {
      approve.addEventListener('click', () => hold(i, lane, 'approved', 'Approving', `Approved — ${i.what} written to Jira`));
      actions.append(reject, approve);
    }
    row.append(body, actions);
    return row;
  }

  function group(g: ScreenGroup, said: string, primaryLeft: { v: boolean }) {
    const card = el('section', 'card');
    card.dataset.lane = g.lane;
    const head = el('header', 'card-head');
    head.append(el('h2', 'card-title', g.title.replace(/ · /g, '\u00a0· ')));
    if (g.revocations > 0) head.append(el('span', 'chip', `Sent back to probation ${g.revocations}×`));
    card.append(head, progressBar(g));
    if (said) log.set(g.lane, [said, ...(log.get(g.lane) ?? [])].slice(0, 3));
    const lines = log.get(g.lane) ?? [];
    if (lines.length > 0) {
      const st = el('div', 'card-status');
      st.setAttribute('role', 'status');
      lines.forEach((t, n) => st.append(el('p', n === 0 ? 'status-line' : 'status-line old', t)));
      card.append(st);
    }
    if (g.items.length === 0) {
      card.append(el('p', 'foot-note', 'Nothing else waiting in this lane.'));
      return card;
    }
    const batch = g.items.filter(i => !i.conflict && !pending.has(i.id)).slice(0, MAX_BATCH);
    const bulk = batch.length >= 2;
    // 화면에 채운 파란 주 버튼은 하나 — 되돌릴 수 있는 맨 위 단건 판정이 갖는다. 되돌릴 수 없는 일괄 승인은 주 버튼이 되지 않는다(UX 8차).
    const list = el('ul', 'items');
    g.items.forEach(i => list.append(item(i, g, primaryLeft)));
    card.append(list);
    if (bulk) {
      const foot = el('footer', 'card-foot');
      const all = el('button', 'btn tonal wide', `Approve ${batch.length} held writes`);
      const conflicts = g.items.filter(i => i.conflict).length;
      const over = g.items.filter(i => !i.conflict && !pending.has(i.id)).length - batch.length;
      const note = el('p', 'foot-note', conflicts > 0 ? 'The conflict above is not included — decide it on its own.'
        : over > 0 ? `The next ${over} come after these ${batch.length}.` : 'Each one is written to Jira and counts toward autonomy.');
      const keys = batch.map(i => i.issueKey ?? i.what).join(' · ');
      armed(all, `bulk:${g.lane}`, 'Confirm', 'confirm', note, `Confirm writes ${keys} to Jira. This can't be undone.`, () => {
        const ids = batch.filter(i => !pending.has(i.id)).map(i => i.id); // 확정 순간에 다시 걸러 낸다
        if (ids.length > 0) void act(`Approved ${ids.length} writes to Jira`, () => api.judgeMany(ids, 'approved'), g.lane, batch.filter(i => ids.includes(i.id)).map(i => i.what).join('\n'));
      });
      foot.append(all, note);
      card.append(foot);
    }
    return card;
  }

  function laneRow(g: ScreenGroup) {
    const tr = el('tr');
    const state = el('td');
    state.append(el('span', `badge ${g.state}`, g.state === 'autonomous' ? 'Autonomous' : 'Probation'));
    const toGo = g.needed - g.approved;
    const cell = (cls: string, text: string, label: string) => { const td = el('td', cls, text); td.dataset.label = label; return td; };
    state.dataset.label = 'State';
    tr.append(cell('lane-name', g.title, 'Lane'), state, cell('num', String(g.approved), 'Approved'),
      cell('num', g.state === 'autonomous' ? 'Reached' : `${toGo} more`, 'To autonomy'), cell('num', String(g.revocations), 'Sent back'));
    return tr;
  }

  // 마지막 화면 모델로 다시 그린다(서버를 부르지 않는다). focusSel이 있으면 그 요소로 포커스.
  function redraw(focusSel?: string) {
    const s = last; if (!s) return;
    let said = result?.text ?? '';
    if (result?.before !== undefined) {
      const after = s.lanes.find(l => l.lane === result!.lane);
      // 남은 승인 앞뒤 숫자로 말한다 — 「+11 to autonomy」는 좋은 소식처럼 거꾸로 읽혔다(UX 9차, 검수 3/3)
      const now = after ? after.needed - after.approved : result.before;
      if (now !== result.before) said += ` · approvals to go ${result.before}\u00a0→\u00a0${now}`;
    }
    const saidLane = s.empty ? undefined : result?.lane; // 다 비면 결과는 맨 위 한 줄로
    result = null;

    const page = el('main', 'page');
    const top = el('header', 'top');
    top.append(el('h1', 'title', 'Agent Probation'),
      el('p', 'lead', 'Agent writes wait here. Approving writes to Jira; a rejection raises the bar for autonomy.'));
    const stats = el('p', 'stats');
    stats.append(stat(s.waiting, 'waiting', 'waiting'));
    if (s.conflicts > 0) stats.append(' · ', stat(s.conflicts, 'conflicts', s.conflicts === 1 ? 'of them conflicts with a decision' : 'of them conflict with decisions', true));
    top.append(stats);
    page.append(top);
    if (said && !saidLane) { const st = el('p', 'page-status', said); st.setAttribute('role', 'status'); page.append(st); }

    if (s.empty) {
      const box = el('div', 'empty');
      box.append(el('p', 'empty-mark', '✓'), el('p', 'empty-text', s.empty));
      const again = el('button', 'btn secondary', 'Check again');
      again.addEventListener('click', () => { focusLane = undefined; void act('Checked — still nothing waiting', async () => undefined); });
      box.append(again);
      page.append(box);
    }
    // 방금 판정한 칸은 대기가 0이 돼도 카드가 남고, 칸 카드 순서는 판정 사이에 바뀌지 않는다.
    const shown = [...s.groups];
    const kept = !s.empty && focusLane && !shown.some(g => g.lane === focusLane) ? s.lanes.find(l => l.lane === focusLane) : undefined;
    if (kept) shown.push(kept);
    const rank = (lane: string) => { const i = order.indexOf(lane); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    shown.sort((a, b) => rank(a.lane) - rank(b.lane));
    order = shown.map(g => g.lane).concat(order.filter(l => !shown.some(g => g.lane === l)));
    const primaryLeft = { v: true };
    shown.forEach(g => page.append(group(g, g.lane === saidLane ? said : '', primaryLeft)));

    if (s.lanes.length > 0) {
      // 좁은 화면에서는 접어 둔다(카드에 이미 같은 숫자가 있다).
      const sec = el('details', 'card lanes');
      sec.open = lanesOpen ?? !window.matchMedia('(max-width: 520px)').matches;
      sec.addEventListener('toggle', () => { lanesOpen = sec.open; });
      const sum = el('summary', 'lanes-summary');
      const auto = s.lanes.filter(l => l.state === 'autonomous').length;
      const label = el('span', 'lanes-label');
      label.append(el('h2', 'card-title', 'All lanes'), el('span', 'lanes-sub', `${s.lanes.length} lanes · ${auto} autonomous`));
      const chev = el('span', 'chev', '›'); chev.setAttribute('aria-hidden', 'true');
      sum.append(label, chev);
      sec.append(sum);
      const table = el('table');
      const head = el('tr');
      ['Lane', 'State', 'Approved', 'To autonomy', 'Sent back'].forEach(h => head.append(el('th', undefined, h)));
      const thead = el('thead'); thead.append(head);
      const tbody = el('tbody'); s.lanes.forEach(g => tbody.append(laneRow(g)));
      table.append(thead, tbody);
      sec.append(table, el('p', 'foot-note',
        'A lane is one agent, one kind of write, one project. It becomes autonomous once its approvals are reliably above 85% over at least 20 decisions. Sent back counts the times a lane returned to probation.'));
      page.append(sec);
    }
    root.replaceChildren(page);

    if (focusSel) { root.querySelector<HTMLElement>(focusSel)?.focus({ preventScroll: true }); return; }
    // 판정 뒤: 결과 한 줄을 화면 안으로, 포커스는 다음 초안의 안전한 버튼으로.
    if (focusLane !== undefined) {
      const card = root.querySelector<HTMLElement>(`section.card[data-lane="${CSS.escape(focusLane)}"]`);
      if (s.empty) root.querySelector<HTMLElement>('.top')?.scrollIntoView({ block: 'start' });
      else card?.querySelector<HTMLElement>('.card-status')?.scrollIntoView({ block: 'nearest' });
      // 안전한 쪽: 충돌 행은 Keep decision(마지막), 일반 행은 Reject(처음)
      const row = card?.querySelector<HTMLElement>('.item:not(.pending)') ?? root.querySelector<HTMLElement>('.item:not(.pending)');
      const btns = row ? [...row.querySelectorAll<HTMLElement>('.item-actions .btn')] : [];
      const next = (row?.classList.contains('conflict') ? btns[btns.length - 1] : btns[0]) ?? root.querySelector<HTMLElement>('.empty .btn');
      next?.focus({ preventScroll: true });
    }
  }

  async function refresh() {
    try { last = await api.screen(); } catch (e) {
      const box = el('div', 'error');
      box.append(el('p', 'empty-text', `Could not load the queue: ${(e as Error).message}`));
      const retry = el('button', 'btn secondary', 'Try again');
      retry.addEventListener('click', () => void refresh());
      box.append(retry);
      root.replaceChildren(box);
      return;
    }
    // 이미 처리된 초안의 대기는 버린다(다른 곳에서 판정된 경우).
    const live = new Set(last.groups.flatMap(g => g.items.map(i => i.id)));
    for (const [id, p] of pending) if (!live.has(id)) { clearTimeout(p.timer); pending.delete(id); }
    redraw();
  }

  // 되돌리기 창 안에 화면을 떠나면 대기 판정을 바로 쓴다(브라우저에만 있는 타이머로 쓰기를 잃지 않게).
  window.addEventListener('pagehide', () => {
    for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); void api.judge(id, p.verb === 'Approving' ? 'approved' : 'rejected'); }
  });
  void refresh();
  return { refresh };
}
