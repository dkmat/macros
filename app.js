/* Macros - offline calorie & protein tracker.
   No frameworks, no build step, no network. All data stays on the device. */

'use strict';

var APP_VERSION = '1.1.0';
var MEALS = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch',     label: 'Lunch' },
  { id: 'dinner',    label: 'Dinner' },
  { id: 'snacks',    label: 'Snacks' }
];

/* ============================================================
   Storage: one JSON blob in IndexedDB, mirrored to localStorage.
   The dataset is small (a year of logging is a few hundred KB),
   so a single record keeps things simple and atomic. IndexedDB is
   the primary because iOS gives it a far larger quota and it
   survives better than localStorage under storage pressure.
   ============================================================ */
var Store = (function () {
  var DB = 'macros', STORE = 'kv', KEY = 'state', LS = 'macros:state';
  var dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      if (!self.indexedDB) return reject(new Error('no indexeddb'));
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return dbp;
  }

  function idbGet() {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readonly');
        var r = tx.objectStore(STORE).get(KEY);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }

  function idbSet(val) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(val, KEY);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  return {
    load: function () {
      return idbGet()
        .then(function (v) {
          if (v) return v;
          var ls = localStorage.getItem(LS);      // fall back to the mirror
          return ls ? JSON.parse(ls) : null;
        })
        .catch(function () {
          try { var ls = localStorage.getItem(LS); return ls ? JSON.parse(ls) : null; }
          catch (e) { return null; }
        });
    },
    save: function (state) {
      try { localStorage.setItem(LS, JSON.stringify(state)); } catch (e) { /* quota - idb is primary */ }
      return idbSet(state).catch(function (e) { console.warn('idb save failed', e); });
    }
  };
})();

/* ============================================================
   State
   ============================================================ */
var state = null;
var currentDate = ymd(new Date());
var currentView = 'today';
var saveTimer = null;

function defaultState() {
  return {
    version: 1,
    goals: { kcal: 2200, p: 150, c: 250, f: 70 },
    foods: [],     // user-created foods, and edits that shadow a seed food (same id)
    hidden: [],    // seed food ids the user removed
    entries: [],   // the log
    usage: {}      // foodId -> { n, last, amount, unit } for recents & quick re-add
  };
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(function () { Store.save(state); }, 180);
}

/* ============================================================
   Helpers
   ============================================================ */
function $(sel, root) { return (root || document).querySelector(sel); }
function el(tag, cls, txt) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = txt;
  return n;
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

/* Local-time date key. Deliberately not toISOString(), which is UTC and
   would roll the day over at the wrong moment for most timezones. */
function ymd(d) {
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}
function parseYmd(s) {
  var p = s.split('-');
  return new Date(+p[0], +p[1] - 1, +p[2]);
}
function addDays(s, n) {
  var d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}
