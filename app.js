// La Moviola del cliente. Il cliente guarda i suoi video, scrive correzioni sul punto esatto, sceglie le ADV e scarica l'HD.
// Non può cambiare niente: le correzioni partono verso Marc, che le conferma nella sua Moviola prima che arrivino al montaggio.
// I dati stanno cifrati in dati/<cliente>.enc.json (AES-GCM); la chiave sta solo nel link, dopo #k=. Nessun nome di cliente qui dentro.
'use strict';
(() => {
const $ = s => document.querySelector(s);
const app = $('#app'), barra = $('#barra'), avvisoEl = $('#avviso');
const C = new URLSearchParams(location.search).get('c') || '';
const K = new URLSearchParams(location.hash.slice(1)).get('k') || '';
const RIPROVA_MS = 12 * 60 * 1000, RILEGGI_MS = 90 * 1000;

// h('div', {class:'x', onclick:f, text:'…'}, figli…): tutto ciò che viene dai dati passa da textContent, mai da innerHTML
function h(tag, attr, ...figli) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attr || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'hidden' || k === 'disabled') e[k] = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const f of figli.flat()) if (f != null && f !== false) e.append(f);
  return e;
}
const tempo = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') };
const caso = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
const b64u = { da: s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)),
  a: buf => { let t = ''; for (const b of new Uint8Array(buf)) t += String.fromCharCode(b); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') } };
// il lettore legge il file da Drive con una chiave di sola lettura (sta nei dati cifrati); lo scarico è un link normale
const urlVideo = id => 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media&key=' + encodeURIComponent(D.lettura || '');
const urlScarica = id => 'https://drive.usercontent.google.com/download?id=' + encodeURIComponent(id) + '&export=download&confirm=t';
const urlDrive = id => 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view';

let chiave = null, D = null, POSTER = {}, posterV = '', vista = { tipo: 'elenco', gruppo: null }, bozza = null, timerAvviso = 0;

// ---- ciò che resta sul telefono del cliente: bozze non mandate, invii in viaggio, scelte, versioni già viste
const NOME = 'moviola:' + C;
let L = { bozze: [], viaggio: [], scelte: null, scelte_mandate: null, visti: {} };
try { L = Object.assign(L, JSON.parse(localStorage.getItem(NOME) || '{}')) } catch (e) {}
const salva = () => { try { localStorage.setItem(NOME, JSON.stringify(L)) } catch (e) {} };

function avvisa(testo, ms) {
  avvisoEl.textContent = testo; avvisoEl.hidden = false; clearTimeout(timerAvviso);
  timerAvviso = setTimeout(() => { avvisoEl.hidden = true }, ms || 4200);
}

// ---- dati cifrati
async function leggiCifrato(nome, fresco) {
  const r = await fetch('dati/' + encodeURIComponent(C) + nome + (fresco ? '?t=' + Date.now() : '?v=' + encodeURIComponent(fresco === false ? posterV : '')), fresco ? { cache: 'no-store' } : {});
  if (!r.ok) throw new Error('dati ' + r.status);
  const j = await r.json();
  const chiaro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u.da(j.iv) }, chiave, b64u.da(j.ct));
  return JSON.parse(new TextDecoder().decode(chiaro));
}
const leggiDati = () => leggiCifrato('.enc.json', true);
// le locandine pesano: stanno in un file a parte, letto una volta dopo che l'elenco è già a schermo
async function leggiPoster() {
  if (!D.poster_v || D.poster_v === posterV) return;
  posterV = D.poster_v;
  try { POSTER = await leggiCifrato('.poster.enc.json', false) } catch (e) { posterV = ''; return }
  for (const e of document.querySelectorAll('.locandina[data-id]')) if (POSTER[e.dataset.id]) e.style.backgroundImage = 'url(' + POSTER[e.dataset.id] + ')';
  const f = $('#film'); if (f && !f.poster && vista.id && POSTER[vista.id]) f.poster = POSTER[vista.id];
}
async function cifra(oggetto) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, chiave, new TextEncoder().encode(JSON.stringify(oggetto)));
  return JSON.stringify({ c: C, iv: b64u.a(iv), ct: b64u.a(ct) });
}

