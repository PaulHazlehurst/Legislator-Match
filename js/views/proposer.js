// The Proposer: any idea in, a game plan out.
//   area → odds → committees that decide it → who to ask → who has tried → AI read
import { STATE } from '../store.js';
import { buildSearchIndex, inferArea } from '../../shared/search.js';
import { topicStats, topicCommittees, referralWeight } from '../../shared/scoring.js';
import { $, esc, pct, topicLabel, subtopicLabel, inSentence, stoppedAt, on, toast } from '../ui.js';
import { relsFor, STRENGTH, staffColor } from '../relationships.js';
import { champions, personRow } from './champions.js';
import { billTable } from './bills.js';
import { openLegislator } from './legislator.js';
import { navigate } from '../router.js';
import { getPasscode } from '../api.js';

const P = { text: '', ai: null, aiState: 'idle', topic: null, sub: null, picked: false, subPicked: false, editing: true, refiling: false, allTried: false, engine: null, seq: 0, cross: null };
const isLaw = b => b.result === 'law' || b.result === 'law-companion';
const RULES = /^(sru|hru|exn)$/;                                   // late-filed bills pass through Rules; it isn't the policy committee
const engine = () => P.engine ||= buildSearchIndex(STATE.bills.map(b => ({ id: b.id, title: b.title })));