function niceDate(s) {
  var today = ymd(new Date());
  if (s === today) return 'Today';
  if (s === addDays(today, -1)) return 'Yesterday';
  if (s === addDays(today, 1)) return 'Tomorrow';
  return parseYmd(s).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
function fullDate(s) {
  return parseYmd(s).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function r0(n) { return Math.round(n || 0); }
function r1(n) { n = n || 0; return Math.abs(n) < 10 ? Math.round(n * 10) / 10 : Math.round(n); }
function clamp01(n) { return n < 0 ? 0 : n > 1 ? 1 : n; }

function toast(msg) {
  var t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(function () { t.hidden = true; }, 1900);
}

/* ============================================================
   Food catalogue: seeds + user foods, user entries shadow seeds by id
   ============================================================ */
function allFoods() {
  var userIds = {};
  state.foods.forEach(function (f) { userIds[f.id] = true; });
  var hidden = {};
  state.hidden.forEach(function (id) { hidden[id] = true; });

  var out = state.foods.slice();
  (window.SEED_FOODS || []).forEach(function (f) {
    if (!userIds[f.id] && !hidden[f.id]) out.push(f);
  });
  return out;
}

var _foodIndex = null;
function foodIndex() {
  if (!_foodIndex) {
    _foodIndex = {};
    allFoods().forEach(function (f) { _foodIndex[f.id] = f; });
  }
  return _foodIndex;
}
function invalidateFoods() { _foodIndex = null; }
function getFood(id) { return foodIndex()[id] || null; }

/* A food is measured by weight (basis 'g'), volume ('ml') or count ('unit').
   Nutrition is stored per 100 g/ml, or per 1 serving for counted foods. */
function perQty(food) { return food.basis === 'unit' ? 1 : 100; }
function baseUnit(food) { return food.basis === 'unit' ? 'serving' : food.basis === 'ml' ? 'ml' : 'g'; }
function isBaseUnit(unit) { return unit === 'g' || unit === 'ml' || unit === 'serving'; }
function perLabel(food) { return food.basis === 'unit' ? 'serving' : '100 ' + baseUnit(food); }

/* Imperial units, in grams (weight) or ml (volume). */
var IMPERIAL = { 'oz': 28.3495, 'fl oz': 29.5735 };
function imperialFor(food) { return food.basis === 'g' ? 'oz' : food.basis === 'ml' ? 'fl oz' : null; }

function isMeasure(unit) { return unit === 'g' || unit === 'ml' || IMPERIAL[unit] !== undefined; }

function amountText(amount, unit) {
  if (isMeasure(unit)) return r1(amount) + ' ' + unit;
  if (unit === 'serving') return r1(amount) + (+amount === 1 ? ' serving' : ' servings');
  return r1(amount) + ' × ' + unit;
}

function defaultAmount(food) {
  if (food.basis === 'unit') return { amount: 1, unit: 'serving' };
  if (food.portions && food.portions.length) return { amount: 1, unit: food.portions[0][0] };
  return { amount: 100, unit: baseUnit(food) };
}

/* Grams, ml or servings represented by an amount + unit for a given food. */
function toBase(food, amount, unit) {
  if (isBaseUnit(unit)) return amount;
  if (IMPERIAL[unit]) return amount * IMPERIAL[unit];
  var p = (food.portions || []).filter(function (x) { return x[0] === unit; })[0];
  return p ? amount * p[1] : amount;
}

function macrosFor(food, amount, unit) {
  var base = toBase(food, amount, unit);
  var k = base / perQty(food);
  return { base: base, kcal: food.kcal * k, p: food.p * k, c: food.c * k, f: food.f * k };
}

function unitOptions(food) {
  var b = baseUnit(food);
  var name = b === 'serving' ? 'servings' : b === 'ml' ? 'ml' : 'grams';
  var opts = [{ v: b, label: name }];
  var imp = imperialFor(food);
  if (imp) opts.push({ v: imp, label: imp });
  (food.portions || []).forEach(function (p) {
    opts.push({ v: p[0], label: p[0] + ' (' + p[1] + ' ' + (b === 'serving' ? 'servings' : b) + ')' });
  });
  return opts;
}

/* ============================================================
   Log queries
   ============================================================ */
function entriesFor(date) {
  return state.entries.filter(function (e) { return e.date === date; });
}
function totals(list) {
  return list.reduce(function (a, e) {
    a.kcal += e.kcal; a.p += e.p; a.c += e.c; a.f += e.f;
    return a;
  }, { kcal: 0, p: 0, c: 0, f: 0 });
}

function noteUsage(foodId, amount, unit) {
  var u = state.usage[foodId] || { n: 0 };
  u.n += 1;
  u.last = Date.now();
  u.amount = amount;
  u.unit = unit;
  state.usage[foodId] = u;
}

/* ============================================================
   Rendering - Today
   ============================================================ */
var RING_C = 2 * Math.PI * 52;

function renderToday() {
  $('#dateMain').textContent = niceDate(currentDate);
  $('#dateSub').textContent = fullDate(currentDate);
  $('#datePicker').value = currentDate;

  var list = entriesFor(currentDate);
  var t = totals(list);
  var g = state.goals;

  setRing('#ringKcal', t.kcal, g.kcal);
  setRing('#ringProt', t.p, g.p);
  $('#kcalVal').textContent = r0(t.kcal);
  $('#kcalGoal').textContent = '/ ' + r0(g.kcal);
  $('#protVal').textContent = r0(t.p);
  $('#protGoal').textContent = '/ ' + r0(g.p);

  $('#carbTxt').textContent = r0(t.c) + ' / ' + r0(g.c) + ' g';
  $('#fatTxt').textContent = r0(t.f) + ' / ' + r0(g.f) + ' g';
  $('#carbBar').style.width = (clamp01(t.c / (g.c || 1)) * 100) + '%';
  $('#fatBar').style.width = (clamp01(t.f / (g.f || 1)) * 100) + '%';

  var kLeft = g.kcal - t.kcal, pLeft = g.p - t.p;
  var msg = '';
  if (kLeft >= 0) msg += '<b>' + r0(kLeft) + '</b> kcal left';
  else msg += '<b>' + r0(-kLeft) + '</b> kcal over';
  msg += ' &nbsp;&middot;&nbsp; ';
  if (pLeft > 0) msg += '<b>' + r0(pLeft) + ' g</b> protein to go';
  else msg += 'protein goal met';
  $('#remaining').innerHTML = msg;

  var wrap = $('#meals');
  wrap.innerHTML = '';
  MEALS.forEach(function (m) {
    var items = list.filter(function (e) { return e.meal === m.id; });
    var mt = totals(items);

    var card = el('div', 'meal');
    var head = el('div', 'meal-head');
    head.appendChild(el('h3', null, m.label));
    head.appendChild(el('span', 'meal-kcal', items.length ? r0(mt.kcal) + ' kcal  ·  ' + r0(mt.p) + ' g P' : ''));

    if (!items.length) {
      var rep = el('button', 'meal-repeat', '↻');
      rep.title = 'Copy this meal from yesterday';
      rep.setAttribute('aria-label', 'Copy ' + m.label + ' from yesterday');
      rep.onclick = function () { repeatMeal(m.id); };
      head.appendChild(rep);
    }

    var add = el('button', 'meal-add', '+');
    add.setAttribute('aria-label', 'Add food to ' + m.label);
    add.onclick = function () { openSearch(m.id); };
    head.appendChild(add);
    card.appendChild(head);

    if (!items.length) {
      card.appendChild(el('div', 'empty-meal', 'Nothing logged'));
    } else {
      items.forEach(function (e) { card.appendChild(entryRow(e)); });
    }
    wrap.appendChild(card);
  });
}

function setRing(sel, val, goal) {
  var pct = clamp01(val / (goal || 1));
  var c = $(sel);
  c.style.strokeDashoffset = RING_C * (1 - pct);
  c.classList.toggle('over', goal > 0 && val > goal * 1.05);
}

function entryRow(e) {
  var b = el('button', 'entry');
  var main = el('div', 'entry-main');
  main.appendChild(el('div', 'entry-name', e.name));
  main.appendChild(el('div', 'entry-sub', amountText(e.amount, e.unit)));
  b.appendChild(main);

  var num = el('div', 'entry-num');
  num.appendChild(el('b', null, r0(e.kcal)));
  num.appendChild(el('small', null, r1(e.p) + ' g P'));
  b.appendChild(num);

  b.onclick = function () { openEntryEditor(e); };
  return b;
}

function repeatMeal(mealId) {
  var prev = addDays(currentDate, -1);
  var src = state.entries.filter(function (e) { return e.date === prev && e.meal === mealId; });
  if (!src.length) { toast('Nothing logged for that meal yesterday'); return; }
  src.forEach(function (e) {
    var copy = JSON.parse(JSON.stringify(e));
    copy.id = uid();
    copy.date = currentDate;
    copy.ts = Date.now();
    state.entries.push(copy);
  });
  save();
  renderToday();
  toast('Copied ' + src.length + ' item' + (src.length > 1 ? 's' : '') + ' from yesterday');
}

/* ============================================================
   Rendering - History
   ============================================================ */
function renderHistory() {
  var byDate = {};
  state.entries.forEach(function (e) {
    if (!byDate[e.date]) byDate[e.date] = { kcal: 0, p: 0, c: 0, f: 0, sn: 0, snK: 0 };
    var d = byDate[e.date];
    d.kcal += e.kcal; d.p += e.p; d.c += e.c; d.f += e.f;
    if (e.meal === 'snacks') { d.sn += 1; d.snK += e.kcal; }
  });

  var dates = Object.keys(byDate).sort().reverse();
  // Logged days within the last 7 calendar days, so gaps and future-dated
  // entries don't stretch the window.
  var today = ymd(new Date()), weekStart = addDays(today, -6);
  var last7 = dates.filter(function (d) { return d >= weekStart && d <= today; });
  var avgK = last7.length ? last7.reduce(function (a, d) { return a + byDate[d].kcal; }, 0) / last7.length : 0;
  var avgP = last7.length ? last7.reduce(function (a, d) { return a + byDate[d].p; }, 0) / last7.length : 0;

  var stats = $('#histStats');
  stats.innerHTML = '';
  stats.appendChild(statCard(r0(avgK), 'avg kcal (7d)'));
  stats.appendChild(statCard(r0(avgP) + ' g', 'avg protein (7d)'));
  stats.appendChild(statCard(String(dates.length), 'days logged'));

  var listEl = $('#histList');
  listEl.innerHTML = '';
  if (!dates.length) {
    listEl.appendChild(el('div', 'nores', 'No days logged yet.'));
    return;
  }

  var thisWk = snackSum(byDate, weekStart, today);
  var prevWk = snackSum(byDate, addDays(today, -13), addDays(today, -7));
  var diff = thisWk.n - prevWk.n;
  listEl.appendChild(el('div', 'cat-head', 'Snacks · last 7 days'));
  var sRow = el('div', 'statrow');
  var streak = cleanStreak(byDate, today);
  sRow.appendChild(statCard(String(streak), streak === 1 ? 'clean day streak' : 'clean-day streak', streak > 0 ? 'good' : ''));
  sRow.appendChild(statCard(String(thisWk.n), (thisWk.n === 1 ? 'snack · ' : 'snacks · ') + r0(thisWk.kcal) + ' kcal'));
  sRow.appendChild(statCard((diff > 0 ? '+' : diff < 0 ? '−' : '') + Math.abs(diff),
    'vs week before (' + prevWk.n + ')', diff < 0 ? 'good' : diff > 0 ? 'bad' : ''));
  listEl.appendChild(sRow);
  listEl.appendChild(el('div', 'cat-head', 'Days'));

  dates.slice(0, 60).forEach(function (d) {
    var t = byDate[d];
    var row = el('button', 'dayrow');
    var main = el('div', 'dayrow-main');
    var dl = el('div', 'dayrow-date', niceDate(d));
    dl.appendChild(t.sn
      ? el('span', 'daytag snack', t.sn + (t.sn === 1 ? ' snack' : ' snacks') + ' · ' + r0(t.snK) + ' kcal')
      : el('span', 'daytag clean', 'clean'));
    main.appendChild(dl);

    var bar = el('div', 'dayrow-bar');
    var ik = el('i');
    ik.style.width = (clamp01(t.kcal / (state.goals.kcal || 1)) * 100) + '%';
    ik.style.background = 'var(--kcal)';
    bar.appendChild(ik);
    main.appendChild(bar);

    var bar2 = el('div', 'dayrow-bar');
    var ip = el('i');
    ip.style.width = (clamp01(t.p / (state.goals.p || 1)) * 100) + '%';
    ip.style.background = 'var(--prot)';
    bar2.appendChild(ip);
    main.appendChild(bar2);

    row.appendChild(main);

    var num = el('div', 'dayrow-num');
    num.appendChild(el('b', null, r0(t.kcal)));
    num.appendChild(el('small', null, r0(t.p) + ' g P'));
    row.appendChild(num);

    row.onclick = function () { currentDate = d; switchView('today'); };
    listEl.appendChild(row);
  });
}

function statCard(big, small, tone) {
  var s = el('div', 'stat' + (tone ? ' ' + tone : ''));
  s.appendChild(el('b', null, big));
  s.appendChild(el('span', null, small));
  return s;
}

/* Consecutive logged days with nothing under Snacks, counting back from
   today. An unlogged today doesn't break the streak (the day isn't over);
   any earlier unlogged day does, since it can't be called clean. */
function cleanStreak(byDate, today) {
  var n = 0, d = byDate[today] ? today : addDays(today, -1);
  while (byDate[d] && !byDate[d].sn) { n++; d = addDays(d, -1); }
  return n;
}

function snackSum(byDate, from, to) {
  var s = { n: 0, kcal: 0 };
  Object.keys(byDate).forEach(function (d) {
    if (d >= from && d <= to) { s.n += byDate[d].sn; s.kcal += byDate[d].snK; }
  });
  return s;
}

/* ============================================================
   Rendering - Foods
   ============================================================ */
function renderFoods() {
  var q = $('#foodSearch').value.trim().toLowerCase();
  var foods = allFoods();
  if (q) {
    foods = foods.filter(function (f) { return f.name.toLowerCase().indexOf(q) >= 0; });
  }
  foods.sort(function (a, b) { return a.name.localeCompare(b.name); });

  var listEl = $('#foodList');
  listEl.innerHTML = '';

  if (!foods.length) {
    listEl.appendChild(el('div', 'nores', 'No foods match "' + q + '".'));
    var mk = el('button', 'btn primary', 'Create "' + $('#foodSearch').value.trim() + '"');
    mk.onclick = function () { openFoodEditor(null, $('#foodSearch').value.trim()); };
    listEl.appendChild(mk);
    return;
  }

  var groups = {};
  foods.forEach(function (f) {
    var c = f.cat || 'Other';
    (groups[c] = groups[c] || []).push(f);
  });

  Object.keys(groups).sort().forEach(function (cat) {
    listEl.appendChild(el('div', 'cat-head', cat));
    groups[cat].forEach(function (f) {
      listEl.appendChild(foodRow(f, function () { openFoodEditor(f); }));
    });
  });
}

function foodRow(f, onClick) {
  var b = el('button', 'frow');
  var main = el('div', 'frow-main');
  main.appendChild(el('div', 'frow-name', f.name));
  main.appendChild(el('div', 'frow-sub',
    r0(f.kcal) + ' kcal · ' + r1(f.p) + ' g P · ' + r1(f.c) + ' g C · ' + r1(f.f) + ' g F  per ' + perLabel(f)));
  b.appendChild(main);
  if (!f.seed) b.appendChild(el('span', 'frow-tag', 'mine'));
  b.onclick = onClick;
  return b;
}

/* ============================================================
   Sheet plumbing
   ============================================================ */
var Sheet = {
  stack: [],
  open: function (screen) {
    this.stack = [screen];
    this._show();
  },
  push: function (screen) {
    this.stack.push(screen);
    this._show();
  },
  pop: function () {
    this.stack.pop();
    if (!this.stack.length) this.close(); else this._show();
  },
  /* Clear the stack without painting, so the next push() becomes the root
     screen and shows no Back button. */
  reset: function () { this.stack = []; },
  close: function () {
    this.stack = [];
    var s = $('#sheet');
    s.hidden = true;
    s.style.bottom = '';
    s.style.maxHeight = '';
    s.style.transform = '';
    $('#scrim').hidden = true;
    document.activeElement && document.activeElement.blur();
  },
  _show: function () {
    var s = this.stack[this.stack.length - 1];
    $('#sheetTitle').textContent = s.title;
    $('#sheetBack').hidden = this.stack.length < 2;
    var body = $('#sheetBody');
    body.innerHTML = '';
    body.scrollTop = 0;
    s.render(body);
    $('#sheet').hidden = false;
    $('#scrim').hidden = false;
    placeSheet();
  },
  refresh: function () { if (this.stack.length) this._show(); }
};

/* ---------- keeping the sheet reachable on iOS ----------
   A position:fixed element is anchored to the *layout* viewport. When iOS
   opens the keyboard it shrinks the *visual* viewport and scrolls the page,
   which pushes the sheet's header - and its Cancel button - above the visible
   area with no way to reach it. So we pin the sheet to the bottom of what is
   actually on screen, and cap its height to what is actually on screen. */

var _safeTop = null;
function safeTopPx() {
  if (_safeTop !== null) return _safeTop;
  var probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top,0px);' +
    'visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  _safeTop = probe.getBoundingClientRect().height || 0;
  document.body.removeChild(probe);
  return _safeTop;
}

function placeSheet() {
  var sheet = $('#sheet');
  if (sheet.hidden) return;
  var vv = window.visualViewport;
  if (!vv) return;                       // the CSS max-height rule covers us

  // Whatever sits between the layout-viewport bottom and the visible bottom:
  // the keyboard, plus any scroll iOS applied to reveal the focused field.
  var gap = document.documentElement.clientHeight - vv.height - vv.offsetTop;
  sheet.style.bottom = Math.max(0, Math.round(gap)) + 'px';

  // Headroom above the sheet: enough to clear the notch and to leave a strip
  // of scrim you can tap to dismiss. Once the page has been scrolled up for
  // the keyboard, the visible area already starts below the notch.
  var notch = vv.offsetTop > 0 ? 0 : safeTopPx();
  var headroom = Math.max(notch + 8, vv.height * 0.06);
  sheet.style.maxHeight = Math.max(200, Math.round(vv.height - headroom)) + 'px';
}

/* Drag the grip or the header downward to dismiss - a reliable way out even
   if the Cancel button is ever awkward to reach. */
function enableSheetDrag() {
  var sheet = $('#sheet');
  var startY = null, dy = 0;

  function down(e) {
    startY = e.touches[0].clientY;
    dy = 0;
    sheet.style.transition = 'none';
  }
  function move(e) {
    if (startY === null) return;
    dy = e.touches[0].clientY - startY;
    if (dy > 0) sheet.style.transform = 'translateY(' + dy + 'px)';
  }
  function up() {
    if (startY === null) return;
    sheet.style.transition = '';
    sheet.style.transform = '';
    var far = dy;
    startY = null; dy = 0;
    if (far > 80) Sheet.close();
  }

  [$('#sheetGrip'), $('.sheet-head')].forEach(function (h) {
    h.addEventListener('touchstart', down, { passive: true });
    h.addEventListener('touchmove', move, { passive: true });
    h.addEventListener('touchend', up);
    h.addEventListener('touchcancel', up);
  });
}

/* ============================================================
   Flow: search for a food to add
   ============================================================ */
function openSearch(mealId) {
  Sheet.open({
    title: 'Add to ' + MEALS.filter(function (m) { return m.id === mealId; })[0].label,
    render: function (body) {
      var input = el('input', 'sheet-search');
      input.type = 'search';
      input.placeholder = 'Search foods';
      input.autocomplete = 'off';
      input.autocapitalize = 'none';
      input.spellcheck = false;
      body.appendChild(input);

      var results = el('div');
      body.appendChild(results);

      function draw() {
        var q = input.value.trim().toLowerCase();
        results.innerHTML = '';
        var foods = allFoods();

        if (!q) {
          // No query: show most-used and most-recent first.
          var used = foods.filter(function (f) { return state.usage[f.id]; });
          used.sort(function (a, b) {
            var ua = state.usage[a.id], ub = state.usage[b.id];
            return (ub.n - ua.n) || (ub.last - ua.last);
          });
          if (used.length) {
            results.appendChild(el('div', 'cat-head', 'Your usual'));
            used.slice(0, 20).forEach(function (f) {
              results.appendChild(quickRow(f, mealId));
            });
          }
          results.appendChild(el('div', 'cat-head', 'All foods'));
          foods.sort(function (a, b) { return a.name.localeCompare(b.name); });
          foods.slice(0, 40).forEach(function (f) {
            results.appendChild(foodRow(f, function () { openPortion(f, mealId); }));
          });
          return;
        }

        var hits = foods.filter(function (f) { return f.name.toLowerCase().indexOf(q) >= 0; });
        // Prefix matches first, then by how often it has been logged.
        hits.sort(function (a, b) {
          var pa = a.name.toLowerCase().indexOf(q) === 0 ? 0 : 1;
          var pb = b.name.toLowerCase().indexOf(q) === 0 ? 0 : 1;
          if (pa !== pb) return pa - pb;
          var na = (state.usage[a.id] || {}).n || 0;
          var nb = (state.usage[b.id] || {}).n || 0;
          if (na !== nb) return nb - na;
          return a.name.localeCompare(b.name);
        });

        if (!hits.length) {
          results.appendChild(el('div', 'nores', 'No match for "' + input.value.trim() + '".'));
        } else {
          hits.slice(0, 60).forEach(function (f) {
            results.appendChild(foodRow(f, function () { openPortion(f, mealId); }));
          });
        }

        var mk = el('button', 'btn primary', 'Create new food' + (input.value.trim() ? ': "' + input.value.trim() + '"' : ''));
        mk.onclick = function () { openFoodEditor(null, input.value.trim(), mealId); };
        results.appendChild(mk);
      }

      input.oninput = draw;
      draw();
    }
  });
}

/* One-tap re-add using the amount you last used for this food. */
function quickRow(f, mealId) {
  var u = state.usage[f.id];
  var amount = u.amount, unit = u.unit;
  // The food may have changed how it is measured since it was last logged.
  if (!unitOptions(f).some(function (o) { return o.v === unit; })) {
    var d = defaultAmount(f);
    amount = d.amount; unit = d.unit;
  }
  var m = macrosFor(f, amount, unit);

  var b = el('button', 'frow');
  var main = el('div', 'frow-main');
  main.appendChild(el('div', 'frow-name', f.name));
  main.appendChild(el('div', 'frow-sub', amountText(amount, unit) + '  ·  ' + r0(m.kcal) + ' kcal · ' + r1(m.p) + ' g P'));
  b.appendChild(main);

  var plus = el('span', 'frow-tag', '+ add');
  b.appendChild(plus);

  b.onclick = function () { addEntry(f, amount, unit, mealId); };
  // Long-press opens the full picker instead of quick-adding. On release the
  // synthesized click must be cancelled, or it would also quick-add (or land
  // on whatever control in the picker is now under the finger).
  var t = null, longFired = false;
  b.addEventListener('touchstart', function () {
    longFired = false;
    t = setTimeout(function () { t = null; longFired = true; openPortion(f, mealId); }, 500);
  }, { passive: true });
  b.addEventListener('touchend', function (e) {
    if (t) { clearTimeout(t); t = null; }
    if (longFired) e.preventDefault();
  });
  b.addEventListener('touchmove', function () { if (t) { clearTimeout(t); t = null; } }, { passive: true });
  return b;
}

/* ============================================================
   Flow: choose amount, then log it
   ============================================================ */
function openPortion(food, mealId, existingEntry) {
  var prior = state.usage[food.id];
  var units = unitOptions(food);
  var amount, unit;

  if (existingEntry) {
    amount = existingEntry.amount; unit = existingEntry.unit;
  } else if (prior && units.some(function (u) { return u.v === prior.unit; })) {
    amount = prior.amount; unit = prior.unit;
  } else {
    var d = defaultAmount(food);
    amount = d.amount; unit = d.unit;
  }
  var meal = existingEntry ? existingEntry.meal : mealId;

  Sheet.push({
    title: existingEntry ? 'Edit entry' : 'How much?',
    render: function (body) {
      // Re-read on every render: coming Back from "Edit nutrition" must show
      // and log the corrected numbers, not the ones captured on open.
      food = getFood(food.id) || food;
      units = unitOptions(food);
      if (!units.some(function (u) { return u.v === unit; })) {
        var d = defaultAmount(food);
        amount = d.amount; unit = d.unit;
      }

      var head = el('div', 'pick-head');
      head.appendChild(el('h3', null, food.name));
      head.appendChild(el('p', null,
        r0(food.kcal) + ' kcal · ' + r1(food.p) + ' g protein per ' + perLabel(food)));
      body.appendChild(head);

      var row = el('div', 'amountrow');
      var amtIn = el('input');
      amtIn.type = 'number';
      amtIn.inputMode = 'decimal';
      amtIn.min = '0';
      amtIn.step = 'any';
      amtIn.value = String(amount);

      var unitSel = el('select');
      units.forEach(function (u) {
        var o = el('option', null, u.label);
        o.value = u.v;
        unitSel.appendChild(o);
      });
      unitSel.value = unit;

      row.appendChild(amtIn);
      row.appendChild(unitSel);
      body.appendChild(row);

      var quick = el('div', 'quickamts');
      body.appendChild(quick);

      var pv = el('div', 'preview');
      var pvK = pvCell(pv, 'k', 'kcal');
      var pvP = pvCell(pv, 'p', 'protein');
      var pvC = pvCell(pv, 'c', 'carbs');
      var pvF = pvCell(pv, 'f', 'fat');
      body.appendChild(pv);

      body.appendChild(el('div', 'cat-head', 'Meal'));
      var mp = el('div', 'mealpick');
      MEALS.forEach(function (m) {
        var b = el('button', 'mp' + (m.id === meal ? ' on' : ''), m.label);
        b.onclick = function () {
          meal = m.id;
          Array.prototype.forEach.call(mp.children, function (c) { c.classList.remove('on'); });
          b.classList.add('on');
        };
        mp.appendChild(b);
      });
      body.appendChild(mp);

      function drawQuick() {
        quick.innerHTML = '';
        var u = unitSel.value;
        var presets = u === 'g' || u === 'ml' ? [25, 50, 100, 150, 200, 250]
                    : u === 'oz' ? [1, 2, 3, 4, 6, 8]
                    : u === 'fl oz' ? [4, 8, 12, 16, 20]
                    : [0.5, 1, 1.5, 2, 3];
        presets.forEach(function (v) {
          var q = el('button', 'qa', amountText(v, u));
          q.onclick = function () { amtIn.value = String(v); update(); };
          quick.appendChild(q);
        });
      }

      function update() {
        amount = amtIn.value;
        unit = unitSel.value;
        var a = parseFloat(amtIn.value);
        if (!isFinite(a) || a < 0) a = 0;
        var m = macrosFor(food, a, unitSel.value);
        pvK.textContent = r0(m.kcal);
        pvP.textContent = r1(m.p);
        pvC.textContent = r1(m.c);
        pvF.textContent = r1(m.f);
      }

      amtIn.oninput = update;
      unitSel.onchange = function () {
        // Switching between grams and a portion needs a sane default amount.
        var u = unitSel.value;
        amtIn.value = u === 'g' || u === 'ml' ? '100' : u === 'oz' ? '4' : u === 'fl oz' ? '8' : '1';
        drawQuick();
        update();
      };
      drawQuick();
      update();

      var go = el('button', 'btn primary', existingEntry ? 'Save changes' : 'Add to log');
      go.onclick = function () {
        var a = parseFloat(amtIn.value);
        if (!isFinite(a) || a <= 0) { toast('Enter an amount greater than zero'); return; }
        if (existingEntry) {
          updateEntry(existingEntry, food, a, unitSel.value, meal);
        } else {
          addEntry(food, a, unitSel.value, meal);
        }
      };
      body.appendChild(go);

      if (existingEntry) {
        var del = el('button', 'btn warn', 'Delete this entry');
        del.onclick = function () { deleteEntry(existingEntry); };
        body.appendChild(del);
      }

      var edit = el('button', 'btn', 'Edit "' + food.name + '" nutrition');
      edit.onclick = function () { openFoodEditor(food); };
      body.appendChild(edit);
    }
  });
}

function pvCell(parent, cls, label) {
  var c = el('div', 'pv ' + cls);
  var b = el('b', null, '0');
  c.appendChild(b);
  c.appendChild(el('span', null, label));
  parent.appendChild(c);
  return b;
}

function addEntry(food, amount, unit, meal) {
  var m = macrosFor(food, amount, unit);
  state.entries.push({
    id: uid(),
    date: currentDate,
    meal: meal,
    foodId: food.id,
    name: food.name,
    amount: amount,
    unit: unit,
    kcal: m.kcal, p: m.p, c: m.c, f: m.f,
    ts: Date.now()
  });
  noteUsage(food.id, amount, unit);
  save();
  Sheet.close();
  renderToday();
  toast('Added ' + food.name + '  ·  ' + r0(m.kcal) + ' kcal');
}

function updateEntry(entry, food, amount, unit, meal) {
  var m = macrosFor(food, amount, unit);
  entry.amount = amount;
  entry.unit = unit;
  entry.meal = meal;
  entry.kcal = m.kcal; entry.p = m.p; entry.c = m.c; entry.f = m.f;
  noteUsage(food.id, amount, unit);
  save();
  Sheet.close();
  renderToday();
  toast('Updated');
}

function deleteEntry(entry) {
  state.entries = state.entries.filter(function (e) { return e.id !== entry.id; });
  save();
  Sheet.close();
  renderToday();
  toast('Deleted');
}

function openEntryEditor(entry) {
  var food = getFood(entry.foodId);
  if (!food) {
    // The food was deleted from the catalogue - rebuild a stand-in from the
    // entry itself so the numbers logged that day stay editable.
    var base = toBase({ portions: [] }, entry.amount, entry.unit) || 1;
    var basis = entry.unit === 'serving' ? 'unit' : entry.unit === 'ml' || entry.unit === 'fl oz' ? 'ml' : 'g';
    var per = basis === 'unit' ? 1 : 100;
    food = {
      id: entry.foodId, name: entry.name, cat: 'Other', basis: basis,
      kcal: entry.kcal / base * per, p: entry.p / base * per,
      c: entry.c / base * per, f: entry.f / base * per,
      portions: [], seed: false
    };
  }
  Sheet.reset();
  openPortion(food, entry.meal, entry);
}

/* ============================================================
   Flow: create / edit a food
   ============================================================ */
function openFoodEditor(food, prefillName, mealAfterSave) {
  var isNew = !food;
  var draft = food ? JSON.parse(JSON.stringify(food)) : {
    id: 'user:' + uid(),
    name: prefillName || '',
    cat: 'Other',
    basis: 'unit',
    kcal: 0, p: 0, c: 0, f: 0,
    portions: [],
    seed: false
  };
  var mode = 'per100';           // or 'perServing'
  var servingAmt = 100;
  var servingUnit = null;        // base unit, or its imperial equivalent
  function servingBase() { return servingAmt * (IMPERIAL[servingUnit] || 1); }

  Sheet.push({
    title: isNew ? 'New food' : 'Edit food',
    render: function (body) {
      body.appendChild(textField('Name', draft.name, function (v) { draft.name = v; }));

      var cats = {};
      allFoods().forEach(function (f) { cats[f.cat || 'Other'] = true; });
      var catList = Object.keys(cats).sort();
      if (catList.indexOf(draft.cat) < 0) catList.push(draft.cat);
      body.appendChild(selectField('Category', catList.map(function (c) { return { v: c, label: c }; }),
        draft.cat, function (v) { draft.cat = v; }));

      body.appendChild(selectField('Measured in',
        [{ v: 'unit', label: 'quantity' }, { v: 'g', label: 'grams' }, { v: 'ml', label: 'millilitres' }],
        draft.basis, function (v) {
          if (v === 'unit' && draft.basis !== 'unit') {
            // Keep the numbers meaningful: the first portion (e.g. "1 bar",
            // or the auto-added "1 serving") becomes the serving.
            var p0 = draft.portions[0];
            if (p0) {
              var k = p0[1] / 100;
              draft.kcal *= k; draft.p *= k; draft.c *= k; draft.f *= k;
            }
            draft.portions = [];   // gram-sized portions mean nothing in servings
          } else if (v !== 'unit' && draft.basis === 'unit') {
            draft.portions = [];
          }
          draft.basis = v;
          Sheet.refresh();
        }));

      var byCount = draft.basis === 'unit';
      var unitName = byCount ? 'servings' : draft.basis === 'ml' ? 'ml' : 'g';

      if (byCount) {
        body.appendChild(el('p', 'hint', 'Enter the nutrition for one serving - 1 bar, 1 piece, 1 scoop - and log it by count.'));
      } else {
        body.appendChild(selectField('Values entered',
          [{ v: 'per100', label: 'per 100 ' + unitName }, { v: 'perServing', label: 'per serving' }],
          mode, function (v) { mode = v; Sheet.refresh(); }));
      }
      var perServing = !byCount && mode === 'perServing';
      var imp = imperialFor(draft);
      if (servingUnit !== unitName && servingUnit !== imp) servingUnit = unitName;

      // Nutrition is stored per 100 g/ml (or per serving for counted foods);
      // `scale` converts what the user typed into that canonical form. The
      // typed numbers are the source of truth, so a serving-size change
      // re-derives draft from them in place.
      var scale = perServing ? servingBase() / 100 : 1;
      var macroInputs = [];
      function readMacros() {
        macroInputs.forEach(function (m) { draft[m.key] = (parseFloat(m.input.value) || 0) / scale; });
      }

      if (perServing) {
        body.appendChild(numField('Serving size', servingAmt, function (v) {
          if (!(v > 0)) return;
          servingAmt = v;
          scale = servingBase() / 100;
          readMacros();
        }));
        body.appendChild(selectField('Serving size in',
          [{ v: unitName, label: unitName }, { v: imp, label: imp }],
          servingUnit, function (v) {
            servingUnit = v;
            scale = servingBase() / 100;
            readMacros();
          }));
      }

      var suffix = byCount || perServing ? ' per serving' : ' per 100 ' + unitName;
      [['kcal', 'Calories'], ['p', 'Protein g'], ['c', 'Carbs g'], ['f', 'Fat g']].forEach(function (m) {
        var field = numField(m[1] + suffix, round2(draft[m[0]] * scale), readMacros);
        macroInputs.push({ key: m[0], input: field.querySelector('input') });
        body.appendChild(field);
      });

      body.appendChild(el('div', 'cat-head', 'Handy portions'));
      body.appendChild(el('p', 'hint', byCount
        ? 'Optional shortcuts, e.g. "1 pack" = 4 servings. These show up in the amount picker.'
        : 'Optional shortcuts, e.g. "1 scoop" = 30 ' + unitName + '. These show up in the amount picker.'));

      draft.portions.forEach(function (p, i) {
        var wrap = el('div', 'amountrow');
        var lab = el('input');
        lab.type = 'text';
        lab.value = p[0];
        lab.placeholder = 'e.g. 1 scoop';
        lab.style.textAlign = 'left';
        lab.style.fontSize = '16px';    // below 16px iOS zooms in on focus
        lab.style.fontWeight = '400';
        lab.oninput = function () { p[0] = lab.value; };

        var gr = el('input');
        gr.type = 'number';
        gr.inputMode = 'decimal';
        gr.step = 'any';
        gr.value = String(p[1]);
        gr.placeholder = unitName;
        gr.style.fontSize = '16px';
        gr.style.fontWeight = '400';
        gr.oninput = function () { p[1] = parseFloat(gr.value) || 0; };

        wrap.appendChild(lab);
        wrap.appendChild(gr);
        body.appendChild(wrap);

        var rm = el('button', 'btn', 'Remove "' + (p[0] || 'portion') + '"');
        rm.style.marginTop = '0';
        rm.onclick = function () { draft.portions.splice(i, 1); Sheet.refresh(); };
        body.appendChild(rm);
      });

      var addP = el('button', 'btn', '+ Add a portion');
      addP.onclick = function () {
        draft.portions.push(byCount ? ['1 pack', 2] : ['1 serving', 100]);
        Sheet.refresh();
      };
      body.appendChild(addP);

      var saveBtn = el('button', 'btn primary', isNew ? 'Create food' : 'Save food');
      saveBtn.onclick = function () {
        if (!draft.name.trim()) { toast('Give the food a name'); return; }
        draft.name = draft.name.trim();
        draft.portions = draft.portions.filter(function (p) { return p[0].trim() && p[1] > 0; });
        // If the numbers were entered per serving, make that serving a one-tap
        // portion so you never have to remember its weight again.
        var sb = Math.round(servingBase() * 10) / 10;
        if (perServing && sb > 0 &&
            !draft.portions.some(function (p) { return p[1] === sb; })) {
          draft.portions.unshift(['1 serving', sb]);
        }
        draft.seed = false;

        var i = -1;
        state.foods.forEach(function (f, idx) { if (f.id === draft.id) i = idx; });
        if (i >= 0) state.foods[i] = draft; else state.foods.push(draft);

        invalidateFoods();
        save();
        toast(isNew ? 'Food created' : 'Food saved');

        if (mealAfterSave) {
          Sheet.reset();
          openPortion(draft, mealAfterSave);
        } else {
          Sheet.pop();
        }
        renderFoods();
        renderToday();
      };
      body.appendChild(saveBtn);

      if (!isNew) {
        var del = el('button', 'btn warn', food.seed ? 'Hide this food' : 'Delete this food');
        del.onclick = function () {
          if (!confirm('Remove "' + food.name + '" from your food list? Entries already logged keep their numbers.')) return;
          if (food.seed) {
            state.hidden.push(food.id);
          } else {
            state.foods = state.foods.filter(function (f) { return f.id !== food.id; });
            if (!food.id.indexOf('seed:')) state.hidden.push(food.id);
          }
          invalidateFoods();
          save();
          Sheet.close();
          renderFoods();
          toast('Removed');
        };
        body.appendChild(del);
      }
    }
  });
}

function round2(n) { return Math.round((n || 0) * 100) / 100; }

function textField(label, val, onChange) {
  var f = el('label', 'field stack');
  f.appendChild(el('span', null, label));
  var i = el('input');
  i.type = 'text';
  i.value = val;
  i.autocapitalize = 'sentences';
  i.oninput = function () { onChange(i.value); };
  f.appendChild(i);
  return f;
}

function numField(label, val, onChange) {
  var f = el('label', 'field');
  f.appendChild(el('span', null, label));
  var i = el('input');
  i.type = 'number';
  i.inputMode = 'decimal';
  i.step = 'any';
  i.min = '0';
  i.value = String(val);
  i.oninput = function () { onChange(parseFloat(i.value) || 0); };
  f.appendChild(i);
  return f;
}

function selectField(label, opts, val, onChange) {
  var f = el('label', 'field');
  f.appendChild(el('span', null, label));
  var s = el('select');
  opts.forEach(function (o) {
    var op = el('option', null, o.label);
    op.value = o.v;
    s.appendChild(op);
  });
  s.value = val;
  s.onchange = function () { onChange(s.value); };
  f.appendChild(s);
  return f;
}

/* ============================================================
   Settings
   ============================================================ */
function renderSettings() {
  $('#goalKcal').value = state.goals.kcal;
  $('#goalProt').value = state.goals.p;
  $('#goalCarb').value = state.goals.c;
  $('#goalFat').value = state.goals.f;
  $('#verInfo').textContent = 'Version ' + APP_VERSION + '  ·  ' +
    state.entries.length + ' entries  ·  ' + state.foods.length + ' custom foods';

  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(function (e) {
      var used = (e.usage / 1024).toFixed(0);
      $('#storageInfo').textContent = 'Using about ' + used + ' KB of on-device storage.';
    });
  }
}

