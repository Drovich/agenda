'use strict';
const VERSION = '0.7.0';
const C = Core, $ = id => document.getElementById(id);
const SHARED = 'commun.json', persoFile = pid => `perso-${pid}.json`;
const MINPW = 12;

// Construit les éléments sans jamais interpréter de HTML venant des données.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
const btn = (text, onclick, cls, more) => h('button', { type: 'button', class: cls, onclick, ...more }, text);
const cx = (...a) => a.filter(Boolean).join(' ');

/* ---------- mémoire du téléphone (IndexedDB « agenda ») ---------- */
const idb = new Promise((ok, no) => { const r = indexedDB.open('agenda', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = async (mode, f) => { const db = await idb; return new Promise((ok, no) => { const t = db.transaction('kv', mode), r = f(t.objectStore('kv')); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error); }); };
const load = k => tx('readonly', s => s.get(k));
const store = (k, v) => tx('readwrite', s => s.put(v, k));

let cfg = null, me = null, keys = {}, shared = C.emptyShared(), perso = C.emptyPerso();
const ui = { tab: 'cal', view: 'week', day: C.iso(new Date()), off: {} };
const persist = () => tx('readwrite', s => { s.put(shared, 'shared'); s.put(perso, 'perso'); });

const people = () => Object.entries(shared.people).map(([id, p]) => ({ id, ...p })).sort((a, b) => a.color.localeCompare(b.color) || a.id.localeCompare(b.id));
const other = () => people().find(p => p.id !== me);
// Le surnom donné à l'autre est perso : il remplace partout le nom que l'autre a choisi.
const alias = () => (perso.settings.alias || {}).name;
// Agenda solo : rien ne quitte le téléphone. Les événements y sont rangés comme « invisibles »,
// pour que rien ne devienne visible si on rejoint plus tard un agenda partagé.
const solo = () => !!(cfg && cfg.local);
const otherName = () => alias() || (other() || { name: 'l’autre' }).name;
const nameOf = pid => pid === me ? 'Moi' : shared.people[pid] ? otherName() : '?';
// Une catégorie est perso, ou commune (rangée alors dans le document partagé, avec le même identifiant).
const alive = c => !!c && !c.deleted;
const isPub = id => !!id && alive(shared.cats[id]);
const cats = () => [...Object.entries(shared.cats), ...Object.entries(perso.cats).filter(([id]) => !isPub(id))].filter(([, c]) => alive(c)).map(([id, c]) => ({ id, name: c.name, by: c.by, pub: isPub(id) })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
const catName = id => !id ? '' : isPub(id) ? shared.cats[id].name : alive(perso.cats[id]) ? perso.cats[id].name : '';
const outgoing = (ev, now) => C.split({ ...ev, catPub: isPub(ev.cat) }, me, now);
const ownColor = e => (shared.people[e.by] || { color: 'a' }).color;
const together = o => o.ev.kind === 'event' && (o.ev.tag === 'deux' || !!(o.reply && o.reply.a === 'oui'));
const violet = o => together(o) || o.ev.kind === 'envie' || o.ev.kind === 'repas';
const colorOf = o => violet(o) ? 'd' : ownColor(o.ev);
const spread = (list, from, to) => C.expand(list, from, to).map(o => ({ ...o, reply: C.replyOf(shared.replies, o) }));
const settings = () => ({ from: '08:00', to: '23:00', min: 60, vis: 'partage', ...perso.settings.main });
const all = () => C.join(shared, perso, me);
const today = () => C.iso(new Date());

/* ---------- GitHub ---------- */
const clean = c => ({ owner: String(c.owner || '').replace(/[^A-Za-z0-9-]/g, ''), repo: String(c.repo || '').replace(/[^A-Za-z0-9._-]/g, ''), token: String(c.token || '').replace(/[^A-Za-z0-9_]/g, '') });
class Locked extends Error {}
async function gh(c, path, opt = {}) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}${path}`,
      { cache: 'no-store', ...opt, headers: { Authorization: 'Bearer ' + c.token, Accept: 'application/vnd.github+json' } });
  } catch (e) { throw new Error('pas de réseau'); }
  if (r.status === 401) throw new Error('jeton refusé ou expiré');
  return r;
}
async function getFile(c, name) {
  const r = await gh(c, `/contents/${name}?t=${Date.now()}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('erreur ' + r.status);
  let j = await r.json(); const sha = j.sha;
  if (j.encoding !== 'base64') { // au-delà de 1 Mo, GitHub ne donne le contenu que par cette adresse
    const b = await gh(c, `/git/blobs/${sha}`); if (!b.ok) throw new Error('erreur ' + b.status); j = await b.json();
  }
  return { sha, file: JSON.parse(new TextDecoder().decode(C.unb64(j.content))) };
}
// Renvoie false si quelqu'un d'autre a écrit entre-temps.
async function putFile(c, name, text, sha) {
  const r = await gh(c, `/contents/${name}`, { method: 'PUT', body: JSON.stringify({ message: 'Mise à jour', content: C.b64(new TextEncoder().encode(text)), sha }) });
  if (r.ok) return true;
  if (r.status === 409 || r.status === 422) return false;
  throw new Error(r.status === 404 ? 'dépôt introuvable ou jeton sans accès' : r.status === 403 ? 'jeton sans droit d’écriture' : 'erreur ' + r.status);
}
const openOr = async (name, k, file) => { try { return await C.open(name, k, file); } catch (e) { throw new Locked(name); } };

// Récupération : si la personne l'accepte, son fichier perso contient aussi une copie chiffrée avec
// le mot de passe partagé. Elle permet de choisir un nouveau mot de passe perso, donc aussi de tout lire.
const rescueName = name => 'secours:' + name;
const rescueOn = d => !!(d.settings.rescue && d.settings.rescue.on);
async function sealPerso(name, k, d, sharedKey) {
  const out = JSON.parse(await C.seal(name, k, d));
  if (rescueOn(d)) out.rescue = JSON.parse(await C.seal(rescueName(name), sharedKey, d));
  return JSON.stringify(out);
}
const sealFor = (which, name, k, d) => which === 'perso' ? sealPerso(name, k, d, keys.shared) : C.seal(name, k, d);
const rescueFresh = (which, file) => which !== 'perso' || (rescueOn(perso) ? !!file.rescue && file.rescue.salt === keys.shared.salt : !file.rescue);
async function openRescue(name, file, sharedKey) {
  if (!file.rescue) throw new Error('La récupération n’était pas activée : ce mot de passe ne peut pas être réinitialisé.');
  if (file.rescue.salt !== sharedKey.salt) throw new Error('Le mot de passe partagé a changé depuis la dernière sauvegarde : ouvre l’agenda sur un appareil encore connecté, puis réessaie.');
  try { return C.merge(C.emptyPerso(), await C.open(rescueName(name), sharedKey, file.rescue)); } catch (e) { throw new Error('La copie de secours est illisible.'); }
}

let syncing = false, again = false, timer = 0, locked = null;
const status = t => { $('sync').textContent = t; };
const doc = { shared: { get: () => shared, set: v => { shared = v; }, empty: C.emptyShared }, perso: { get: () => perso, set: v => { perso = v; }, empty: C.emptyPerso } };
async function syncOne(which) {
  const name = which === 'shared' ? SHARED : persoFile(me), d = doc[which];
  for (let attempt = 0; attempt < 5; attempt++) {
    const got = await getFile(cfg, name), k = keys[which];
    if (got && got.file.salt !== k.salt) throw new Locked(name);
    const remote = got && await openOr(name, k, got.file);
    if (which === 'perso') { perso = C.merge(C.emptyPerso(), perso, remote); prune(); } else absorb(C.merge(C.emptyShared(), shared, remote)); // relu après les attentes : une saisie faite entre-temps est gardée
    const snap = C.stable(d.get());
    if (remote && C.stable(C.merge(d.empty(), remote)) === snap && rescueFresh(which, got.file)) return;
    if (await putFile(cfg, name, await sealFor(which, name, k, JSON.parse(snap)), got ? got.sha : undefined)) return;
    await new Promise(r => setTimeout(r, 300 + Math.random() * 700));
  }
  throw new Error('conflit, nouvel essai plus tard');
}
async function sync() {
  if (!cfg || !me) return;
  if (solo()) return status('sur ce téléphone');
  if (!navigator.onLine) return status('hors ligne');
  if (syncing) { again = true; return; }
  syncing = true;
  const before = C.stable([shared, perso, locked]);
  try {
    // Le perso d'abord : un vrai motif n'est jamais perdu si la suite échoue.
    await syncOne('perso'); await syncOne('shared');
    locked = null;
    status('à jour ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
  } catch (e) {
    if (e instanceof Locked) { locked = e.message === SHARED ? 'shared' : 'perso'; status('mot de passe à saisir'); }
    else { status('non synchronisé : ' + e.message); }
  }
  await persist();
  syncing = false;
  if (C.stable([shared, perso, locked]) !== before) render();
  if (again) { again = false; sync(); }
}
const later = () => { clearTimeout(timer); status('…'); timer = setTimeout(sync, 1200); };

/* ---------- modifications ---------- */
const stamp = old => Math.max(Date.now(), ((old && old.updatedAt) || 0) + 1);
const same = (a, b) => a && C.stable({ ...a, updatedAt: 0, ed: 0 }) === C.stable({ ...b, updatedAt: 0, ed: 0 });
// N'écrit que ce qui change. Un événement jamais partagé ne laisse aucune trace dans le commun.
function write(part, id, v) {
  const old = part[id];
  if (!old && (v.deleted || (part === perso.notes && !v.note && !v.motif && !v.cat && !v.place))) return;
  if (!same(old, v)) part[id] = { ...v, updatedAt: stamp(old), ...(Object.values(shared).includes(part) ? { ed: me } : {}) }; // ed : qui a fait la modification
}
// Sur un événement de l'autre, ma catégorie n'est notée que si elle diffère de la commune déjà mise.
const ownCat = (id, cat) => cat && cat !== (shared.events[id] || {}).cat ? { cat } : {};
function save(ev) {
  if (ev.by && ev.by !== me) { // événement à deux ou repas créé par l'autre
    const rec = { ...(shared.events[ev.id] || {}), id: ev.id, by: ev.by, kind: ev.kind, ...(ev.kind === 'event' ? { tag: 'deux' } : {}), busy: !!ev.busy, title: ev.title, notes: ev.notes || '' };
    for (const k of ['date', 'time', 'endDate', 'endTime', 'allDay', 'rec', 'ex', 'meal', 'place']) if (ev[k] === undefined || ev[k] === null || ev[k] === '') delete rec[k]; else rec[k] = ev[k];
    write(shared.events, ev.id, rec);
    write(perso.notes, ev.id, { note: ev.note || '', ...ownCat(ev.id, ev.cat) });
  } else {
    const p = outgoing(ev, 0);
    write(perso.notes, ev.id, p.note); write(perso.events, ev.id, p.hidden); write(shared.events, ev.id, p.shared);
    // Devenu invisible : mes notes destinées à l'autre n'ont plus rien à faire dans le commun.
    if (p.shared.deleted) for (const [k, v] of Object.entries(shared.comments)) if (k.split(/[|~]/)[0] === ev.id && v.by === me) write(shared.comments, k, { ...v, text: '' });
  }
}
function erase(ev) {
  const gone = { id: ev.id, deleted: true };
  write(shared.events, ev.id, gone); write(perso.events, ev.id, gone);
  if (perso.notes[ev.id]) write(perso.notes, ev.id, { note: '' });
  for (const [k, v] of Object.entries(shared.comments)) if (k.split(/[|~]/)[0] === ev.id) write(shared.comments, k, { ...v, text: '' });
}
const commit = async () => { await persist(); render(); later(); };
const newId = () => C.b64(crypto.getRandomValues(new Uint8Array(9))).replace(/\+/g, '-').replace(/\//g, '_');
function answer(o, a) { write(shared.replies, C.replyKey(o.ev, o.date), { by: me, a, at: C.startOf(o.ev, o.date) }); }
// Note laissée à l'autre sur un de ses événements : une par personne (et par date pour une série).
const commentKey = (ev, date, pid) => C.replyKey(ev, date) + '~' + pid;
const commentsOn = o => people().map(p => shared.comments[commentKey(o.ev, o.date, p.id)]).filter(c => c && c.text);
function comment(o, text) { const k = commentKey(o.ev, o.date, me); if (text || shared.comments[k]) write(shared.comments, k, { by: me, text }); }
// Quand une série est coupée ou décalée, les réponses et les notes suivent.
function moveAnswers(old, to, from, until, by) {
  for (const [part, field] of [[shared.replies, 'a'], [shared.comments, 'text']]) {
    const hit = Object.entries(part).map(([k, v]) => { const [base, pid] = k.split('~'), [id, d] = base.split('|'); return { k, v, pid, id, d }; })
      .filter(x => x.id === old.id && x.d && x.d >= from && (!until || x.d <= until) && x.v[field]);
    for (const x of hit) write(part, x.k, { ...x.v, [field]: '' }); // d'abord vider, puis écrire : une date peut en remplacer une autre
    for (const x of hit) write(part, C.replyKey(to, C.addDays(x.d, by)) + (x.pid ? '~' + x.pid : ''), x.v);
  }
}
const canEdit = e => e.mine || e.kind === 'repas' || (e.kind === 'event' && e.tag === 'deux');
const without = (e, date) => ({ ...e, ex: [...new Set([...(e.ex || []), date])] });
const until = (e, date) => ({ ...e, rec: { ...e.rec, until: C.addDays(date, -1) } });

/* ---------- textes ---------- */
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const TAGS = { perso: 'Perso', deux: 'À deux', bienvenue: 'Bienvenue' };
const VIS = { partage: ['Partagé', 'tout sauf tes notes perso'], masque: ['Motif masqué', 'un autre titre'], occupe: ['Occupé', 'le créneau seulement'], invisible: ['Invisible', 'rien du tout'] };
const KINDS = { event: 'Événement', dispo: 'Dispo', envie: 'Envie de se voir', repas: 'Repas' };
const MEALS = { midi: 'midi', soir: 'soir' };
const fmt = (s, o) => C.parse(s).toLocaleDateString('fr-FR', o || { weekday: 'short', day: 'numeric', month: 'short' });
const rel = s => { const n = C.diffDays(today(), s); return n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : fmt(s); };
const hm = t => { const [a, b] = t.split(':'); return `${+a} h${b === '00' ? '' : ' ' + b}`; };
const range = s => `${hm(C.hhmm(s[0]))} – ${s[1] === 1440 ? 'minuit' : hm(C.hhmm(s[1]))}`;
const pin = e => '📍 ' + e.place;
const titleOf = e => e.kind === 'repas' ? '🍽️ ' + e.title : e.kind === 'event' ? (e.title || 'Sans titre') : KINDS[e.kind] + (e.title ? ' : ' + e.title : '');
function when(e, date, endDate) {
  const one = date === endDate;
  if (e.kind === 'repas') return `${fmt(date)}, ${MEALS[e.meal] || 'repas'}`;
  if (e.allDay) return one ? `${fmt(date)}, toute la journée` : `du ${fmt(date)} au ${fmt(endDate)}`;
  return one ? `${fmt(date)}, ${hm(e.time)} – ${hm(e.endTime)}` : `${fmt(date)} ${hm(e.time)} – ${fmt(endDate)} ${hm(e.endTime)}`;
}
function repeat(e) {
  const r = e.rec; if (!r) return '';
  const n = r.every || 1;
  let t = r.freq === 'day' ? 'Tous les jours' : r.freq === 'month' ? 'Tous les mois' : r.freq === 'year' ? 'Tous les ans'
    : (n === 2 ? 'Une semaine sur deux' : 'Toutes les semaines') + ' : ' + (r.days && r.days.length ? r.days : [C.weekday(e.date)]).slice().sort((a, b) => a - b).map(d => DAYS[d]).join(', ');
  return t + (r.until ? `, jusqu’au ${fmt(r.until, { day: 'numeric', month: 'long', year: 'numeric' })}` : '');
}
// Calculé à partir de ce qui partirait vraiment, lu avec les yeux de l'autre.
function seenBy(ev) {
  const s = outgoing(ev, 1).shared;
  const [v] = C.join({ events: { x: s } }, C.emptyPerso(), 'autre');
  const lines = v ? [`${titleOf(v)} · ${when(v, v.date, v.endDate)}`, v.kind === 'event' && !v.opaque && v.tag !== 'perso' ? TAGS[v.tag] : '', v.place && pin(v), v.cat && 'Catégorie : ' + catName(v.cat), v.notes] : ['Rien : tu apparais libre à ce moment-là.'];
  return h('div', { class: 'seen' }, h('b', {}, `Ce que voit ${otherName()}`), lines.filter(Boolean).map(l => h('div', {}, l)));
}

/* ---------- nouveautés ----------
   Rien de plus n'est envoyé : à chaque synchronisation, on compare l'ancien commun et le nouveau.
   Le résultat est rangé dans le perso, pour suivre d'un appareil à l'autre. */
const KEEP = 60 * 864e5;
function prune() {
  const list = Object.entries(perso.log).sort((a, b) => b[1].at - a[1].at || (a[0] < b[0] ? 1 : -1));
  list.forEach(([k, v], i) => { if (i >= 300 || v.at < Date.now() - KEEP) delete perso.log[k]; });
}
function absorb(next) {
  const old = shared, found = changes(old, next);
  shared = next;
  for (const [k, v] of found) if (!perso.log[k] && v.at > Date.now() - KEEP) { perso.log[k] = { ...v, updatedAt: Date.now() }; again = true; }
}
function changes(old, next) {
  const out = [], label = e => e.opaque ? 'Occupé' : titleOf(e), mine = new Map(all().map(e => [e.id, e]));
  const fresh = (part, f) => { for (const [k, b] of Object.entries(next[part])) { const a = old[part][k]; if (!a || b.updatedAt > a.updatedAt) f(k, a, b); } };
  fresh('events', (id, a, b) => {
    const had = a && !a.deleted, by = b.ed || b.by || (had && a.by);
    if (!by || by === me) return;
    const put = (type, e, text) => out.push([`e:${id}:${b.updatedAt}`, { by, at: b.updatedAt, type, id, date: e.date, title: (mine.get(id) || {}).mine ? titleOf(mine.get(id)) : label(e), text }]);
    if (b.deleted) return had ? put('del', a, when(a, a.date, a.endDate)) : undefined;
    if (!had) return put('add', b, [when(b, b.date, b.endDate), repeat(b), b.place].filter(Boolean).join(' · '));
    const diff = [], arrow = (n, x, y) => { if (x !== y) diff.push(`${n} : ${x || 'aucun'} → ${y || 'aucun'}`); };
    arrow('titre', label(a), label(b)); arrow('horaire', when(a, a.date, a.endDate), when(b, b.date, b.endDate)); arrow('lieu', a.place, b.place);
    arrow('répétition', repeat(a), repeat(b));
    if (a.tag !== b.tag && a.tag && b.tag) arrow('type', TAGS[a.tag], TAGS[b.tag]);
    if ((a.notes || '') !== (b.notes || '')) diff.push(b.notes ? 'notes communes : ' + b.notes : 'notes communes effacées');
    const cut = (b.ex || []).filter(d => !(a.ex || []).includes(d)); if (cut.length && a.date === b.date) diff.push('plus le ' + cut.map(d => fmt(d)).join(', '));
    if (diff.length) put('mod', b, diff.join('\n'));
  });
  for (const [part, field] of [['replies', 'a'], ['comments', 'text']]) {
    const hits = [];
    fresh(part, (k, a, b) => { const x = (a && a[field]) || '', y = b[field] || ''; if (b.by !== me && (b.ed || b.by) === b.by && x !== y) hits.push({ k, x, y, b }); });
    // Une réponse ou une note qui a suivi une série décalée n'est pas une nouveauté.
    const moved = h1 => hits.some(h2 => h2 !== h1 && h2.k.split(/[|~]/)[0] === h1.k.split(/[|~]/)[0] && ((h1.y && !h1.x && !h2.y && h2.x === h1.y) || (!h1.y && !h2.x && h2.y === h1.x)));
    for (const { k, y, b } of hits.filter(x => !moved(x))) {
      const [id, d] = k.split('~')[0].split('|'), e = mine.get(id) || next.events[id];
      if (!e || e.deleted) continue;
      out.push([`${part[0]}:${k}:${b.updatedAt}`, { by: b.by, at: b.updatedAt, type: part === 'comments' ? (y ? 'note' : 'unnote') : (y || 'non'), id, date: d || e.date, title: titleOf(e), text: part === 'comments' ? y : '' }]);
    }
  }
  return out;
}
const DID = { add: 'a ajouté', mod: 'a modifié', del: 'a retiré', note: 'a laissé une note sur', unnote: 'a effacé sa note sur', oui: 'vient à', peut: 'vient peut-être à', non: 'ne vient plus à' };
const seenAt = () => (perso.settings.seen || { at: 0 }).at;
const unread = () => Object.values(perso.log).filter(v => v.updatedAt > seenAt()).length;
function news() {
  $('title').textContent = 'Nouveautés';
  const list = Object.values(perso.log).sort((a, b) => b.at - a.at).slice(0, 100); let day = '';
  const open = v => {
    const e = all().find(x => x.id === v.id); if (!e) return;
    const o = spread([e], v.date, C.addDays(v.date, 400)).find(x => x.date >= v.date) || { ev: e, date: e.date, endDate: e.endDate || e.date, reply: null };
    details(o);
  };
  return h('div', { class: 'narrow' }, h('p', { class: 'hint' }, `Ce que ${otherName()} a changé et que tu peux voir, sur 60 jours.`),
    !list.length && h('p', { class: 'mut' }, 'Rien pour l’instant.'),
    list.map(v => {
      const t = new Date(v.at), d = C.iso(t), head = d !== day && h('h2', {}, d === today() ? 'Aujourd’hui' : d === C.addDays(today(), -1) ? 'Hier' : fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })); day = d;
      const on = v.date && !['add', 'mod', 'del'].includes(v.type) ? ` (${fmt(v.date)})` : '';
      return [head, h('button', { type: 'button', class: cx('li', (shared.people[v.by] || { color: 'a' }).color, v.updatedAt > ui.since && 'new'), onclick: () => open(v) },
        h('span', {}, `${nameOf(v.by)} ${DID[v.type]} « ${v.title} »${on}`, v.text && v.text.split('\n').map(l => h('small', {}, l))), h('small', {}, t.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })))];
    }));
}

