import { STATE, topicCounts, committeeName } from '../store.js';
import { scoreTopic, topicStats, topicCommittees, withAccess } from '../../shared/scoring.js';
import { $, esc, pct, num, scoreBars, scoreWord, partyChip, partyName, memberMeta, topicLabel, subtopicLabel, inSentence, on, openModal, toast, downloadCSV, lastName, bar, nextSession } from '../ui.js';
import { relsFor, STRENGTH, staffColor } from '../relationships.js';
import { openLegislator } from './legislator.js';
import { navigate } from '../router.js';

const S = { topic: null, sub: null, view: 'list', all: false, rows: [], picks: new Map() };

// Rows for a topic with everything the UI needs: our relationships, the
// "best for us" score, and a plain description of any committee seat.
export function champions(topic, sub = null, { access = true } = {}) {
  const rows = scoreTopic(STATE.index, topic, { subtopic: sub });
  for (const r of rows) {
    r.rels = relsFor(r.legislator_id);
    r.strength = r.rels[0]?.strength || 0;
    r.best = access ? withAccess(r.champion, r.strength) : r.champion;
    r.posts = r.power.posts || [];
  }
  return rows;
}
export function seatText(r) {
  if (!r.seat) return null;
  const name = committeeName(r.seat.code) || 'the committee';
  const role = { chair: 'Chairs', vice: 'Vice chair of', member: 'Sits on' }[r.seat.role];
  return { label: `${role} ${name}`, tip: `${name} hears ${pct(r.seat.share)} of ${r.chamber === 'senate' ? 'Senate' : 'House'} bills in this area`, strong: r.seat.role !== 'member' };
}

// ── landing ──────────────────────────────────────────────────────────────────
export function renderLanding() {
  const ns = nextSession(), day = ns.start.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
  $('countdown').textContent = ns.inSession ? 'The General Assembly is in session'
    : `${ns.days} day${ns.days === 1 ? '' : 's'} until the ${ns.start.getFullYear()} session opens on ${day}`;
  const counts = topicCounts();
  $('topic-index').innerHTML = STATE.topics.filter(t => counts[t.code]).map(t => `<a class="tile" href="#/champions/${esc(t.code)}">${esc(t.label)}</a>`).join('');
}

// ── results for one topic ────────────────────────────────────────────────────
export function openTopic(code, sub = null) {
  if (!STATE.topicByCode[code]) { navigate('#/champions'); return; }
  S.topic = code; S.sub = sub || null; S.all = false;
  $('finder-landing').hidden = true; $('finder-results').hidden = false;
  $('rtitle').textContent = topicLabel(code);
  renderSubChips(); renderGatekeepers(); renderResults();
}
export function closeTopic() { S.topic = null; $('finder-landing').hidden = false; $('finder-results').hidden = true; renderLanding(); }

function renderSubChips() {
  const t = STATE.topicByCode[S.topic];
  const all = STATE.bills.filter(b => b.topic === S.topic);
  const chips = [['', 'All of this area', all.length], ...t.subtopics.map(s => [s.code, s.label, all.filter(b => b.subtopic === s.code).length])].filter(([c, , n]) => !c || n > 0);
  $('subchips').innerHTML = chips.length > 1 ? chips.map(([c, l, n]) =>
    `<a class="chip ${((S.sub || '') === c) ? 'on' : ''}" href="#/champions/${esc(S.topic)}${c ? '/' + esc(c) : ''}"${(S.sub || '') === c ? ' aria-current="true"' : ''} title="${num(n)} bills">${esc(l)}</a>`).join('') : '';
}

// The committees that decide this area's bills, and who chairs them.
export function gatekeepersHTML(topic, sub = null) {
  let tc = topicCommittees(STATE.index, topic, sub);
  if (sub && !tc.house.length && !tc.senate.length) tc = topicCommittees(STATE.index, topic);
  const cell = (ch) => {
    const top = tc[ch].filter(c => c.share >= 0.15).slice(0, 2);
    if (!top.length) return '';
    return top.map(c => {
      const cm = STATE.committeeByCode[c.code]; if (!cm) return '';
      const chair = cm.chair && STATE.legById[cm.chair], rel = chair && relsFor(chair.id)[0];
      const vice = cm.vice && STATE.legById[cm.vice];
      return `<div class="gate"><h3>${esc(cm.name)} <span>(${ch === 'senate' ? 'Senate' : 'House'})</span></h3>
        <p>Hears ${pct(c.share)} of these bills.</p>
        <p>${chair ? `Chair: <button class="linkish" data-open="${chair.id}">${esc(chair.name)}</button>` : 'Chair: open'}${vice ? `. Vice chair: <button class="linkish" data-open="${vice.id}">${esc(vice.name)}</button>` : ''}.</p>
        ${rel ? `<p class="known">Ask through <span class="warm" style="--c:${staffColor(rel.staff)}">${esc(rel.staff.name)}</span></p>` : ''}${cm.note ? `<p class="alert">${esc(cm.note)}</p>` : ''}</div>`;
    }).join('');
  };
  const html = cell('house') + cell('senate');
  return html ? `<h2>Who decides</h2><div class="gates">${html}</div>` : '';
}
function renderGatekeepers() { $('gatekeepers').innerHTML = gatekeepersHTML(S.topic, S.sub); }

