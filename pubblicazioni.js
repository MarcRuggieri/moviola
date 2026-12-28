// Calendario delle pubblicazioni di un cliente: dati cifrati (AES-GCM) in dati/<c>-pubblicazioni.enc.json, chiave solo
// nel link (#k=). Lo costruisce scripts/moviola-cliente/pubblicazioni.mjs nell'AIOS. Nessun nome di cliente nel codice.
{
  const $ = s => document.querySelector(s);
  const C = new URLSearchParams(location.search).get('c') || '';
  const K = (location.hash.match(/k=([A-Za-z0-9_-]+)/) || [])[1] || '';
  const da64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  const oggiISO = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') };
  const giorno = iso => { const [a, m, g] = iso.split('-').map(Number); const d = new Date(a, m - 1, g); return { n: g + '/' + m, g: GIORNI[d.getDay()] } };
  const errore = t => { $('#msg').textContent = t };

  function disegna(D) {
    $('#marchio').textContent = D.marchio || '';
    if (D.tema) for (const [k, v] of Object.entries(D.tema)) document.documentElement.style.setProperty('--' + k, v);
    const oggi = oggiISO();
    const cal = (D.calendario || []).map(u => {
      const g = giorno(u.data), st = u.data === oggi ? ' class="oggi"' : '';
      const fatto = u.stato === 'pubblicato' ? '<span class="chip">Uscito</span>' : (u.data === oggi ? '<span class="chip">Oggi</span>' : '');
      return `<li${st}><div><b>${esc(g.n)}</b><small>${esc(g.g)}</small></div><div><a href="javascript:void 0" data-go="${esc(u.id)}">${esc(u.titolo)}</a>${fatto}<small>${esc(u.quando || '')}${u.quando && u.dove ? ' · ' : ''}${esc(u.dove || '')}</small></div></li>`;
    }).join('');
    const schede = (D.uscite || []).filter(u => u.stato !== 'pubblicato').map(u => `
      <article id="${esc(u.id)}">
        <div class="top">
          ${u.copertina_data ? `<img src="${esc(u.copertina_data)}" alt="Copertina di ${esc(u.titolo)}">` : ''}
          <div>
            <h3>${esc(u.titolo)}</h3>
            ${u.sottotitolo ? `<p class="dove">${esc(u.sottotitolo)}</p>` : ''}
            <p class="quando">${esc(u.quando || '')}</p>
            <p class="dove">${esc(u.dove || '')}</p>
            ${u.video_hd ? `<a class="btn" href="${esc(u.video_hd)}" target="_blank" rel="noopener">Scarica il video in HD</a>` : ''}
            ${u.copertina_drive ? `<a class="btn chiaro" href="${esc(u.copertina_drive)}" target="_blank" rel="noopener">Scarica la copertina</a>` : ''}
          </div>
        </div>
        <div class="sez">
          ${(u.come || []).length ? `<h4>Come si pubblica</h4><ol>${u.come.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
          ${u.nota_testi ? `<p class="nota">${esc(u.nota_testi)}</p>` : ''}
          <h4>Testi e hashtag</h4>
          ${(u.testi || []).map((t, i) => `<div class="testo"><div class="t"><span>${esc(t.piattaforma)}${t.nota ? `<small>${esc(t.nota)}</small>` : ''}</span><button type="button" data-u="${esc(u.id)}" data-i="${i}">Copia</button></div><pre>${esc(t.testo)}</pre></div>`).join('')}
        </div>
      </article>`).join('');
    $('#pagina').innerHTML = `<h2>Calendario</h2><ul class="cal">${cal}</ul><h2>Da pubblicare</h2>${schede || '<p>Per ora niente da pubblicare.</p>'}`;
    $('#pagina').addEventListener('click', async e => {
      const go = e.target.closest('a[data-go]'); if (go) { e.preventDefault(); const t = document.getElementById(go.dataset.go); if (t) t.scrollIntoView({ behavior: 'smooth' }); return }
      const b = e.target.closest('button[data-u]'); if (!b) return;
      const u = D.uscite.find(x => x.id === b.dataset.u), t = u && u.testi[+b.dataset.i]; if (!t) return;
      try { await navigator.clipboard.writeText(t.testo); b.textContent = 'Copiato'; b.classList.add('fatto') }
      catch (err) { const r = document.createRange(); r.selectNodeContents(b.closest('.testo').querySelector('pre')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); b.textContent = 'Selezionato' }
      setTimeout(() => { b.textContent = 'Copia'; b.classList.remove('fatto') }, 2500);
    });
    $('#msg').hidden = true; $('#pagina').hidden = false;
  }

  (async () => {
    if (!C || !K) return errore('Il link non è completo: aprilo dal messaggio che hai ricevuto.');
    try {
      const r = await fetch('dati/' + encodeURIComponent(C) + '-pubblicazioni.enc.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('dati ' + r.status);
      const j = await r.json();
      const chiave = await crypto.subtle.importKey('raw', da64(K), 'AES-GCM', false, ['decrypt']);
      const chiaro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: da64(j.iv) }, chiave, da64(j.ct));
      disegna(JSON.parse(new TextDecoder().decode(chiaro)));
    } catch (e) { errore('Non riesco ad aprire il calendario. Riprova fra un minuto, o apri di nuovo il link dal messaggio.') }
  })();
}