/* ---------- calendrier ---------- */
const HOUR = 48;
let scrollY = null;
const visible = list => list.filter(o => !(catName(o.ev.cat) && ui.off['cat:' + o.ev.cat]) && !ui.off[violet(o) ? 'duo' : o.ev.by]);
function goto(n) { const d = C.parse(ui.day); if (ui.view === 'month') { d.setDate(1); d.setMonth(d.getMonth() + n); ui.day = C.iso(d); } else ui.day = C.addDays(ui.day, n * (ui.view === 'week' ? 7 : 3)); render(); }
function calendar() {
  const start = ui.view === 'week' ? C.monday(ui.day) : ui.day;
  $('title').textContent = C.parse(ui.view === 'week' ? C.addDays(start, 3) : ui.day).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  const view = (v, t) => btn(t, () => { ui.view = v; scrollY = null; store('view', v); render(); }, ui.view === v ? 'on' : '', { 'aria-pressed': String(ui.view === v) });
  const toggle = (key, cls, ...kids) => h('button', { type: 'button', class: cx(cls, ui.off[key] && 'off'), 'aria-pressed': String(!ui.off[key]), onclick: () => { ui.off[key] = !ui.off[key]; store('off', ui.off); render(); } }, kids);
  return [
    h('div', { class: 'bar' },
      h('div', { class: 'seg' }, view('three', '3 jours'), view('week', 'Semaine'), view('month', 'Mois')),
      h('div', { class: 'arrows' }, btn('‹', () => goto(-1), '', { 'aria-label': 'Précédent' }), btn('Auj.', () => { ui.day = today(); scrollY = null; render(); }), btn('›', () => goto(1), '', { 'aria-label': 'Suivant' })),
      h('div', { class: 'who' }, people().map(p => toggle(p.id, p.color, h('i', { class: 'dot' }), nameOf(p.id))),
        toggle('duo', 'd', h('i', { class: 'dot' }), solo() ? 'Repas' : 'À deux'), cats().map(c => toggle('cat:' + c.id, 'cat', c.name)))),
    ui.view === 'month' ? month() : grid(start, ui.view === 'week' ? 7 : 3)];
}
const mark = e => (e.mine && !solo() && e.vis !== 'partage' ? '🔒\uFE0E ' : '');
// Fond violet : à deux. Le trait de gauche garde la couleur de celui ou celle qui a créé l'événement.
const noted = o => commentsOn(o).length ? ' ✎\uFE0E' : '';
const evClass = o => { const e = o.ev; return cx(colorOf(o), 'ev', violet(o) && 'by-' + ownColor(e), e.tag === 'bienvenue' && !together(o) && 'welcome', o.reply && o.reply.a === 'peut' && 'maybe', !e.busy && 'loose', e.vis === 'invisible' && !solo() && 'ghosted'); };
function grid(start, n) {
  const days = Array.from({ length: n }, (_, i) => C.addDays(start, i));
  const occ = visible(spread(all(), days[0], days[n - 1]));
  const on = (o, d) => d >= o.date && d <= o.endDate, first = people()[0];
  const head = h('div', { class: 'cols' }, h('span'), days.map(d => h('button', { type: 'button', class: cx('dh', d === today() && 'today'), 'aria-label': fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }), onclick: () => { ui.day = d; ui.view = 'three'; render(); } }, fmt(d, { weekday: 'short' }).replace('.', ''), h('b', {}, String(+d.slice(8))))));
  const allday = h('div', { class: 'cols' }, h('span'), days.map(d => h('div', { class: 'ad' }, occ.filter(o => o.ev.allDay && on(o, d)).map(o => btn(mark(o.ev) + titleOf(o.ev) + (o.ev.place ? ' · ' + o.ev.place : '') + noted(o), () => details(o), evClass(o))))));
  const cols = days.map(d => {
    const col = h('div', { class: 'col', onclick: e => { if (e.target !== col) return; const m = Math.min(1380, Math.floor((e.clientY - col.getBoundingClientRect().top) / HOUR * 2) * 30); form({ date: d, time: C.hhmm(m) }); } });
    const timed = occ.filter(o => !o.ev.allDay).map(o => ({ o, seg: C.segment(o, d) })).filter(x => x.seg);
    const box = (s, l, w) => ({ top: s[0] / 60 * HOUR + 'px', height: Math.max(18, (s[1] - s[0]) / 60 * HOUR - 1) + 'px', left: l * 100 + '%', width: `calc(${w * 100}% - 1px)` });
    for (const { o, seg } of timed.filter(x => x.o.ev.kind !== 'event')) {
      col.append(h('button', { type: 'button', class: cx('slot', colorOf(o), o.ev.kind, violet(o) && 'by-' + ownColor(o.ev)), style: box(seg, first && o.ev.by === first.id ? 0 : .5, .5), 'aria-label': `${KINDS[o.ev.kind]}, ${nameOf(o.ev.by)}, ${range(seg)}`, onclick: () => details(o) }, o.ev.place && n < 7 && h('small', {}, o.ev.place), (o.ev.kind === 'envie' ? '♥\uFE0E' : '') + noted(o)));
    }
    for (const x of C.lanes(timed.filter(x => x.o.ev.kind === 'event'))) {
      const e = x.o.ev;
      col.append(h('button', { type: 'button', class: evClass(x.o), style: box(x.seg, x.lane / x.lanes, 1 / x.lanes), 'aria-label': `${titleOf(e)}, ${nameOf(e.by)}, ${range(x.seg)}${e.place ? ', ' + e.place : ''}`, onclick: () => details(x.o) }, mark(e) + titleOf(e) + noted(x.o), n < 7 && x.seg[1] - x.seg[0] >= 45 && h('small', {}, hm(e.time)), e.place && h('small', { class: 'place' }, n < 7 ? pin(e) : e.place)));
    }
    if (d === today()) { const t = new Date(); col.append(h('i', { class: 'now', style: { top: (t.getHours() * 60 + t.getMinutes()) / 60 * HOUR + 'px' } })); }
    return col;
  });
  const tg = h('div', { class: 'tg', style: { '--n': n }, onscroll: () => { scrollY = tg.scrollTop; } },
    h('div', { class: 'tghead' }, head, allday),
    h('div', { class: 'cols' }, h('div', { class: 'hours' }, Array.from({ length: 23 }, (_, i) => h('span', { style: { top: (i + 1) * HOUR + 'px' } }, `${i + 1}`))), cols));
  const y = scrollY ?? HOUR * 7.6;
  requestAnimationFrame(() => { tg.scrollTop = y; });
  return tg;
}
function month() {
  const first = ui.day.slice(0, 8) + '01', start = C.monday(first);
  const last = C.iso(new Date(+first.slice(0, 4), +first.slice(5, 7), 0, 12)), n = Math.ceil((C.diffDays(start, last) + 1) / 7) * 7;
  const occ = visible(spread(all(), start, C.addDays(start, n - 1))), on = (o, d) => d >= o.date && d <= o.endDate;
  const cells = Array.from({ length: n }, (_, i) => {
    const d = C.addDays(start, i), list = occ.filter(o => on(o, d));
    return h('button', { type: 'button', class: cx('md', d.slice(0, 7) !== first.slice(0, 7) && 'out', d === today() && 'today', d === ui.day && 'sel'), 'aria-label': `${fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })}, ${list.length} élément${list.length > 1 ? 's' : ''}`, onclick: () => { ui.day = d; render(); } },
      h('b', {}, String(+d.slice(8))), h('div', { class: 'marks' }, list.slice(0, 8).map(o => h('i', { class: cx(colorOf(o), o.ev.kind !== 'event' && 's') }))));
  });
  const list = occ.filter(o => on(o, ui.day));
  return [h('div', { class: 'mg' }, DAYS.map(d => h('span', {}, d.slice(0, 3))), cells),
    h('h2', {}, fmt(ui.day, { weekday: 'long', day: 'numeric', month: 'long' })),
    list.length ? list.map(o => line(o)) : h('p', { class: 'mut' }, 'Rien de prévu.')];
}
const replyText = o => { const who = o.reply.by === me ? 'tu viens' : nameOf(o.reply.by) + ' vient'; return who + (o.reply.a === 'oui' ? '' : ' peut-être') + (o.reply.moved ? ' (horaire changé, à confirmer)' : ''); };
function line(o, withDay) {
  const e = o.ev, sub = [withDay && rel(o.date), nameOf(e.by), e.kind === 'event' && !(e.vis === 'occupe' && !e.mine) && e.tag !== 'perso' && (o.reply ? replyText(o) : TAGS[e.tag]), e.mine && !solo() && e.vis !== 'partage' && VIS[e.vis][0]].filter(Boolean).join(' · ');
  return h('button', { type: 'button', class: cx('li', colorOf(o)), onclick: () => details(o) },
    h('time', {}, e.kind === 'repas' ? MEALS[e.meal] || 'repas' : e.allDay ? 'journée' : `${e.time} – ${e.endTime}`), h('span', {}, mark(e) + titleOf(e), h('small', {}, sub), e.place && h('small', {}, pin(e)), commentsOn(o).map(c => h('small', {}, `✎\uFE0E ${nameOf(c.by)} : ${c.text}`))));
}