// ---- invio a Marc: un messaggio cifrato in un modulo; resta «in viaggio» finché la pagina non dice che è arrivato
async function spedisci(msg) {
  if (!D.invio) return;
  const corpo = new URLSearchParams(); corpo.set(D.invio.campo, await cifra(msg));
  await fetch(D.invio.url, { method: 'POST', mode: 'no-cors', body: corpo });
}
async function riprova() {
  const ora = Date.now(); let cambiato = false;
  for (const m of L.viaggio) {
    if ((D.ricevute || []).includes(m.id)) continue;
    if (ora - (m.ultimo || 0) < RIPROVA_MS) continue;
    try { await spedisci(m.msg); m.ultimo = ora; m.volte = (m.volte || 1) + 1; cambiato = true } catch (e) {}
  }
  if (cambiato) salva();
}
function pulisciViaggio() {
  const prima = L.viaggio.length;
  L.viaggio = L.viaggio.filter(m => !(D.ricevute || []).includes(m.id));
  if (L.viaggio.length !== prima) salva();
}

// ---- correzioni di un video: quelle già arrivate a Marc, quelle in viaggio, le bozze
function correzioniDi(id) {
  const arrivate = (D.correzioni || []).filter(c => c.video === id).map(c => ({ ...c, dove: 'arrivata' }));
  const visti = new Set(arrivate.map(c => c.id));
  const viaggio = L.viaggio.flatMap(m => m.msg.tipo === 'correzioni' ? m.msg.voci : []).filter(c => c.video === id && !visti.has(c.id)).map(c => ({ ...c, dove: 'viaggio' }));
  const bozze = L.bozze.filter(c => c.video === id).map(c => ({ ...c, dove: 'bozza' }));
  return [...arrivate, ...viaggio, ...bozze].sort((a, b) => (a.t == null ? -1 : a.t) - (b.t == null ? -1 : b.t) || (a.quando < b.quando ? -1 : 1));
}
const STATI = {
  bozza: ['bozza', 'Da mandare'], viaggio: ['viaggio', 'Mandata, in arrivo'],
  ricevuta: ['ricevuta', 'Ricevuta · Marc la sta guardando'], confermata: ['confermata', 'Confermata · in correzione'],
  fatta: ['fatta', 'Corretta'], 'non-confermata': ['no', 'Non applicata'], 'non-si-fa': ['no', 'Non applicata'],
};
function etichetta(c) {
  if (c.dove === 'bozza') return STATI.bozza;
  if (c.dove === 'viaggio') return STATI.viaggio;
  const s = STATI[c.stato] || STATI.ricevuta;
  return c.stato === 'fatta' && c.versione_fix ? [s[0], 'Corretta nella versione ' + c.versione_fix] : s;
}

// ---- scelte delle ADV
const maxScelte = () => D.max_scelte || 0;
const scelteConfermate = () => L.scelte_mandate || (D.scelte && D.scelte.lista) || [];
function scelte() { if (!L.scelte) L.scelte = [...scelteConfermate()]; const ids = new Set(D.video.map(v => v.id)); return L.scelte = L.scelte.filter(i => ids.has(i)) }
const scelteCambiate = () => { const a = [...scelte()].sort().join('|'), b = [...scelteConfermate()].sort().join('|'); return a !== b };
function cambiaScelta(id) {
  const s = scelte(), i = s.indexOf(id);
  if (i >= 0) s.splice(i, 1);
  else if (s.length >= maxScelte()) { avvisa('Ne hai già scelte ' + maxScelte() + '. Togline una per cambiarla.'); return }
  else s.push(id);
  salva(); disegna();
}

