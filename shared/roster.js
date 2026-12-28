// ─────────────────────────────────────────────────────────────────────────────
// ROSTER — who can carry a bill NEXT session, as opposed to who has a record.
//
// Two sources:
//   data/mga.json     anyone missing from the General Assembly's own member list
//                     has already left.
//   data/roster.json  what that list can't show between an election and the
//                     January swearing-in: who is leaving, who changed chamber,
//                     and newly announced committee seats and posts. Every entry
//                     names its source.
//                     Once build-data runs on or after `effective`, the official
//                     list covers all of it and the file is ignored.
//
// roster.json: { effective: 'YYYY-MM-DD', sources: { key: url },
//   leaving: [{ id, name, why, source }],
//   moving:  [{ id, name, chamber, district, source }],
//   joining: [{ name, party, chamber, district }],          no record yet
//   committees: [{ chamber, name, chair, vice, members?, note?, source }],
//   posts:   [{ id, name, posts: [], source }] }            replaces their posts
// Committees are matched by name: the official site's codes change.
// ─────────────────────────────────────────────────────────────────────────────
export function applyRoster({ legislators, mga = null, roster = null }) {
  const live = roster && !(mga?.generated && mga.generated.slice(0, 10) >= roster.effective) ? roster : null;
  const leaving = new Map((live?.leaving || []).map(x => [x.id, x]));
  const moving = new Map((live?.moving || []).map(x => [x.id, x]));
  let people = mga?.people;

  const out = legislators.map(l => {
    if (leaving.has(l.id)) return { ...l, out: leaving.get(l.id).why || 'Leaving office' };
    if (moving.has(l.id)) { const m = moving.get(l.id); return { ...l, from: l.chamber, chamber: m.chamber, district: m.district || l.district }; }
    if (people && Object.keys(people).length && !people[l.id]) return { ...l, out: 'No longer in office' };
    // after the swearing-in the official list knows a new chamber before the database does
    const p = people?.[l.id];
    if (!live && p?.chamber && p.chamber !== l.chamber) return { ...l, from: l.chamber, chamber: p.chamber, district: p.district || l.district };
    return { ...l };
  });
  const byId = new Map(out.map(l => [l.id, l]));
  const serves = (id, c) => { const l = byId.get(id); return !!l && !l.out && l.chamber === c.chamber; };
  const announced = new Map((live?.committees || []).map(x => [x.chamber + '|' + x.name, x]));

  const committees = (mga?.committees || []).map(c => {
    if (c.former) return c;
    const o = announced.get(c.chamber + '|' + c.name) || {}, gone = [];
    const seat = (role, label) => {
      if (role in o) return o[role];                               // null means announced as open
      if (!c[role] || serves(c[role], c)) return c[role];
      gone.push(`${label} ${byId.get(c[role])?.name || ''}`.trim());
      return null;
    };
    let chair = seat('chair', 'chair'), vice = seat('vice', 'vice chair');
    if (vice && vice === chair) vice = null;                       // promoted: the old post is open
    const note = o.note || (gone.length ? `The ${gone.join(' and ')} ${gone.length > 1 ? 'are' : 'is'} leaving this seat. No successor on file yet.` : null);
    return { ...c, chair, vice, note, members: (o.members || c.members || []).filter(id => serves(id, c)) };
  });

  // Posts belong to a chamber, so someone who changes chamber starts without one.
  if (live && people) {
    const posts = new Map((live.posts || []).map(x => [x.id, x.posts]));
    people = Object.fromEntries(Object.entries(people).map(([id, p]) => [id, { ...p, leadership: posts.get(id) ?? (moving.has(id) || leaving.has(id) ? [] : p.leadership) }]));
  }
  return { legislators: out, committees, people: people || {}, joining: live?.joining || [], effective: live?.effective || null };
}