function bindGoals() {
  [['#goalKcal', 'kcal'], ['#goalProt', 'p'], ['#goalCarb', 'c'], ['#goalFat', 'f']].forEach(function (pair) {
    $(pair[0]).addEventListener('change', function () {
      var v = parseFloat(this.value);
      state.goals[pair[1]] = isFinite(v) && v >= 0 ? v : 0;
      save();
      renderToday();
    });
  });
}

function exportData() {
  var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'macros-backup-' + ymd(new Date()) + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  toast('Backup exported');
}

function importData(file) {
  var fr = new FileReader();
  fr.onload = function () {
    var data;
    try { data = JSON.parse(fr.result); }
    catch (e) { toast('That file is not valid JSON'); return; }
    if (!data || !Array.isArray(data.entries) || !Array.isArray(data.foods)) {
      toast('That does not look like a Macros backup');
      return;
    }
    if (!confirm('Merge this backup into your current data? Entries and foods with the same id are taken from the backup.')) return;

    var byId = {};
    state.entries.forEach(function (e) { byId[e.id] = e; });
    data.entries.forEach(function (e) { byId[e.id] = e; });
    state.entries = Object.keys(byId).map(function (k) { return byId[k]; });

    var fById = {};
    state.foods.forEach(function (f) { fById[f.id] = f; });
    data.foods.forEach(function (f) { fById[f.id] = f; });
    state.foods = Object.keys(fById).map(function (k) { return fById[k]; });

    if (data.goals) state.goals = data.goals;
    if (data.usage) Object.keys(data.usage).forEach(function (k) { state.usage[k] = data.usage[k]; });
    if (Array.isArray(data.hidden)) {
      data.hidden.forEach(function (h) { if (state.hidden.indexOf(h) < 0) state.hidden.push(h); });
    }

    invalidateFoods();
    save();
    renderAll();
    toast('Backup imported');
  };
  fr.readAsText(file);
}