// ---- barra in fondo: tutto ciò che c'è da mandare, un tasto solo
function disegnaBarra() {
  const n = L.bozze.length, sc = maxScelte() && scelteCambiate();
  barra.replaceChildren();
  if (!n && !sc) { barra.hidden = true; return }
  const pezzi = [];
  if (n) pezzi.push(n === 1 ? '1 correzione scritta' : n + ' correzioni scritte');
  if (sc) pezzi.push(scelte().length + ' ADV scelte su ' + maxScelte());
  barra.append(h('span', { text: pezzi.join(' · ') }), h('button', { id: 'bManda', text: 'Manda a Marc', onclick: manda }));
  barra.hidden = false;
}
async function manda() {
  const b = $('#bManda'); if (b) { b.disabled = true; b.textContent = 'Sto mandando…' }
  const quando = new Date().toISOString(), msgs = [];
  if (L.bozze.length) msgs.push({ tipo: 'correzioni', id: 'm' + caso(), quando, voci: L.bozze.map(c => ({ ...c })) });
  if (maxScelte() && scelteCambiate()) msgs.push({ tipo: 'scelte', id: 'm' + caso(), quando, lista: [...scelte()] });
  try {
    for (const msg of msgs) {
      await spedisci(msg);
      L.viaggio.push({ id: msg.id, msg, ultimo: Date.now(), volte: 1 });
      if (msg.tipo === 'correzioni') L.bozze = []; else L.scelte_mandate = [...msg.lista];
      salva();
    }
    avvisa('Mandato a Marc. Tra un paio di minuti qui vedrai «Ricevuta».', 6000);
  } catch (e) {
    avvisa('Non sono riuscito a mandare: controlla la connessione e riprova. Quello che hai scritto è salvato.', 7000);
  }
  disegna();
}

// ---- elenco
function pilloleDi(v) {
  const p = [], mie = correzioniDi(v.id).length, visto = L.visti[v.id];
  if (v.blocco) p.push(h('span', { class: 'pillola corr', text: 'In correzione' }));
  else if (visto == null) p.push(h('span', { class: 'pillola nuova', text: 'Da guardare' }));
  else if (visto < v.versione) p.push(h('span', { class: 'pillola nuova', text: 'Versione nuova' }));
  if (mie) p.push(h('span', { class: 'pillola mie', text: mie === 1 ? '1 correzione' : mie + ' correzioni' }));
  return p;
}
function cartolina(v, conStella) {
  const scelta = scelte().includes(v.id);
  return h('article', { class: 'carta' },
    conStella ? h('button', { class: 'stella', 'aria-pressed': String(scelta), 'aria-label': scelta ? 'Togli dalle ADV scelte' : 'Scegli per le campagne', text: scelta ? '★ Scelta' : '☆ Scegli', onclick: () => cambiaScelta(v.id) }) : null,
    h('button', { class: 'apri', 'aria-label': 'Guarda ' + v.titolo, onclick: () => apri(v.id) },
      h('div', { class: 'locandina', 'data-id': v.id, style: POSTER[v.id] ? 'background-image:url(' + POSTER[v.id] + ')' : null }, h('span', { class: 'gioca' }), h('span', { class: 'durata', text: tempo(v.durata) })),
      h('div', { class: 'testo' }, h('div', { class: 'titolo', text: v.titolo }), h('div', { class: 'pillole' }, pilloleDi(v)))));
}
function disegnaElenco() {
  const gruppi = D.gruppi, g = gruppi.find(x => x.id === vista.gruppo) || gruppi[0]; vista.gruppo = g.id;
  const video = D.video.filter(v => v.gruppo === g.id);
  const scegli = !!g.scelte && maxScelte() > 0, solo = !!D.solo_guarda;
  const pezzi = [
    h('div', { class: 'marchio', text: D.marchio || '' }),
    h('h1', { text: (solo && D.titolo_pagina) || 'I tuoi video' }),
    h('p', { class: 'sotto', text: solo ? (D.sotto || 'Guardali quando vuoi.') : 'Guardali quando vuoi. Se c\'è qualcosa da cambiare lo scrivi qui, sul punto esatto: così li correggiamo una volta sola.' }),
    solo ? null : h('ol', { class: 'passi' },
      h('li', { text: 'Apri un video e fermalo dove vuoi cambiare qualcosa.' }),
      h('li', { text: 'Premi «Scrivi una correzione» e scrivi con parole tue.' }),
      h('li', { text: 'Quando hai finito premi «Manda a Marc», in fondo alla pagina.' })),
    gruppi.length < 2 ? null : h('div', { class: 'schede', role: 'group', 'aria-label': 'Tipo di video' }, gruppi.map(x => h('button', { 'aria-pressed': String(x.id === g.id), text: x.nome + ' (' + D.video.filter(v => v.gruppo === x.id).length + ')', onclick: () => { vista.gruppo = x.id; disegna(); } }))),
  ].filter(Boolean);
  if (scegli) pezzi.push(h('div', { class: 'conta' }, h('b', { text: 'Per le campagne: ' + scelte().length + ' di ' + maxScelte() + ' scelte' }), h('span', { text: 'Tocca «☆ Scegli» sulle ADV che vuoi usare. Quelle scelte le scarichi in alta definizione dalla loro pagina.' })));
  const tipi = [...new Set(video.map(v => v.tipo))];
  for (const t of tipi) {
    const lista = video.filter(v => v.tipo === t);
    if (tipi.length > 1) pezzi.push(h('h2', { text: (D.nomi_tipi && D.nomi_tipi[t]) || t }));
    pezzi.push(h('div', { class: 'griglia' + (lista[0].largo ? ' larghi' : '') }, lista.map(v => cartolina(v, scegli))));
  }
  if (!video.length) pezzi.push(h('p', { class: 'vuoto', text: 'Qui non c\'è ancora niente.' }));
  app.replaceChildren(...pezzi);
}

