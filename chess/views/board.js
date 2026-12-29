// The board of a chess game (the view of a .pgn file). It draws what the backend says the position is, and
// sends the person's move there: the rules live in one place (backend.js), so this page knows none of them.
// The agent's move arrives as a change of the file (the `file` event) and the board follows.
(async () => {
  const A = window.aimeros, P = window.PIECES;
  const $ = (id) => document.getElementById(id);
  const svg = $('board'), say = $('say'), acts = $('acts'), statusBox = $('status');
  const FILES = 'abcdefgh';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const WHY = { checkmate: 'Xeque-mate', stalemate: 'Empate por afogamento', insufficient: 'Empate por material insuficiente', repetition: 'Empate por tripla repetição', fifty: 'Empate pela regra dos 50 lances' };

  await A.ready;
  const file = A.pane.file, pane = A.pane.id;
  let g = null;            // the game, as GET /game gives it
  let flipped = false;     // the person turned the board round
  let sel = null;          // the selected square
  let busy = false;        // a move of ours is on its way
  let drag = null;         // { sq, id, x, y, moved, el, was }
  let stale = false;       // the game changed while a piece was in the air
  let seq = 0, timer = null, failed = null;

  try { flipped = (await A.store.get(`flip:${file}`)) === true; } catch {}

  // ---------- geometry: a square and where it is drawn ----------
  const bottom = () => ((g ? g.human : 'w') === 'w') !== flipped ? 'w' : 'b';
  const place = (sq) => { // → [col, row] on the screen
    const f = FILES.indexOf(sq[0]), r = Number(sq[1]);
    return bottom() === 'w' ? [f, 8 - r] : [7 - f, r - 1];
  };
  const name = (col, row) => (bottom() === 'w' ? FILES[col] + (8 - row) : FILES[7 - col] + (row + 1));
  const at = (sq) => (g ? g.board[8 - Number(sq[1])][FILES.indexOf(sq[0])] : null); // "wK" or null
  const point = (e) => { const b = svg.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * 800, (e.clientY - b.top) / b.height * 800]; };
  const under = (e) => { const [x, y] = point(e); const c = Math.floor(x / 100), r = Math.floor(y / 100); return c < 0 || c > 7 || r < 0 || r > 7 ? null : name(c, r); };
  const mine = () => !!g && !g.over && g.turn === g.human && !busy;
  const from = (sq) => (g ? g.legal.filter((m) => m.from === sq) : []);

  // ---------- o que a pessoa aponta (o alvo do AimerOS; docs/plugins.md, "What the user points at") ----------
  // Uma casa e a peça que está nela: "e4 · cavalo branco". O contorno é a casa inteira, não só a peça.
  const PIECE = { K: ['rei', 0], Q: ['dama', 1], R: ['torre', 1], B: ['bispo', 0], N: ['cavalo', 0], P: ['peão', 0] };
  const pieceName = (pc) => (pc ? `${PIECE[pc[1]][0]} ${pc[0] === 'w' ? (PIECE[pc[1]][1] ? 'branca' : 'branco') : (PIECE[pc[1]][1] ? 'preta' : 'preto')}` : '');
  A.refFor = (el) => {
    const x = el.closest && el.closest('[data-sq]');
    if (!x || !g) return null;
    const sq = x.dataset.sq, pc = at(sq), n = pieceName(pc);
    return { el: svg.querySelector(`rect[data-sq="${sq}"]`) || x, kind: 'casa', label: `Xadrez · ${sq} · ${n || 'vazia'}`, text: n ? `${n[0].toUpperCase()}${n.slice(1)} em ${sq}` : `Casa ${sq}, vazia` };
  };

  // ---------- drawing ----------
  function draw() {
    if (!g) return;
    if (drag && drag.moved) { stale = true; return; }
    const out = [];
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) out.push(`<rect class="${(row + col) % 2 ? 'd' : 'l'}" data-sq="${name(col, row)}" x="${col * 100}" y="${row * 100}" width="100" height="100"/>`);
    const mark = (sq, cls) => { const [c, r] = place(sq); out.push(`<rect class="${cls}" data-sq="${sq}" x="${c * 100}" y="${r * 100}" width="100" height="100"/>`); };
    if (g.last) { mark(g.last.from, 'last'); mark(g.last.to, 'last'); }
    if (sel) mark(sel, 'sel');
    if (g.check) mark(g.check, 'chk');
    for (let i = 0; i < 8; i++) {
      const fileAt = name(i, 7)[0], rankAt = name(0, i)[1];
      out.push(`<text class="co ${(7 + i) % 2 ? 'on-d' : 'on-l'}" x="${i * 100 + 93}" y="791" text-anchor="end">${fileAt}</text>`);
      out.push(`<text class="co ${i % 2 ? 'on-d' : 'on-l'}" x="7" y="${i * 100 + 22}">${rankAt}</text>`);
    }
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const pc = g.board[r][f];
      if (!pc) continue;
      const sq = FILES[f] + (8 - r), [c, row] = place(sq);
      out.push(`<g class="pc${pc[0] === g.human ? ' own' : ''}" data-sq="${sq}" transform="translate(${c * 100} ${row * 100}) scale(${100 / 45})">${P[pc]}</g>`);
    }
    if (sel) for (const m of from(sel)) {
      const [c, r] = place(m.to);
      out.push(at(m.to) ? `<circle class="ring" cx="${c * 100 + 50}" cy="${r * 100 + 50}" r="44"/>` : `<circle class="dot" cx="${c * 100 + 50}" cy="${r * 100 + 50}" r="15"/>`);
    }
    svg.innerHTML = out.join('');
    svg.classList.toggle('mine', mine());
    svg.classList.toggle('busy', busy);
    svg.dataset.turn = g.turn; svg.dataset.bottom = bottom(); svg.dataset.ply = g.history.length;
    labels(); status(); moves();
  }

  function labels() {
    const b = bottom(), t = b === 'w' ? 'b' : 'w';
    const side = (c) => {
      const who = c === 'w' ? g.white : g.black, me = c === g.human;
      const turn = g.over ? '' : g.turn !== c ? '' : me ? '<span class="turn">sua vez</span>' : `<span class="turn wait">${g.agent && g.agent.status === 'working' ? 'pensando' : 'a vez é dele'}</span>`;
      return `<span class="chip ${c}"></span><b>${esc(who)}</b>${me ? '<span class="dim">(você)</span>' : ''}${turn}`;
    };
    $('top').innerHTML = side(t); $('bottom').innerHTML = side(b);
  }

  const agentName = () => (g.agent && g.agent.name) || (g.human === 'w' ? g.black : g.white) || 'o agente';
  function status() {
    statusBox.className = ''; acts.innerHTML = '';
    const btn = (id, text) => `<button type="button" data-act="${id}">${text}</button>`;
    if (failed) { statusBox.className = 'bad'; say.textContent = failed; return; }
    if (g.over) {
      statusBox.className = 'over';
      const won = g.over.winner;
      say.textContent = `${WHY[g.over.reason]}${won ? (won === g.human ? '. Você venceu!' : `. ${agentName()} venceu.`) : '.'}`;
    } else if (g.turn === g.human) {
      const lastWas = g.last && g.last.color !== g.human ? `${agentName()} jogou ${g.last.san}. ` : '';
      say.textContent = `${lastWas}Sua vez${g.check ? ': você está em xeque' : ''}.`;
    } else if (!g.agent) {
      statusBox.className = 'bad';
      say.innerHTML = `Vez de ${esc(g.turn === 'w' ? g.white : g.black)}, mas nenhum agente está nesta partida.`;
      acts.innerHTML = btn('ask', 'Chamar o agente da conversa');
    } else if (g.tell && g.tell.state === 'failed') {
      statusBox.className = 'bad';
      say.textContent = `Não consegui avisar ${agentName()}: ${g.tell.error || 'erro'}.`;
      acts.innerHTML = btn('retell', 'Avisar de novo') + btn('ask', 'Pôr na conversa');
    } else if (g.tell && g.tell.state === 'sending') {
      say.textContent = `Avisando ${agentName()}…`;
    } else {
      say.textContent = `Aguardando ${agentName()}…`;
      if (!g.tell) acts.innerHTML = btn('retell', 'Avisar');
    }
    $('undo').disabled = !g.canUndo || busy;
    $('new').hidden = !g.over;
  }

  function moves() {
    const el = $('moves'), h = g.history, out = [];
    for (let i = 0; i < h.length; i += 2) {
      out.push(`<li><span class="n">${i / 2 + 1}.</span><span class="m${i === h.length - 1 ? ' now' : ''}">${esc(h[i])}</span>${h[i + 1] ? `<span class="m${i + 1 === h.length - 1 ? ' now' : ''}">${esc(h[i + 1])}</span>` : ''}</li>`);
    }
    const sig = h.join(' ');
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig; el.innerHTML = out.join(''); el.scrollTop = el.scrollHeight;
  }

  // ---------- the game from the backend ----------
  function take(next) {
    failed = null;
    const moved = !g || g.history.length !== next.history.length || g.fen !== next.fen;
    g = next;
    if (moved) { sel = null; closePromo(); }
    draw();
    const title = `♟ ${g.white} × ${g.black}`;
    if (title !== take.title) { take.title = title; A.setPane({ title }).catch(() => {}); }
    clearTimeout(timer);
    // While the agent is to move, look again now and then: its status changes, and a missed file event is caught.
    if (g.waiting && A.visible) timer = setTimeout(load, 4000);
    // A telling that is on its way: wait for how it ended, once.
    if (g.tell && g.tell.state === 'sending' && !take.telling) {
      take.telling = true;
      A.get('/told', { file, pane }).then((n) => { take.telling = false; take(n); }, () => { take.telling = false; });
    }
  }
  async function load() {
    const mineSeq = ++seq;
    try {
      const next = await A.get('/game', { file, pane });
      if (mineSeq === seq && !busy) take(next);
    } catch (e) {
      if (mineSeq !== seq) return;
      failed = e.status === 422 ? `Este arquivo não é uma partida que eu consiga ler: ${e.message}` : `Não consegui abrir a partida: ${e.message}`;
      if (g) status(); else say.textContent = failed, statusBox.className = 'bad';
    }
  }
  async function post(path, body) {
    busy = true; seq++; draw();
    try { const next = await A.post(path, { file, pane, ...body }); busy = false; take(next); }
    catch (e) { busy = false; A.toast(e.message || 'Não deu certo'); await load(); }
  }

  // ---------- moving ----------
  function play(a, b) {
    const options = from(a).filter((m) => m.to === b);
    if (!options.length) return false;
    if (options.some((m) => m.promotion)) { askPromo(a, b); return true; }
    send(a, b);
    return true;
  }
  function send(a, b, promotion) {
    // Show it at once; the backend's answer puts everything in its place (castling, en passant).
    const pc = at(a);
    g.board[8 - Number(a[1])][FILES.indexOf(a[0])] = null;
    g.board[8 - Number(b[1])][FILES.indexOf(b[0])] = promotion ? pc[0] + promotion.toUpperCase() : pc;
    g.last = { from: a, to: b, san: '', color: g.human }; g.check = null; sel = null;
    post('/move', { from: a, to: b, promotion });
  }
  function askPromo(a, b) {
    const c = g.human, box = $('promo');
    box.innerHTML = `<div class="box" role="dialog" aria-label="Promover para">${['q', 'r', 'b', 'n'].map((p) => `<button type="button" data-promo="${p}" aria-label="${{ q: 'Dama', r: 'Torre', b: 'Bispo', n: 'Cavalo' }[p]}"><svg viewBox="0 0 45 45">${P[c + p.toUpperCase()]}</svg></button>`).join('')}</div>`;
    box.hidden = false;
    box.onclick = (e) => {
      const hit = e.target.closest('[data-promo]');
      closePromo();
      if (hit) send(a, b, hit.dataset.promo); else { sel = null; draw(); }
    };
  }
  function closePromo() { $('promo').hidden = true; $('promo').innerHTML = ''; }

  svg.addEventListener('pointerdown', (e) => {
    if (e.button || !mine()) return;
    const sq = under(e);
    if (!sq) return;
    e.preventDefault();
    if (sel && sel !== sq && play(sel, sq)) return;
    const pc = at(sq);
    if (!pc || pc[0] !== g.human) { sel = null; draw(); return; }
    const was = sel === sq;
    sel = sq; draw();
    const [x, y] = point(e);
    drag = { sq, id: e.pointerId, x, y, moved: false, was, el: svg.querySelector(`.pc[data-sq="${sq}"]`) };
    try { svg.setPointerCapture(e.pointerId); } catch {}
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const [x, y] = point(e);
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 14) return;
    if (!drag.moved) { drag.moved = true; drag.el.classList.add('drag'); svg.appendChild(drag.el); }
    drag.el.setAttribute('transform', `translate(${x - 58} ${y - 62}) scale(${116 / 45})`);
  });
  const drop = (e, cancelled) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    try { svg.releasePointerCapture(e.pointerId); } catch {}
    if (d.moved) {
      const to = cancelled ? null : under(e);
      const fresh = stale; stale = false;
      if (fresh) { sel = null; load(); return; }
      if (!to || to === d.sq || !play(d.sq, to)) draw();
    } else if (d.was) { sel = null; draw(); } // a second tap on the selected piece lets it go
  };
  svg.addEventListener('pointerup', (e) => drop(e, false));
  svg.addEventListener('pointercancel', (e) => drop(e, true));

  // ---------- the buttons ----------
  $('flip').onclick = () => { flipped = !flipped; A.store.set(`flip:${file}`, flipped ? true : null).catch(() => {}); draw(); };
  $('undo').onclick = () => { if (g && g.canUndo && !busy) post('/undo', {}); };
  $('new').onclick = async () => {
    $('new').disabled = true;
    try { await A.post('/new', { file, pane, space: A.space.id }); } catch (e) { A.toast(e.message || 'Não deu certo'); }
    $('new').disabled = false;
  };
  acts.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !g) return;
    if (b.dataset.act === 'retell') { b.disabled = true; say.textContent = `Avisando ${agentName()}…`; A.post('/tell', { file, pane }).then(take, (err) => { A.toast(err.message); load(); }); }
    if (b.dataset.act === 'ask') {
      const text = g.history.length || g.human === 'b'
        ? `Estamos jogando xadrez e é a sua vez. Veja a posição com \`aimeros chess open ${file}\` e responda com \`aimeros chess move ${file} <lance>\`.`
        : `Vamos jogar xadrez nesta partida: rode \`aimeros chess open ${file}\`.`;
      A.sendToConversation(text).catch((err) => A.toast(err.message));
    }
  });

  A.on('file', load);
  A.on('visible', (v) => { if (v) load(); else clearTimeout(timer); });
  A.on('settings', load);
  load();
})();