/* ---------- à deux ---------- */
function duo() {
  $('title').textContent = 'À deux';
  const o2 = other(), s = settings(), from = today(), days = Array.from({ length: 14 }, (_, i) => C.addDays(from, i));
  const occ = spread(all(), from, days[13]), now = new Date().getHours() * 60 + new Date().getMinutes();
  const ahead = (d, segs) => segs.map(x => d === from ? [Math.max(x[0], Math.ceil(now / 30) * 30), x[1]] : x).filter(x => x[1] - x[0] >= 30);
  const plan = (d, seg) => form({ date: d, time: C.hhmm(seg[0]), len: Math.min(120, seg[1] - seg[0]), tag: 'deux', vis: 'partage' });
  const slots = f => { const rows = days.map(d => [d, ahead(d, f(d))]).filter(x => x[1].length); return rows.map(([d, segs]) => h('div', { class: 'free' }, h('b', {}, rel(d)), h('div', { class: 'chips' }, segs.map(x => btn(range(x), () => plan(d, x), 'ghost'))))); };
  const meals = occ.filter(o => o.ev.kind === 'repas'), wishes = occ.filter(o => o.ev.kind === 'envie'), both = slots(d => C.bothOpen(occ, d, people().map(p => p.id)));
  const a = C.mins(s.from), b = s.to === '00:00' ? 1440 : C.mins(s.to);
  const free = slots(d => C.freeSlots(occ, d, a, b, s.min));
  const seen = new Set(), soon = spread(all(), from, C.addDays(from, 60)), next = soon.filter(together).slice(0, 12), open = soon.filter(o => o.ev.kind === 'event' && o.ev.tag === 'bienvenue' && !together(o) && (!o.ev.mine || o.reply) && (o.reply || (!seen.has(o.ev.id) && seen.add(o.ev.id)))).slice(0, 8); // une série : sa prochaine date sans réponse
  return h('div', { class: 'narrow' },
    !o2 && h('div', { class: 'card' }, 'Tu es seul·e sur cet agenda pour l’instant. Les créneaux ci-dessous ne tiennent compte que de toi.'),
    h('h2', {}, 'Prévu'), next.length ? next.map(o => line(o, true)) : h('p', { class: 'mut' }, 'Rien à deux pour l’instant.'),
    open.length > 0 && [h('h2', {}, 'Bienvenue, à voir'), open.map(o => line(o, true))],
    h('h2', {}, 'Envies de se voir'), wishes.length ? wishes.map(o => line(o, true)) : h('p', { class: 'mut' }, 'Aucune. Ajoute-en une avec le bouton +.'),
    h('h2', {}, 'On mange quoi ?'), meals.map(o => line(o, true)), btn('Ajouter une envie de repas', () => form({ kind: 'repas' }), 'ghost wide'),
    both.length > 0 && [h('h2', {}, 'Dispos tous les deux'), h('div', { class: 'card' }, both)],
    h('h2', {}, 'Rien de noté des deux côtés'), h('p', { class: 'hint' }, `Entre ${hm(s.from)} et ${s.to === '00:00' ? 'minuit' : hm(s.to)}, sur 14 jours. Touche un créneau pour prévoir quelque chose.`),
    free.length ? h('div', { class: 'card' }, free) : h('p', { class: 'mut' }, 'Aucun créneau libre.'));
}

