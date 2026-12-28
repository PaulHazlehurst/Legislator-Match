// Who can carry a bill next session, and which committee will hear it.
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRoster } from '../shared/roster.js';
import { buildIndex, legislatorProfile, scoreTopic, topicCommittees } from '../shared/scoring.js';

const legislators = [
  { id: 'chair', name: 'Old Chair', party: 'D', chamber: 'senate', district: 'SD-001' },
  { id: 'vice', name: 'New Chair', party: 'D', chamber: 'senate', district: 'SD-002' },
  { id: 'mover', name: 'Mover', party: 'D', chamber: 'house', district: 'HD-003' },
  { id: 'gone', name: 'Gone', party: 'D', chamber: 'house', district: 'HD-004' },
];
const mga = { generated: '2026-12-01T00:00:00Z', people: { chair: {}, vice: {}, mover: {} }, committees: [
  { code: 'fin', name: 'Finance', chamber: 'senate', chair: 'chair', vice: 'vice', members: ['chair', 'vice'] },
  { code: 'ecm', name: 'Economic Matters', chamber: 'house', chair: 'mover', vice: null, members: ['mover'] },
] };
const roster = { effective: '2027-01-13', leaving: [{ id: 'chair', why: 'Retired' }], moving: [{ id: 'mover', chamber: 'senate', district: 'SD-009' }] };
const by = (r, id) => r.legislators.find(l => l.id === id);

test('leaving, moved and already-gone members', () => {
  const r = applyRoster({ legislators, mga, roster });
  assert.equal(by(r, 'chair').out, 'Retired');
  assert.equal(by(r, 'gone').out, 'No longer in office');
  assert.equal(by(r, 'mover').chamber, 'senate'); assert.equal(by(r, 'mover').from, 'house'); assert.ok(!by(r, 'mover').out);
});

test('a departing chair is never shown as chair; an announced successor is', () => {
  const [fin, ecm] = applyRoster({ legislators, mga, roster }).committees;
  assert.equal(fin.chair, null); assert.match(fin.note, /Old Chair/); assert.deepEqual(fin.members, ['vice']);
  assert.equal(ecm.chair, null, 'changed chamber, so the House seat is open');
  const named = applyRoster({ legislators, mga, roster: { ...roster, committees: [{ chamber: 'senate', name: 'Finance', chair: 'vice', vice: null, members: ['vice', 'mover', 'chair'] }] } }).committees[0];
  const open = applyRoster({ legislators, mga, roster: { effective: '2027-01-13', committees: [{ chamber: 'senate', name: 'Finance', chair: 'chair', vice: null }] } }).committees[0];
  assert.equal(open.vice, null, 'an explicit null does not fall back to last year');
  assert.equal(named.chair, 'vice'); assert.equal(named.vice, null); assert.equal(named.note, null);
  assert.deepEqual(named.members, ['vice', 'mover'], 'a leaving member cannot hold a seat');
});

test('the official list takes over once rebuilt after the swearing-in', () => {
  const r = applyRoster({ legislators, mga: { ...mga, generated: '2027-01-14T00:00:00Z' }, roster });
  assert.ok(!by(r, 'chair').out); assert.equal(by(r, 'mover').chamber, 'house');
});

test('posts are replaced, and dropped on a change of chamber', () => {
  const m = { ...mga, people: { chair: { leadership: ['President'] }, vice: { leadership: ['Whip'] }, mover: { leadership: ['Deputy Majority Whip'] } } };
  const p = applyRoster({ legislators, mga: m, roster: { ...roster, posts: [{ id: 'vice', posts: ['Majority Leader'] }] } }).people;
  assert.deepEqual([p.chair.leadership, p.vice.leadership, p.mover.leadership], [[], ['Majority Leader'], []]);
});
test('data/roster.json is complete and consistent', () => {
  const r = JSON.parse(fs.readFileSync(new URL('../data/roster.json', import.meta.url))), g = JSON.parse(fs.readFileSync(new URL('../data/mga.json', import.meta.url)));
  const out = new Set(r.leaving.map(x => x.id)), names = new Set(g.committees.map(c => c.chamber + '|' + c.name)), seated = [];
  for (const x of [...r.leaving, ...r.moving, ...r.committees, ...r.posts]) assert.ok(r.sources[x.source], x.name);
  for (const c of r.committees) { assert.ok(names.has(c.chamber + '|' + c.name), c.name); for (const id of [c.chair, c.vice, ...(c.members || [])]) assert.ok(!out.has(id), c.name); if (!/^Rules/.test(c.name)) seated.push(...(c.members || [])); }
  assert.equal(new Set(seated).size, seated.length, 'one policy committee each');
  // 188 seats: everyone returning, plus the newcomers, plus the open District 17 Senate seat
  assert.equal(Object.keys(g.people).filter(id => !out.has(id)).length + r.joining.length + 1, 188);
});

test('works without either file', () => {
  const r = applyRoster({ legislators }); assert.equal(r.legislators.length, 4); assert.ok(r.legislators.every(l => !l.out)); assert.deepEqual(r.committees, []);
});

const bills = [];
const add = (n, year, committee, sub = 'rent') => { for (let i = 0; i < n; i++) bills.push({ id: `b${bills.length}`, bill_number: `HB${bills.length}`, title: `T${bills.length}`, outcome: 'pending', status_stage: 'introduced', significance: 'substantive', topic: 'housing', subtopic: sub, year, committee, stage: 2 }); };
add(13, 2024, 'ent'); add(14, 2025, 'ent'); add(12, 2026, 'ecm'); add(30, 2026, 'ent', 'other');
const index = buildIndex({ bills, legislators: legislators.map(l => ({ ...l, out: l.id === 'gone' ? 'Left' : undefined })), now: new Date('2026-12-01'),
  power: { mover: { seats: { ecm: 'member' } } }, sponsorships: [{ bill_id: 'b0', legislator_id: 'gone', role: 'primary' }, { bill_id: 'b1', legislator_id: 'mover', role: 'primary' }] });

test('the latest session decides which committee hears an area', () => {
  assert.equal(topicCommittees(index, 'housing', 'rent').house[0].code, 'ecm');
});
test('seats are judged on the chosen subtopic', () => {
  const whole = scoreTopic(index, 'housing').find(r => r.legislator_id === 'mover').seat.share;
  const sub = scoreTopic(index, 'housing', { subtopic: 'rent' }).find(r => r.legislator_id === 'mover').seat.share;
  assert.ok(sub > 0.7 && whole < 0.4);
});
test('members who are out are never ranked, but their bills stay on record', () => {
  assert.ok(!scoreTopic(index, 'housing').some(r => r.legislator_id === 'gone'));
  assert.equal(index.legById.get('gone').led.length, 1);
  assert.equal(legislatorProfile(index, 'gone', ['housing']).length, 1, 'their own profile still shows it');
});
