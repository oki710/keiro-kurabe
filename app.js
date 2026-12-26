'use strict';
(() => {
  const $ = selector => document.querySelector(selector);
  const number = n => n.toLocaleString('ja-JP');
  const element = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const names = ['変更前', '変更後'];
  const demo = [
    [
      'S*   0.0.0.0/0 [1/0] via 192.0.2.1',
      'O    10.10.0.0/16 [110/20] via 192.0.2.2, 00:12:03, Gi0/1',
      'O IA 10.20.0.0/16 [110/30] via 192.0.2.3, 01:08:12, Gi0/2',
      'S    10.30.0.0/16 [1/0] via 192.0.2.4',
      'C    192.0.2.0/24 is directly connected, Gi0/0',
      'L    192.0.2.10/32 is directly connected, Gi0/0'
    ].join('\n'),
    [
      'S*   0.0.0.0/0 [1/0] via 192.0.2.254',
      'O    10.10.0.0/16 [110/20] via 192.0.2.2, 00:57:12, Gi0/1',
      'O IA 10.20.0.0/16 [110/10] via 192.0.2.3, 00:02:01, Gi0/2',
      'S    10.40.0.0/16 [1/0] via 192.0.2.5',
      'L    192.0.2.10/32 is directly connected, Gi0/0',
      'C    192.0.2.0/24 is directly connected, Gi0/0'
    ].join('\n')
  ];
  const checks = [...document.querySelectorAll('.options input')];
  const pageSize = 100;
  let parsed = null, rows = [], visible = [], page = 0, descending = false, filter = 'diff';
  const panes = [...document.querySelectorAll('.pane')].map((pane, i) => {
    const input = pane.querySelector('textarea'), file = pane.querySelector('input');
    const gutter = pane.querySelector('.gutter');
    const side = {pane, input, name: '', generation: 0};
    input.addEventListener('input', () => {
      side.generation++;
      side.name = '';
      invalidate();
    });
    input.addEventListener('scroll', () => { gutter.scrollTop = input.scrollTop; });
    pane.querySelector('.open').addEventListener('click', () => file.click());
    file.addEventListener('change', () => {
      if (file.files.length) loadFile(i, file.files[0]);
      file.value = '';
    });
    pane.addEventListener('dragover', e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      pane.classList.add('drag');
    });
    pane.addEventListener('dragleave', e => {
      if (!pane.contains(e.relatedTarget)) pane.classList.remove('drag');
    });
    pane.addEventListener('drop', e => {
      pane.classList.remove('drag');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      if (e.dataTransfer.files.length !== 1) return notice('各欄にファイルを1つずつドロップしてください。');
      loadFile(i, e.dataTransfer.files[0]);
    });
    return side;
  });
  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  }

  function notice(message) {
    $('#notice').textContent = message;
    $('#notice').hidden = !message;
  }
  function setSide(i, text, name) {
    const side = panes[i];
    side.generation++;
    side.input.value = text;
    side.input.scrollTop = side.input.scrollLeft = 0;
    side.name = name;
  }
  function refreshPanes() {
    panes.forEach(({pane, input, name}, i) => {
      const text = input.value;
      const count = text ? 1 + (text.match(/\n/g) || []).length : 0;
      const gutter = pane.querySelector('.gutter');
      if (gutter.dataset.lines !== String(count)) {
        gutter.dataset.lines = count;
        gutter.textContent = Array.from({length: count}, (_, n) => n + 1).join('\n');
      }
      gutter.scrollTop = input.scrollTop;
      pane.querySelector('.placeholder').hidden = !!text;
      pane.querySelector('.lines').textContent = number(count) + ' 行';
      const result = parsed?.[i];
      const meta = [name, result?.formats.join('・'), result && number(result.routes.length) + ' 経路'].filter(Boolean);
      const source = pane.querySelector('.source');
      source.textContent = meta.join('　/　') || '形式を自動判定';
      source.title = source.textContent;
    });
    $('#reset').disabled = $('#swap').disabled = !panes.some(p => p.input.value);
  }
  function invalidate() {
    parsed = null;
    rows = visible = [];
    page = 0;
    $('#total').textContent = $('#query').value = '';
    $('#rows').replaceChildren();
    $('#warning-list').replaceChildren();
    $('#intro').hidden = false;
    for (const id of ['#tools','#grid','#pages','#no-rows','#filters','#warnings']) $(id).hidden = true;
    notice('');
    refreshPanes();
  }
  function decode(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le', {fatal: true}).decode(bytes);
    if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be', {fatal: true}).decode(bytes);
    if (bytes.includes(0)) throw new Error('binary');
    try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
    catch { return new TextDecoder('shift_jis', {fatal: true}).decode(bytes); }
  }
  async function loadFile(i, file) {
    const side = panes[i], token = ++side.generation;
    try {
      const text = decode(await file.arrayBuffer());
      if (token !== side.generation) return;
      if (!text.trim()) return notice('選んだファイルに経路がありません。');
      if (side.input.value && side.input.value !== demo[i] && !confirm(names[i] + 'の入力をファイルの内容で置き換えますか？')) return;
      const sample = isDemo();
      if (sample) setSide(1-i, '', '');
      setSide(i, text, file.name);
      invalidate();
    } catch {
      if (token === side.generation) notice('ファイルを開けません。UTF-8、Shift_JIS または BOM 付き UTF-16 のテキストを指定してください。');
    }
  }
  const isDemo = () => panes.every((p, i) => p.input.value === demo[i]);
  const hasOwnInput = () => panes.some(p => p.input.value) && !isDemo();
  $('#reset').addEventListener('click', () => {
    if (hasOwnInput() && !confirm('両方の入力と比較結果をクリアしますか？')) return;
    panes.forEach((_, i) => setSide(i, '', ''));
    invalidate();
    panes[0].input.focus();
  });
  $('#sample').addEventListener('click', () => {
    if (hasOwnInput() && !confirm('両方の入力をサンプルで置き換えますか？')) return;
    demo.forEach((text, i) => setSide(i, text, 'サンプル'));
    checks.forEach(c => { c.checked = true; });
    run();
  });
  $('#swap').addEventListener('click', () => {
    const repeat = !!parsed;
    const copies = panes.map(p => [p.input.value, p.name]);
    copies.reverse().forEach(([text, name], i) => setSide(i, text, name));
    if (repeat) run(); else invalidate();
  });
  $('#help').addEventListener('click', () => $('#guide').showModal());
  $('#close').addEventListener('click', () => $('#guide').close());
  $('#compare').addEventListener('click', run);
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !$('#guide').open) {
      e.preventDefault();
      run();
    }
  });
  if (/Mac/.test(navigator.platform)) $('#compare kbd').textContent = '⌘ ↵';
  function run() {
    invalidate();
    const missing = panes.findIndex(p => !p.input.value.trim());
    if (missing !== -1) {
      notice(names[missing] + 'のルーティングテーブルを入力してください。');
      panes[missing].input.focus();
      return;
    }
    try {
      parsed = panes.map(p => Routes.parse(p.input.value));
      refreshPanes();
      const warnings = parsed.flatMap((p, i) => p.warnings.map(w => ({...w, side: names[i]})));
      if (warnings.length) {
        $('#warnings').hidden = false;
        $('#warnings').open = false;
        $('#warning-count').textContent = '要確認 ' + number(warnings.length) + ' 件　読み取れなかった行や推定した内容を確認してください';
        for (const w of warnings.slice(0, 200)) {
          const label = [w.side, w.line ? w.line + ' 行目' : '', w.reason, w.raw].filter(Boolean).join('　');
          $('#warning-list').append(element('div', '', label));
        }
        if (warnings.length > 200) $('#warning-list').append(element('div', '', '先頭の200件を表示しています。'));
      }
      const failed = parsed.map((p,i) => p.routes.length ? '' : names[i]).filter(Boolean);
      if (failed.length) {
        parsed = null;
        notice(failed.join('と') + 'の経路を読み取れないため、比較を中止しました。「使い方」で入力形式を確認してください。');
        return;
      }
      descending = false;
      compute();
      const target = $('#warnings').hidden ? $('.results') : $('#warnings');
      if (target.getBoundingClientRect().top > window.innerHeight - 180) target.scrollIntoView({block: 'start'});
    } catch {
      invalidate();
      notice('比較を完了できませんでした。入力の書式とデータ量を確認してください。');
    }
  }
  function compute() {
    const keys = checks.filter(c => c.checked).map(c => c.value);
    rows = Routes.compare(parsed[0].routes, parsed[1].routes, keys);
    const totals = {diff: 0, added: 0, removed: 0, changed: 0, same: 0, all: rows.length};
    for (const row of rows) totals[row.kind]++;
    totals.diff = totals.all - totals.same;
    filter = 'diff';
    $('#query').value = '';
    $('#total').textContent = '差分 ' + number(totals.diff) + ' 件 / 全 ' + number(rows.length) + ' 宛先' + (!keys.length ? '（宛先のみ）' : '');
    $('#intro').hidden = true;
    $('#tools').hidden = $('#filters').hidden = false;
    const filters = $('#filters');
    filters.replaceChildren();
    for (const [key, label] of Object.entries({diff: '差分', ...Routes.labels, all: 'すべて'})) {
      const button = element('button', key, label);
      button.dataset.filter = key;
      button.append(element('span', 'count', number(totals[key])));
      button.addEventListener('click', () => { filter = key; applyFilter(); });
      filters.append(button);
    }
    filters.scrollLeft = 0;
    applyFilter();
  }
  checks.forEach(c => c.addEventListener('change', () => { if (parsed) compute(); }));
  $('#query').addEventListener('input', applyFilter);
  $('#order').addEventListener('click', () => { descending = !descending; applyFilter(); });
  function applyFilter() {
    const q = $('#query').value.toLowerCase().trim();
    for (const btn of $('#filters').children) btn.setAttribute('aria-pressed', btn.dataset.filter === filter);
    visible = rows.filter(r => {
      if (filter === 'diff' ? r.kind === 'same' : filter !== 'all' && filter !== r.kind) return false;
      if (!q) return true;
      if (r.net.cidr.toLowerCase().includes(q) || r.scope.toLowerCase().includes(q)) return true;
      return [...r.before, ...r.after].some(p => Object.keys(Routes.fields).some(k => p[k].toLowerCase().includes(q)));
    });
    if (descending) visible.reverse();
    $('#prefix-sort').setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    page = 0;
    render();
  }
  function routeCell(group, key, title) {
    const td = element('td', 'route-cell');
    td.dataset.title = title;
    if (!group[key].length) td.append(element('span', 'dash', '—'));
    const changed = key === 'before' ? group.oldPaths : group.newPaths;
    const unique = new Set();
    for (const route of group[key]) {
      const fingerprint = JSON.stringify(Object.keys(Routes.fields).map(k => route[k]));
      if (unique.has(fingerprint)) continue;
      unique.add(fingerprint);
      const path = element('div', 'path ' + key);
      const mark = changed?.includes(route);
      for (const [k, name] of Object.entries(Routes.fields)) {
        if (!route[k] && !(group.changed.includes(k) && mark)) continue;
        const value = element('span', k, route[k] || '—');
        if (!path.children.length) value.classList.add('first');
        value.title = name;
        if (mark && (!group.changed.length || group.changed.includes(k))) value.classList.add('highlight');
        path.append(value);
      }
      if (!path.children.length) path.append(element('span', 'dash', '宛先のみ'));
      td.append(path);
    }
    return td;
  }
  function detailRow(group) {
    const tr = element('tr', 'detail'), td = element('td');
    td.colSpan = 5;
    if (group.kind === 'changed') {
      td.append(element('p', '', '変更項目　' + (group.changed.map(k => Routes.fields[k]).join('、') || '経路の組み合わせ')));
    }
    const cols = element('div', 'detail-grid');
    [group.before, group.after].forEach((paths, i) => {
      const column = element('div');
      column.append(element('strong', '', names[i] + 'の原文'));
      if (!paths.length) column.append(element('pre', '', '該当経路なし'));
      for (const r of paths) column.append(element('pre', '', (r.line ? r.line + ' 行目\n' : '') + r.raw));
      cols.append(column);
    });
    td.append(cols);
    tr.append(td);
    return tr;
  }
  function rowView(r) {
    const tr = element('tr', 'result-row ' + r.kind);
    const kind = element('td'), destination = element('td','prefix', r.net.cidr);
    kind.append(element('span', 'tag', Routes.labels[r.kind]));
    if (r.scope) destination.append(element('span', 'scope', '表 ' + r.scope));
    const more = element('td'), button = element('button','plain more');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', r.net.cidr + ' の詳細');
    const icon = $('#order .icon').cloneNode(true);
    icon.firstElementChild.setAttribute('href', '#i-next');
    button.append(icon);
    more.append(button);
    tr.append(kind, destination, routeCell(r, 'before', names[0]), routeCell(r, 'after', names[1]), more);
    tr.addEventListener('click', e => {
      if (!button.contains(e.target) && !window.getSelection().isCollapsed) return;
      const open = tr.classList.toggle('expanded');
      button.setAttribute('aria-expanded', open);
      if (open) tr.after(detailRow(r));
      else tr.nextElementSibling.remove();
    });
    return tr;
  }
  function render() {
    const start = page * pageSize, end = Math.min(start + pageSize, visible.length);
    const empty = !visible.length;
    $('#grid').hidden = $('#save').disabled = empty;
    $('#no-rows').hidden = !empty;
    $('#pages').hidden = visible.length <= pageSize;
    $('#prev').disabled = !page;
    $('#next').disabled = end >= visible.length;
    $('#page-info').textContent = number(start + 1) + '–' + number(end) + ' / ' + number(visible.length) + ' 件';
    $('#rows').replaceChildren(...visible.slice(start, end).map(rowView));
    if (empty) {
      const match = filter === 'diff' && !$('#query').value.trim();
      const partial = !$('#warnings').hidden;
      const title = match ? (partial ? '読み取れた経路に差分はありません' : '差分はありません') : '該当する経路はありません';
      const hint = match ? (partial ? '要確認の内容を確認してください。' : '「すべて」で比較した経路を確認できます。') : '絞り込み条件を変更してください。';
      $('#no-rows').replaceChildren(element('strong', '', title), element('span', '', hint));
    }
  }
  for (const [id, delta] of [['#prev',-1],['#next',1]]) {
    $(id).addEventListener('click', () => {
      page += delta;
      render();
      $('#filters').scrollIntoView({block: 'start'});
    });
  }
  $('#save').addEventListener('click', () => {
    if (!visible.length) return;
    const url = URL.createObjectURL(new Blob([Routes.csv(visible)], {type: 'text/csv;charset=utf-8'}));
    const link = element('a');
    link.href = url;
    link.download = 'keiro-kurabe-' + filter + '.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  invalidate();
})();