/* ---------- feuilles ---------- */
let typed = false; // du texte a été saisi dans la feuille ouverte
const sheet = (...kids) => { const d = $('sheet'); d.replaceChildren(h('div', { class: 'in' }, kids)); if (!d.open) d.showModal(); d.scrollTop = 0; typed = false; };
const shut = () => $('sheet').close();
const top_ = t => h('div', { class: 'top' }, h('h2', {}, t), btn('×', shut, 'x', { 'aria-label': 'Fermer' }));
// L'événement « close » arrive parfois après la réouverture de la même fenêtre : on l'ignore alors.
let settled = null;
function settle(d, done) {
  if (settled) settled();
  const end = () => { d.removeEventListener('close', on); settled = null; done(); }, on = () => { if (!d.open) end(); };
  settled = end; d.addEventListener('close', on);
}
function ask(title, options) {
  return new Promise(ok => {
    const d = $('ask'); let val = null;
    d.replaceChildren(h('div', { class: 'in stack' }, h('h2', {}, title), options.map(([v, t, c]) => btn(t, () => { val = v; d.close(); }, c)), btn('Annuler', () => d.close(), 'ghost')));
    settle(d, () => ok(val));
    d.showModal();
  });
}
function askCat(title, c) {
  return new Promise(ok => {
    const d = $('ask'), i = h('input', { type: 'text', value: c ? c.name : '', maxLength: 30, 'aria-label': title }), pub = h('input', { type: 'checkbox', checked: !!(c && c.pub) }); let val = null;
    const mineToo = !solo() && (!c || !c.pub || c.by === me); // seul son auteur peut rendre perso une catégorie commune
    d.replaceChildren(h('form', { class: 'in', onsubmit: e => { e.preventDefault(); const name = i.value.trim(); val = name ? { name, pub: pub.checked } : null; d.close(); } }, h('h2', {}, title), i, mineToo && [h('label', { class: 'check' }, pub, `Commune avec ${otherName()}`), h('p', { class: 'hint' }, `${otherName()} la verra sur tes événements partagés et pourra s’en servir. Jamais sur un motif masqué, un « occupé » ou un invisible.`)], h('div', { class: 'acts' }, btn('Annuler', () => d.close(), 'ghost'), h('button', { type: 'submit' }, 'Enregistrer'))));
    settle(d, () => ok(val));
    d.showModal(); i.focus();
  });
}
async function newCat() {
  const r = await askCat('Nouvelle catégorie'); if (!r) return null;
  const known = cats().find(c => c.name.toLowerCase() === r.name.toLowerCase()); if (known) return known.id;
  const id = newId(); setCat(id, r); await commit(); return id;
}
function setCat(id, { name, pub }) {
  const was = isPub(id), mine = was !== pub ? all().filter(e => e.mine && e.cat === id) : [];
  if (pub) { write(shared.cats, id, { name, by: (alive(shared.cats[id]) && shared.cats[id].by) || me }); write(perso.cats, id, { deleted: true }); }
  else { write(perso.cats, id, { name }); write(shared.cats, id, { deleted: true }); }
  for (const e of mine) save(e); // la catégorie apparaît, ou disparaît, sur mes événements partagés
}
// Choix d'une catégorie : un nouvel appui sur la même l'enlève.
function catPicker(get, set) {
  const box = h('div', { class: 'chips' });
  const draw = () => box.replaceChildren(...cats().map(c => btn(c.name + (c.pub ? ' (commune)' : ''), () => { set(get() === c.id ? undefined : c.id); draw(); }, get() === c.id ? 'on' : '', { 'aria-pressed': String(get() === c.id) })), btn('+ Nouvelle', async () => { const id = await newCat(); if (id) set(id); draw(); }));
  draw();
  return h('div', {}, h('label', {}, 'Catégorie'), box);
}
const SCOPE = [['one', 'Cette fois seulement'], ['next', 'Celle-ci et les suivantes'], ['all', 'Toute la série']];