function filteredRows() {
  const party = $('f-party').value, chamber = $('f-chamber').value, led = $('f-led').checked, warm = $('f-warm').checked, seat = $('f-seat').checked;
  const sort = $('f-sort').value;
  let rows = champions(S.topic, S.sub, { access: $('f-access').checked });
  rows = rows.filter(r => (!party || r.party === party) && (!chamber || r.chamber === chamber) && (!led || r.bills_led > 0) && (!warm || r.rels.length) && (!seat || r.seat));
  const key = { champion: r => r.best, willingness: r => r.willingness, effectiveness: r => r.effectiveness, laws: r => r.laws }[sort] || (r => r.best);
  rows.sort((a, b) => key(b) - key(a) || b.champion - a.champion);
  const active = [!led, seat, !$('f-access').checked].filter(Boolean).length;
  $('filter-count').textContent = active ? ` (${active})` : '';
  return rows;
}

export function renderResults() {
  if (!S.topic) return;
  const rows = S.rows = filteredRows();
  const label = S.sub ? subtopicLabel(S.topic, S.sub) : topicLabel(S.topic);
  const st = topicStats(STATE.index, S.topic);
  const known = rows.filter(r => r.rels.length).length;
  const since = STATE.index.years.at(-1);
  $('rsummary').textContent = st.decided ? `${num(st.bills)} bills since ${since}. ${num(st.laws)} of the ${num(st.decided)} substantive ones decided so far became law, or ${pct(st.rate)}.` : `${num(st.bills)} bills since ${since}.`;
  $('v-list').setAttribute('aria-pressed', String(S.view === 'list')); $('v-map').setAttribute('aria-pressed', String(S.view === 'map'));
  const shown = S.view === 'map' || S.all ? rows.length : Math.min(FIRST, rows.length);
  $('rcount').textContent = !rows.length ? '' : `${rows.length} member${rows.length === 1 ? '' : 's'}${$('f-led').checked ? ` ${rows.length === 1 ? 'has' : 'have'} led a bill` : ''} on ${inSentence(label)}${known ? `, and we know ${known}` : ''}.${shown < rows.length ? ` The first ${shown} are below.` : ''}`;
  if (!rows.length && !STATE.bills.some(b => b.topic === S.topic)) {
    $('results').innerHTML = `<div class="empty"><b>No bills are filed under ${esc(topicLabel(S.topic))} yet.</b></div>`;
    return;
  }
  if (!rows.length) {
    $('results').innerHTML = `<div class="empty"><b>No one matches these filters.</b><br>Clear one of the filters above, or pick a broader subtopic.</div>`;
    return;
  }
  $('results').innerHTML = S.view === 'map' ? mapView(rows) : `<ol class="people">${rows.slice(0, shown).map(r => personRow(r, { pick: true })).join('')}</ol>${shown < rows.length ? `<button class="btn btn-quiet more" data-all>Show all ${rows.length}</button>` : ''}`;
}
const FIRST = 8;

// One member as a row: the number, who they are, why them, and the two bars.
export function personRow(r, { pick = false, role = '', why = '', reach = '' } = {}) {
  const st = seatText(r), lift = r.best - r.champion;
  const record = r.bills_led ? `Led ${r.bills_led} bill${r.bills_led === 1 ? '' : 's'} here${r.decided ? `, ${r.laws} became law` : ''}${r.in_flight ? `, ${r.in_flight} in progress` : ''}` : 'Has only co-sponsored here, never led';
  const facts = [why || record, st?.label, r.posts[0]].filter(Boolean).map(x => esc(x) + '.').join(' ');
  const warm = r.rels.slice(0, 3).map(x => `<span class="warm" style="--c:${staffColor(x.staff)}" title="${esc(STRENGTH[x.strength])}${x.kind ? ', ' + esc(x.kind) : ''}">${esc(x.staff.name)}</span>`).join('');
  return `<li class="person">
    <span class="big-n" title="${scoreWord(r.best)}${lift > 0 ? `. Includes ${lift} points because we know them` : ''}"><span class="sr">Score </span>${r.best}</span>
    <div class="person-main">
      ${role ? `<div class="role">${esc(role)}</div>` : ''}
      <button class="name" data-open="${r.legislator_id}">${esc(r.name)}</button>
      <div class="muted">${esc(partyName(r.party))}, ${esc(memberMeta(r))}</div>
      <div>${facts}</div>
      ${warm ? `<div class="known">Ask through ${warm}</div>` : ''}${reach}
    </div>
    ${scoreBars(r.willingness, r.effectiveness)}
    ${pick ? `<label class="check"><input type="checkbox" data-pick="${r.legislator_id}" ${S.picks.has(r.legislator_id) ? 'checked' : ''}>Compare<span class="sr"> ${esc(r.name)}</span></label>` : ''}
  </li>`;
}

