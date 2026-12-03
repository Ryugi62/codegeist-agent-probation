// 승인 화면 DOM — 화면 모델(toScreen 결과)을 그리고 판정을 api로 보낸다. 데이터 출처(Forge bridge·메모리)는 모른다.
import type { Screen, ScreenGroup, ScreenItem } from '../../../src/adapters/approvalView.ts';

export interface ApprovalApi {
  screen(): Promise<Screen>;
  judge(draftId: string, verdict: 'approved' | 'rejected'): Promise<unknown>;
  judgeMany(draftIds: string[], verdict: 'approved' | 'rejected'): Promise<unknown>;
  openIssue?(issueKey: string): string | void; // 문자열을 돌려주면 결과 한 줄로 보인다(미리보기)
}
const MAX_BATCH = 10;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function mount(root: HTMLElement, api: ApprovalApi): { refresh(): Promise<void> } {
  let busy = false;
  let toast: { text: string; lane?: string; rejected?: boolean } | null = null;
  let focusLane: string | undefined;

  async function act(label: string, run: () => Promise<unknown>, lane?: string, rejected = false) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try { await run(); toast = { text: label, lane, rejected }; focusLane = lane; }
    catch (e) { toast = { text: `Could not save: ${(e as Error).message}` }; }
    busy = false;
    root.removeAttribute('aria-busy');
    await refresh();
  }

  // 되돌릴 수 없는 쓰기(덮어쓰기·일괄 승인)는 두 번 눌러야 실행된다. 5초 뒤 원래대로.
  function armed(btn: HTMLButtonElement, confirmText: string, run: () => void) {
    const original = btn.textContent ?? '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    btn.addEventListener('click', () => {
      if (btn.dataset.armed === 'true') { clearTimeout(timer); run(); return; }
      btn.dataset.armed = 'true';
      btn.classList.add('danger');
      btn.textContent = confirmText;
      timer = setTimeout(() => { btn.dataset.armed = ''; btn.classList.remove('danger'); btn.textContent = original; }, 5000);
    });
  }

  function afterText(s: Screen): string {
    if (!toast) return '';
    if (!toast.lane) return toast.text;
    const l = s.lanes.find(x => x.lane === toast!.lane);
    if (!l) return toast.text;
    const now = l.state === 'autonomous' ? 'This lane is now autonomous.' : `${plural(l.needed - l.approved, "more approval")} to autonomy.`;
    return `${toast.text}. ${toast.rejected ? 'A rejection raises the bar — ' : ''}${now}`;
  }

  function stat(value: string, label: string) {
    const s = el('div', 'stat');
    s.append(el('strong', 'stat-value', value), el('span', 'stat-label', label));
    return s;
  }

  function progressBar(g: ScreenGroup) {
    const wrap = el('div', 'progress');
    const bar = el('div', `progress-bar ${g.state}`);
    const fill = el('div', 'progress-fill');
    fill.style.width = `${g.needed > 0 ? Math.min(100, Math.round((g.approved / g.needed) * 100)) : 100}%`;
    bar.append(fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(g.needed));
    bar.setAttribute('aria-valuenow', String(g.approved));
    wrap.append(bar, el('p', 'progress-text', g.progress));
    return wrap;
  }

  function item(i: ScreenItem, lane: string, solo: boolean) {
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
        if (msg) { toast = { text: msg }; void refresh(); }
      });
      whatLine.append(i.what.slice(0, -key.length), link);
    } else whatLine.textContent = i.what;
    body.append(whatLine);
    if (i.preview) body.append(el('p', 'item-preview', i.preview));
    if (i.why) body.append(el('p', `item-why${i.conflict ? ' warn' : ''}`, i.why));
    const actions = el('div', 'item-actions');
    // 충돌 초안은 안전한 쪽(결정 유지 = 거절)이 주 버튼, 덮어쓰기는 두 번 눌러야 한다.
    const main = solo ? 'primary' : 'tonal';
    const reject = el('button', `btn ${i.conflict ? main : 'secondary'}`, i.conflict ? 'Keep decision' : 'Reject');
    const keptLabel = i.conflict ? `Kept the decision — ${i.what} was not written` : `Rejected — ${i.what} was not written`;
    reject.addEventListener('click', () => act(keptLabel, () => api.judge(i.id, 'rejected'), lane, true));
    const approve = el('button', `btn ${i.conflict ? 'secondary' : main}`, i.conflict ? 'Override' : 'Approve');
    const decisionId = i.conflict ? i.why.match(/decision (\S+):/)?.[1] ?? 'the decision' : '';
    const approveRun = () => act(i.conflict ? `Overrode ${decisionId} — ${i.what} written to Jira` : `Approved — ${i.what} written to Jira`,
      () => api.judge(i.id, 'approved'), lane);
    if (i.conflict) armed(approve, `Confirm — write despite ${decisionId}`, approveRun);
    else approve.addEventListener('click', approveRun);
    if (i.conflict) actions.append(approve, reject); else actions.append(reject, approve);
    row.append(body, actions);
    return row;
  }

  function group(g: ScreenGroup) {
    const card = el('section', 'card');
    card.dataset.lane = g.lane;
    const head = el('header', 'card-head');
    head.append(el('h2', 'card-title', g.title));
    if (g.revocations > 0) head.append(el('span', 'chip', `Sent back ${plural(g.revocations, 'time')}`));
    card.append(head, progressBar(g));
    if (g.note && g.items.length > 0) card.append(el('p', 'card-note', g.note));
    const batch = g.items.filter(i => !i.conflict).slice(0, MAX_BATCH);
    const solo = batch.length < 2;
    if (g.items.length === 0) {
      card.append(el('p', 'foot-note', 'Nothing else waiting in this lane.'));
      return card;
    }
    const list = el('ul', 'items');
    g.items.forEach(i => list.append(item(i, g.lane, solo)));
    card.append(list);
    if (!solo) {
      const foot = el('footer', 'card-foot');
      const all = el('button', 'btn primary wide', `Approve ${batch.length} held writes`);
      armed(all, `Confirm — write ${batch.length} to Jira`, () => act(`Approved ${batch.length} writes in ${g.title}`,
        () => api.judgeMany(batch.map(i => i.id), 'approved'), g.lane));
      const note = g.items.length > batch.length ? 'Conflicts are left for you to check one by one.' : 'Each one is written to Jira and counted toward autonomy.';
      foot.append(all, el('p', 'foot-note', note));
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

  async function refresh() {
    let s: Screen;
    try { s = await api.screen(); } catch (e) {
      const box = el('div', 'error');
      box.append(el('p', 'empty-text', `Could not load the queue: ${(e as Error).message}`));
      const retry = el('button', 'btn secondary', 'Try again');
      retry.addEventListener('click', () => void refresh());
      box.append(retry);
      root.replaceChildren(box);
      return;
    }
    const page = el('main', 'page');
    const top = el('header', 'top');
    top.append(el('h1', 'title', 'Agent Probation'),
      el('p', 'lead', 'Agent writes wait here until a lane earns autonomy from your approvals.'));
    const stats = el('div', 'stats');
    const c = stat(String(s.conflicts), s.conflicts === 1 ? 'conflicts with a decision' : 'conflict with decisions');
    if (s.conflicts > 0) c.classList.add('warn');
    stats.append(c, stat(String(s.waiting), s.waiting === 1 ? 'write waiting' : 'writes waiting'));
    top.append(stats);
    page.append(top);
    const said = afterText(s);
    toast = null;
    if (s.empty) {
      const box = el('div', 'empty');
      box.append(el('p', 'empty-mark', '✓'), el('p', 'empty-text', s.empty));
      const again = el('button', 'btn secondary', 'Check again');
      again.addEventListener('click', () => { focusLane = undefined; void act('Queue checked — still nothing waiting', async () => undefined); });
      box.append(again);
      page.append(box);
    }
    s.groups.forEach(g => page.append(group(g)));
    // 방금 판정한 칸의 마지막 초안이 빠져도 카드는 남겨 남은 승인 변화를 보여 준다.
    const kept = focusLane && !s.empty && !s.groups.some(g => g.lane === focusLane) ? s.lanes.find(l => l.lane === focusLane) : undefined;
    if (kept) page.append(group(kept));
    if (s.lanes.length > 0) {
      const sec = el('section', 'card lanes');
      sec.append(el('h2', 'card-title', 'All lanes'));
      const table = el('table');
      const head = el('tr');
      ['Lane', 'State', 'Approved', 'To autonomy', 'Sent back'].forEach(h => head.append(el('th', undefined, h)));
      const thead = el('thead'); thead.append(head);
      const tbody = el('tbody'); s.lanes.forEach(g => tbody.append(laneRow(g)));
      table.append(thead, tbody);
      sec.append(table, el('p', 'foot-note', 'A lane = one agent × one write kind × one project. Autonomy needs a 95% Wilson lower bound on approvals ≥ 0.85 over at least 20 decisions.'));
      page.append(sec);
    }
    const live = el('p', `toast${said ? ' show' : ''}`, said);
    live.setAttribute('role', 'status');
    page.append(live);
    root.replaceChildren(page);
    if (said) setTimeout(() => live.classList.remove('show'), 6000);
    // 판정 뒤 포커스를 다음 초안(같은 칸 먼저)으로 — 다시 그려도 키보드 위치를 잃지 않는다.
    if (focusLane !== undefined) {
      const next = root.querySelector<HTMLElement>(`section.card[data-lane="${CSS.escape(focusLane)}"] .item .btn`)
        ?? root.querySelector<HTMLElement>('.item .btn') ?? root.querySelector<HTMLElement>('.empty .btn');
      next?.focus({ preventScroll: true });
    }
  }

  void refresh();
  return { refresh };
}