function details(o) {
  const e = o.ev, note = h('textarea', { rows: 2, value: e.note }), mineC = shared.comments[commentKey(e, o.date, me)], talk = e.vis !== 'invisible' && !!other() && !solo();
  const word = h('textarea', { rows: 2, value: (mineC && mineC.text) || '' });
  let cat = e.cat;
  const keep = () => { if (talk) comment(o, word.value.trim()); if (e.mine || e.kind === 'repas') return; const { cat: _, ...rest } = perso.notes[e.id] || {}; write(perso.notes, e.id, { ...rest, note: note.value.trim(), ...ownCat(e.id, cat) }); };
  sheet(top_(mark(e) + titleOf(e)),
    h('p', {}, when(e, o.date, o.endDate)), e.place && h('p', {}, pin(e)), e.rec && h('p', { class: 'mut' }, repeat(e)),
    h('p', { class: 'mut' }, [!solo() && nameOf(e.by), !solo() && e.kind === 'event' && (e.mine || e.vis !== 'occupe') && { perso: 'perso', deux: 'à deux', bienvenue: e.mine ? `${otherName()} est bienvenu·e` : 'tu es bienvenu·e, sans obligation' }[e.tag], !solo() && e.mine && e.kind === 'event' && VIS[e.vis][0].toLowerCase(), catName(e.cat), e.kind === 'event' && !e.busy && 'ne bloque pas le créneau'].filter(Boolean).join(' · ')),
    e.notes && h('p', {}, e.notes),
    commentsOn(o).filter(c => c.by !== me).map(c => h('p', {}, h('span', { class: 'mut' }, `Note de ${nameOf(c.by)} : `), c.text)),
    e.mine && o.reply && h('p', {}, h('b', {}, replyText(o))),
    !e.mine && e.tag === 'bienvenue' && [o.reply && o.reply.moved && h('p', { class: 'warn' }, 'L’horaire a changé depuis ta réponse : confirme-la.'),
      h('div', { class: 'chips' }, [['oui', 'Je viens'], ['peut', 'Peut-être']].map(([v, t]) => { const on = !!(o.reply && !o.reply.moved && o.reply.a === v); return btn(t, () => { keep(); answer(o, on ? '' : v); shut(); commit(); }, on ? 'on' : '', { 'aria-pressed': String(on) }); })),
      e.rec && h('p', { class: 'hint' }, 'Ta réponse vaut pour cette date seulement.')],
    talk && [h('label', {}, `Note pour ${otherName()} (vous la voyez tous les deux)`, word), e.rec && h('p', { class: 'hint' }, 'Pour cette date seulement.')],
    e.kind === 'repas' ? null : e.mine ? [e.note && h('p', {}, !solo() && h('span', { class: 'mut' }, 'Note perso : '), e.note), !solo() && seenBy({ ...e, date: o.date, endDate: o.endDate, rec: null })]
      : [h('label', {}, 'Ma note perso (toi seul·e la vois)', note), e.kind !== 'repas' && catPicker(() => cat, v => { cat = v; })],
    (talk || !e.mine) && btn('Enregistrer', () => { keep(); shut(); commit(); }, 'ghost wide'),
    (e.kind === 'dispo' || e.kind === 'envie') && btn('Prévoir quelque chose', () => form({ date: o.date, time: e.allDay ? '19:00' : e.time, len: e.allDay ? 120 : Math.min(120, C.segment(o, o.date)[1] - C.mins(e.time)), tag: 'deux', vis: 'partage' }), 'wide'),
    canEdit(e) && h('div', { class: 'acts' }, btn('Supprimer', () => remove(o), 'danger'), btn('Modifier', () => form(e, o))));
}
async function remove(o) {
  const e = o.ev, scope = await ask('Supprimer « ' + titleOf(e) + ' » ?', e.rec ? SCOPE.map(x => [...x, 'danger']) : [['all', 'Supprimer', 'danger']]);
  if (!scope) return;
  if (scope === 'one') save(without(e, o.date));
  else if (scope === 'next' && o.date > e.date) save(until(e, o.date));
  else erase(e);
  shut(); commit();
}

/* ---------- formulaire ---------- */
function form(src, occ) {
  const s = settings(), old = occ ? src : null, foreign = !!(old && !old.mine);
  const start = src.date || today(), t0 = src.time || '09:00';
  let endD = occ ? occ.endDate : start, endT = old && !old.allDay ? old.endTime : null;
  if (!endT) { const m = C.mins(t0) + (src.len || 60); endT = C.hhmm(m % 1440); if (m >= 1440) endD = C.addDays(start, 1); }
  const f = { kind: src.kind || 'event', tag: src.tag || 'perso', vis: solo() ? 'invisible' : src.vis || s.vis, meal: src.meal || 'soir', cat: catName(src.cat) ? src.cat : undefined, days: src.rec && src.rec.days ? [...src.rec.days] : [] };
  let busyTouched = !!old;
  const input = (type, value, more) => h('input', { type, value: value ?? '', ...more });
  const title = input('text', old ? (old.vis === 'occupe' && old.title === 'Occupé' ? '' : old.title) : '', { maxLength: 200 }), cover = input('text', src.cover, { maxLength: 200 });
  const place = input('text', src.place, { maxLength: 100 });
  const allDay = input('checkbox', undefined, { checked: !!src.allDay }), busy = input('checkbox', undefined, { checked: old ? !!old.busy : true });
  const d1 = input('date', occ ? occ.date : start, { required: true }), t1 = input('time', t0), d2 = input('date', endD), t2 = input('time', endT);
  const freq = h('select', {}, [['', 'Jamais'], ['day', 'Tous les jours'], ['week', 'Toutes les semaines'], ['week2', 'Une semaine sur deux'], ['month', 'Tous les mois'], ['year', 'Tous les ans']].map(([v, t]) => h('option', { value: v }, t)));
  freq.value = src.rec ? (src.rec.freq === 'week' && src.rec.every === 2 ? 'week2' : src.rec.freq) : '';
  const end = input('date', src.rec && src.rec.until);
  const notes = h('textarea', { rows: 2, value: src.notes || '' }), note = h('textarea', { rows: 2, value: src.note || '' });
  const err = h('p', { class: 'warn', role: 'alert' });
  const pick = (box, items, get, set) => { for (const [v, t, sub] of items) box.append(h('button', { type: 'button', 'data-v': v, onclick: () => { set(v); refresh(); } }, t, sub && h('small', {}, sub))); box.sync = () => { for (const b of box.children) { const on = get(b.dataset.v); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } }; return box; };
  const kinds = pick(h('div', { class: 'chips' }), Object.entries(KINDS).filter(([k]) => !solo() || k === 'event' || k === 'repas'), v => f.kind === v, v => { f.kind = v; });
  const vis = pick(h('div', { class: 'opts' }), Object.entries(VIS).map(([k, v]) => [k, ...v]), v => f.vis === v, v => { f.vis = v; });
  const tags = pick(h('div', { class: 'chips' }), [['perso', 'Perso'], ['deux', 'À deux'], ['bienvenue', 'Bienvenue, sans obligation']], v => f.tag === v, v => { f.tag = v; });
  const meal = pick(h('div', { class: 'chips' }), [['midi', 'Midi'], ['soir', 'Soir']], v => f.meal === v, v => { f.meal = v; });
  const wd = pick(h('div', { class: 'chips days' }), DAYS.map((d, i) => [String(i), d.slice(0, 1).toUpperCase()]), v => f.days.includes(+v), v => { f.days = f.days.includes(+v) ? f.days.filter(x => x !== +v) : [...f.days, +v]; });
  [...wd.children].forEach((b, i) => b.setAttribute('aria-label', DAYS[i]));
  const whole = h('label', { class: 'check' }, allDay, 'Toute la journée'), fin = h('label', {}, 'Fin', h('div', { class: 'row' }, d2, t2)), again_ = h('label', {}, 'Répéter', freq), lstart = h('span');
  const lt = h('span'), ln = h('span');
  const lp = h('span');
  const L = { place: h('label', {}, lp, place), title: h('label', {}, lt, title), cover: h('label', {}, `Titre affiché à ${otherName()}`, cover), busy: h('label', { class: 'check' }, busy, 'Bloque le créneau'), vis: h('div', {}, h('label', {}, `Ce que voit ${otherName()}`), vis), tag: h('div', {}, h('label', {}, 'Type'), tags), rec: h('div', {}, h('label', {}, 'Jours'), wd), until: h('label', {}, 'Jusqu’au (facultatif)', end), notes: h('label', {}, 'Notes communes', notes), note: h('label', {}, ln, note), cat: catPicker(() => f.cat, v => { f.cat = v; }), seen: h('div') };

  function read() {
    const ev = { id: old ? old.id : 'x', by: old ? old.by : me, kind: f.kind, vis: f.kind === 'event' ? f.vis : 'partage', tag: f.tag, cat: f.kind === 'repas' ? undefined : f.cat, place: f.kind === 'repas' ? '' : place.value.trim(), title: title.value.trim(), cover: cover.value.trim(), notes: notes.value.trim(), note: note.value.trim(), busy: busy.checked, date: d1.value, endDate: d2.value || d1.value, allDay: allDay.checked || null, time: allDay.checked ? null : t1.value, endTime: allDay.checked ? null : t2.value, rec: null, ex: null };
    if (f.kind === 'repas') return { ...ev, busy: false, allDay: true, time: null, endTime: null, endDate: ev.date, meal: f.meal };
    // Une fin plus tôt que le début, le même jour, veut dire « le lendemain ».
    if (!ev.allDay && ev.endDate === ev.date && ev.endTime < ev.time) ev.endDate = C.addDays(ev.date, 1);
    if (freq.value) { ev.rec = { freq: freq.value.replace('2', ''), every: freq.value === 'week2' ? 2 : 1 }; if (ev.rec.freq === 'week') ev.rec.days = f.days.length ? [...f.days].sort() : [C.weekday(ev.date)]; if (end.value) ev.rec.until = end.value; }
    return ev;
  }
  function check(ev) {
    if (!ev.date || (!ev.allDay && (!ev.time || !ev.endTime))) return 'Il manque une date ou une heure.';
    if (ev.endDate < ev.date || (!ev.allDay && ev.endDate === ev.date && ev.endTime === ev.time)) return 'La fin doit être après le début.';
    if (ev.kind === 'repas' && !ev.title) return 'Il manque ce que tu voudrais manger.';
    if (ev.kind === 'event' && ev.vis !== 'occupe' && !ev.title) return 'Il manque un titre.';
    if (ev.kind === 'event' && ev.vis === 'masque' && !ev.cover) return `Il manque le titre affiché à ${otherName()}.`;
    if (ev.rec && ev.rec.until && ev.rec.until < ev.date) return 'La répétition s’arrête avant de commencer.';
    return '';
  }
  function refresh() {
    for (const b of [kinds, vis, tags, meal, wd]) b.sync();
    const isEv = f.kind === 'event', food = f.kind === 'repas', open = isEv && (f.vis === 'partage' || f.vis === 'masque');
    kinds.hidden = !!old; t1.hidden = t2.hidden = allDay.checked || food; meal.hidden = !food; whole.hidden = fin.hidden = again_.hidden = L.note.hidden = food; L.seen.hidden = food || solo();
    lstart.textContent = food ? 'Jour' : 'Début';
    L.vis.hidden = !isEv || foreign || solo(); L.cover.hidden = !isEv || foreign || f.vis !== 'masque'; L.tag.hidden = !open || foreign;
    L.cat.hidden = food; L.busy.hidden = !isEv || f.vis === 'occupe'; L.notes.hidden = isEv && f.vis !== 'partage' && !foreign;
    L.rec.hidden = !freq.value.startsWith('week'); L.until.hidden = !freq.value; if (food) L.rec.hidden = L.until.hidden = true;
    L.place.hidden = food; lp.textContent = solo() || !isEv || foreign || f.vis === 'partage' ? 'Lieu (facultatif)' : f.vis === 'masque' ? `Lieu affiché à ${otherName()} (facultatif)` : 'Lieu (facultatif, toi seul·e le vois)';
    lt.textContent = food ? 'Ce qu’on voudrait manger' : !isEv ? 'Précision (facultatif)' : f.vis === 'masque' ? 'Vrai motif (toi seul·e le vois)' : f.vis === 'occupe' ? 'Motif (facultatif, toi seul·e le vois)' : 'Titre';
    ln.textContent = solo() ? 'Notes' : 'Note perso (toi seul·e la vois)';
    err.textContent = '';
    const ev = read();
    L.seen.replaceChildren(foreign || check({ ...ev, title: ev.title || '…', cover: ev.cover || '…' }) ? '' : seenBy({ ...ev, title: ev.title || (isEv ? '…' : ''), cover: ev.cover || '…', rec: null }));
  }
  let pd = d1.value, pt = t1.value;
  d1.addEventListener('change', () => { if (d1.value && pd) { d2.value = C.addDays(d2.value || pd, C.diffDays(pd, d1.value)); if (f.days.length === 1 && f.days[0] === C.weekday(pd)) f.days = [C.weekday(d1.value)]; } pd = d1.value || pd; });
  t1.addEventListener('change', () => { if (t1.value && pt && t2.value) { const len = C.diffDays(d1.value, d2.value) * 1440 + C.mins(t2.value) - C.mins(pt), m = C.mins(t1.value) + (len > 0 ? len : 60); t2.value = C.hhmm(m % 1440); d2.value = C.addDays(d1.value, Math.floor(m / 1440)); } pt = t1.value || pt; });
  allDay.addEventListener('change', () => { if (!busyTouched) busy.checked = !allDay.checked; });
  busy.addEventListener('change', () => { busyTouched = true; });
  freq.addEventListener('change', () => { if (freq.value.startsWith('week') && !f.days.length && d1.value) f.days = [C.weekday(d1.value)]; });

  async function submit(e) {
    e.preventDefault();
    const ev = read(), bad = check(ev);
    if (bad) { err.textContent = bad; err.scrollIntoView({ block: 'center' }); return; }
    if (!old) save({ ...ev, id: newId() });
    else if (!old.rec) save(ev);
    else {
      const scope = await ask('Modifier…', SCOPE);
      if (!scope) return;
      const fresh = { ...ev, id: newId() };
      if (scope === 'one') { save(without(old, occ.date)); save({ ...fresh, rec: null }); moveAnswers(old, { id: fresh.id }, occ.date, occ.date, 0); }
      else if (scope === 'next' && occ.date > old.date) { save(until(old, occ.date)); save({ ...fresh, ex: (old.ex || []).filter(d => d > occ.date) }); if (fresh.rec) moveAnswers(old, fresh, occ.date, null, C.diffDays(occ.date, ev.date)); }
      else if (!ev.rec) save(ev);
      else { // toute la série : on décale son début d'autant que l'occurrence modifiée
        const by = C.diffDays(occ.date, ev.date), len = C.diffDays(ev.date, ev.endDate), date = C.addDays(old.date, by);
        const kept = ev.rec.days && old.rec.days && String([...old.rec.days].sort()) === String(ev.rec.days);
        if (by && kept) ev.rec.days = ev.rec.days.map(d => ((d + by) % 7 + 7) % 7);
        save({ ...ev, date, endDate: C.addDays(date, len), ex: (old.ex || []).map(d => C.addDays(d, by)) });
        if (by) moveAnswers(old, ev, '', null, by);
      }
    }
    ui.day = ev.date; shut(); commit();
  }
  sheet(h('form', { onsubmit: submit, oninput: refresh, onchange: refresh, autocomplete: 'off', noValidate: true },
    top_(old ? 'Modifier' : 'Ajouter'), kinds, L.title, L.vis, L.cover, L.place, L.tag,
    whole, h('label', {}, lstart, h('div', { class: 'row' }, d1, t1)), meal, fin, again_, L.rec, L.until, L.cat, L.busy, L.notes, L.note, L.seen, err,
    h('button', { type: 'submit', class: 'wide' }, 'Enregistrer')));
  refresh();
}