/* ============================================================
   Views & wiring
   ============================================================ */
function switchView(v) {
  currentView = v;
  ['today', 'history', 'foods', 'settings'].forEach(function (name) {
    $('#view-' + name).hidden = (name !== v);
  });
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.classList.toggle('active', t.dataset.view === v);
  });
  if (v === 'today') renderToday();
  if (v === 'history') renderHistory();
  if (v === 'foods') renderFoods();
  if (v === 'settings') renderSettings();
}

function renderAll() {
  renderToday();
  if (currentView === 'history') renderHistory();
  if (currentView === 'foods') renderFoods();
  if (currentView === 'settings') renderSettings();
}

function wire() {
  $('#prevDay').onclick = function () { currentDate = addDays(currentDate, -1); renderToday(); };
  $('#nextDay').onclick = function () { currentDate = addDays(currentDate, 1); renderToday(); };

  // The date input is layered invisibly over the label, so tapping the date
  // opens the native picker directly.
  var dp = $('#datePicker');
  dp.onchange = function () { if (dp.value) { currentDate = dp.value; renderToday(); } };

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.onclick = function () { switchView(t.dataset.view); };
  });

  $('#foodSearch').oninput = renderFoods;
  $('#newFoodBtn').onclick = function () {
    Sheet.reset();
    openFoodEditor(null, $('#foodSearch').value.trim());
  };

  $('#sheetClose').onclick = function () { Sheet.close(); };
  $('#sheetBack').onclick = function () { Sheet.pop(); };
  $('#scrim').onclick = function () { Sheet.close(); };
  enableSheetDrag();

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', placeSheet);
    window.visualViewport.addEventListener('scroll', placeSheet);
  }
  window.addEventListener('orientationchange', function () {
    _safeTop = null;                       // insets swap between orientations
    setTimeout(placeSheet, 250);
  });

  // Dragging the results dismisses the keyboard, the way native iOS lists do.
  // Only user drags count: iOS also scrolls the sheet on its own to reveal a
  // focused field, and blurring then would close the keyboard mid-typing.
  var sb = $('#sheetBody'), dragging = false;
  sb.addEventListener('touchstart', function () { dragging = true; }, { passive: true });
  sb.addEventListener('touchend', function () { dragging = false; });
  sb.addEventListener('touchcancel', function () { dragging = false; });
  sb.addEventListener('scroll', function () {
    if (!dragging) return;
    var a = document.activeElement;
    if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) a.blur();
  }, { passive: true });

  // A zero in a number field is a placeholder: clear it on focus so typing
  // doesn't produce "015", and put it back if the field is left empty.
  document.addEventListener('focusin', function (e) {
    var i = e.target;
    if (i.type === 'number' && i.value !== '' && parseFloat(i.value) === 0) i.value = '';
  });
  document.addEventListener('focusout', function (e) {
    var i = e.target;
    if (i.type === 'number' && i.value === '') {
      i.value = '0';
      i.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  // iOS standalone can leave the page shifted up after the keyboard closes.
  document.addEventListener('focusout', function () {
    setTimeout(function () {
      var a = document.activeElement;
      if (!a || !/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) window.scrollTo(0, 0);
    }, 60);
  });

  bindGoals();
  $('#exportBtn').onclick = exportData;
  $('#importBtn').onclick = function () { $('#importFile').click(); };
  $('#importFile').onchange = function () {
    if (this.files && this.files[0]) importData(this.files[0]);
    this.value = '';
  };
  $('#resetBtn').onclick = function () {
    if (!confirm('Erase every logged entry, custom food and goal on this device? This cannot be undone.')) return;
    if (!confirm('Really erase everything? Export a backup first if you are not sure.')) return;
    state = defaultState();
    invalidateFoods();
    save();
    renderAll();
    toast('All data erased');
  };

  // Roll over to the new day when the app is re-opened after midnight, but
  // leave it alone if you were deliberately looking at some other date.
  var lastSeenDay = ymd(new Date());
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    var t = ymd(new Date());
    if (t === lastSeenDay) return;
    if (currentDate === lastSeenDay) { currentDate = t; if (currentView === 'today') renderToday(); }
    lastSeenDay = t;
  });
}

/* ============================================================
   Boot
   ============================================================ */
Store.load().then(function (loaded) {
  state = loaded || defaultState();
  // Fill in anything a older/partial backup might be missing.
  var d = defaultState();
  Object.keys(d).forEach(function (k) { if (state[k] === undefined) state[k] = d[k]; });
  Object.keys(d.goals).forEach(function (k) { if (state.goals[k] === undefined) state.goals[k] = d.goals[k]; });

  wire();
  switchView('today');
}).catch(function (e) {
  console.error(e);
  state = defaultState();
  wire();
  switchView('today');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js').catch(function (e) { console.warn('sw', e); });
  });
}