// ---- un video
function apri(id) { vista = { tipo: 'video', id, gruppo: vista.gruppo }; bozza = null; history.pushState({ v: id }, '', location.href); disegna(); scrollTo(0, 0) }
function chiudi() { if (history.state && history.state.v) history.back(); else { vista = { tipo: 'elenco', gruppo: vista.gruppo }; disegna() } }
function disegnaCorrezioni(v) {
  const box = $('#correzioni'); if (!box) return;
  if (D.solo_guarda) { box.replaceChildren(); return }
  const lista = correzioniDi(v.id), vid = $('#film');
  box.replaceChildren(h('h2', { text: 'Le tue correzioni su questo video' }),
    lista.length ? h('ul', { class: 'elenco' }, lista.map(c => {
      const [classe, testo] = etichetta(c);
      return h('li', { class: 'corr' },
        h('div', { class: 'riga' },
          c.t == null ? h('span', { class: 'tempo', text: 'Tutto il video' }) : h('button', { class: 'tempo', 'aria-label': 'Vai a ' + tempo(c.t), text: tempo(c.t), onclick: () => { if (vid) { vid.currentTime = c.t; vid.pause(); vid.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) } } }),
          h('span', { class: 'stato ' + classe, text: testo }),
          c.versione && c.versione !== v.versione ? h('span', { class: 'vuoto', text: 'scritta sulla versione ' + c.versione }) : null),
        h('div', { class: 'frase', text: c.testo }),
        c.dove === 'bozza' ? h('div', { class: 'mani' },
          h('button', { text: 'Modifica', onclick: () => { bozza = { id: c.id, t: c.t, testo: c.testo }; disegnaScrivi(v) } }),
          h('button', { text: 'Cancella', onclick: () => { L.bozze = L.bozze.filter(x => x.id !== c.id); salva(); disegnaCorrezioni(v); disegnaBarra() } })) : null);
    })) : h('p', { class: 'vuoto', text: v.blocco ? 'Nessuna correzione tua su questo video.' : 'Ancora nessuna. Se il video ti va bene così, non devi fare niente.' }));
}
function disegnaScrivi(v) {
  const box = $('#scrivi'); if (!box) return;
  const vid = $('#film');
  if (v.blocco || D.solo_guarda) { box.replaceChildren(); return }
  if (!bozza) {
    const b = h('button', { class: 'primario', id: 'bScrivi', text: 'Scrivi una correzione a ' + tempo(vid ? vid.currentTime : 0), onclick: () => { if (vid) vid.pause(); bozza = { id: null, t: vid ? Math.round(vid.currentTime * 10) / 10 : 0, testo: '' }; disegnaScrivi(v) } });
    box.replaceChildren(b, h('button', { class: 'piano', text: 'oppure scrivi una correzione che vale per tutto il video', onclick: () => { if (vid) vid.pause(); bozza = { id: null, t: null, testo: '' }; disegnaScrivi(v) } }));
    return;
  }
  const area = h('textarea', { id: 'testoCorrezione', placeholder: 'Scrivi qui cosa vorresti cambiare, con parole tue.', 'aria-label': 'Testo della correzione' });
  area.value = bozza.testo; area.addEventListener('input', () => { bozza.testo = area.value });
  box.replaceChildren(h('div', { class: 'scrivi' },
    h('div', { class: 'dove', text: bozza.t == null ? 'Correzione su tutto il video' : 'Correzione a ' + tempo(bozza.t) }), area,
    h('div', { class: 'azioni' },
      h('button', { class: 'secondo', text: 'Annulla', onclick: () => { bozza = null; disegnaScrivi(v) } }),
      h('button', { class: 'primario', text: 'Salva', onclick: () => {
        const testo = area.value.trim(); if (!testo) { area.focus(); return }
        if (bozza.id) { const c = L.bozze.find(x => x.id === bozza.id); if (c) { c.testo = testo; c.quando = new Date().toISOString() } }
        else L.bozze.push({ id: 'c' + caso(), video: v.id, versione: v.versione, t: bozza.t, testo, quando: new Date().toISOString() });
        bozza = null; salva(); disegnaScrivi(v); disegnaCorrezioni(v); disegnaBarra();
        avvisa('Salvata. Quando hai finito premi «Manda a Marc».');
      } }))));
  area.focus();
}
function disegnaScelta(v) {
  const box = $('#scelta'); if (!box) return;
  const g = D.gruppi.find(x => x.id === v.gruppo);
  if (!g || !g.scelte || !maxScelte()) { box.replaceChildren(); return }
  const scelta = scelte().includes(v.id), confermata = scelteConfermate().includes(v.id);
  const pezzi = [h('button', { class: scelta ? 'primario' : 'secondo', 'aria-pressed': String(scelta), text: scelta ? '★ Scelta per le campagne (tocca per toglierla)' : '☆ Scegli questa ADV per le campagne', onclick: () => cambiaScelta(v.id) }),
    h('div', { class: 'vuoto', text: 'Scelte finora: ' + scelte().length + ' di ' + maxScelte() + '.' })];
  if (scelta) {
    if (v.hd) pezzi.push(h('a', { class: 'primario', href: urlScarica(v.hd), rel: 'noopener', text: 'Scarica in alta definizione' }));
    else pezzi.push(h('div', { class: 'striscia blu', text: !confermata ? 'Premi «Manda a Marc» per confermare la scelta: il file in alta definizione compare qui.' : (v.hd_nota || 'Il file in alta definizione compare qui appena la versione definitiva è pronta.') }));
  }
  box.replaceChildren(h('div', { class: 'riquadro' }, pezzi));
}
function disegnaVideo() {
  const v = D.video.find(x => x.id === vista.id);
  if (!v) { vista = { tipo: 'elenco', gruppo: vista.gruppo }; return disegnaElenco() }
  const fratelli = D.video.filter(x => x.gruppo === v.gruppo), i = fratelli.indexOf(v);
  const vid = h('video', { id: 'film', controls: true, playsinline: true, preload: 'metadata', poster: POSTER[v.id] || null, src: urlVideo(v.video) });
  vid.addEventListener('timeupdate', () => { const b = $('#bScrivi'); if (b) b.textContent = 'Scrivi una correzione a ' + tempo(vid.currentTime) });
  vid.addEventListener('error', () => { const e = $('#erroreVideo'); if (e) e.hidden = false });
  if (L.visti[v.id] !== v.versione) { L.visti[v.id] = v.versione; salva() }
  app.replaceChildren(...[
    h('button', { class: 'indietro', text: '‹ Tutti i video', onclick: chiudi }),
    h('div', { class: 'video-testa' }, h('h1', { text: v.titolo }), h('span', { class: 'ver', text: 'versione ' + v.versione + ' · ' + tempo(v.durata) })),
    v.blocco ? h('div', { class: 'striscia', text: D.solo_guarda ? 'Questo video è in correzione. Qui vedi ancora la versione di prima: quella nuova compare in questa pagina appena è pronta.' : 'Stiamo già correggendo questo video. Qui vedi ancora la versione di prima: appena è pronta quella nuova la trovi in questa pagina e puoi scrivere le tue correzioni.' }) : null,
    h('div', { class: 'sala' + (v.largo ? ' larga' : '') },
      h('div', null, h('div', { class: 'schermo' }, vid),
        h('div', { class: 'striscia', id: 'erroreVideo', hidden: true }, 'Il video non parte. Ricarica la pagina; se continua, ', h('a', { href: urlDrive(v.video), rel: 'noopener', text: 'guardalo da qui' }), D.solo_guarda ? '.' : ' e scrivi lo stesso la correzione indicando il minuto.')),
      h('div', null, h('div', { id: 'scrivi' }), h('div', { id: 'correzioni' }), h('div', { id: 'scelta', style: 'margin-top:18px' }))),
    h('div', { class: 'passa' },
      i > 0 ? h('button', { class: 'secondo', text: '‹ Video prima', onclick: () => { vista.id = fratelli[i - 1].id; bozza = null; history.replaceState({ v: vista.id }, '', location.href); disegna(); scrollTo(0, 0) } }) : null,
      i < fratelli.length - 1 ? h('button', { class: 'secondo', text: 'Video dopo ›', onclick: () => { vista.id = fratelli[i + 1].id; bozza = null; history.replaceState({ v: vista.id }, '', location.href); disegna(); scrollTo(0, 0) } }) : null)].filter(Boolean));
  disegnaScrivi(v); disegnaCorrezioni(v); disegnaScelta(v);
}
function disegna() { if (vista.tipo === 'video') disegnaVideo(); else disegnaElenco(); disegnaBarra() }
// i dati nuovi non interrompono chi sta guardando o scrivendo: in un video si aggiornano solo correzioni, scelta e barra
function aggiornaLeggero() {
  if (vista.tipo !== 'video') return disegna();
  const v = D.video.find(x => x.id === vista.id); if (!v) return disegna();
  disegnaCorrezioni(v); disegnaScelta(v); disegnaBarra();
}
addEventListener('popstate', e => { vista = e.state && e.state.v ? { tipo: 'video', id: e.state.v, gruppo: vista.gruppo } : { tipo: 'elenco', gruppo: vista.gruppo }; bozza = null; disegna() });

function errore(titolo, testo) { app.replaceChildren(h('div', { class: 'errore' }, h('b', { text: titolo }), h('span', { text: testo }))) }
async function rileggi() {
  try { const n = await leggiDati(); const cambiato = !D || n.aggiornato !== D.aggiornato; D = n; pulisciViaggio(); if (cambiato) aggiornaLeggero(); leggiPoster(); await riprova() } catch (e) {}
}
async function avvia() {
  if (!C || !K) return errore('Questo link non è completo', 'Apri il link intero che ti ha mandato Marc.');
  try { chiave = await crypto.subtle.importKey('raw', b64u.da(K), 'AES-GCM', false, ['encrypt', 'decrypt']); D = await leggiDati() }
  catch (e) { return errore('Non riesco ad aprire i video', 'Controlla la connessione e ricarica la pagina. Se continua, usa il link intero che ti ha mandato Marc.') }
  document.title = 'La Moviola · ' + (D.marchio || '');
  history.replaceState({}, '', location.href);
  pulisciViaggio(); disegna(); leggiPoster(); riprova();
  setInterval(rileggi, RILEGGI_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) rileggi() });
}
avvia();
})();