/* ---------- réglages ---------- */
const pw = (auto, user) => [h('input', { class: 'sr', type: 'text', value: user, autocomplete: 'username', tabIndex: -1, readOnly: true, 'aria-hidden': 'true' }), h('input', { type: 'password', autocomplete: auto })];
function prefs() {
  $('title').textContent = 'Réglages';
  const s = settings(), mine = shared.people[me];
  const name = h('input', { type: 'text', value: mine.name, maxLength: 30 }), from = h('input', { type: 'time', value: s.from }), to = h('input', { type: 'time', value: s.to });
  const min = h('select', {}, [[30, '30 min'], [60, '1 h'], [120, '2 h'], [180, '3 h']].map(([v, t]) => h('option', { value: v }, t))); min.value = s.min;
  const vis = h('select', {}, Object.entries(VIS).map(([v, t]) => h('option', { value: v }, t[0]))); vis.value = s.vis;
  const o2 = other(), nick = h('input', { type: 'text', value: alias() || '', maxLength: 30, placeholder: o2 ? o2.name : '' });
  const token = h('input', { type: 'password', autocomplete: 'off', placeholder: 'laisser vide pour garder l’actuel' });
  const say = h('p', { class: 'mut', role: 'status' });
  const change = which => { const user = which === 'shared' ? 'agenda-partage' : 'agenda-perso', [u, a] = pw('new-password', user), [, b] = pw('new-password', user), msg = h('p', { class: 'warn', role: 'alert' });
    return h('form', { onsubmit: async e => { e.preventDefault(); const go = e.submitter; try { newPw(a.value, b.value); go.disabled = true; msg.textContent = 'Un instant…'; await rekey(which, a.value); a.value = b.value = ''; msg.textContent = 'Mot de passe changé.'; } catch (x) { msg.textContent = x.message; } go.disabled = false; } }, u, h('label', {}, 'Nouveau', a), h('label', {}, 'Encore une fois', b), h('button', { type: 'submit', class: 'ghost wide' }, 'Changer'), msg); };
  return h('div', { class: 'narrow' },
    h('label', {}, 'Mon nom', name),
    o2 && [h('label', {}, 'Nom que je donne à l’autre', nick), h('p', { class: 'hint' }, `Toi seul·e le vois. Laisse vide pour garder « ${o2.name} ».`)],
    !solo() && [h('label', {}, 'Visibilité par défaut d’un nouvel événement', vis), h('h2', {}, 'Créneaux libres')], h('div', { class: 'row', hidden: solo() }, h('label', {}, 'De', from), h('label', {}, 'À', to), h('label', {}, 'Au moins', min)),
    btn('Enregistrer', () => {
      if (name.value.trim() && name.value.trim() !== mine.name) write(shared.people, me, { ...mine, name: name.value.trim() });
      if (o2 && nick.value.trim() !== (alias() || '')) write(perso.settings, 'alias', { name: nick.value.trim() });
      if (from.value && to.value && (to.value === '00:00' || to.value > from.value)) write(perso.settings, 'main', { from: from.value, to: to.value, min: +min.value, vis: vis.value });
      else { say.textContent = 'L’heure de fin doit être après l’heure de début.'; return; }
      commit(); }, 'wide'), say,
    h('h2', {}, 'Mes catégories'), h('p', { class: 'hint' }, 'Pour afficher ou masquer des événements dans le calendrier.' + (solo() ? '' : ' Perso par défaut ; « commune » pour que l’autre l’ait aussi.')),
    cats().map(c => h('div', { class: 'catrow' }, h('span', {}, c.name, c.pub && h('small', { class: 'mut' }, ' · commune')),
      btn('Modifier', async () => { const r = await askCat('Modifier la catégorie', c); if (r) { setCat(c.id, r); commit(); } }, 'ghost'),
      btn('Supprimer', async () => { if (await ask(`Supprimer « ${c.name} » ? Les événements restent.${c.pub ? ' Elle disparaîtra pour vous deux.' : ''}`, [['ok', 'Supprimer', 'danger']])) { write(perso.cats, c.id, { deleted: true }); write(shared.cats, c.id, { deleted: true }); commit(); } }, 'danger'))),
    btn('Nouvelle catégorie', newCat, 'ghost wide'),
    solo() ? soloPrefs() : [h('h2', {}, 'Synchronisation'), h('p', { class: 'mut' }, `${cfg.owner}/${cfg.repo} · ${$('sync').textContent}`),
    h('label', {}, 'Nouveau jeton GitHub', token),
    btn('Synchroniser', async () => { if (token.value.trim()) { cfg = clean({ ...cfg, token: token.value }); await store('cfg', cfg); token.value = ''; } sync(); }, 'ghost wide'),
    h('h2', {}, 'Mot de passe perso'), h('p', { class: 'hint' }, 'Pas besoin de l’ancien pour le changer depuis cet appareil.'), change('perso'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: rescueOn(perso), onchange: e => setRescue(e.target.checked) }), 'Réinitialisable avec le mot de passe partagé'), h('p', { class: 'hint' }, rescueHint()),
    h('h2', {}, 'Mot de passe partagé'), h('p', { class: 'hint' }, `${otherName()} devra saisir le nouveau à sa prochaine synchronisation.`), change('shared')],
    h('h2', {}, 'Ce téléphone'), btn(solo() ? 'Effacer l’agenda' : 'Déconnecter et effacer d’ici', async () => {
      if (await ask(solo() ? 'Effacer l’agenda ? Il n’existe que sur ce téléphone : sans sauvegarde, tout sera perdu.' : 'Effacer l’agenda de ce téléphone ? Ce qui n’est pas encore synchronisé sera perdu.', [['ok', 'Effacer', 'danger']])) { await tx('readwrite', st => st.clear()); location.reload(); }
    }, 'danger wide'), h('p', { class: 'hint' }, 'Version ' + VERSION));
}
/* ---------- agenda solo : sauvegarde et passage au partagé ---------- */
function soloPrefs() {
  const msg = h('p', { class: 'mut', role: 'status' });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
    try { const n = restore(JSON.parse(await file.files[0].text())); await persist(); msg.textContent = `Sauvegarde importée : ${n} élément${n > 1 ? 's' : ''}.`; }
    catch (e) { msg.textContent = 'Ce fichier n’est pas une sauvegarde de l’agenda.'; }
    file.value = '';
  } });
  return [h('h2', {}, 'Sauvegarde'), h('p', { class: 'hint' }, 'Ton agenda n’existe que sur ce téléphone. Garde une copie de temps en temps : le fichier n’est pas chiffré.'),
    h('div', { class: 'acts' }, btn('Importer', () => file.click(), 'ghost'), btn('Exporter', () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify({ app: 'agenda', v: 1, shared: { events: shared.events }, perso: { events: perso.events, notes: perso.notes, cats: perso.cats } })], { type: 'application/json' }));
      h('a', { href: url, download: `agenda-${today()}.json` }).click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    })), file, msg,
    h('h2', {}, 'Agenda partagé'), h('p', { class: 'hint' }, 'Il faut un jeton. Tes événements d’ici te suivent et restent invisibles pour l’autre ; seuls les repas deviennent communs.'),
    btn('Passer à un agenda partagé', () => setup(), 'ghost wide')];
}
// Reprend des éléments venus d'une sauvegarde ou de l'agenda solo, au nom de la personne actuelle.
function restore(j) {
  if (!j || j.app !== 'agenda' || j.v !== 1) throw new Error('format');
  const ok = (part, f) => Object.fromEntries(Object.entries(part || {}).filter(([, v]) => v && typeof v === 'object' && Number.isFinite(v.updatedAt) && (v.deleted || f(v))));
  const D = /^\d{4}-\d\d-\d\d$/, T = /^\d\d:\d\d$/, event = e => typeof e.id === 'string' && D.test(e.date) && (!e.endDate || D.test(e.endDate)) && (e.allDay || (T.test(e.time) && T.test(e.endTime))) && (!e.rec || ['day', 'week', 'month', 'year'].includes(e.rec.freq));
  const sh = ok(j.shared && j.shared.events, e => event(e) && e.kind === 'repas'), pe = ok(j.perso && j.perso.events, event);
  for (const [k, v] of Object.entries(sh)) sh[k] = v.deleted ? v : { ...v, by: me, ed: me };
  shared = C.merge(C.emptyShared(), shared, { events: sh });
  perso = C.merge(C.emptyPerso(), perso, { events: pe, notes: ok(j.perso && j.perso.notes, () => true), cats: ok(j.perso && j.perso.cats, c => typeof c.name === 'string') });
  return [...Object.values(sh), ...Object.values(pe)].filter(e => !e.deleted).length;
}
const rescueHint = () => `Pratique en cas d’oubli. En contrepartie, ${otherName()} pourrait techniquement lire tes éléments privés avec le mot de passe partagé. Sans cette option, un mot de passe perso perdu ne se récupère pas.`;
function setRescue(on) { write(perso.settings, 'rescue', { on }); commit(); }
// Proposé une fois à ceux qui ont installé l'appli avant cette option.
const rescueCard = () => h('div', { class: 'card narrow' }, h('b', {}, 'Réinitialiser ton mot de passe perso avec le partagé ?'), h('p', { class: 'hint' }, rescueHint()), h('div', { class: 'acts' }, btn('Non', () => setRescue(false), 'ghost'), btn('Activer', () => setRescue(true))));
function newPw(a, b) {
  if (a.trim().length < MINPW) throw new Error(`Au moins ${MINPW} caractères : une phrase de quelques mots, par exemple.`);
  if (a !== b) throw new Error('Les deux saisies sont différentes.');
}
const opens = async (name, file, password) => { try { return !!await C.open(name, await C.derive(password, file.salt, file.iter), file); } catch (e) { return false; } };
async function rekey(which, password) {
  const name = which === 'shared' ? SHARED : persoFile(me), twin = which === 'shared' ? persoFile(me) : SHARED, d = doc[which];
  const t = await getFile(cfg, twin);
  if (t && await opens(twin, t.file, password)) throw new Error('Le mot de passe perso et le mot de passe partagé doivent être différents.');
  const k = await C.derive(password, C.newSalt());
  for (let i = 0; i < 5; i++) {
    const got = await getFile(cfg, name);
    if (got) (which === 'shared' ? absorb : d.set)(C.merge(d.empty(), d.get(), await openOr(name, keys[which], got.file).catch(() => { throw new Error('Saisis d’abord le mot de passe actuel.'); })));
    if (await putFile(cfg, name, await sealFor(which, name, k, d.get()), got ? got.sha : undefined)) { keys[which] = k; await store('keys', keys); await persist(); sync(); return; }
  }
  throw new Error('Conflit, réessaie.');
}
function unlockCard() {
  const which = locked, name = which === 'shared' ? SHARED : persoFile(me), [u, a] = pw('current-password', which === 'shared' ? 'agenda-partage' : 'agenda-perso'), msg = h('p', { class: 'warn', role: 'alert' });
  return h('form', { class: 'card narrow', onsubmit: async e => {
    e.preventDefault(); const go = e.submitter; go.disabled = true; msg.textContent = 'Un instant…';
    try {
      const got = await getFile(cfg, name), k = await C.derive(a.value, got.file.salt, got.file.iter);
      await C.open(name, k, got.file).catch(() => { throw new Error('Ce n’est pas le bon mot de passe.'); });
      keys[which] = k; await store('keys', keys); locked = null; render(); sync();
    } catch (x) { msg.textContent = x.message; go.disabled = false; }
  } }, h('b', {}, which === 'shared' ? 'Le mot de passe partagé a changé' : 'Ton mot de passe perso a changé'), u, h('label', {}, 'Mot de passe actuel', a), h('button', { type: 'submit', class: 'wide' }, 'Déverrouiller'), msg,
    which === 'perso' && h('p', { class: 'hint' }, 'Oublié ? Réglages → « Déconnecter et effacer d’ici », puis reconnecte-toi et choisis « Mot de passe oublié ».'));
}