// ── analysis (pure: text + optional AI hints → everything the page shows) ────
export function analyse(text, { ai = null, topic = null, sub = null } = {}) {
  const inf = inferArea(engine(), text, id => STATE.billById[id], { extra: ai?.searchTerms || [], aiTopic: ai?.topicCode || null });
  const areas = inf.areas.filter(a => STATE.topicByCode[a.topic]).slice(0, 4);
  const chosen = topic || areas[0]?.topic || null;
  if (!chosen) return { areas, topic: null };
  const subtopic = sub !== null ? (sub || null) : (ai?.topicCode === chosen && ai.subtopicCode) || inf.subtopicFor(chosen);

  // similar bills: close matches, one row per policy (a bill and its companion count once)
  const top = inf.hits[0]?.score || 0, seen = new Set(), similar = [];
  for (const h of inf.hits) {
    const b = STATE.billById[h.id];
    if (!b || h.score < top * 0.45 || seen.has(b.id)) continue;
    seen.add(b.id); b.companions.forEach(c => seen.add(c));
    similar.push({ ...h, bill: b });
    if (similar.length >= 14) break;
  }
  const decided = similar.filter(s => s.bill.credit !== null);
  const laws = decided.filter(s => isLaw(s.bill));
  const area = topicStats(STATE.index, chosen);

  // repeat attempts: the same title filed in more than one session
  const byTitle = new Map();
  for (const s of similar) { const k = s.bill.title.toLowerCase(); (byTitle.get(k) || byTitle.set(k, []).get(k)).push(s.bill); }
  const repeats = [...byTitle.values()].filter(v => new Set(v.map(b => b.year)).size > 1)
    .map(v => ({ title: v[0].title, years: [...new Set(v.map(b => b.year))].sort(), passed: v.some(isLaw) }));

  // committees: where the similar bills actually went, else where the area's bills go
  const tally = { house: {}, senate: {} };
  for (const s of similar.filter(x => x.bill.topic === chosen || x.bill.secondary === chosen)) for (const [ch, code] of [[s.bill.chamber, s.bill.committee], [s.bill.chamber === 'house' ? 'senate' : 'house', s.bill.oppCommittee]])
    if (code && !code.startsWith('x-') && !RULES.test(code) && STATE.committeeByCode[code]) tally[ch][code] = (tally[ch][code] || 0) + referralWeight(STATE.index, s.bill.year) * s.score / top;
  const tc = topicCommittees(STATE.index, chosen, subtopic), tcAll = topicCommittees(STATE.index, chosen);
  const committees = ['house', 'senate'].map(ch => {
    // The area's current referral pattern is the prior; a few close matches from
    // the latest session outweigh it, older ones alone don't.
    const prior = (tc[ch].length ? tc : tcAll)[ch].filter(c => !RULES.test(c.code)), votes = { ...tally[ch] };
    for (const c of prior) votes[c.code] = (votes[c.code] || 0) + 3 * c.share;
    const code = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0];
    const best = tally[ch][code] >= 0.5;
    const cm = code && STATE.committeeByCode[code]; if (!cm) return null;
    const sent = [...STATE.index.billById.values()].filter(b => b.topic === chosen && b.credit !== null && (b.chamber === ch ? b.committee : b.oppCommittee) === code && b.chamber === ch);
    return { chamber: ch, committee: cm, from: best ? 'similar' : 'area', sent: sent.length, out: sent.length ? sent.filter(b => b.stage >= 3).length / sent.length : null };
  }).filter(Boolean);

  // the team
  const rows = champions(chosen, subtopic);
  const carried = new Map();                                     // legislator → similar bills they led
  for (const s of similar) for (const sp of STATE.sponsorsByBill.get(s.bill.id) || []) if (sp.role !== 'cosponsor') (carried.get(sp.legislator_id) || carried.set(sp.legislator_id, []).get(sp.legislator_id)).push(s.bill);
  const cmCodes = new Set(committees.map(c => c.committee.code));
  const fit = r => r.best + (carried.has(r.legislator_id) ? 12 : 0) + (r.seat && cmCodes.has(r.seat.code) ? 6 : 0);
  const ranked = rows.filter(r => r.bills_led > 0 || carried.has(r.legislator_id)).sort((a, b) => fit(b) - fit(a));
  const used = new Set(), team = [];
  const take = (role, why, pred) => { const r = ranked.find(x => !used.has(x.legislator_id) && pred(x)); if (r) { used.add(r.legislator_id); team.push({ role, why: why(r), r }); } return r; };
  const reason = r => carried.has(r.legislator_id) ? `Led ${carried.get(r.legislator_id)[0].bill_number} (${carried.get(r.legislator_id)[0].year}), a similar bill` : `Led ${r.bills_led} bill${r.bills_led === 1 ? '' : 's'} in this area, ${r.laws} became law`;
  const lead = take('Lead sponsor', reason, r => r.in_majority);
  if (lead) take(`Cross-file in the ${lead.chamber === 'senate' ? 'House' : 'Senate'}`, reason, r => r.chamber !== lead.chamber && r.in_majority);
  take('Across the aisle', r => `${reason(r)}. A minority-party co-sponsor gives bipartisan cover`, r => !r.in_majority);
  for (const c of committees) {
    const id = c.committee.chair; if (!id || used.has(id)) continue;
    const r = rows.find(x => x.legislator_id === id);
    used.add(id); team.push({ role: `Gatekeeper: chairs ${c.committee.name}`, why: 'Decides whether the bill gets a vote. Brief before the hearing', r: r || null, id });
  }
  const insiders = rows.filter(r => !used.has(r.legislator_id) && r.seat && cmCodes.has(r.seat.code) && r.bills_led > 0).slice(0, 4);
  const tried = [...carried].filter(([id]) => !used.has(id) && STATE.legById[id]).slice(0, 4).map(([id, bills]) => ({ id, bills }));

  return { areas, topic: chosen, subtopic, similar, decided: decided.length, laws: laws.length, area, repeats, committees, team, insiders, tried, classifier: inf.classifier };
}

function crossRates() {
  if (P.cross) return P.cross;
  const d = [...STATE.index.billById.values()].filter(b => b.credit !== null && b.significance === 'substantive');
  const rate = xs => xs.length ? xs.filter(isLaw).length / xs.length : null;
  return P.cross = { yes: rate(d.filter(b => b.companions.length)), no: rate(d.filter(b => !b.companions.length)) };
}

// ── rendering ────────────────────────────────────────────────────────────────
const warmHTML = (id) => relsFor(id).slice(0, 3).map(x => `<span class="warm" style="--c:${staffColor(x.staff)}" title="${esc(STRENGTH[x.strength])}">${esc(x.staff.name)}</span>`).join('');

const reachHTML = (id) => { const c = STATE.people[id];
  return `<div class="reach">${c?.email ? `<a href="mailto:${esc(c.email)}">Email</a>` : ''}${c?.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}${relsFor(id).length ? '' : `<a href="#/relationships/add/${id}">Add who knows them</a>`}</div>`; };
const areaName = code => inSentence(topicLabel(code));

