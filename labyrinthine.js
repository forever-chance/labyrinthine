/* Лабиринт · Броски — движок кругов (R-2 и дальше).

   В посте стоят блоки двух видов:

   <div class="ld-mount" data-circle="2" data-group="rotunda" data-bin="…" data-key="…" data-admin="…"></div>
       маленький роллер: имя, персонаж, отметка выбора (если есть), бросок.

   <div class="ld-outcome" data-circle="2" data-block="rotunda"></div>
       обычный блок текста под роллером: сверху тег со статусом
       («ожидает бросков: …», «исход: …»), ниже вставляется выпавший текст
       без какого-либо оформления, как обычный текст поста.

   В этом файле нет ни ключей, ни текстов: id бина и ключ JSONBin приходят
   из разметки поста, тексты и проверки круга лежат в circle-N.js.
   Движок не ищет элементы по id на всей странице, так что виджеты
   разных кругов друг другу не мешают. */
(function(){
  'use strict';

  var JSONBIN_BASE = 'https://api.jsonbin.io/v3/b/';
  var NICK_KEY = 'labyrinthine-dice-nickname';
  var instanceCounter = 0;
  var stores = {};

  function h(tag, cls, text){
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function show(node, on){ node.classList.toggle('ld2-hidden', !on); }
  function pluralDice(n){
    if (n === 1) return 'куб';
    if (n >= 2 && n <= 4) return 'куба';
    return 'кубов';
  }
  function rollD10(){ return Math.floor(Math.random() * 10) + 1; }
  function delay(ms){ return new Promise(function(resolve){ setTimeout(resolve, ms); }); }
  function joinNames(list){
    if (list.length <= 1) return list.join('');
    return list.slice(0, -1).join(', ') + ' и ' + list[list.length - 1];
  }

  // ───────── общее хранилище круга: один бин на все блоки страницы ─────────

  function getStore(circleId, cfg){
    if (stores[circleId]) return stores[circleId];

    var CHARS = cfg.characters || {};
    var NS = cfg.storageKey || ('c' + circleId);
    var listeners = [];
    var store = { binId: '', binKey: '', admin: '', entries: {}, ok: true, loaded: false, gen: 0 };

    store.configure = function(binId, binKey, admin){
      if (!store.binId && binId){ store.binId = binId; store.binKey = binKey || ''; }
      if (!store.admin && admin) store.admin = admin;
    };
    store.subscribe = function(fn){ listeners.push(fn); };
    function emit(){ listeners.forEach(function(fn){ try { fn(); } catch (e){} }); }

    // заглушки из сниппета (кириллица) или пустые значения — бин не настроен
    store.configured = function(){
      var plain = /^[\x21-\x7E]+$/;
      return plain.test(store.binId) && plain.test(store.binKey);
    };

    async function readRecord(){
      if (!store.configured()){ store.ok = false; return null; }
      try {
        var res = await fetch(JSONBIN_BASE + store.binId + '/latest', { headers: { 'X-Master-Key': store.binKey } });
        if (!res.ok) throw new Error('read ' + res.status);
        var data = await res.json();
        store.ok = true;
        return (data && data.record && typeof data.record === 'object') ? data.record : {};
      } catch (e){
        store.ok = false;
        return null;
      }
    }
    async function writeRecord(record){
      try {
        var res = await fetch(JSONBIN_BASE + store.binId, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Master-Key': store.binKey },
          body: JSON.stringify(record)
        });
        if (!res.ok) throw new Error('write ' + res.status);
        store.ok = true;
        return true;
      } catch (e){
        store.ok = false;
        return false;
      }
    }
    // Записи круга лежат в бине под своим ключом (например, c2).
    // Остальное содержимое бина (броски R-1, другие круги) не трогаем.
    function sliceOf(record){
      var ns = record && record[NS];
      var clean = {};
      if (ns && typeof ns === 'object'){
        Object.keys(ns).forEach(function(key){ if (CHARS[key]) clean[key] = ns[key]; });
      }
      return clean;
    }
    function withSlice(record, slice){
      var next = Object.assign({}, record);
      next._keepalive = true;   // JSONBin не принимает совсем пустой объект
      next[NS] = slice;
      return next;
    }

    store.refresh = async function(){
      var myGen = ++store.gen;
      var record = await readRecord();
      // если за время запроса кто-то уже записал более свежее состояние, не затираем его
      if (record && myGen === store.gen) store.entries = sliceOf(record);
      store.loaded = true;
      emit();
    };

    // Пишет запись персонажа и проверяет, что она осталась на сервере: если двое
    // сохранились одновременно и чья-то запись затёрлась, повторяет.
    // Возвращает 'saved', 'taken' (персонаж уже занят другим) или 'failed'.
    // make(slice) собирает запись из самого свежего состояния бина: от него зависит,
    // какие проверки достаются персонажу (например, рация — только третьему).
    store.commit = async function(charKey, by, ts, make){
      ++store.gen;
      var outcome = 'failed';
      var settled = false;
      var entry = { by: by, ts: ts };
      for (var attempt = 0; attempt < 3 && !settled; attempt++){
        var record = await readRecord();
        if (!record){ settled = true; break; }
        var slice = sliceOf(record);
        var existing = slice[charKey];
        if (existing){
          store.entries = slice;
          outcome = (existing.by === by && existing.ts === ts) ? 'saved' : 'taken';
          settled = true;
          break;
        }
        entry = make(slice);
        var maxSeq = 0;
        Object.keys(slice).forEach(function(key){ if ((slice[key].seq || 0) > maxSeq) maxSeq = slice[key].seq; });
        entry.seq = maxSeq + 1;
        slice[charKey] = entry;
        var ok = await writeRecord(withSlice(record, slice));
        if (!ok){ settled = true; break; }
        store.entries = slice;
        await delay(600);
      }
      if (!settled){
        var finalRecord = await readRecord();
        if (finalRecord){
          store.entries = sliceOf(finalRecord);
          var mine = store.entries[charKey];
          outcome = (mine && mine.by === entry.by && mine.ts === entry.ts) ? 'saved' : (mine ? 'taken' : 'failed');
        }
      }
      store.loaded = true;
      emit();
      return outcome;
    };

    // Снимает бронь с перечисленных персонажей.
    store.reset = async function(keys){
      ++store.gen;
      var record = await readRecord();
      if (!record){ emit(); return false; }
      var slice = sliceOf(record);
      keys.forEach(function(key){ delete slice[key]; });
      var ok = await writeRecord(withSlice(record, slice));
      if (ok) store.entries = slice;
      emit();
      return ok;
    };

    stores[circleId] = store;
    return store;
  }

  // ───────── правила круга ─────────

  function makeRules(cfg, store){
    var CHARS = cfg.characters || {};
    var CHECKS = cfg.checks || {};
    var rules = {};

    // Проверка в списке — либо ключ, либо условная:
    //   { check: 'raciya', ifAfter: 'rotunda' }  бросается, если этот вариант уже выбрал кто-то ещё;
    //   { check: 'raciya', ifLast: 'rotunda' }   бросается, если его уже выбрали все остальные.
    rules.checksFor = function(def, choiceKey, charKey, entriesNow){
      var list = def.checks;
      if (!list) return [];
      var raw = Array.isArray(list) ? list : ((choiceKey && list[choiceKey]) || []);
      var entries = entriesNow || store.entries;
      var out = [];
      raw.forEach(function(item){
        if (typeof item === 'string'){ out.push(item); return; }
        if (!item || !item.check) return;
        var others = Object.keys(CHARS).filter(function(key){ return !!CHARS[key].choice && key !== charKey; });
        if (item.ifAfter){
          // хоть один другой уже выбрал этот вариант, и персонаж присоединяется к нему
          var someIn = others.some(function(key){ return entries[key] && entries[key].choice === item.ifAfter; });
          if (choiceKey === item.ifAfter && someIn) out.push(item.check);
          return;
        }
        if (!item.ifLast){ out.push(item.check); return; }
        var allIn = others.length > 0 && others.every(function(key){
          return entries[key] && entries[key].choice === item.ifLast;
        });
        if (choiceKey === item.ifLast && allIn) out.push(item.check);
      });
      return out;
    };
    rules.checksDependOnChoice = function(def){ return !!def.checks && !Array.isArray(def.checks); };
    rules.optionLabel = function(def, choiceKey){
      if (!def.choice) return '';
      for (var i = 0; i < def.choice.options.length; i++){
        if (def.choice.options[i].key === choiceKey) return def.choice.options[i].label;
      }
      return '';
    };
    rules.interpret = function(checkKey, roll){
      var def = CHECKS[checkKey] || { ranges: [] };
      for (var i = 0; i < def.ranges.length; i++){
        var range = def.ranges[i];
        if (roll >= range[0] && roll <= range[1]) return { main: range[2] || '', detail: range[3] || '' };
      }
      return { main: '', detail: '' };
    };
    rules.shortName = function(key){ return (CHARS[key] && (CHARS[key].short || CHARS[key].name)) || key; };
    rules.nameOwner = function(name){
      var norm = name.trim().toLowerCase();
      if (!norm) return null;
      var keys = Object.keys(store.entries);
      for (var i = 0; i < keys.length; i++){
        if ((store.entries[keys[i]].by || '').trim().toLowerCase() === norm) return keys[i];
      }
      return null;
    };
    // Тот из выбравших вариант, кто отметился позже всех.
    rules.latest = function(optionKey){
      var picked = rules.chosen(optionKey);
      if (!picked.length) return null;
      picked.sort(function(a, b){
        return ((store.entries[a].seq || 0) - (store.entries[b].seq || 0)) || ((store.entries[a].ts || 0) - (store.entries[b].ts || 0));
      });
      return picked[picked.length - 1];
    };
    // У проверки может стоять only: 'latest:rotunda' — тогда её результат считается
    // только у того, кто присоединился последним (к нему и уходит рация).
    rules.rowCounts = function(charKey, checkKey){
      var def = CHECKS[checkKey];
      if (!def || !def.only) return true;
      var parts = String(def.only).split(':');
      if (parts[0] !== 'latest') return true;
      return rules.chosen(parts[1]).length >= 2 && rules.latest(parts[1]) === charKey;
    };
    rules.chosen = function(optionKey){
      return Object.keys(CHARS).filter(function(key){
        return store.entries[key] && store.entries[key].choice === optionKey;
      });
    };

    // Условие показа куска текста:
    //   'any:bill'            хоть кто-то выбрал bill
    //   'none:bill'           отметились все, и никто не выбрал bill
    //   'most:rotunda'        отметились все, и большинство выбрало rotunda
    //   { alan: 'rotunda' }   у перечисленных персонажей именно такой выбор
    rules.when = function(cond){
      if (!cond) return true;
      var entries = store.entries;
      if (typeof cond === 'string'){
        var parts = cond.split(':');
        var all = Object.keys(CHARS).filter(function(key){ return !!CHARS[key].choice; });
        var confirmed = all.filter(function(key){ return entries[key] && entries[key].choice; });
        var has = confirmed.some(function(key){ return entries[key].choice === parts[1]; });
        if (parts[0] === 'any') return has;
        if (parts[0] === 'none') return confirmed.length === all.length && !has;
        if (parts[0] === 'most'){
          var count = confirmed.filter(function(key){ return entries[key].choice === parts[1]; }).length;
          return confirmed.length === all.length && count * 2 > all.length;
        }
        return true;
      }
      return Object.keys(cond).every(function(key){
        return entries[key] && entries[key].choice === cond[key];
      });
    };

    // Текст блока: либо строка, либо список кусков { when, text }.
    // firstOnly: из подходящих кусков берётся только первый по списку
    rules.text = function(value, firstOnly){
      var out = '';
      if (typeof value === 'string'){
        out = value;
      } else if (Array.isArray(value)){
        var parts = [];
        value.forEach(function(line){
          if (!line || !line.text || !line.text.trim()) return;
          if (firstOnly && parts.length) return;
          if (rules.when(line.when)) parts.push(line.text);
        });
        out = parts.join('\n\n');
      }
      // [[условие|текст]] — кусок внутри абзаца, который виден только при условии
      out = out.replace(/\[\[([^|\]]+)\|([\s\S]*?)\]\]/g, function(match, cond, inner){
        return rules.when(cond.trim()) ? inner : '';
      });
      // {chosen:вариант} — имена всех, кто выбрал этот вариант
      out = out.replace(/\{chosen:([a-zA-Z0-9_]+)\}/g, function(match, optionKey){
        return joinNames(rules.chosen(optionKey).map(rules.shortName));
      });
      // {last:вариант:форма} — последний по askOrder из выбравших вариант; форма — поле персонажа (например, dat)
      out = out.replace(/\{last:([a-zA-Z0-9_]+)(?::([a-zA-Z0-9_]+))?\}/g, function(match, optionKey, form){
        var order = cfg.askOrder || Object.keys(CHARS);
        var picked = order.filter(function(key){
          return store.entries[key] && store.entries[key].choice === optionKey;
        });
        var key = picked[picked.length - 1];
        if (!key) return '';
        return (form && CHARS[key] && CHARS[key][form]) || rules.shortName(key);
      });
      // {latest:вариант:форма} — тот из выбравших вариант, кто отметился позже всех
      out = out.replace(/\{latest:([a-zA-Z0-9_]+)(?::([a-zA-Z0-9_]+))?\}/g, function(match, optionKey, form){
        var key = rules.latest(optionKey);
        if (!key) return '';
        return (form && CHARS[key] && CHARS[key][form]) || rules.shortName(key);
      });
      return out;
    };

    // Общий бросок: из тех, у кого выпало threshold и выше, берём самый высокий куб,
    // при равенстве того, кто бросил раньше. Если таких нет, срабатывает текст none.
    rules.resolvePack = function(block){
      var entries = store.entries;
      var rolled = [];
      block.members.forEach(function(key){
        var entry = entries[key];
        if (!entry || !entry.rolled) return;
        for (var i = 0; i < entry.rolled.length; i++){
          if (entry.rolled[i].key === block.check){
            rolled.push({ key: key, roll: entry.rolled[i].roll, seq: entry.seq || 0, ts: entry.ts || 0 });
            break;
          }
        }
      });
      var waiting = block.members.filter(function(key){
        return !rolled.some(function(r){ return r.key === key; });
      });
      var candidates = rolled.filter(function(r){ return r.roll >= block.threshold; });
      candidates.sort(function(a, b){ return (b.roll - a.roll) || (a.seq - b.seq) || (a.ts - b.ts); });
      var top = candidates[0] || null;
      // десятку уже никто не перебьёт, а при равенстве побеждает бросивший раньше
      var done = waiting.length === 0 || !!(top && top.roll === 10);
      return { rolled: rolled, waiting: waiting, done: done, top: done ? top : null };
    };

    rules.resolveChoice = function(block){
      var entries = store.entries;
      var waiting = block.members.filter(function(key){ return !(entries[key] && entries[key].choice); });
      var chosen = block.members.filter(function(key){ return entries[key] && entries[key].choice === block.option; });
      return { waiting: waiting, chosen: chosen, done: waiting.length === 0 };
    };

    return rules;
  }

  // ───────── блок исхода: обычный текст поста с тегом статуса ─────────

  function mountOutcome(node, cfg, store, rules){
    var blockKey = node.getAttribute('data-block') || '';
    var block = (cfg.blocks || {})[blockKey];
    if (!block) return;

    // всё, что уже лежит внутри блока в разметке поста (например, заголовок), остаётся на месте
    var tagRow = h('div', 'ld-outcome-tagrow');
    var tag = h('span', 'ld-outcome-tag');
    tagRow.appendChild(tag);
    var body = h('div', 'ld-outcome-body');
    node.appendChild(tagRow);
    node.appendChild(body);
    var lastSignature = null;

    // done: исход уже определён — тег красится в цвет куба из роллера
    function paint(visible, tagText, text, done){
      var signature = [visible, tagText, text, !!done].join('\u0001');
      if (signature === lastSignature) return;
      lastSignature = signature;
      node.classList.toggle('ld-outcome-hidden', !visible);
      tag.textContent = tagText || '';
      tag.classList.toggle('ld-outcome-tag-done', !!done);
      tagRow.style.display = tagText ? '' : 'none';
      body.innerHTML = '';
      (text || '').split(/\n\s*\n/).forEach(function(paragraph){
        if (paragraph.trim()) body.appendChild(h('p', null, paragraph.trim()));
      });
    }

    function render(){
      // type: 'static' — постоянный текст сцены, от бросков и сервера не зависит
      if (block.type === 'static'){
        paint(true, '', rules.text(block.lines));
        return;
      }
      var optional = block.type === 'text' && !!block.showWhen;
      if (!store.loaded){
        paint(!optional, '…', '');
        return;
      }
      if (!store.configured()){
        paint(!optional, 'бин не настроен', '');
        return;
      }
      if (!store.ok && !Object.keys(store.entries).length){
        paint(!optional, 'нет связи с сервером', '');
        return;
      }

      if (block.type === 'pack'){
        var pack = rules.resolvePack(block);
        if (!pack.done){
          var packTag = block.waiting || 'ожидает бросков';
          if (pack.rolled.length) packTag += ': ' + pack.waiting.map(rules.shortName).join(', ');
          paint(true, packTag, '');
        } else if (pack.top){
          paint(true, (block.result || 'исход') + ': ' + rules.shortName(pack.top.key) + ' · ' + pack.top.roll,
            rules.text((block.victim || {})[pack.top.key]), true);
        } else {
          paint(true, (block.result || 'исход') + ': ' + (block.nobody || 'никого'), rules.text(block.none), true);
        }
        return;
      }

      if (block.type === 'choice'){
        var choice = rules.resolveChoice(block);
        if (!choice.done){
          var choiceTag = block.waiting || 'ожидает выбора';
          if (choice.waiting.length < block.members.length) choiceTag += ': ' + choice.waiting.map(rules.shortName).join(', ');
          paint(true, choiceTag, '');
        } else if (choice.chosen.length){
          paint(true, joinNames(choice.chosen.map(rules.shortName)) + ' ' + (choice.chosen.length === 1 ? (block.one || 'идёт') : (block.many || 'идут')),
            rules.text(block.lines, block.pick === 'first'), true);
        } else {
          paint(true, block.nobody || 'никто', rules.text(block.lines, block.pick === 'first'), true);
        }
        return;
      }

      // type: 'text' — показывается целиком или не показывается вовсе
      if (block.showWhen && !rules.when(block.showWhen)){
        paint(false, '', '');
        return;
      }
      paint(true, block.tag || '', rules.text(block.lines, block.pick === 'first'));
    }

    store.subscribe(render);
    render();
  }

  // ───────── роллер ─────────

  function mountRoller(mount, cfg, store, rules, circleId){
    var CHARS = cfg.characters || {};
    var CHECKS = cfg.checks || {};
    var groupKey = mount.getAttribute('data-group') || '';
    var group = (cfg.groups || {})[groupKey] || {};
    var uid = 'ld2-' + (++instanceCounter);

    // персонажи этого роллера: либо своя группа, либо все
    var keys = Object.keys(CHARS).filter(function(key){
      return !groupKey || CHARS[key].group === groupKey;
    });

    var widget = h('div', 'ld-widget');
    mount.appendChild(widget);
    var card = h('div', 'ld-card');
    widget.appendChild(card);
    card.appendChild(h('div', 'ld-tag', cfg.tag || ''));
    card.appendChild(h('div', 'ld-eyebrow', group.eyebrow || cfg.eyebrow || ''));
    card.appendChild(h('h1', null, group.title || cfg.title || 'Бросок кубов'));

    var NOTICE_OFFLINE = 'Не получилось связаться с сервером. Попробуй обновить страницу или нажать «обновить состояние».';
    var NOTICE_NO_BIN = 'Бин не настроен: в блоке поста не заполнены data-bin и ключ.';
    var NOTICE_NOT_SAVED = 'Не сохранилось на сервере. Нажми «обновить состояние» и повтори.';
    var storageNotice = h('p', 'ld-storage-notice ld2-hidden', NOTICE_OFFLINE);
    card.appendChild(storageNotice);

    var nameGroup = h('div', 'ld-field-group');
    var nameLabel = h('label', 'ld-field-label', 'Твоё имя');
    nameLabel.setAttribute('for', uid + '-name');
    var nameInput = h('input', 'ld-text-input');
    nameInput.type = 'text';
    nameInput.id = uid + '-name';
    nameInput.placeholder = 'как записать в бросок';
    nameInput.maxLength = 40;
    var nameCaption = h('span', 'ld-field-caption', '');
    nameGroup.appendChild(nameLabel);
    nameGroup.appendChild(nameInput);
    nameGroup.appendChild(nameCaption);
    card.appendChild(nameGroup);

    var charGroup = h('div', 'ld-field-group');
    var charLabel = h('label', 'ld-field-label', 'Персонаж');
    charLabel.setAttribute('for', uid + '-char');
    var charSelect = h('select');
    charSelect.id = uid + '-char';
    var emptyOpt = h('option', null, '— выбери персонажа —');
    emptyOpt.value = '';
    charSelect.appendChild(emptyOpt);
    keys.forEach(function(key){
      var opt = h('option', null, CHARS[key].name);
      opt.value = key;
      charSelect.appendChild(opt);
    });
    var refreshBtn = h('a', 'ld2-refresh', 'обновить состояние');
    refreshBtn.href = '#';
    charGroup.appendChild(charLabel);
    charGroup.appendChild(charSelect);
    charGroup.appendChild(refreshBtn);
    card.appendChild(charGroup);

    var choiceBox = h('div', 'ld2-choice ld2-hidden');
    card.appendChild(choiceBox);

    var hint = h('div', 'ld-hint');
    hint.setAttribute('aria-live', 'polite');
    card.appendChild(hint);

    var actionBtn = h('button', 'ld-roll', 'Бросить кубы');
    actionBtn.disabled = true;
    card.appendChild(actionBtn);

    card.appendChild(h('div', 'ld-tear'));

    var placeholder = h('p', 'ld-placeholder', '');
    card.appendChild(placeholder);

    var results = h('div', 'ld-results');
    results.setAttribute('aria-live', 'polite');
    var meta = h('div', 'ld-results-meta');
    var metaChar = h('span', 'ld-char-name');
    var metaRight = h('span', 'ld-meta-right');
    var lockedBadge = h('span', 'ld-locked-badge');
    var metaCount = h('span', 'ld-meta-count');
    metaRight.appendChild(lockedBadge);
    metaRight.appendChild(metaCount);
    meta.appendChild(metaChar);
    meta.appendChild(metaRight);
    results.appendChild(meta);
    var rowsEl = h('div');
    results.appendChild(rowsEl);
    var rawLabel = h('label', 'ld-field-label', 'Текст для поста');
    rawLabel.setAttribute('for', uid + '-raw');
    var rawText = h('textarea', 'ld-raw-text');
    rawText.id = uid + '-raw';
    rawText.readOnly = true;
    rawText.rows = 1;
    var actions = h('div', 'ld-actions');
    var copyBtn = h('button', 'ld-secondary', 'Скопировать текст');
    actions.appendChild(copyBtn);
    results.appendChild(rawLabel);
    results.appendChild(rawText);
    results.appendChild(actions);
    card.appendChild(results);

    var adminToggle = h('button', 'ld-admin-toggle', '···');
    adminToggle.setAttribute('aria-label', 'служебная панель');
    card.appendChild(adminToggle);
    var adminPanel = h('div', 'ld-admin-panel');
    adminPanel.style.display = 'none';
    var adminPwd = h('input', 'ld-text-input');
    adminPwd.type = 'password';
    adminPwd.placeholder = 'пароль';
    var adminTarget = h('select');
    var adminResetBtn = h('button', 'ld-admin-reset', 'Снять бронь');
    var adminStatus = h('span', 'ld-admin-status');
    adminPanel.appendChild(adminPwd);
    adminPanel.appendChild(adminTarget);
    adminPanel.appendChild(adminResetBtn);
    adminPanel.appendChild(adminStatus);
    card.appendChild(adminPanel);

    var modalOverlay = h('div', 'ld-modal-overlay');
    var modal = h('div', 'ld-modal');
    var modalText = h('p');
    var modalActions = h('div', 'ld-modal-actions');
    var modalCancel = h('button', 'ld-secondary', 'Отмена');
    var modalConfirm = h('button', 'ld-modal-confirm', 'Бросить');
    modalActions.appendChild(modalCancel);
    modalActions.appendChild(modalConfirm);
    modal.appendChild(modalText);
    modal.appendChild(modalActions);
    modal.appendChild(h('p', 'ld-modal-footnote', 'Пожалуйста, не бросай и не отмечай ничего за других! Если что-то пошло не так, попроси Джесси о сбросе.'));
    modalOverlay.appendChild(modal);
    widget.appendChild(modalOverlay);

    var pendingChoice = '';
    var busy = false;
    var notSaved = false;
    var modalCallback = null;

    function buildCopyText(charKey, entry){
      var def = CHARS[charKey];
      var lines = ['Круг ' + (cfg.tag || circleId) + ': ' + def.name];
      if (entry.choice) lines.push('выбор — ' + rules.optionLabel(def, entry.choice));
      (entry.rolled || []).forEach(function(r){
        if (!rules.rowCounts(charKey, r.key)) return;
        lines.push(r.label + ' — ' + r.roll + (r.text ? ': ' + r.text : ''));
      });
      return lines.join('\n');
    }

    function renderRows(def, entry, animate, charKey){
      rowsEl.innerHTML = '';
      var index = 0;
      function addRow(dieText, dieCls, label, text, detail){
        var row = h('div', animate ? 'ld-row ld-row-animated' : 'ld-row');
        if (animate) row.style.animationDelay = (index * 90) + 'ms';
        index++;
        row.appendChild(h('div', 'ld-die' + (dieCls ? ' ' + dieCls : ''), dieText));
        var rowBody = h('div', 'ld-row-body');
        rowBody.appendChild(h('div', 'ld-row-label', label));
        if (text) rowBody.appendChild(h('div', 'ld-row-text', text));
        if (detail) rowBody.appendChild(h('div', 'ld-row-note', '(' + detail + ')'));
        row.appendChild(rowBody);
        rowsEl.appendChild(row);
      }
      if (entry.choice) addRow('✓', 'ld2-mark', 'выбор', rules.optionLabel(def, entry.choice), '');
      (entry.rolled || []).forEach(function(r){
        if (!rules.rowCounts(charKey, r.key)) return;
        addRow(String(r.roll), '', r.label, r.text, r.detail);
      });
    }

    function renderChoice(def){
      choiceBox.innerHTML = '';
      if (!def || !def.choice){ show(choiceBox, false); return; }
      choiceBox.appendChild(h('div', 'ld2-choice-title', def.choice.title || 'что делает персонаж'));
      def.choice.options.forEach(function(opt){
        var label = h('label');
        var radio = h('input');
        radio.type = 'radio';
        radio.name = uid + '-choice';
        radio.value = opt.key;
        radio.checked = pendingChoice === opt.key;
        radio.addEventListener('change', function(){
          pendingChoice = opt.key;
          updateActionArea();
        });
        label.appendChild(radio);
        label.appendChild(h('span', null, opt.label));
        choiceBox.appendChild(label);
      });
      show(choiceBox, true);
    }

    function refreshOptionLabels(){
      Array.prototype.forEach.call(charSelect.options, function(opt){
        if (!opt.value) return;
        var entry = store.entries[opt.value];
        var mark = '';
        if (entry) mark = (entry.rolled && entry.rolled.length) ? ' · брошено' : ' · отмечено';
        opt.textContent = CHARS[opt.value].name + mark;
      });
    }

    function refreshAdminTargets(){
      var previous = adminTarget.value;
      adminTarget.innerHTML = '';
      var allOpt = h('option', null, '— все в этом блоке —');
      allOpt.value = '__all__';
      adminTarget.appendChild(allOpt);
      keys.forEach(function(key){
        if (!store.entries[key]) return;
        var opt = h('option', null, CHARS[key].name + ' (' + (store.entries[key].by || 'без имени') + ')');
        opt.value = key;
        adminTarget.appendChild(opt);
      });
      if (previous && Array.prototype.some.call(adminTarget.options, function(o){ return o.value === previous; })){
        adminTarget.value = previous;
      }
    }

    function updateNameStatus(){
      var name = nameInput.value.trim();
      nameCaption.classList.remove('ld-warn');
      if (!name){
        nameCaption.textContent = 'впиши имя, чтобы мы понимали, кто совершил бросок';
        return;
      }
      var owner = rules.nameOwner(name);
      if (owner){
        nameCaption.textContent = 'ты уже отметился(ась) в этом круге за ' + CHARS[owner].name;
        nameCaption.classList.add('ld-warn');
      } else {
        nameCaption.textContent = 'готово';
      }
    }

    // подпись, текст кнопки и её доступность
    function updateActionArea(){
      var charKey = charSelect.value;
      var def = CHARS[charKey];
      if (!def || store.entries[charKey]){
        actionBtn.disabled = true;
        return;
      }
      var name = nameInput.value.trim();
      var needChoice = !!def.choice;
      var choiceReady = !needChoice || !!pendingChoice;
      var checks = rules.checksFor(def, pendingChoice, charKey);
      var hasChecks = checks.length > 0;

      if (needChoice && !pendingChoice && rules.checksDependOnChoice(def)){
        hint.textContent = 'сначала отметь, что делает персонаж';
      } else if (hasChecks){
        hint.textContent = checks.length + ' ' + pluralDice(checks.length) + ': ' + checks.map(function(k){ return (CHECKS[k] || {}).label || k; }).join(' + ');
      } else {
        hint.textContent = needChoice ? 'без броска, только отметка' : '';
      }

      if (needChoice && hasChecks) actionBtn.textContent = 'Утвердить и бросить';
      else if (needChoice) actionBtn.textContent = 'Утвердить выбор';
      else actionBtn.textContent = 'Бросить кубы';

      actionBtn.disabled = busy || !name || !!rules.nameOwner(name) || !choiceReady;
    }

    function renderView(animate){
      var charKey = charSelect.value;
      var def = CHARS[charKey];

      if (!def){
        show(choiceBox, false);
        hint.textContent = '';
        show(actionBtn, true);
        actionBtn.textContent = 'Бросить кубы';
        actionBtn.disabled = true;
        show(placeholder, true);
        placeholder.textContent = 'Выбери персонажа, чтобы увидеть его проверки.';
        results.classList.remove('ld-visible');
        return;
      }

      var entry = store.entries[charKey];
      if (entry){
        show(choiceBox, false);
        hint.textContent = '';
        show(actionBtn, false);
        show(placeholder, false);
        metaChar.textContent = def.name;
        var diceCount = (entry.rolled || []).filter(function(r){ return rules.rowCounts(charKey, r.key); }).length;
        show(metaCount, diceCount > 0);
        metaCount.textContent = diceCount + ' ' + pluralDice(diceCount);
        lockedBadge.textContent = (diceCount ? 'брошено' : 'утверждено') + ' · ' + (entry.by || 'без имени');
        renderRows(def, entry, animate, charKey);
        rawText.value = buildCopyText(charKey, entry);
        rawText.rows = Math.min(rawText.value.split('\n').length, 6);
        results.classList.add('ld-visible');
        return;
      }

      renderChoice(def);
      show(actionBtn, true);
      show(placeholder, true);
      placeholder.textContent = def.choice
        ? 'Отметка появится здесь, когда утвердишь выбор. Текст сцены откроется в посте, под этим блоком.'
        : 'Результаты появятся здесь после броска. Скопируй их в тему обсуждения.';
      results.classList.remove('ld-visible');
      updateActionArea();
    }

    function renderAll(animate){
      refreshOptionLabels();
      refreshAdminTargets();
      storageNotice.textContent = !store.configured() ? NOTICE_NO_BIN : (notSaved ? NOTICE_NOT_SAVED : NOTICE_OFFLINE);
      show(storageNotice, notSaved || !store.ok);
      updateNameStatus();
      if (!busy) renderView(animate);
    }

    function showConfirm(text, confirmLabel, callback){
      modalText.textContent = text;
      modalConfirm.textContent = confirmLabel;
      modalCallback = callback;
      modalOverlay.classList.add('ld-visible');
      modalCancel.focus();
    }
    function hideConfirm(){
      modalOverlay.classList.remove('ld-visible');
      modalCallback = null;
    }

    function requestAction(){
      var charKey = charSelect.value;
      var def = CHARS[charKey];
      var name = nameInput.value.trim();
      if (!def || store.entries[charKey] || busy) return;
      if (!name || rules.nameOwner(name)) return;
      var choiceKey = def.choice ? pendingChoice : '';
      if (def.choice && !choiceKey) return;
      var hasChecks = rules.checksFor(def, choiceKey, charKey).length > 0;

      var text;
      var confirmLabel;
      if (def.choice && hasChecks){
        text = 'Ты отмечаешь за «' + def.name + '»: «' + rules.optionLabel(def, choiceKey) + '», и бросаешь кубы под именем «' + name + '». После этого ни выбор, ни результат изменить нельзя. Подтверди свой выбор.';
        confirmLabel = 'Утвердить';
      } else if (def.choice){
        text = 'Ты отмечаешь за «' + def.name + '»: «' + rules.optionLabel(def, choiceKey) + '», под именем «' + name + '». После этого выбор изменить нельзя. Подтверди его.';
        confirmLabel = 'Утвердить';
      } else {
        text = 'Ты бросаешь кубы за «' + def.name + '» под именем «' + name + '». После этого результат броска за персонажа изменить нельзя. Подтверди свой выбор.';
        confirmLabel = 'Бросить';
      }
      showConfirm(text, confirmLabel, function(){ performAction(charKey, name, choiceKey); });
    }

    async function performAction(charKey, name, choiceKey){
      var def = CHARS[charKey];
      busy = true;
      notSaved = false;
      hint.textContent = '';
      show(actionBtn, false);
      show(choiceBox, false);
      show(placeholder, true);
      placeholder.textContent = 'Сохраняю...';
      results.classList.remove('ld-visible');

      // Кубы бросаются один раз; если запись придётся пересобрать после чужого
      // одновременного сохранения, уже выпавшие значения не меняются.
      var ts = Date.now();
      var cache = {};
      function build(slice){
        var rolled = rules.checksFor(def, choiceKey, charKey, slice).map(function(key){
          if (!cache[key]){
            var roll = rollD10();
            var interp = rules.interpret(key, roll);
            cache[key] = { key: key, roll: roll, label: (CHECKS[key] || {}).label || key, text: interp.main, detail: interp.detail };
          }
          return cache[key];
        });
        return { name: def.name, by: name, ts: ts, seq: 0, choice: choiceKey || '', rolled: rolled };
      }

      var outcome = await store.commit(charKey, name, ts, build);
      busy = false;

      if (outcome === 'failed'){
        // на сервере записи нет, поэтому и здесь бронь не показываем
        notSaved = true;
        renderAll(false);
        return;
      }
      try { localStorage.setItem(NICK_KEY, name); } catch (e){}
      pendingChoice = '';
      renderAll(true);
    }

    function fallbackCopy(){
      try { rawText.focus(); rawText.select(); return document.execCommand('copy'); }
      catch (e){ return false; }
    }
    function copyCurrentText(){
      var text = rawText.value;
      if (!text) return;
      var done = function(){
        copyBtn.textContent = 'Скопировано';
        copyBtn.classList.add('ld-copied');
        setTimeout(function(){ copyBtn.textContent = 'Скопировать текст'; copyBtn.classList.remove('ld-copied'); }, 1500);
      };
      var fail = function(){
        copyBtn.textContent = 'Не вышло — текст выделен';
        setTimeout(function(){ copyBtn.textContent = 'Скопировать текст'; }, 2200);
      };
      if (navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(text).then(done).catch(function(){ fallbackCopy() ? done() : fail(); });
      } else {
        fallbackCopy() ? done() : fail();
      }
    }

    async function adminReset(){
      // пароль сброса достаточно указать на одном из блоков круга
      if (!store.admin || adminPwd.value !== store.admin){
        adminStatus.textContent = 'неверный пароль';
        adminStatus.className = 'ld-admin-status ld-error';
        return;
      }
      adminStatus.textContent = 'снимаю бронь...';
      adminStatus.className = 'ld-admin-status';
      var target = adminTarget.value;
      var ok = await store.reset(target === '__all__' ? keys.slice() : [target]);
      adminPwd.value = '';
      if (ok){
        adminStatus.textContent = 'готово';
        adminStatus.className = 'ld-admin-status ld-ok';
      } else {
        adminStatus.textContent = 'не сохранилось на сервере, попробуй ещё раз';
        adminStatus.className = 'ld-admin-status ld-error';
      }
    }

    charSelect.addEventListener('change', async function(){
      pendingChoice = '';
      notSaved = false;
      renderView(false);
      if (!charSelect.value) return;
      if (!store.entries[charSelect.value]){
        hint.textContent = 'проверяю бронь...';
        actionBtn.disabled = true;
      }
      await store.refresh();
      renderView(true);
    });

    refreshBtn.addEventListener('click', async function(e){
      e.preventDefault();
      if (refreshBtn.classList.contains('ld-disabled')) return;
      refreshBtn.classList.add('ld-disabled');
      refreshBtn.textContent = 'обновляю...';
      notSaved = false;
      await store.refresh();
      refreshBtn.classList.remove('ld-disabled');
      refreshBtn.textContent = 'обновить состояние';
    });

    nameInput.addEventListener('input', function(){
      updateNameStatus();
      updateActionArea();
    });

    actionBtn.addEventListener('click', function(e){ e.preventDefault(); requestAction(); });
    copyBtn.addEventListener('click', function(e){ e.preventDefault(); copyCurrentText(); });

    modalCancel.addEventListener('click', function(e){ e.preventDefault(); hideConfirm(); });
    modalConfirm.addEventListener('click', function(e){
      e.preventDefault();
      var cb = modalCallback;
      hideConfirm();
      if (cb) cb();
    });
    modalOverlay.addEventListener('click', function(e){ if (e.target === modalOverlay) hideConfirm(); });
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && modalOverlay.classList.contains('ld-visible')) hideConfirm();
    });

    adminToggle.addEventListener('click', function(e){
      e.preventDefault();
      var willOpen = !adminPanel.classList.contains('ld2-open');
      adminPanel.classList.toggle('ld2-open', willOpen);
      adminPanel.style.display = willOpen ? 'flex' : 'none';
      if (willOpen){
        refreshAdminTargets();
        adminPwd.focus();
      } else {
        adminPwd.value = '';
        adminStatus.textContent = '';
        adminStatus.className = 'ld-admin-status';
      }
    });
    adminResetBtn.addEventListener('click', function(e){ e.preventDefault(); adminReset(); });

    var nick = '';
    try { nick = localStorage.getItem(NICK_KEY) || ''; } catch (e){}
    if (nick) nameInput.value = nick;

    store.subscribe(function(){ renderAll(false); });
    renderAll(false);
  }

  // ───────── запуск ─────────

  function boot(){
    var touched = {};
    var nodes = document.querySelectorAll('.ld-mount, .ld-outcome');

    // сначала раздаём настройки бина: они могут стоять на любом блоке круга
    Array.prototype.forEach.call(nodes, function(node){
      var circleId = node.getAttribute('data-circle') || '';
      var cfg = (window.LABYRINTHINE_CIRCLES || {})[circleId];
      if (!cfg) return;
      var fallback = window.LABYRINTHINE_CONFIG || {};
      var key = node.getAttribute('data-key') || fallback.key || '';
      var key64 = node.getAttribute('data-key64') || fallback.key64 || '';
      if (!key && key64){
        try { key = atob(key64.trim()); } catch (e){ key = ''; }
      }
      getStore(circleId, cfg).configure(
        node.getAttribute('data-bin') || fallback.bin || '',
        key,
        node.getAttribute('data-admin') || fallback.admin || ''
      );
    });

    Array.prototype.forEach.call(nodes, function(node){
      if (node.getAttribute('data-ld-ready')) return;
      node.setAttribute('data-ld-ready', '1');
      var circleId = node.getAttribute('data-circle') || '';
      var cfg = (window.LABYRINTHINE_CIRCLES || {})[circleId];
      if (!cfg){
        if (node.classList.contains('ld-mount')){
          var widget = h('div', 'ld-widget');
          var card = h('div', 'ld-card');
          card.appendChild(h('p', 'ld2-error', 'Не найдены данные круга «' + circleId + '». Проверь, что файл круга подключён раньше движка.'));
          widget.appendChild(card);
          node.appendChild(widget);
        }
        return;
      }
      var store = getStore(circleId, cfg);
      if (!store.rules) store.rules = makeRules(cfg, store);
      if (node.classList.contains('ld-mount')) mountRoller(node, cfg, store, store.rules, circleId);
      else mountOutcome(node, cfg, store, store.rules);
      touched[circleId] = store;
    });

    Object.keys(touched).forEach(function(circleId){ touched[circleId].refresh(); });
  }

  if (document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', boot);
  }
  boot();
})();