function mapView(rows) {
  const W = 640, H = 420, P = 44;
  const X = v => P + v / 100 * (W - P * 1.4), Y = v => H - P - v / 100 * (H - P * 1.6);
  const top = new Set(rows.slice(0, 5).map(r => r.legislator_id));
  const grid = [0, 25, 50, 75, 100].map(v => `<line class="grid" x1="${X(v)}" y1="${Y(0)}" x2="${X(v)}" y2="${Y(100)}"/><line class="grid" x1="${X(0)}" y1="${Y(v)}" x2="${X(100)}" y2="${Y(v)}"/><text class="ax" x="${X(v)}" y="${Y(0) + 16}" text-anchor="middle">${v}</text><text class="ax" x="${X(0) - 8}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('');
  const dots = rows.map(r => `<circle class="pt pt-${esc(r.party || 'I')}${r.rels.length ? ' pt-warm' : ''}" cx="${X(r.willingness).toFixed(1)}" cy="${Y(r.effectiveness).toFixed(1)}" r="${top.has(r.legislator_id) ? 6.5 : 4.5}" data-open="${r.legislator_id}" tabindex="0"><title>${esc(r.name)} (${r.party}): carries it ${r.willingness}, passes it ${r.effectiveness}${r.rels.length ? ', known to ' + r.rels.map(x => x.staff.name).join(', ') : ''}</title></circle>`).join('');
  // names sit right of their dots, or left when another top-five dot is in the way, and move down rather than overlap
  const five = rows.slice(0, 5).map(r => ({ r, x: X(r.willingness), y: Y(r.effectiveness) })).sort((a, b) => a.y - b.y);
  const last = {};
  const labels = five.map(({ r, x, y }) => {
    const left = five.some(o => o.x > x && o.x - x < 80 && Math.abs(o.y - y) < 12);
    const ty = last[left] = Math.max(y + 4, (last[left] ?? 0) + 14);
    return `<text class="pt-label" text-anchor="${left ? 'end' : 'start'}" x="${(x + (left ? -10 : 10)).toFixed(1)}" y="${ty.toFixed(1)}">${esc(lastName(r.name))}</text>`;
  }).join('');
  return `<figure class="mapfig"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Likelihood to carry versus ability to pass for ${rows.length} members">
    <rect class="sweet" x="${X(60)}" y="${Y(100)}" width="${X(100) - X(60)}" height="${Y(60) - Y(100)}"/>
    <text class="sweet-l" x="${X(100) - 6}" y="${Y(60) - 8}" text-anchor="end">Willing and able</text>
    ${grid}${dots}${labels}
    <text class="axt" x="${(X(0) + X(100)) / 2}" y="${H - 6}" text-anchor="middle">More likely to carry it</text>
    <text class="axt" transform="rotate(-90 14 ${(Y(0) + Y(100)) / 2})" x="14" y="${(Y(0) + Y(100)) / 2}" text-anchor="middle">Better at passing bills</text>
  </svg><figcaption><span class="lg"><i class="pt-D"></i>Democrat</span><span class="lg"><i class="pt-R"></i>Republican</span><span class="lg"><i class="ring"></i>We know them</span> The top five are labelled. Click any dot for details.</figcaption></figure>`;
}

// ── compare + strategy brief ─────────────────────────────────────────────────
function togglePick(id, on_) {
  if (on_) { if (S.picks.size >= 4) { toast('Compare up to four members at a time.'); return false; } S.picks.set(id, S.topic); }
  else S.picks.delete(id);
  renderTray(); return true;
}
function renderTray() {
  $('tray').classList.toggle('up', S.picks.size > 0);
  $('tray-chips').innerHTML = [...S.picks.keys()].map(id => `<span class="tchip">${esc(STATE.legById[id]?.name)}<button data-unpick="${id}" aria-label="Remove ${esc(STATE.legById[id]?.name)}">×</button></span>`).join('');
}
function pickedRows() {
  const all = champions(S.topic, S.sub);
  return [...S.picks.keys()].map(id => all.find(r => r.legislator_id === id)).filter(Boolean);
}
function openCompare() {
  if (S.picks.size < 2) { toast('Pick at least two members to compare.'); return; }
  const rows = pickedRows();
  const line = (label, f) => `<tr><th scope="row">${label}</th>${rows.map(r => `<td>${f(r)}</td>`).join('')}</tr>`;
  openModal(`<h2>Compare on ${esc(inSentence(S.sub ? subtopicLabel(S.topic, S.sub) : topicLabel(S.topic)))}</h2>
    <div class="tablewrap"><table class="cmp"><thead><tr><th></th>${rows.map(r => `<th scope="col"><button class="linkish" data-open="${r.legislator_id}">${esc(r.name)}</button><span class="meta">${partyChip(r.party)} ${esc(memberMeta(r))}</span></th>`).join('')}</tr></thead><tbody>
    ${line('Overall', r => `<b class="score-n">${r.best}</b>`)}
    ${line('Carries it', r => `${bar(r.willingness, 'w')} ${r.willingness}`)}
    ${line('Passes it', r => `${bar(r.effectiveness, 'e')} ${r.effectiveness}`)}
    ${line('Bills led here', r => r.bills_led)}
    ${line('Became law', r => r.decided ? `${r.laws} of ${r.decided}` : '—')}
    ${line('Committee', r => esc(seatText(r)?.label || '—'))}
    ${line('Majority party', r => r.in_majority ? 'Yes' : 'No')}
    ${line('We know them', r => r.rels.map(x => `${esc(x.staff.name)} (${esc(STRENGTH[x.strength].toLowerCase())})`).join('<br>') || '—')}
    </tbody></table></div>`);
}

function exportCSV() {
  const rows = S.rows; if (!rows.length) return;
  downloadCSV(`champions-${S.topic}${S.sub ? '-' + S.sub : ''}-${new Date().toISOString().slice(0, 10)}.csv`, [
    ['Rank', 'Name', 'Party', 'Chamber', 'District', 'Best for us', 'Champion', 'Carries it', 'Passes it', 'Bills led', 'Co-sponsored', 'Became law', 'Decided', 'Committee seat', 'Leadership', 'Email', 'Phone', 'We know them'],
    ...rows.map((r, i) => [i + 1, r.name, r.party, r.chamber, r.district, r.best, r.champion, r.willingness, r.effectiveness, r.bills_led, r.bills_cosponsored, r.laws, r.decided, seatText(r)?.label || '', r.posts.join('; '), STATE.people[r.legislator_id]?.email || '', STATE.people[r.legislator_id]?.phone || '', r.rels.map(x => `${x.staff.name} (${STRENGTH[x.strength]})`).join('; ')]),
  ]);
}

export function setupChampions() {
  $('idea-form').addEventListener('submit', e => { e.preventDefault(); const v = $('idea-input').value.trim(); if (v.length < 4) { $('idea-input').focus(); return; } navigate('#/proposer/' + encodeURIComponent(v)); });
  $('idea-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('idea-form').requestSubmit(); } });
  on($('idea-form').parentElement, 'click', '[data-example]', el => navigate('#/proposer/' + encodeURIComponent(el.dataset.example)));
  on($('results'), 'click', '[data-all]', () => { const n = FIRST; S.all = true; renderResults(); $('results').querySelectorAll('.name')[n]?.focus(); });
  ['f-sort', 'f-party', 'f-chamber', 'f-led', 'f-warm', 'f-seat', 'f-access'].forEach(id => $(id).addEventListener('change', renderResults));
  $('v-list').addEventListener('click', () => { S.view = 'list'; renderResults(); });
  $('v-map').addEventListener('click', () => { S.view = 'map'; renderResults(); });
  $('exportbtn').addEventListener('click', exportCSV);
  for (const root of [$('results'), $('gatekeepers')]) on(root, 'click', '[data-open]', el => openLegislator(el.dataset.open, S.topic));
  on($('results'), 'keydown', 'circle[data-open]', (el, ev) => { if (ev.key === 'Enter') openLegislator(el.dataset.open, S.topic); });
  on($('results'), 'change', '[data-pick]', (el) => { if (!togglePick(el.dataset.pick, el.checked)) el.checked = false; });
  on($('tray'), 'click', '[data-unpick]', el => { S.picks.delete(el.dataset.unpick); renderTray(); document.querySelectorAll(`[data-pick="${el.dataset.unpick}"]`).forEach(c => c.checked = false); });
  $('tray-cmp').addEventListener('click', openCompare);
  $('tray-clear').addEventListener('click', () => { S.picks.clear(); renderTray(); document.querySelectorAll('[data-pick]').forEach(c => c.checked = false); });
  on($('modal'), 'click', '[data-open]', el => openLegislator(el.dataset.open, S.topic));
}
