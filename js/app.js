(function () {
  'use strict';

  var RAW = window.JEOPARDY_DATA || {};
  var BASE = 100;

  function normalize(raw) {
    var rounds = Array.isArray(raw.rounds) && raw.rounds.length
      ? raw.rounds
      : [{ name: 'Раунд 1', topics: raw.topics || [] }];
    return {
      title: String(raw.title || 'СВОЯ ИГРА'),
      subtitle: String(raw.subtitle || 'Интеллектуальное шоу'),
      teams: (raw.teams && raw.teams.length ? raw.teams : [
        { name: 'Команда 1', score: 0 },
        { name: 'Команда 2', score: 0 }
      ]).slice(0, 4).map(function (t) {
        return { name: String(t.name || 'Команда'), score: Number(t.score) || 0 };
      }),
      rounds: rounds.map(function (r, ri) {
        return {
          name: String(r.name || ('Раунд ' + (ri + 1))),
          topics: (r.topics || []).map(function (t, ti) {
            return {
              topic: String(t.topic || ('Тема ' + (ti + 1))),
              questions: (t.questions || []).map(function (q, qi) {
                return {
                  q: String(q.q || ''),
                  a: String(q.a || ''),
                  value: Number(q.value) || BASE * (qi + 1),
                  special: (q.special === 'cat' || q.special === 'auction') ? q.special : null,
                  time: Number(q.time || q.timer) || 0
                };
              })
            };
          })
        };
      })
    };
  }

  var state = {
    data: null,
    round: 0,
    teams: [],
    used: [],
    roundDone: [],
    currentValue: BASE,
    sound: true,
    open: null,
    modalOpen: false,
    cellEls: new Map(),
    teamEls: [],
    scoreEls: []
  };

  function $(id) { return document.getElementById(id); }

  var el = {
    title: $('show-title'), subtitle: $('show-subtitle'),
    tabs: $('round-tabs'),
    board: $('board'), scorebar: $('scorebar'),
    modal: $('modal'), modalCard: $('modal-card'),
    modalTopic: $('modal-topic'), modalValue: $('modal-value'),
    modalSpecial: $('modal-special'), specialHint: $('special-hint'),
    timer: $('timer'), timerProgress: $('timer-progress'), timerNum: $('timer-num'),
    qText: $('q-text'), answerPanel: $('answer-panel'), aText: $('a-text'),
    revealWrap: $('reveal-wrap'), btnReveal: $('btn-reveal'), awardRow: $('award-row'),
    btnClose: $('btn-close'),
    settings: $('settings-panel'), usedList: $('used-list'), settingsClose: $('settings-close'),
    btnSound: $('btn-sound'), btnFullscreen: $('btn-fullscreen'),
    btnSettings: $('btn-settings'), btnReset: $('btn-reset'),
    btnAddTeam: $('btn-add-team'), btnRemoveTeam: $('btn-remove-team'),
    btnResetScores: $('btn-reset-scores'), btnRestoreAll: $('btn-restore-all')
  };

  function keyOf(ti, qi) { return ti + ':' + qi; }
  function usedSet() { return state.used[state.round]; }
  function isUsed(ti, qi) { return usedSet().has(keyOf(ti, qi)); }
  function fmt(n) { return Number(n).toLocaleString('ru-RU'); }
  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  /* ---------- звук ---------- */

  var ac = null;

  function audioCtx() {
    if (!state.sound) return null;
    try {
      if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      return ac;
    } catch (e) { return null; }
  }

  function tone(freq, start, dur, type, vol) {
    var ctx = audioCtx();
    if (!ctx) return;
    var t0 = ctx.currentTime + start;
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.06, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  function sfx(kind) {
    if (!state.sound) return;
    if (kind === 'open') {
      tone(320, 0, 0.12, 'sine', 0.05);
      tone(480, 0.08, 0.14, 'sine', 0.04);
    } else if (kind === 'reveal') {
      tone(520, 0, 0.12, 'triangle', 0.05);
      tone(760, 0.1, 0.18, 'triangle', 0.05);
    } else if (kind === 'good') {
      tone(523, 0, 0.12, 'sine', 0.07);
      tone(659, 0.1, 0.12, 'sine', 0.07);
      tone(784, 0.2, 0.24, 'sine', 0.08);
    } else if (kind === 'bad') {
      tone(300, 0, 0.14, 'sawtooth', 0.04);
      tone(200, 0.12, 0.22, 'sawtooth', 0.04);
    } else if (kind === 'timeout') {
      tone(220, 0, 0.2, 'square', 0.04);
    } else if (kind === 'win') {
      [523, 659, 784, 1047].forEach(function (f, i) { tone(f, i * 0.12, 0.25, 'triangle', 0.07); });
    }
  }

  /* ---------- таймер ---------- */

  var timerHandle = null;
  var TIMER_CIRC = 163.36;

  function startTimer(sec) {
    stopTimer();
    if (!sec || sec <= 0) {
      el.timer.setAttribute('aria-hidden', 'true');
      return;
    }
    el.timer.setAttribute('aria-hidden', 'false');
    var remain = sec;
    var total = sec;
    function paint() {
      el.timerNum.textContent = String(Math.max(0, Math.ceil(remain)));
      el.timerProgress.style.strokeDashoffset = String(TIMER_CIRC * (1 - remain / total));
    }
    paint();
    timerHandle = setInterval(function () {
      remain -= 0.1;
      if (remain <= 0) {
        remain = 0;
        paint();
        stopTimer();
        sfx('timeout');
        gsap.fromTo(el.timer, { scale: 1 }, { scale: 1.14, yoyo: true, repeat: 1, duration: 0.18 });
        return;
      }
      paint();
    }, 100);
  }

  function stopTimer() {
    if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  }

  /* ---------- табло ---------- */

  function renderBoard() {
    el.board.innerHTML = '';
    state.cellEls = new Map();
    var round = state.data.rounds[state.round];
    var n = Math.max(1, round.topics.length);
    el.board.style.gridTemplateColumns = 'repeat(' + n + ', minmax(0, 1fr))';

    round.topics.forEach(function (t) {
      var head = document.createElement('div');
      head.className = 'topic-head';
      head.textContent = t.topic;
      el.board.appendChild(head);
    });

    var maxQ = round.topics.reduce(function (m, t) { return Math.max(m, t.questions.length); }, 0);
    for (var qi = 0; qi < maxQ; qi++) {
      round.topics.forEach(function (t, ti) {
        var q = t.questions[qi];
        if (!q) {
          var filler = document.createElement('div');
          filler.className = 'cell';
          filler.style.visibility = 'hidden';
          el.board.appendChild(filler);
          return;
        }
        var cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'cell';
        cell.textContent = String(q.value);
        if (q.special) {
          var dot = document.createElement('span');
          dot.className = 'special-dot';
          cell.appendChild(dot);
        }
        var key = keyOf(ti, qi);
        cell.dataset.key = key;
        if (isUsed(ti, qi)) cell.classList.add('used');
        bindCell(cell, ti, qi);
        state.cellEls.set(key, cell);
        el.board.appendChild(cell);
      });
    }
  }

  function bindCell(cell, ti, qi) {
    cell.addEventListener('click', function () {
      if (state.modalOpen || cell.classList.contains('used')) return;
      openQuestion(ti, qi, cell);
    });

    cell.addEventListener('pointermove', function (e) {
      if (cell.classList.contains('used') || state.modalOpen) return;
      var r = cell.getBoundingClientRect();
      var px = (e.clientX - r.left) / r.width - 0.5;
      var py = (e.clientY - r.top) / r.height - 0.5;
      gsap.to(cell, {
        rotateY: px * 10,
        rotateX: -py * 10,
        transformPerspective: 700,
        duration: 0.25,
        overwrite: 'auto'
      });
    });

    cell.addEventListener('pointerleave', function () {
      if (state.modalOpen) return;
      gsap.to(cell, { rotateX: 0, rotateY: 0, duration: 0.35, overwrite: 'auto' });
    });

    cell.addEventListener('contextmenu', function (e) {
      if (!cell.classList.contains('used')) return;
      e.preventDefault();
      restoreCell(ti, qi);
    });
  }

  function markUsed(ti, qi) {
    usedSet().add(keyOf(ti, qi));
    var cell = state.cellEls.get(keyOf(ti, qi));
    if (cell) cell.classList.add('used');
    renderUsedList();
  }

  function restoreCell(ti, qi) {
    var key = keyOf(ti, qi);
    if (!usedSet().has(key)) return;
    usedSet().delete(key);
    state.roundDone[state.round] = false;
    var cell = state.cellEls.get(key);
    if (cell) {
      cell.classList.remove('used');
      gsap.fromTo(cell, { scale: 0.85 }, { scale: 1, duration: 0.3, ease: 'back.out(2)' });
    }
    renderUsedList();
  }

  function checkRoundComplete() {
    if (state.roundDone[state.round]) return;
    var round = state.data.rounds[state.round];
    var set = usedSet();
    var all = false;
    for (var ti = 0; ti < round.topics.length && !all; ti++) {
      if (!round.topics[ti].questions.length) continue;
      all = true;
      for (var qi = 0; qi < round.topics[ti].questions.length; qi++) {
        if (!set.has(keyOf(ti, qi))) { all = false; break; }
      }
    }
    if (!all) return;
    state.roundDone[state.round] = true;
    sfx('win');
    confetti({ particleCount: 160, spread: 100, origin: { y: 0.6 }, colors: ['#ffc94a', '#4fd8ff', '#ffffff'] });
    setTimeout(function () {
      confetti({ particleCount: 120, angle: 60, spread: 70, origin: { x: 0, y: 0.7 } });
    }, 250);
    setTimeout(function () {
      confetti({ particleCount: 120, angle: 120, spread: 70, origin: { x: 1, y: 0.7 } });
    }, 400);
  }

  /* ---------- вопрос ---------- */

  function openQuestion(ti, qi, cell) {
    var round = state.data.rounds[state.round];
    var topic = round.topics[ti];
    var q = topic.questions[qi];

    state.open = { ti: ti, qi: qi, cell: cell };
    state.currentValue = q.value;

    el.modalTopic.textContent = topic.topic;
    el.modalValue.textContent = String(q.value);
    el.qText.textContent = q.q;
    el.aText.textContent = q.a;

    if (q.special === 'cat') {
      el.modalSpecial.hidden = false;
      el.modalSpecial.textContent = 'Кот в мешке';
      el.specialHint.hidden = false;
      el.specialHint.textContent = 'Номинал разыгрывается другим игроком: ведущий сам выбирает, кому передать вопрос.';
    } else if (q.special === 'auction') {
      el.modalSpecial.hidden = false;
      el.modalSpecial.textContent = 'Аукцион';
      el.specialHint.hidden = false;
      el.specialHint.textContent = 'Игроки торгуются за право ответа. Ставка может превысить номинал.';
    } else {
      el.modalSpecial.hidden = true;
      el.specialHint.hidden = true;
    }

    el.answerPanel.hidden = true;
    el.awardRow.hidden = true;
    el.awardRow.innerHTML = '';
    el.revealWrap.hidden = false;
    gsap.set(el.revealWrap, { opacity: 1, y: 0 });

    buildAwardRow(q.value);

    gsap.to(cell, { rotateX: 82, duration: 0.16, ease: 'power1.in', overwrite: 'auto' });

    state.modalOpen = true;
    el.modal.hidden = false;
    gsap.killTweensOf([el.modal, el.modalCard]);
    gsap.fromTo(el.modal, { opacity: 0 }, { opacity: 1, duration: 0.28, ease: 'power1.out' });
    gsap.fromTo(el.modalCard,
      { opacity: 0, y: 36, scale: 0.92, rotateX: -14, transformPerspective: 1200 },
      { opacity: 1, y: 0, scale: 1, rotateX: 0, duration: 0.45, ease: 'power3.out' }
    );

    startTimer(q.time);
    sfx('open');
  }

  function closeModal() {
    if (!state.modalOpen) return;
    stopTimer();
    var cur = state.open;
    state.modalOpen = false;
    state.open = null;

    gsap.killTweensOf([el.modal, el.modalCard]);
    gsap.to(el.modal, { opacity: 0, duration: 0.22, onComplete: function () { el.modal.hidden = true; } });
    gsap.to(el.modalCard, { opacity: 0, scale: 0.94, y: 18, duration: 0.22, ease: 'power1.in' });

    if (cur) {
      gsap.to(cur.cell, {
        rotateX: 0, rotateY: 0, duration: 0.3, ease: 'power2.out',
        clearProps: 'transform'
      });
      markUsed(cur.ti, cur.qi);
      checkRoundComplete();
    }
  }

  function buildAwardRow(value) {
    el.awardRow.innerHTML = '';
    state.teams.forEach(function (team, i) {
      var line = document.createElement('div');
      line.className = 'award-line';

      var nm = document.createElement('span');
      nm.className = 'award-name';
      nm.textContent = team.name;

      var btns = document.createElement('div');
      btns.className = 'award-btns';

      var plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'award-btn plus';
      plus.textContent = '+' + value;
      plus.title = 'Начислить и закрыть вопрос';
      plus.addEventListener('click', function () { award(i, value, plus); });

      var minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'award-btn minus';
      minus.textContent = '−' + value;
      minus.title = 'Вычесть баллы';
      minus.addEventListener('click', function () { award(i, -value, minus); });

      btns.append(plus, minus);
      line.append(nm, btns);
      el.awardRow.appendChild(line);
    });
  }

  function award(i, delta, btn) {
    var team = state.teams[i];
    var from = team.score;
    team.score = from + delta;
    if (btn) {
      btn.classList.add('chosen');
      setTimeout(function () { btn.classList.remove('chosen'); }, 500);
    }
    animateScore(i, from, team.score);
    if (delta > 0) {
      sfx('good');
      confetti({ particleCount: 90, spread: 70, origin: { y: 0.75 }, colors: ['#ffc94a', '#4fd8ff', '#ffffff'] });
      setTimeout(closeModal, 420);
    } else {
      sfx('bad');
      el.awardRow.querySelectorAll('.award-line')[i].querySelector('.award-btn.minus')
        .classList.add('chosen');
    }
  }

  /* ---------- счёт ---------- */

  function renderScores() {
    el.scorebar.innerHTML = '';
    state.teamEls = [];
    state.scoreEls = [];

    state.teams.forEach(function (team, i) {
      var card = document.createElement('div');
      card.className = 'team';

      var name = document.createElement('span');
      name.className = 'team-name';
      name.contentEditable = 'true';
      name.spellcheck = false;
      name.textContent = team.name;
      name.title = 'Клик — изменить название';
      name.addEventListener('input', function () {
        team.name = (name.textContent || '').replace(/\n/g, ' ').slice(0, 24) || 'Команда';
      });
      name.addEventListener('blur', function () { name.textContent = team.name; });
      name.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); name.blur(); }
      });

      var score = document.createElement('span');
      score.className = 'team-score' + (team.score < 0 ? ' neg' : '');
      score.textContent = fmt(team.score);

      var btns = document.createElement('div');
      btns.className = 'team-btns';

      var plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'team-btn';
      plus.textContent = '+';
      plus.title = 'Прибавить номинал текущего вопроса';
      plus.addEventListener('click', function () { quickAdjust(i, state.currentValue); });

      var minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'team-btn';
      minus.textContent = '−';
      minus.title = 'Вычесть номинал текущего вопроса';
      minus.addEventListener('click', function () { quickAdjust(i, -state.currentValue); });

      btns.append(plus, minus);
      card.append(name, score, btns);
      el.scorebar.appendChild(card);
      state.teamEls.push(card);
      state.scoreEls.push(score);
    });

    renderLead();
  }

  function quickAdjust(i, delta) {
    var team = state.teams[i];
    var from = team.score;
    team.score = from + delta;
    animateScore(i, from, team.score);
    sfx(delta > 0 ? 'good' : 'bad');
  }

  function animateScore(i, from, to) {
    var scoreEl = state.scoreEls[i];
    var proxy = { v: from };
    gsap.killTweensOf(proxy);
    gsap.to(proxy, {
      v: to,
      duration: 0.5,
      ease: 'power2.out',
      onUpdate: function () {
        if (scoreEl) {
          scoreEl.textContent = fmt(Math.round(proxy.v));
          scoreEl.classList.toggle('neg', proxy.v < 0);
        }
      },
      onComplete: function () {
        if (scoreEl) {
          scoreEl.textContent = fmt(to);
          scoreEl.classList.toggle('neg', to < 0);
        }
        renderLead();
      }
    });
  }

  function renderLead() {
    if (!state.teamEls.length) return;
    var max = -Infinity;
    state.teams.forEach(function (t) { if (t.score > max) max = t.score; });
    state.teamEls.forEach(function (card, i) {
      card.classList.toggle('lead', max > 0 && state.teams[i].score === max);
    });
  }

  /* ---------- раунды и меню ведущего ---------- */

  function renderTabs() {
    var rounds = state.data.rounds;
    if (rounds.length <= 1) {
      el.tabs.hidden = true;
      el.tabs.innerHTML = '';
      return;
    }
    el.tabs.hidden = false;
    el.tabs.innerHTML = '';
    rounds.forEach(function (r, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'round-tab' + (i === state.round ? ' active' : '');
      b.textContent = r.name;
      b.addEventListener('click', function () {
        if (i === state.round) return;
        state.round = i;
        renderTabs();
        renderBoard();
        renderUsedList();
      });
      el.tabs.appendChild(b);
    });
  }

  function renderUsedList() {
    el.usedList.innerHTML = '';
    var round = state.data.rounds[state.round];
    var items = [];
    round.topics.forEach(function (t, ti) {
      t.questions.forEach(function (q, qi) {
        if (usedSet().has(keyOf(ti, qi))) items.push({ ti: ti, qi: qi, q: q, topic: t.topic });
      });
    });
    if (!items.length) {
      var note = document.createElement('p');
      note.className = 'empty-note';
      note.textContent = 'Пока нет отвеченных клеток.';
      el.usedList.appendChild(note);
      return;
    }
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'used-item';
      b.textContent = it.topic + ' · ' + it.q.value;
      b.title = 'Вернуть клетку в игру';
      b.addEventListener('click', function () { restoreCell(it.ti, it.qi); });
      el.usedList.appendChild(b);
    });
  }

  function toggleSettings(show) {
    if (show) {
      el.settings.hidden = false;
      renderUsedList();
      gsap.fromTo(el.settings, { x: 60, opacity: 0 }, { x: 0, opacity: 1, duration: 0.35, ease: 'power3.out' });
    } else {
      gsap.to(el.settings, {
        x: 60, opacity: 0, duration: 0.25,
        onComplete: function () { el.settings.hidden = true; }
      });
    }
    updateTeamButtons();
  }

  function updateTeamButtons() {
    el.btnAddTeam.disabled = state.teams.length >= 4;
    el.btnRemoveTeam.disabled = state.teams.length <= 2;
  }

  /* ---------- загрузка и сброс ---------- */

  function loadFromData() {
    state.data = normalize(RAW);
    state.round = 0;
    state.teams = state.data.teams.map(function (t) { return { name: t.name, score: t.score }; });
    state.used = state.data.rounds.map(function () { return new Set(); });
    state.roundDone = state.data.rounds.map(function () { return false; });
    state.currentValue = BASE;
    state.open = null;
    state.modalOpen = false;
  }

  function renderAll() {
    el.title.textContent = state.data.title;
    el.subtitle.textContent = state.data.subtitle;
    renderTabs();
    renderBoard();
    renderScores();
    renderUsedList();
    updateTeamButtons();
  }

  function resetGame() {
    if (state.modalOpen) {
      stopTimer();
      state.modalOpen = false;
      state.open = null;
      el.modal.hidden = true;
      gsap.set(el.modalCard, { clearProps: 'all' });
    }
    loadFromData();
    renderAll();
  }

  /* ---------- события ---------- */

  el.btnReveal.addEventListener('click', function () {
    if (!state.open) return;
    stopTimer();
    el.answerPanel.hidden = false;
    gsap.fromTo(el.answerPanel, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.4, ease: 'power2.out' });
    gsap.to(el.revealWrap, {
      opacity: 0, y: 8, duration: 0.2,
      onComplete: function () { el.revealWrap.hidden = true; }
    });
    el.awardRow.hidden = false;
    gsap.fromTo(el.awardRow, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.35, delay: 0.15 });
    sfx('reveal');
  });

  el.btnClose.addEventListener('click', closeModal);

  el.modal.addEventListener('mousedown', function (e) {
    if (e.target === el.modal) closeModal();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (state.modalOpen) closeModal();
      else if (!el.settings.hidden) toggleSettings(false);
    }
  });

  el.btnSound.addEventListener('click', function () {
    state.sound = !state.sound;
    el.btnSound.innerHTML = '<i data-lucide="' + (state.sound ? 'volume-2' : 'volume-x') + '"></i>';
    el.btnSound.style.opacity = state.sound ? '1' : '0.55';
    refreshIcons();
    if (state.sound) sfx('reveal');
  });

  el.btnFullscreen.addEventListener('click', function () {
    if (!document.fullscreenElement) {
      var req = document.documentElement.requestFullscreen;
      if (req) req.call(document.documentElement);
    } else if (document.exitFullscreen) {
      document.exitFullscreen();
    }
  });

  el.btnSettings.addEventListener('click', function () {
    toggleSettings(el.settings.hidden);
  });

  el.settingsClose.addEventListener('click', function () { toggleSettings(false); });

  el.btnReset.addEventListener('click', function () {
    if (window.confirm('Начать игру заново? Счёт и отвеченные клетки сбросятся.')) {
      resetGame();
    }
  });

  el.btnAddTeam.addEventListener('click', function () {
    if (state.teams.length >= 4) return;
    state.teams.push({ name: 'Команда ' + (state.teams.length + 1), score: 0 });
    renderScores();
    updateTeamButtons();
    if (state.modalOpen && state.open) {
      var cur = state.open;
      var round = state.data.rounds[state.round];
      buildAwardRow(round.topics[cur.ti].questions[cur.qi].value);
      if (el.answerPanel.hidden) el.awardRow.hidden = true;
    }
  });

  el.btnRemoveTeam.addEventListener('click', function () {
    if (state.teams.length <= 2) return;
    state.teams.pop();
    renderScores();
    updateTeamButtons();
    if (state.modalOpen && state.open) {
      var cur = state.open;
      var round = state.data.rounds[state.round];
      buildAwardRow(round.topics[cur.ti].questions[cur.qi].value);
      if (el.answerPanel.hidden) el.awardRow.hidden = true;
    }
  });

  el.btnResetScores.addEventListener('click', function () {
    state.teams.forEach(function (t) { t.score = 0; });
    renderScores();
  });

  el.btnRestoreAll.addEventListener('click', function () {
    usedSet().clear();
    state.roundDone[state.round] = false;
    state.cellEls.forEach(function (cell) { cell.classList.remove('used'); });
    renderUsedList();
  });

  loadFromData();
  renderAll();
  refreshIcons();
})();