/* ---------- première connexion ---------- */
function setup() {
  $('title').textContent = 'Agenda'; status('');
  const S = {}, main = $('main'), from = solo() ? { cfg, me, keys, shared, perso } : null;
  $('nav').hidden = $('gear').hidden = $('bell').hidden = true;
  // Une étape : des champs, un bouton, un message ; next() peut lever une erreur lisible.
  const step = (title, text, fields, label, next, more) => {
    const msg = h('p', { class: 'warn', role: 'alert' });
    main.replaceChildren(h('form', { class: 'narrow', onsubmit: async e => {
      e.preventDefault(); const go = e.submitter || e.target.querySelector('[type=submit]'); go.disabled = true; msg.textContent = 'Un instant…';
      try { await next(); } catch (x) { msg.textContent = x.message; go.disabled = false; }
    } }, h('h2', {}, title), h('p', { class: 'mut' }, text), fields, h('button', { type: 'submit', class: 'wide' }, label), msg, more));
    window.scrollTo(0, 0);
  };
  const host = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : '';
  const connect = () => {
    const owner = h('input', { value: host, autocapitalize: 'off', autocomplete: 'off' }), repo = h('input', { value: 'agenda-data', autocapitalize: 'off', autocomplete: 'off' }), token = h('input', { type: 'password', autocomplete: 'off' });
    step('1. Connexion à GitHub', 'Le jeton reste sur ce téléphone. Il doit être limité au seul dépôt des données, avec « Contents » en lecture et écriture.', [h('label', {}, 'Compte qui possède le dépôt', owner), h('label', {}, 'Dépôt privé des données', repo), h('label', {}, 'Jeton d’accès', token)], 'Continuer', async () => {
      S.cfg = clean({ owner: owner.value, repo: repo.value, token: token.value });
      if (!S.cfg.owner || !S.cfg.repo || !S.cfg.token) throw new Error('Les trois champs sont nécessaires.');
      const r = await gh(S.cfg, '');
      if (!r.ok) throw new Error(r.status === 404 ? 'Dépôt introuvable, ou jeton sans accès à ce dépôt.' : 'Erreur ' + r.status);
      if (!(await r.json()).private) throw new Error('Ce dépôt est public. Rends-le privé avant de continuer.');
      S.remote = await getFile(S.cfg, SHARED);
      S.remote ? joinIn() : create();
    }, from ? btn('Retour', () => render(), 'ghost wide') : h('div', { class: 'card' }, h('b', {}, 'Pas de jeton ?'), h('p', { class: 'hint' }, 'Tu peux utiliser l’agenda en solo. Tout reste sur ce téléphone, sans compte ni mot de passe, et tu pourras passer au partagé plus tard.'), btn('Agenda solo, sans jeton', () => alone(), 'ghost wide')));
  };
  const alone = () => {
    const name = h('input', { maxLength: 30, autocomplete: 'given-name' });
    step('Agenda solo', 'Rien n’est envoyé sur Internet. Si tu perds le téléphone ou effaces l’appli, l’agenda est perdu, sauf si tu en as exporté une sauvegarde.', [h('label', {}, 'Ton prénom', name)], 'Ouvrir l’agenda', async () => {
      if (!name.value.trim()) throw new Error('Il manque ton prénom.');
      cfg = { local: true }; me = newPid(); keys = {}; perso = C.emptyPerso();
      shared = C.merge(C.emptyShared(), { people: { [me]: { name: name.value.trim(), color: 'a', updatedAt: Date.now() } } });
      await settle_();
    }, btn('Retour', () => connect(), 'ghost wide'));
  };
  const newPid = () => [...crypto.getRandomValues(new Uint8Array(4))].map(x => x.toString(16).padStart(2, '0')).join('');
  const settle_ = async () => {
    await store('cfg', cfg); await store('me', me); await store('keys', keys); await persist();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    ui.tab = 'cal'; render(); sync();
  };
  const create = () => {
    const [u, a] = pw('new-password', 'agenda-partage'), [, b] = pw('new-password', 'agenda-partage');
    step('2. Mot de passe partagé', 'L’agenda est vide : choisis le mot de passe que vous aurez tous les deux. Donne-le de vive voix plutôt que par message.', [u, h('label', {}, 'Mot de passe partagé', a), h('label', {}, 'Encore une fois', b)], 'Continuer', async () => {
      newPw(a.value, b.value); S.pw = a.value; S.key = await C.derive(a.value, C.newSalt()); S.shared = C.emptyShared(); who();
    });
  };
  const joinIn = () => {
    const [u, a] = pw('current-password', 'agenda-partage');
    step('2. Mot de passe partagé', 'L’agenda existe déjà. Saisis le mot de passe que vous avez en commun.', [u, h('label', {}, 'Mot de passe partagé', a)], 'Continuer', async () => {
      S.key = await C.derive(a.value, S.remote.file.salt, S.remote.file.iter);
      S.shared = C.merge(C.emptyShared(), await C.open(SHARED, S.key, S.remote.file).catch(() => { throw new Error('Ce n’est pas le bon mot de passe.'); }));
      S.pw = a.value; who();
    });
  };
  const who = () => {
    const list = Object.entries(S.shared.people);
    if (!list.length) return fresh();
    main.replaceChildren(h('div', { class: 'narrow stack' }, h('h2', {}, '3. Qui es-tu ?'), list.map(([id, p]) => btn(p.name, () => back(id, p), 'ghost')), list.length < 2 && btn('Je suis nouveau ou nouvelle ici', () => fresh())));
  };
  const enter = async (pid, key, doc_, isNew) => {
    cfg = S.cfg; me = pid; keys = { shared: S.key, perso: key }; shared = S.shared; perso = doc_;
    if (isNew && !S.remote) { // création : si quelqu'un a créé l'agenda entre-temps, on repart de zéro
      if (!await putFile(cfg, SHARED, await C.seal(SHARED, S.key, shared))) { if (from) ({ cfg, me, keys, shared, perso } = from); else cfg = me = null; throw new Error('L’agenda vient d’être créé depuis un autre téléphone. Recharge la page.'); }
    }
    if (from) restore({ app: 'agenda', v: 1, shared: from.shared, perso: from.perso });
    await settle_();
  };
  const checkPerso = (a, b) => { newPw(a, b); if (a.normalize('NFKC').trim() === S.pw.normalize('NFKC').trim()) throw new Error('Il doit être différent du mot de passe partagé.'); };
  const fresh = (id, p) => {
    const name = h('input', { maxLength: 30, value: p ? p.name : '', autocomplete: 'given-name' }), rescue = h('input', { type: 'checkbox', checked: true }), [u, a] = pw('new-password', 'agenda-perso'), [, b] = pw('new-password', 'agenda-perso');
    step('3. Toi', 'Choisis ton mot de passe perso, différent du partagé. Il protège tes événements invisibles, tes vrais motifs et tes notes. Garde-le dans un gestionnaire de mots de passe.', [h('label', {}, 'Ton prénom', name), u, h('label', {}, 'Mot de passe perso', a), h('label', {}, 'Encore une fois', b), h('label', { class: 'check' }, rescue, 'Réinitialisable avec le mot de passe partagé'), h('p', { class: 'hint' }, 'Pratique en cas d’oubli. En contrepartie, l’autre pourrait techniquement lire tes éléments privés avec le mot de passe partagé. Sans cette option, un mot de passe perdu ne se récupère pas.')], 'Ouvrir l’agenda', async () => {
      if (!name.value.trim()) throw new Error('Il manque ton prénom.');
      checkPerso(a.value, b.value);
      const pid = id || newPid();
      const taken = Object.values(S.shared.people).map(x => x.color);
      S.shared.people[pid] = { name: name.value.trim(), color: p ? p.color : taken.includes('a') ? 'b' : 'a', updatedAt: Date.now() };
      await enter(pid, await C.derive(a.value, C.newSalt()), C.merge(C.emptyPerso(), { settings: { rescue: { on: rescue.checked, updatedAt: Date.now() } } }), true);
    });
  };
  const back = async (id, p) => {
    let got;
    try { got = await getFile(S.cfg, persoFile(id)); } catch (e) { return alert(e.message); }
    if (!got) return fresh(id, p);
    const [u, a] = pw('current-password', 'agenda-perso');
    step('3. ' + p.name, 'Saisis ton mot de passe perso.', [u, h('label', {}, 'Mot de passe perso', a)], 'Ouvrir l’agenda', async () => {
      const k = await C.derive(a.value, got.file.salt, got.file.iter);
      const d = await C.open(persoFile(id), k, got.file).catch(() => { throw new Error('Ce n’est pas le bon mot de passe.'); });
      await enter(id, k, C.merge(C.emptyPerso(), d));
    }, btn('Mot de passe oublié', () => reset(id, p), 'ghost wide'));
  };
  const reset = (id, p) => {
    const [u, a] = pw('new-password', 'agenda-perso'), [, b] = pw('new-password', 'agenda-perso'), file = persoFile(id);
    step('Nouveau mot de passe perso', `Pour ${p.name}. Rien n’est effacé : tes éléments privés sont repris grâce au mot de passe partagé.`, [u, h('label', {}, 'Nouveau mot de passe perso', a), h('label', {}, 'Encore une fois', b)], 'Réinitialiser', async () => {
      checkPerso(a.value, b.value);
      const got = await getFile(S.cfg, file), d = await openRescue(file, got.file, S.key), k = await C.derive(a.value, C.newSalt());
      if (!await putFile(S.cfg, file, await sealPerso(file, k, d, S.key), got.sha)) throw new Error('Le fichier vient de changer, réessaie.');
      await enter(id, k, d);
    }, btn('Retour', () => back(id, p), 'ghost wide'));
  };
  connect();
}

