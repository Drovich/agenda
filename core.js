'use strict';
// Logique sans interface : dates, visibilité, fusion, récurrences, créneaux libres, chiffrement.
// Les horaires sont des heures locales sans fuseau (« 14:00 » reste « 14:00 »).
const Core = (() => {
  const pad = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  const weekday = s => (parse(s).getDay() + 6) % 7; // 0 = lundi
  const monday = s => addDays(s, -weekday(s));
  const mins = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const hhmm = n => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;

  /* ---------- documents ----------
     commun : { people: {id: {name, updatedAt}}, events: {id: …}, replies: {clé: {by, a, at, updatedAt}},
                comments: {clé~personne: {by, text, updatedAt}}, cats: {id: {name, by, updatedAt}} }
     perso  : { notes: {id: {motif, note, place, cat, updatedAt}}, events: {id: …}, settings: {main, rescue, alias},
                cats: {id: {name, updatedAt}} } (ici, les catégories perso)
              + log : ce que l'autre a changé, déduit à la synchronisation */
  const emptyShared = () => ({ people: {}, events: {}, replies: {}, comments: {}, cats: {} });
  const emptyPerso = () => ({ notes: {}, events: {}, settings: {}, cats: {}, log: {} });
  // Pour chaque élément, la modification la plus récente gagne. À égalité, le choix doit être
  // le même sur les deux téléphones : on compare alors le contenu.
  function merge(base, ...docs) {
    const out = base;
    for (const doc of docs) for (const [part, items] of Object.entries(doc || {})) {
      const into = out[part] = out[part] || {};
      for (const [k, v] of Object.entries(items)) {
        const old = into[k];
        if (!old || v.updatedAt > old.updatedAt || (v.updatedAt === old.updatedAt && stable(v) > stable(old))) into[k] = v;
      }
    }
    return out;
  }
  const stable = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map(n => [n, x[n]])) : x);

  /* ---------- visibilité ----------
     Seul endroit qui décide de ce qui part dans le document commun.
     L'autre ne peut pas savoir qu'un titre est une façade : rien ne l'indique dans le commun. */
  const TIME = ['date', 'time', 'endDate', 'endTime', 'allDay', 'rec', 'ex', 'meal'];
  function split(ev, me, now) {
    const when = {}; for (const k of TIME) if (ev[k] !== undefined && ev[k] !== null) when[k] = ev[k];
    const base = { id: ev.id, by: me, kind: ev.kind, busy: !!ev.busy, ...when, updatedAt: now };
    const place = ev.place ? { place: ev.place } : {};
    // Une catégorie commune ne part qu'avec un événement entièrement partagé : elle trahirait une façade.
    const cat = ev.cat && ev.catPub ? { cat: ev.cat } : {};
    const gone = { id: ev.id, deleted: true, updatedAt: now };
    const note = { note: ev.note || '', ...(ev.cat ? { cat: ev.cat } : {}), updatedAt: now };
    if (ev.kind !== 'event') return { shared: { ...base, busy: false, title: ev.title || '', notes: ev.notes || '', ...place, ...cat }, note, hidden: gone };
    switch (ev.vis) {
      case 'partage': return { shared: { ...base, title: ev.title, tag: ev.tag, notes: ev.notes || '', ...place, ...cat }, note, hidden: gone };
      case 'masque': return { shared: { ...base, title: ev.cover, tag: ev.tag, notes: '', ...place }, note: { ...note, motif: ev.title }, hidden: gone };
      case 'occupe': return { shared: { ...base, busy: true, opaque: true }, note: { ...note, ...place, motif: ev.title }, hidden: gone };
      default: return { shared: gone, note, hidden: { ...base, title: ev.title, ...place } }; // invisible, ou valeur inconnue : rien ne sort
    }
  }
  // Vue complète d'un événement pour la personne « me ».
  function join(shared, perso, me) {
    const list = [];
    for (const e of Object.values(shared.events)) {
      if (e.deleted) continue;
      const n = perso.notes[e.id] || {}, mine = e.by === me;
      const v = { ...e, mine, note: n.note || '', cat: n.cat || e.cat, notes: e.notes || '', tag: e.tag || 'perso' };
      if (!mine) { v.vis = e.opaque ? 'occupe' : 'partage'; v.title = e.opaque ? 'Occupé' : e.title; }
      else if (e.opaque) { v.vis = 'occupe'; v.title = n.motif || 'Occupé'; v.place = n.place; }
      else if (n.motif) { v.vis = 'masque'; v.cover = e.title; v.title = n.motif; }
      else v.vis = 'partage';
      list.push(v);
    }
    for (const e of Object.values(perso.events)) if (!e.deleted) {
      const n = perso.notes[e.id] || {};
      list.push({ ...e, by: me, mine: true, vis: 'invisible', tag: 'perso', notes: '', note: n.note || '', cat: n.cat });
    }
    return list;
  }

  /* ---------- récurrences ----------
     rec : { freq: 'day'|'week'|'month'|'year', every, days: [0..6], until } ; ex : dates supprimées */
  function occurrences(ev, from, to) {
    const span = Math.max(0, diffDays(ev.date, ev.endDate || ev.date)), out = [];
    const push = d => { if (d >= ev.date && addDays(d, span) >= from && d <= to && !(ev.ex || []).includes(d)) out.push({ ev, date: d, endDate: addDays(d, span) }); };
    const r = ev.rec;
    if (!r) { push(ev.date); return out; }
    const last = r.until && r.until < to ? r.until : to, every = Math.max(1, r.every || 1), first = addDays(from, -span);
    if (last < ev.date) return out;
    if (r.freq === 'day') {
      let n = Math.max(0, Math.ceil(diffDays(ev.date, first) / every));
      for (let d = addDays(ev.date, n * every); d <= last; d = addDays(d, every)) push(d);
    } else if (r.freq === 'week') {
      const days = r.days && r.days.length ? [...r.days].sort((a, b) => a - b) : [weekday(ev.date)], w0 = monday(ev.date);
      let n = Math.max(0, Math.floor(diffDays(w0, first) / 7 / every));
      for (let w = addDays(w0, n * every * 7); w <= last; w = addDays(w, every * 7)) for (const k of days) { const d = addDays(w, k); if (d <= last) push(d); }
    } else {
      const [y, m, day] = ev.date.split('-').map(Number), step = r.freq === 'year' ? 12 * every : every;
      for (let i = 0; ; i += step) {
        const ym = y * 12 + m - 1 + i, yy = Math.floor(ym / 12), mm = ym % 12 + 1;
        if (`${yy}-${pad(mm)}-01` > last) break;
        // Le 31 n'existe pas partout : ces mois-là sont sautés.
        if (day <= new Date(yy, mm, 0).getDate()) { const d = `${yy}-${pad(mm)}-${pad(day)}`; if (d <= last) push(d); }
      }
    }
    return out;
  }
  // Un repas n'a pas d'heure, mais se range à midi ou au soir dans la journée.
  const rank = e => e.meal ? (e.meal === 'midi' ? 720 : 1170) : e.allDay ? -1 : mins(e.time);
  const expand = (events, from, to) => events.flatMap(e => occurrences(e, from, to))
    .sort((a, b) => a.date.localeCompare(b.date) || rank(a.ev) - rank(b.ev));
  // Minutes occupées par une occurrence dans un jour donné, ou null.
  function segment(o, day) {
    if (day < o.date || day > o.endDate) return null;
    if (o.ev.allDay) return [0, 1440];
    const a = day === o.date ? mins(o.ev.time) : 0, b = day === o.endDate ? mins(o.ev.endTime) : 1440;
    return b > a ? [a, b] : null;
  }
  // Place côte à côte les événements qui se chevauchent.
  function lanes(items) {
    const list = items.slice().sort((a, b) => a.seg[0] - b.seg[0] || b.seg[1] - a.seg[1]);
    let group = [], end = -1;
    const close = () => { const n = Math.max(0, ...group.map(i => i.lane + 1)); for (const i of group) i.lanes = n; group = []; };
    for (const it of list) {
      if (it.seg[0] >= end) { close(); end = -1; }
      const used = group.filter(g => g.seg[1] > it.seg[0]).map(g => g.lane);
      let l = 0; while (used.includes(l)) l++;
      it.lane = l; group.push(it); end = Math.max(end, it.seg[1]);
    }
    close();
    return list;
  }

  /* ---------- réponses aux événements « bienvenue » ----------
     Rangées à part : l'événement reste à son auteur, et répondre n'écrase pas ses modifications.
     Pour une série, on répond date par date. a : 'oui' | 'peut' | '' */
  const replyKey = (ev, date) => ev.rec ? ev.id + '|' + date : ev.id;
  const startOf = (ev, date) => `${date} ${ev.time || ''}`;
  function replyOf(replies, o) {
    const r = o.ev.kind === 'event' && o.ev.tag === 'bienvenue' && replies[replyKey(o.ev, o.date)];
    if (!r || !r.a || r.by === o.ev.by) return null;
    // Le début a changé depuis la réponse : elle est à confirmer.
    const moved = r.at !== startOf(o.ev, o.date);
    return { by: r.by, a: moved ? 'peut' : r.a, moved };
  }

  /* ---------- créneaux ---------- */
  const unionOf = segs => { const out = []; for (const s of segs.slice().sort((a, b) => a[0] - b[0])) { const l = out[out.length - 1]; if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else out.push([...s]); } return out; };
  const minus = (a, b, busy) => { const out = []; let at = a; for (const [s, e] of unionOf(busy)) { if (e <= at) continue; if (s >= b) break; if (s > at) out.push([at, s]); at = Math.max(at, e); } if (at < b) out.push([at, b]); return out; };
  const inter = (x, y) => unionOf(x).flatMap(a => unionOf(y).map(b => [Math.max(a[0], b[0]), Math.min(a[1], b[1])])).filter(s => s[1] > s[0]);
  // Moments où aucun des deux n'est occupé, entre deux heures de la journée.
  function freeSlots(occ, day, a, b, min) {
    const busy = occ.filter(o => o.ev.kind === 'event' && (o.ev.busy || (o.reply && o.reply.a === 'oui'))).map(o => segment(o, day)).filter(Boolean);
    return minus(a, b, busy).filter(s => s[1] - s[0] >= min);
  }
  // Moments où les deux ont dit être disponibles (« dispo » ou « envie de se voir »).
  function bothOpen(occ, day, people) {
    if (people.length < 2) return [];
    const of = p => occ.filter(o => (o.ev.kind === 'dispo' || o.ev.kind === 'envie') && o.ev.by === p).map(o => segment(o, day)).filter(Boolean);
    return inter(of(people[0]), of(people[1]));
  }

  /* ---------- chiffrement ----------
     Clé = PBKDF2-SHA256(mot de passe, sel du fichier) ; contenu = AES-256-GCM.
     Le nom du fichier est authentifié : on ne peut pas échanger deux fichiers. */
  const ITER = 600000;
  const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(String(s).replace(/\s/g, '')), c => c.charCodeAt(0));
  const enc = new TextEncoder(), dec = new TextDecoder();
  const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));
  async function derive(password, salt, iter = ITER) {
    if (!(iter >= ITER && iter <= 1e7)) throw new Error('fichier de données non reconnu');
    const raw = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC').trim()), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: iter }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return { key, salt, iter };
  }
  const aad = name => enc.encode('agenda:v1:' + name);
  async function seal(name, k, doc) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(name) }, k.key, enc.encode(JSON.stringify(doc)));
    return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: k.iter, salt: k.salt, iv: b64(iv), data: b64(new Uint8Array(data)) });
  }
  async function open(name, k, file) {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv), additionalData: aad(name) }, k.key, unb64(file.data));
    return JSON.parse(dec.decode(plain));
  }

  return { iso, parse, addDays, diffDays, weekday, monday, mins, hhmm, emptyShared, emptyPerso, merge, stable, split, join, occurrences, expand, segment, lanes, replyKey, startOf, replyOf, freeSlots, bothOpen, b64, unb64, newSalt, derive, seal, open, ITER };
})();
if (typeof module !== 'undefined') module.exports = Core;