function render() {
  const a = analyse(P.text, { ai: P.ai, topic: P.picked ? P.topic : null, sub: P.subPicked ? (P.sub || '') : null });
  const cr = crossRates();
  $('h-prop').textContent = P.text; $('h-prop').classList.toggle('long', P.text.length > 70);
  $('p-form').hidden = !P.editing;
  const edit = `<button class="chip" data-act="edit" aria-expanded="${P.editing}">Change the idea</button>`;
  if (!a.topic) {
    $('p-hero').innerHTML = `<div class="chips">${edit}</div>`;
    $('p-out').innerHTML = `<p class="empty"><b>Nothing in three sessions looks like this yet.</b><br>Add a few specifics: what would change, and for whom. ${P.aiState === 'loading' ? 'The AI analyst is still reading it…' : ''}</p>`;
    return;
  }
  P.topic = a.topic; P.sub = a.subtopic;
  const t = STATE.topicByCode[a.topic], area = esc(areaName(a.topic));
  const odds = a.decided >= 4 ? a.laws / a.decided : null;
  const stops = {};
  a.similar.forEach(s => { const w = stoppedAt(s.bill); if (w) stops[w] = (stops[w] || 0) + 1; });
  const topStop = Object.entries(stops).sort((x, y) => y[1] - x[1])[0];
  const asks = a.team.filter(x => !/^Gatekeeper/.test(x.role));
  const lead = asks.find(x => x.role === 'Lead sponsor'), cross = asks.find(x => /^Cross-file/.test(x.role)), aisle = asks.find(x => x.role === 'Across the aisle');
  // the chair to brief: of the committee in the lead sponsor's own chamber
  const chairs = a.committees.filter(c => c.committee.chair).sort((x, y) => (y.chamber === lead?.r.chamber) - (x.chamber === lead?.r.chamber)).map(c => c.committee.chair);
  const isChair = x => chairs.includes(x?.r.legislator_id);
  const nm = id => esc(STATE.legById[id]?.name || '');
  const ai = P.ai, tried = a.similar.slice(0, P.allTried ? 99 : 6);
  const sponsor = b => { const sp = (STATE.sponsorsByBill.get(b.id) || []).find(x => x.role !== 'cosponsor'), l = sp && STATE.legById[sp.legislator_id]; return l ? esc(l.name) + (l.out ? ' (leaving office)' : '') : ''; };
  const subLabel = a.subtopic && subtopicLabel(a.topic, a.subtopic);

  $('p-hero').innerHTML = `
    <div class="chips">${edit}<button class="chip" data-act="refile" aria-expanded="${P.refiling}">Filed under ${esc(topicLabel(a.topic))}${subLabel ? `: ${esc(subLabel)}` : ''}</button></div>
    ${P.refiling ? `<div class="refile">
      <p>Policy area</p><div class="chips">${a.areas.map(x => `<button class="chip ${x.topic === a.topic ? 'on' : ''}" data-area="${x.topic}" aria-pressed="${x.topic === a.topic}">${esc(topicLabel(x.topic))}</button>`).join('')}</div>
      ${t.subtopics.length ? `<p>More precisely</p><div class="chips"><button class="chip ${!a.subtopic ? 'on' : ''}" data-sub="" aria-pressed="${!a.subtopic}">Any</button>${t.subtopics.map(s => `<button class="chip ${s.code === a.subtopic ? 'on' : ''}" data-sub="${s.code}" aria-pressed="${s.code === a.subtopic}">${esc(s.label)}</button>`).join('')}</div>` : ''}
      <a href="#/champions">See all policy areas</a></div>` : ''}
    <div class="odds">
      ${odds != null ? `<div class="odd"><b>${pct(odds)}</b><span>of similar bills became law, ${a.laws} of ${a.decided}</span></div>` : ''}
      <div class="odd"><b>${pct(a.area.rate)}</b><span>of all ${area} bills became law${odds == null ? '. Too few similar bills to say more' : ''}</span></div>
      <div class="odd"><b>${pct(cr.yes)}</b><span>of bills filed in both chambers became law, against ${pct(cr.no)} filed in one</span></div>
    </div>`;

  $('p-out').innerHTML = `
  <article class="plan">
    ${ai?.summary ? `<p class="summary">${esc(ai.summary)}</p>` : ''}
    <section>
      <h2>Who to ask</h2>
      ${asks.length ? `<ol class="people" style="margin-top:14px">${asks.map(x => personRow(x.r, { role: x.role, why: x.why, reach: reachHTML(x.r.legislator_id) })).join('')}</ol>` : '<p class="muted">No one has led a bill in this area yet. Try a broader area above.</p>'}
      ${a.insiders.length ? `<p style="margin-top:16px">Also on the deciding committees: ${a.insiders.map(r => `<button class="linkish" data-open="${r.legislator_id}">${esc(r.name)}</button> (${r.best})`).join(', ')}.</p>` : ''}
    </section>

    <section>
      <h2>Who decides</h2>
      <div class="gates">${a.committees.map(c => { const cm = c.committee, ch = cm.chair && STATE.legById[cm.chair], v = cm.vice && STATE.legById[cm.vice], warm = ch && warmHTML(ch.id);
        return `<div class="gate"><h3>${esc(cm.name)} <span>(${c.chamber === 'senate' ? 'Senate' : 'House'})</span></h3>
          <p>${c.out != null && c.sent >= 8 ? `Votes out ${pct(c.out)} of the ${area} bills it hears first.` : c.from === 'similar' ? 'Heard the similar bills.' : 'Hears most bills in this area.'}</p>
          <p>${ch ? `Chair: <button class="linkish" data-open="${ch.id}">${esc(ch.name)}</button>` : 'Chair: open'}${v ? `. Vice chair: <button class="linkish" data-open="${v.id}">${esc(v.name)}</button>` : ''}.</p>
          ${warm ? `<p class="known">Ask the chair through ${warm}</p>` : ''}
          ${cm.note ? `<p class="alert">${esc(cm.note)}</p>` : ''}</div>`; }).join('') || '<p class="muted">No committee pattern for this yet.</p>'}</div>
    </section>

    <section>
      <h2>What to do, in order</h2>
      <ol class="steps">
        ${lead ? `<li>Ask <b>${nm(lead.r.legislator_id)}</b> to lead it.</li>` : ''}
        ${cross ? `<li>Line up <b>${nm(cross.r.legislator_id)}</b> to file the companion in the other chamber on the same day.</li>` : '<li>Find a sponsor in the other chamber and cross-file on the same day.</li>'}
        ${chairs.filter(id => id !== lead?.r.legislator_id && id !== cross?.r.legislator_id).map(id => `<b>${nm(id)}</b>`).join(' and ').replace(/^(.+)$/, '<li>Brief $1 before the hearings are scheduled. Nothing moves without the chair.</li>')}
        ${aisle ? `<li>Bring <b>${nm(aisle.r.legislator_id)}</b> on as a co-sponsor before the bill becomes contested.</li>` : '<li>Add a minority-party co-sponsor before the bill becomes contested.</li>'}
        <li>${ai?.fiscal ? esc(ai.fiscal) : 'Get ahead of the fiscal note: cost is the quiet killer in committee.'}</li>
      </ol>
    </section>

    ${ai ? `<section>
      <h2>The politics</h2>
      ${ai.framing ? `<p>${esc(ai.framing)}</p>` : ''}
      <div class="sides">
        ${ai.supporters.length ? `<div><h3>Likely allies</h3><ul>${ai.supporters.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        ${ai.opponents.length ? `<div><h3>Likely opposition</h3><ul>${ai.opponents.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        ${ai.risks.length ? `<div><h3>Watch for</h3><ul>${ai.risks.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      </div>
      <p class="fine">Written by an AI analyst from the description alone. Check it against what you know.</p>
    </section>` : ''}

    <section>
      <h2>Who has tried</h2>
      ${a.similar.length ? `<p class="muted" style="margin:4px 0 18px">${tried.length < a.similar.length ? `${tried.length} of the ${a.similar.length} closest bills.` : `The ${a.similar.length} closest bill${a.similar.length === 1 ? '' : 's'}.`}${topStop ? ` Similar bills most often stopped here: ${esc(topStop[0].toLowerCase())} (${topStop[1]} of ${a.similar.length}).` : ''}</p>
      ${billTable(tried.map(s => s.bill), { heading: 'Title, sponsor and where it stopped', sub: b => [sponsor(b), esc(stoppedAt(b))].filter(Boolean).join('. ') })}
      ${tried.length < a.similar.length ? `<button class="btn btn-quiet more" data-act="tried">Show all ${a.similar.length}</button>` : ''}
      ${a.repeats.length ? `<p style="margin-top:18px">Expect more than one session: ${a.repeats.slice(0, 2).map(r => `“${esc(r.title.slice(0, 80))}” was filed in ${r.years.join(', ')}${r.passed ? ' before it passed' : ' and has not passed yet'}`).join('; ')}.</p>` : ''}` : '<p class="muted">No similar bills in the last three sessions. That can be an opening, or a sign the idea needs a different vehicle.</p>'}
    </section>

    ${ai ? '' : `<p class="fine plan-ai">${P.aiState === 'loading' ? 'The AI analyst is reading this for allies, opposition and framing…' : P.aiState === 'locked' ? 'For allies, opposition and framing, enter the team passcode on the <a href="#/relationships">Relationships</a> page, then build the plan again. Everything above comes from the legislative record.' : P.aiState === 'off' ? 'For allies, opposition and framing, an admin can add an AI key in Vercel (see README). Everything above comes from the legislative record.' : P.aiState === 'error' ? 'The AI analyst was unavailable just now. Everything above comes from the legislative record.' : ''}</p>`}
    <p class="plan-actions"><button class="btn" data-act="print">Print or save as PDF</button><button class="btn btn-quiet" data-act="link">Copy link to this plan</button></p>
  </article>`;
}

async function askAI(text, seq) {
  P.aiState = 'loading';
  try {
    const res = await fetch('/api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-team-passcode': getPasscode() }, body: JSON.stringify({ text }) });
    const j = await res.json().catch(() => ({}));
    if (seq !== P.seq) return;
    if (!res.ok) { P.aiState = j.code === 'passcode' ? 'locked' : j.code === 'not_configured' || res.status === 404 || res.status === 501 ? 'off' : 'error'; }
    else { P.ai = j; P.aiState = 'done'; }
  } catch (_) { if (seq !== P.seq) return; P.aiState = 'off'; }
  render();
}

function blank() {
  Object.assign(P, { text: '', editing: true, seq: P.seq + 1 });
  $('h-prop').textContent = 'What do you want to pass?'; $('h-prop').classList.remove('long');
  $('p-form').hidden = false; $('p-hero').innerHTML = ''; $('p-out').innerHTML = '';
}

export function runIdea(text) {
  text = String(text || '').trim();
  $('p-text').value = text;
  if (text.length < 4) { blank(); return; }
  if (text === P.text && $('p-out').innerHTML) return;
  Object.assign(P, { text, ai: null, topic: null, sub: null, picked: false, subPicked: false, editing: false, refiling: false, allTried: false, seq: P.seq + 1 });
  P.aiState = 'loading';
  render();
  askAI(text, P.seq);
}

export function setupProposer() {
  $('p-form').addEventListener('submit', e => { e.preventDefault(); const v = $('p-text').value.trim(); if (v.length < 4) { $('p-text').focus(); return; } navigate('#/proposer/' + encodeURIComponent(v)); });
  $('p-text').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('p-form').requestSubmit(); } });
  on($('p-out'), 'click', '[data-open]', el => openLegislator(el.dataset.open, P.topic));
  on($('p-hero'), 'click', '[data-area]', el => { P.topic = el.dataset.area; P.picked = true; P.subPicked = false; render(); });
  on($('p-hero'), 'click', '[data-sub]', el => { P.sub = el.dataset.sub; P.picked = true; P.subPicked = true; render(); });
  on($('p-hero'), 'click', '[data-act]', el => {
    const act = el.dataset.act;
    if (act === 'edit') { P.editing = !P.editing; render(); if (P.editing) $('p-text').focus(); else $('p-hero').querySelector('[data-act=edit]').focus(); }
    else { P.refiling = !P.refiling; render(); $('p-hero').querySelector('[data-act=refile]').focus(); }
  });
  on($('p-out'), 'click', '[data-act]', async el => {
    if (el.dataset.act === 'tried') { P.allTried = true; render(); $('p-out').querySelectorAll('.rowlink')[6]?.focus(); return; }
    if (el.dataset.act === 'print') { document.body.classList.add('print-plan'); window.print(); document.body.classList.remove('print-plan'); }
    else { try { await navigator.clipboard.writeText(location.href); toast('Link copied.'); } catch (_) { toast('Copy the address from the address bar.'); } }
  });
}