/* ---------- affichage ---------- */
function render() {
  const ready = !!(cfg && me);
  $('nav').hidden = $('gear').hidden = $('bell').hidden = !ready;
  if (!ready) return setup();
  for (const el of [$('bell'), document.querySelector('nav [data-tab=duo]')]) el.hidden = solo();
  if (ui.tab === 'log' && unread()) { write(perso.settings, 'seen', { at: Date.now() }); persist(); later(); } // affichées, donc lues
  const n = unread(); $('count').hidden = !n; $('count').textContent = n > 99 ? '99+' : n; $('bell').setAttribute('aria-label', n ? `Nouveautés, ${n} non lue${n > 1 ? 's' : ''}` : 'Nouveautés');
  for (const b of document.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === ui.tab);
  $('main').replaceChildren(...[locked && unlockCard(), !locked && !solo() && !perso.settings.rescue && rescueCard(), ui.tab === 'cal' ? calendar() : ui.tab === 'duo' ? duo() : ui.tab === 'log' ? news() : prefs()].flat(9).filter(Boolean));
}
for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => { if (b.dataset.tab === 'log') ui.since = seenAt(); ui.tab = b.dataset.tab; render(); window.scrollTo(0, 0); });
$('add').addEventListener('click', () => { const t = new Date(), d = ui.tab === 'cal' && !(ui.view === 'week' && C.monday(ui.day) === C.monday(today())) ? ui.day : today(); form({ date: d, time: C.hhmm(Math.min(23, t.getHours() + 1) * 60) }); });
/* ---------- flèche « retour » du téléphone ----------
   Une étape d'avance est gardée dans l'historique : le retour la consomme au lieu de quitter l'appli.
   Elle est remise au toucher suivant, car le navigateur ignore celles ajoutées sans geste. */
async function leaveSheet() {
  if (typed && !await ask('Abandonner ce que tu as écrit ?', [['ok', 'Abandonner', 'danger']])) return;
  shut();
}
const guard = () => { if (!history.state || !history.state.guard) history.pushState({ guard: true }, ''); };
for (const t of ['pointerup', 'keydown']) document.addEventListener(t, guard, true);
window.addEventListener('popstate', () => {
  if ($('ask').open) $('ask').close();
  else if ($('sheet').open) leaveSheet();
  else if (cfg && me && ui.tab !== 'cal') { ui.tab = 'cal'; render(); window.scrollTo(0, 0); }
});
$('sheet').addEventListener('input', () => { typed = true; });
$('sheet').addEventListener('cancel', e => { if (e.target === $('sheet') && typed) { e.preventDefault(); if (!$('ask').open) leaveSheet(); } });
window.addEventListener('pageshow', e => { if (e.persisted) { render(); sync(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
window.addEventListener('online', sync);
window.addEventListener('offline', () => { if (!solo()) status('hors ligne'); });
setInterval(() => { if (!document.hidden) sync(); }, 60000);

(async () => {
  // Jamais d'écran vide : si le stockage du téléphone ne répond pas, on propose de relancer.
  const slow = setTimeout(() => $('main').replaceChildren(h('div', { class: 'card narrow' }, h('p', {}, 'L’ouverture prend trop de temps. Tes données sont toujours là.'), btn('Relancer', () => location.reload(), 'wide'))), 4000);
  try {
    const [c, m, k, s, p, v, off] = await Promise.all(['cfg', 'me', 'keys', 'shared', 'perso', 'view', 'off'].map(load));
    if (c && m && k) { cfg = c; me = m; keys = k; shared = C.merge(C.emptyShared(), s); perso = C.merge(C.emptyPerso(), p); }
    if (v) ui.view = v;
    if (off) ui.off = off;
  } catch (e) { clearTimeout(slow); $('main').replaceChildren(h('p', { class: 'warn' }, 'Ce navigateur bloque le stockage local (navigation privée ?). L’agenda en a besoin.')); return; }
  clearTimeout(slow); render(); sync();
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
