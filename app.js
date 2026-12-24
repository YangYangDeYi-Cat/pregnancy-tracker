/* 产检记录 —— 页面逻辑。依赖 core.js（window.PT）。 */
(function () {
  'use strict';
  var PT = window.PT;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var LS = { vault: 'pt.vault', cfg: 'pt.cfg', pass: 'pt.pass', share: 'pt.share' };
  var API = 'https://api.gitcode.com/api/v5';
  var DATA_PATH = 'data/vault.json';
  var PHOTO_DIR = 'data/photos/';
  var SHARE_DEFAULT = { ga: true, curve: true, next: true, count: false };

  var S = {
    data: null, key: null, salt: null, pass: '', cfg: {}, demo: false,
    sync: 'local', syncMsg: '', edit: null, editId: null, isNew: false, prefill: null,
    newPhotos: {}, ghPhotos: {}, photos: {}
  };
  var route = { name: 'home', id: null };

  /* ---------- 小工具 ---------- */

  var toastTimer;
  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2800);
  }
  function profile() { return (S.data && S.data.profile) || {}; }
  function gaToday() { var p = profile(); return p.edd ? PT.gaOn(PT.today(), p.edd) : null; }
  /* 2026 年 12 月 24 日起，网页只用于查看：所有修改都通过 GitHub 仓库进行，网页里不再提供编辑入口 */
  function isOwner() { return false; }
  function canSync() { return !S.demo && S.cfg.role === 'owner' && !!(S.cfg.token && S.cfg.owner && S.cfg.repo); }
  /* GitHub：网页所在的公开仓库。加密后的记录放在这里，家人不用令牌就能读取 */
  function gh() { return S.cfg.gh && typeof S.cfg.gh === 'object' ? S.cfg.gh : {}; }
  function canSyncGH() { return !S.demo && S.cfg.role === 'owner' && !!(gh().token && gh().owner && gh().repo); }
  function canAnySync() { return canSync() || canSyncGH(); }
  function loadCfg() { try { S.cfg = JSON.parse(localStorage.getItem(LS.cfg) || '{}') || {}; } catch (e) { S.cfg = {}; } }
  function saveCfg() { localStorage.setItem(LS.cfg, JSON.stringify(S.cfg)); }

  function setSync(state, msg) {
    S.sync = state; S.syncMsg = msg || '';
    var el = $('#sync');
    if (!el) return;
    el.textContent = syncText();
    el.classList.toggle('err', state === 'error');
  }
  function syncText() {
    if (S.demo) return '示例数据';
    if (!isOwner()) return '只读查看';
    if (!canAnySync()) return '仅保存在本机';
    return { local: '有改动未同步', syncing: '同步中…', synced: '已同步', error: '同步失败' + (S.syncMsg ? '：' + S.syncMsg : '') }[S.sync] || '';
  }

  /* 建议增重范围用的是哪一档：优先用用户填的范围，其次按身高和孕前体重算；
   * 没填身高时先按“正常体重”一档显示（assumed 为 true），页面上会说明 */
  function gainRef() {
    var p = profile(), pre = Number(p.preWeightKg);
    if (!(pre > 0)) return { row: null, custom: null, assumed: false };
    var custom = p.gainLow !== '' && p.gainLow != null && p.gainHigh !== '' && p.gainHigh != null ? { low: p.gainLow, high: p.gainHigh } : null;
    if (custom) return { row: null, custom: custom, assumed: false };
    if (Number(p.heightCm) > 0) return { row: PT.gainTable(PT.calcBmi(pre, p.heightCm)), custom: null, assumed: false };
    return { row: PT.GAIN_TABLE[1], custom: null, assumed: true };
  }

  /** 某条体重记录相对孕前的变化和参考范围 */
  function weightInfo(w) {
    var p = profile(), pre = Number(p.preWeightKg), edd = p.edd;
    var out = { gain: null, range: null, status: '', text: '' };
    if (!(pre > 0)) return out;
    out.gain = Math.round((w.kg - pre) * 10) / 10;
    var ref = gainRef();
    var ga = edd ? PT.gaOn(w.date, edd) : null;
    out.range = ga ? PT.gainRangeAt(ga.total / 7, ref.row, ref.custom) : null;
    out.status = PT.gainStatus(out.gain, out.range);
    var sign = out.gain > 0 ? '+' : '';
    out.text = '（比孕前 ' + sign + out.gain + ' kg' + (out.status === 'ok' ? '，在参考范围内' : out.status === 'low' ? '，低于参考范围' : out.status === 'high' ? '，高于参考范围' : '') + '）';
    return out;
  }
  function findVisit(id) { return S.data.visits.filter(function (v) { return v.id === id; })[0] || null; }
  /* 产检类型，只用于在列表里标注这一次是什么检查 */
  var VISIT_KINDS = ['常规产检', '建档与首次检查', 'NT 检查', '早期唐氏筛查', '唐氏筛查', '无创 DNA', '大排畸', '糖耐量试验', '普通超声', '心脏超声', '孕晚期超声', 'B 族链球菌筛查', '其他'];
  function splitItems(s) {
    return String(s || '').split(/[、，,；;/\s]+/).map(function (x) { return x.trim(); }).filter(function (x) { return x; });
  }

  /* ---------- 路由与渲染 ---------- */

  function parseRoute() {
    var h = (location.hash || '#home').slice(1).split('/');
    var name = h[0] || 'home';
    if (['home', 'visits', 'visit', 'weights', 'plan', 'share', 'settings'].indexOf(name) < 0) name = 'home';
    if (name !== 'visit') { S.edit = null; S.editId = null; S.isNew = false; }
    route.name = name; route.id = h[1] ? decodeURIComponent(h[1]) : null;
    render();
  }

  function render() {
    if (!S.data) return;
    var titles = { home: '产检记录', visits: '产检记录', visit: S.isNew ? '新增产检' : '产检详情', weights: '体重变化', plan: '产检安排', share: '分享给家人', settings: '我的' };
    $('#page-title').textContent = titles[route.name] || '产检记录';
    $$('#tabbar button').forEach(function (b) {
      var g = b.getAttribute('data-go');
      b.classList.toggle('on', g === route.name || (route.name === 'visit' && g === 'visits'));
    });
    var fn = { home: renderHome, visits: renderVisits, visit: renderVisit, weights: renderWeights, plan: renderPlan, share: renderShare, settings: renderSettings }[route.name];
    $('#main').innerHTML = fn ? fn() : renderHome();
    setSync(S.sync, S.syncMsg);
    afterRender();
  }

  function visitItem(v) {
    var p = profile(), ga = p.edd ? PT.gaOn(v.date, p.edd) : null;
    var names = v.items.filter(function (i) { return i.name; }).map(function (i) {
      var s = i.name + (i.value !== '' && i.value != null ? ' ' + i.value + (i.unit || '') : '');
      if (i.note) s += '（' + (i.note.length > 24 ? i.note.slice(0, 24) + '…' : i.note) + '）';
      return s;
    });
    return '<a class="list-item" href="#visit/' + encodeURIComponent(v.id) + '"><div class="t">' + v.date +
      (v.kind ? ' <span class="badge ok">' + esc(v.kind) + '</span>' : '') +
      (ga ? ' <span class="badge">' + PT.gaLabel(ga) + '</span>' : '') +
      (v.source === 'screenshot' ? '<span class="badge">医院截图整理</span>' : '') + '</div><div class="s">' +
      (names.length ? esc(names.slice(0, 4).join('、') + (names.length > 4 ? ' 等 ' + names.length + ' 项' : '')) : '未填写检查项目') + '</div></a>';
  }

  function renderHome() {
    var p = profile(), today = PT.today(), ga = gaToday();
    var hero = p.edd
      ? '<h1>' + PT.gaLabel(ga) + '</h1><p>距预产期 ' + PT.diffDays(today, p.edd) + ' 天（' + p.edd + '）</p>'
      : '<h1>欢迎使用</h1><p>在“我的”里填写预产期，就能看到孕周</p>';
    var nv = PT.nextVisit(S.data), next;
    if (nv) {
      var d = PT.diffDays(today, nv.nextDate);
      var when = d < 0 ? '已过去 ' + (-d) + ' 天' : d === 0 ? '就是今天' : '还有 ' + d + ' 天';
      var gaN = p.edd ? PT.gaOn(nv.nextDate, p.edd) : null;
      next = '<div class="big">' + nv.nextDate + ' <span class="badge' + (d < 0 ? ' high' : ' ok') + '">' + when + '</span></div>' +
        '<div class="muted">' + (gaN ? PT.gaLabel(gaN) : '') + (nv.nextItems ? (gaN ? ' · ' : '') + esc(nv.nextItems) : '') + '</div>';
    } else {
      next = '<div class="muted">还没有安排。记录产检时可以填写下次时间。</div>';
    }
    var ws = S.data.weights, last = ws[ws.length - 1];
    var recent = S.data.visits.slice(-3).reverse();
    return '' +
      '<section class="card hero">' + hero + '</section>' +
      '<section class="card"><h2>下次产检</h2>' + next +
      '<div class="actions" data-edit>' + (nv ? '<button class="ghost" data-act="visit-from-next">记录这次产检</button>' : '') +
      '<button data-act="visit-new">新增产检记录</button></div></section>' +
      '<section class="card" data-edit><h2>记体重</h2><form data-form="weight"><div class="row">' +
      '<input type="date" name="date" value="' + today + '" required aria-label="日期">' +
      '<input type="number" name="kg" step="0.1" inputmode="decimal" placeholder="体重（kg）" required aria-label="体重"></div>' +
      '<button class="ghost" style="width:100%;margin-top:10px">保存体重</button></form>' +
      (last ? '<p class="hint">最近一次：' + last.date + ' · ' + last.kg + ' kg' + weightInfo(last).text + '</p>' : '<p class="hint">还没有体重记录。</p>') +
      '</section>' +
      '<section class="card"><h2>体重变化<button class="link" data-go="weights" style="float:right">详情</button></h2><canvas data-chart="150" height="150"></canvas></section>' +
      '<section class="card"><h2>最近产检<button class="link" data-go="visits" style="float:right">全部</button></h2>' +
      (recent.length ? recent.map(visitItem).join('') : '<div class="muted">还没有产检记录。</div>') + '</section>';
  }

  function renderVisits() {
    var list = S.data.visits.slice().reverse();
    return '<section class="card" data-edit><button style="width:100%" data-act="visit-new">+ 新增产检记录</button></section>' +
      '<section class="card"><h2>全部记录（' + list.length + ' 次）</h2>' +
      (list.length ? list.map(visitItem).join('') : '<div class="muted">还没有产检记录。</div>') + '</section>';
  }

  function itemRow(it, i) {
    var flag = PT.itemFlag(it);
    var badge = flag ? '<span class="badge ' + flag + '">' + (flag === 'ok' ? '在范围内' : flag === 'low' ? '低于参考' : '高于参考') + '</span>' : '';
    function f(k) { return 'data-f="item.' + i + '.' + k + '"'; }
    /* 没有参考范围的项目不显示空白的参考输入框，只留一个“参考范围”的链接 */
    var hasRef = (it.low !== '' && it.low != null) || (it.high !== '' && it.high != null);
    var refOpen = S.refOpen && S.refOpen[i];
    var refHtml = (hasRef || refOpen)
      ? '参考 <input ' + f('low') + ' inputmode="decimal" placeholder="下限" value="' + esc(it.low) + '"> – ' +
        '<input ' + f('high') + ' inputmode="decimal" placeholder="上限" value="' + esc(it.high) + '">'
      : (isOwner() ? '<button type="button" class="link" data-act="ref-add" data-i="' + i + '" style="padding:0;font-size:13px">+ 参考范围</button>' : '');
    return '<div class="item">' +
      '<input ' + f('name') + ' list="item-names" placeholder="项目" value="' + esc(it.name) + '">' +
      '<input ' + f('value') + ' inputmode="decimal" placeholder="结果" value="' + esc(it.value) + '">' +
      '<input ' + f('unit') + ' placeholder="单位" value="' + esc(it.unit) + '">' +
      '<input class="note" ' + f('note') + ' placeholder="说明（可选），例如：低风险" value="' + esc(it.note) + '">' +
      '<div class="ref">' + refHtml + badge +
      '<button type="button" data-act="item-del" data-i="' + i + '" aria-label="删除这一项">×</button></div></div>';
  }

  function chipsHtml() {
    var p = profile(), ga = p.edd ? PT.gaOn(S.edit.date, p.edd) : null;
    var have = {};
    S.edit.items.forEach(function (i) { have[i.name] = true; });
    var rec = PT.recommendedItems(ga ? ga.total / 7 : NaN).filter(function (n) { return !have[n]; });
    var names = Object.keys(PT.ITEM_DEFAULTS);
    return '<div class="chips" id="chips">' +
      (ga ? '<span class="muted" style="width:100%;font-size:13px">' + PT.gaLabel(ga) + ' 常做：</span>' : '') +
      (rec.length ? rec.map(function (n) { return '<button type="button" class="chip" data-act="chip-add" data-name="' + esc(n) + '">' + esc(n) + '</button>'; }).join('') : '<span class="muted" style="font-size:13px">这一周没有推荐的常见项目</span>') +
      '</div><datalist id="item-names">' + names.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>';
  }

  function photosHtml() {
    return S.edit.photos.map(function (ph) {
      return '<div class="ph" data-id="' + esc(ph.id) + '"><img alt="报告照片">' +
        (isOwner() ? '<button class="del" data-act="photo-del" data-id="' + esc(ph.id) + '" aria-label="删除照片">×</button>' : '') + '</div>';
    }).join('');
  }

  function renderVisit() {
    if (!S.edit || S.editId !== route.id) {
      if (route.id === 'new') {
        S.edit = PT.newVisit();
        if (S.prefill) {
          if (PT.parseDate(S.prefill.date)) S.edit.date = S.prefill.date;
          S.prefill.items.forEach(function (n) { S.edit.items.push(PT.newItem(n)); });
          S.prefill = null;
        }
        S.isNew = true;
      } else {
        var v = findVisit(route.id);
        if (!v) { setTimeout(function () { location.hash = '#visits'; }, 0); return renderVisits(); }
        S.edit = JSON.parse(JSON.stringify(v));
        S.isNew = false;
      }
      S.editId = route.id;
    }
    var e = S.edit;
    return '<form data-form="visit">' +
      '<section class="card"><div class="field"><label>产检日期</label><input type="date" data-f="date" value="' + esc(e.date) + '" required></div>' +
      '<div class="field"><label>检查类型</label><select data-f="kind">' +
      VISIT_KINDS.map(function (k) { var kv = k === '常规产检' ? '' : k; return '<option value="' + esc(kv) + '"' + ((e.kind || '') === kv ? ' selected' : '') + '>' + esc(k) + '</option>'; }).join('') +
      '</select></div>' +
      '<div class="row"><div class="field"><label>医院</label><input data-f="hospital" list="hospitals" value="' + esc(e.hospital || profile().hospital || '') + '"></div>' +
      '<div class="field"><label>医生</label><input data-f="doctor" value="' + esc(e.doctor) + '"></div></div>' +
      '<datalist id="hospitals"><option value="北京海淀妇幼"></datalist></section>' +
      '<section class="card"><h2>检查项目<span class="muted">点标签可快速添加</span></h2><div id="chips-wrap">' + chipsHtml() + '</div>' +
      '<div class="items" id="items">' + e.items.map(itemRow).join('') + '</div>' +
      (isOwner() ? '<button type="button" class="plain" data-act="item-add" style="width:100%">+ 添加一项</button>' : '') + '</section>' +
      '<section class="card"><h2>结果分析</h2><div class="field"><label>医生说明</label><textarea data-f="noteDoctor" placeholder="医生怎么说的">' + esc(e.noteDoctor) + '</textarea></div>' +
      '<div class="field"><label>我的理解和疑问</label><textarea data-f="noteSelf" placeholder="自己记的要点，复诊时想问的问题">' + esc(e.noteSelf) + '</textarea></div></section>' +
      '<section class="card"><h2>下次产检</h2><div class="field"><label>日期</label><input type="date" data-f="nextDate" value="' + esc(e.nextDate) + '"></div>' +
      '<div class="field"><label>要做的项目</label><input data-f="nextItems" value="' + esc(e.nextItems) + '" placeholder="例如：糖耐量试验（空腹）"></div></section>' +
      '<section class="card" data-edit><h2>报告照片</h2><div class="photos" id="photos">' + photosHtml() + '</div>' +
      '<button type="button" class="plain" data-act="photo-add" style="width:100%">+ 拍照或选择照片</button></section>' +
      '<section class="card muted">来源：' + (e.source === 'screenshot' ? '从医院截图整理' : '手动录入') + '</section>' +
      (isOwner() ? '<div class="actions" style="margin-bottom:16px"><button type="submit">保存</button>' +
        (S.isNew ? '' : '<button type="button" class="danger" data-act="visit-del">删除</button>') + '</div>' : '') +
      '</form>';
  }

  function renderWeights() {
    var list = S.data.weights.slice().reverse();
    var ref = gainRef(), gaT = gaToday(), weightNote = '';
    if (ref.row || ref.custom) {
      var now = gaT && gaT.total >= 0 ? PT.gainRangeAt(gaT.total / 7, ref.row, ref.custom) : null;
      var last = S.data.weights.length ? S.data.weights[S.data.weights.length - 1] : null;
      weightNote = '<p class="hint" style="margin:8px 0 0">粉色区域是建议增重范围，两条虚线是上限和下限。' +
        (now ? '本周建议增重 ' + now[0].toFixed(1) + '～' + now[1].toFixed(1) + ' kg。' : '') +
        (last && last.kg > Number(profile().preWeightKg) ? '最近一次（' + last.date + '）比孕前增加 ' + (Math.round((last.kg - Number(profile().preWeightKg)) * 10) / 10) + ' kg。' : '') +
        (ref.assumed ? '还没有填写身高，暂按孕前体重“正常”一档显示；在“我的”里填写身高后会更准确。' : '') + '</p>';
    }
    return '<section class="card" data-edit><h2>记体重</h2><form data-form="weight"><div class="row">' +
      '<input type="date" name="date" value="' + PT.today() + '" required aria-label="日期">' +
      '<input type="number" name="kg" step="0.1" inputmode="decimal" placeholder="体重（kg）" required aria-label="体重"></div>' +
      '<button class="ghost" style="width:100%;margin-top:10px">保存体重</button></form></section>' +
      '<section class="card"><h2>体重变化</h2><canvas data-chart="240" height="240"></canvas>' + weightNote +
      (profile().edd && Number(profile().preWeightKg) > 0 ? '' : '<p class="hint">在“我的”里填写预产期和孕前体重后，会显示建议增重范围。</p>') + '</section>' +
      stepCards() +
      '<section class="card"><h2>记录（' + list.length + ' 条）</h2>' +
      (list.length ? list.map(function (w) {
        var info = weightInfo(w), ga = profile().edd ? PT.gaOn(w.date, profile().edd) : null;
        return '<div class="list-item"><div class="t">' + w.date + ' <span class="badge' + (info.status ? ' ' + info.status : '') + '">' +
          (ga && ga.total >= 0 ? PT.gaLabel(ga) : '') + '</span>' + (isOwner() ? '<button class="link" data-act="weight-del" data-date="' + w.date + '" style="float:right;color:var(--high)">删除</button>' : '') + '</div>' +
          '<div class="s">' + w.kg + ' kg' + esc(info.text) + (w.note ? ' · ' + esc(w.note) : '') + '</div></div>';
      }).join('') : '<div class="muted">还没有体重记录。</div>') + '</section>';
  }

  /* 每日步数：最近两周的柱状图和全部记录 */
  function stepCards() {
    var all = S.data.steps || [];
    if (!all.length) return '';
    var last14 = all.slice(-14), last7 = all.slice(-7);
    var avg7 = Math.round(last7.reduce(function (a, s) { return a + s.steps; }, 0) / last7.length);
    var avg14 = Math.round(last14.reduce(function (a, s) { return a + s.steps; }, 0) / last14.length);
    return '<section class="card"><h2>每日步数</h2><canvas data-steps="170" height="170"></canvas>' +
      '<p class="hint" style="margin:8px 0 0">最近 7 天平均 ' + avg7.toLocaleString('en-US') + ' 步/天，最近 ' + last14.length + ' 天平均 ' + avg14.toLocaleString('en-US') + ' 步/天。图里是最近 ' + last14.length + ' 天。</p></section>' +
      '<section class="card"><h2>步数记录（' + all.length + ' 条）</h2>' +
      all.slice().reverse().map(function (s) {
        var ga = profile().edd ? PT.gaOn(s.date, profile().edd) : null;
        return '<div class="list-item"><div class="t">' + s.date + (ga && ga.total >= 0 ? ' <span class="badge">' + PT.gaLabel(ga) + '</span>' : '') + '</div>' +
          '<div class="s">' + s.steps.toLocaleString('en-US') + ' 步</div></div>';
      }).join('') + '</section>';
  }

  function drawSteps(canvas, o) {
    var W = o.w, H = o.h, k = o.k;
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    var all = (S.data.steps || []).slice(-14);
    if (!all.length) return;
    var max = Math.max(1000, Math.max.apply(null, all.map(function (s) { return s.steps; }))) * 1.18;
    var padB = 18 * k, padT = 14 * k, gap = 6 * k, bw = (W - gap * (all.length - 1)) / all.length;
    ctx.font = (10 * k) + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    all.forEach(function (s, i) {
      var x = i * (bw + gap), h = (H - padB - padT) * s.steps / max, y = H - padB - h;
      ctx.fillStyle = '#c94f7c';
      ctx.fillRect(x, y, bw, h);
      ctx.fillStyle = '#737a87'; ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(s.steps >= 1000 ? (Math.round(s.steps / 100) / 10) + 'k' : String(s.steps), x + bw / 2, y - 2 * k);
      if (all.length <= 8 || i % 2 === 1 || i === all.length - 1) {
        ctx.textBaseline = 'top';
        ctx.textAlign = i === all.length - 1 && all.length > 8 ? 'right' : 'center';
        ctx.fillText(s.date.slice(5), i === all.length - 1 && all.length > 8 ? x + bw : x + bw / 2, H - padB + 4 * k);
      }
    });
  }

  /* 产检安排：把按孕周排列的安排表和已有记录对照，标出已做、已预约、待做 */
  function renderPlan() {
    var today = PT.today();
    var list = PT.planStatus(profile(), S.data.visits, today);
    var LABEL = { done: '已做', booked: '已预约', todo: '待做', missed: '记录里还没有', nodate: '无法推算日期' };
    var CLASS = { done: 'ok', booked: 'ok', todo: '', missed: 'high', nodate: 'high' };
    var next = list.filter(function (s) { return s.next; })[0];
    var doneCount = list.filter(function (s) { return s.status === 'done'; }).length;
    return '<section class="card"><h2>产检安排</h2>' +
      (next ? '<div class="big">' + next.date + ' <span class="badge ok">孕 ' + next.week + ' 周 + 2 天</span></div><div class="muted">' + esc(next.items) + '</div>' : '<div class="muted">以后的安排请以医生预约为准。</div>') +
      '<p class="hint" style="margin:10px 0 0">已做 ' + doneCount + ' 次，共 ' + list.length + ' 次安排。日期按预产期或末次月经推算；这份安排整理自别人的产检记录，你的实际情况以医生预约为准。</p></section>' +
      '<section class="card"><h2>全部安排</h2>' +
      '<p class="hint" style="margin-top:0">已做的显示实际检查的日期和当天的孕周；还没有做的显示按预产期推算的时间。</p>' +
      list.map(function (s) {
        // 已做的：显示实际产检日期和当天的孕周；没做的：显示推算的日期和安排表里的孕周
        var shownDate = s.status === 'done' ? s.matched : s.status === 'booked' ? s.booked : s.date;
        var gaReal = (s.status === 'done' || s.status === 'booked') && profile().edd ? PT.gaOn(shownDate, profile().edd) : null;
        var weekText = gaReal && gaReal.total >= 0 ? PT.gaLabel(gaReal) : '孕 ' + s.week + ' 周 + 2 天';
        return '<div class="list-item"><div class="t">' + (shownDate || '日期未定') +
          (s.status === 'done' || s.status === 'booked' ? '' : s.date ? ' <span class="muted">（预计）</span>' : '') +
          ' <span class="badge">' + weekText + '</span>' +
          '<span class="badge ' + (CLASS[s.status] || '') + '">' + LABEL[s.status] + (s.next ? ' · 下一次' : '') + '</span></div>' +
          '<div class="s">' + esc(s.items) + '</div></div>';
      }).join('') + '</section>';
  }

  function renderShare() {
    var o = shareOpts();
    return '<section class="card"><h2>选择给家人看的内容</h2>' +
      '<label class="check"><input type="checkbox" data-share="ga"' + (o.ga ? ' checked' : '') + '>孕周和预产期</label>' +
      '<label class="check"><input type="checkbox" data-share="next"' + (o.next ? ' checked' : '') + '>下次产检时间</label>' +
      '<label class="check"><input type="checkbox" data-share="curve"' + (o.curve ? ' checked' : '') + '>体重变化曲线</label>' +
      '<label class="check"><input type="checkbox" data-share="count"' + (o.count ? ' checked' : '') + '>产检次数</label>' +
      '<div class="actions"><button data-act="share-gen">生成分享图</button></div>' +
      '<p class="hint">图片里不包含医院、医生、检查结果和备注。生成后长按图片保存，再发给家人。</p></section>' +
      '<section class="card share-preview" id="share-preview" hidden><img id="share-img" alt="分享图"><p class="hint" id="share-tip"></p></section>';
  }

  function renderSettings() {
    var p = profile(), c = S.cfg;
    function v(x) { return esc(x == null ? '' : x); }
    var bmi = Number(p.preWeightKg) > 0 && Number(p.heightCm) > 0 ? PT.gainTable(PT.calcBmi(p.preWeightKg, p.heightCm)) : null;
    return '<section class="card"><h2>我的档案</h2><form data-form="profile">' +
      '<div class="row"><div class="field"><label>预产期</label><input type="date" name="edd" value="' + v(p.edd) + '"></div>' +
      '<div class="field"><label>末次月经</label><input type="date" name="lmp" value="' + v(p.lmp) + '"></div></div>' +
      '<p class="hint" style="margin:0 0 12px">两个日期填一个即可，另一个会自动换算。</p>' +
      '<div class="row"><div class="field"><label>身高（cm）</label><input type="number" name="heightCm" inputmode="decimal" value="' + v(p.heightCm) + '"></div>' +
      '<div class="field"><label>孕前体重（kg）</label><input type="number" name="preWeightKg" step="0.1" inputmode="decimal" value="' + v(p.preWeightKg) + '"></div></div>' +
      '<div class="field"><label>建议增重范围（kg）<span class="muted">' + (bmi ? '留空则按孕前体重指数（' + bmi.label + '）自动取 ' + bmi.total[0] + '～' + bmi.total[1] : '留空则自动计算') + '</span></label>' +
      '<div class="row"><input type="number" name="gainLow" step="0.1" inputmode="decimal" placeholder="下限" value="' + v(p.gainLow) + '">' +
      '<input type="number" name="gainHigh" step="0.1" inputmode="decimal" placeholder="上限" value="' + v(p.gainHigh) + '"></div></div>' +
      '<div class="row"><div class="field"><label>医院</label><input name="hospital" list="hospitals" value="' + v(p.hospital) + '"></div>' +
      '<div class="field"><label>医生</label><input name="doctor" value="' + v(p.doctor) + '"></div></div>' +
      '<datalist id="hospitals"><option value="北京海淀妇幼"></datalist>' +
      (isOwner() ? '<div class="actions"><button type="submit">保存档案</button></div>' : '') +
      '</form><p class="hint">增重范围参考《妊娠期妇女体重增长推荐值标准》，具体以医生建议为准。</p></section>' +
      (isOwner() ? '<section class="card"><h2>同步到 GitHub（家人查看用）</h2><form data-form="syncgh">' +
      '<div class="row"><div class="field"><label>用户名</label><input name="owner" autocomplete="off" autocapitalize="off" placeholder="YangYangDeYi-Cat" value="' + v(gh().owner) + '"></div>' +
      '<div class="field"><label>仓库名</label><input name="repo" autocomplete="off" autocapitalize="off" placeholder="pregnancy-tracker" value="' + v(gh().repo) + '"></div></div>' +
      '<div class="field"><label>访问令牌</label><input name="token" type="password" autocomplete="off" value="' + v(gh().token) + '"></div>' +
      '<div class="actions"><button type="submit">保存并同步</button></div></form>' +
      '<p class="hint">同步后，加密过的记录会放到网页所在的公开仓库里，家人打开网址、输入密码就能查看。仓库里只有密文，没有密码就解不开，所以密码要足够长、不容易被猜到。令牌只保存在这台设备的浏览器里。</p></section>' +
      '<section class="card"><h2>备份到 GitCode 仓库（可选）</h2><form data-form="sync">' +
      '<div class="row"><div class="field"><label>用户名</label><input name="owner" autocomplete="off" autocapitalize="off" value="' + v(c.owner) + '"></div>' +
      '<div class="field"><label>仓库名</label><input name="repo" autocomplete="off" autocapitalize="off" value="' + v(c.repo) + '"></div></div>' +
      '<div class="field"><label>分支</label><input name="branch" autocomplete="off" autocapitalize="off" placeholder="master" value="' + v(c.branch) + '"></div>' +
      '<div class="field"><label>访问令牌</label><input name="token" type="password" autocomplete="off" value="' + v(c.token) + '"></div>' +
      '<div class="actions"><button type="submit">保存并同步</button><button type="button" class="plain" data-act="pull">拉取最新</button></div></form>' +
      '<p class="hint">填写后，每次同步时会另外备份一份到这个私密仓库。令牌只保存在这台设备的浏览器里，不要发给别人。</p></section>' +
      '<section class="card"><h2>数据</h2><div class="actions"><button class="plain" data-act="export">导出备份</button><button class="plain" data-act="import">导入文件</button></div>' +
      '<div class="actions"><button class="plain" data-act="passwd">修改密码</button></div>' +
      '<p class="hint">导出的备份不加密，请只保存在自己的设备里。</p></section>' : '') +
      '<section class="card"><h2>关于这个网页</h2><p class="hint" style="margin:0">网页只用于查看，不能在这里修改。需要补充或更正记录，请把报告发给整理记录的人。</p></section>' +
      '<section class="card"><h2>说明</h2><p class="hint" style="margin:0">参考范围按常见标准设置，不同医院的检验单可能不同，以医生判断为准。本页面只做记录和提示，不能替代医生的诊断。</p></section>' +
      (S.demo ? '<section class="card"><p class="hint" style="margin:0">当前显示的是示例数据，用于预览页面效果。</p></section>' : '');
  }

  function afterRender() {
    var dpr = window.devicePixelRatio || 1;
    $$('canvas[data-chart]').forEach(function (c) {
      drawWeightChart(c, { w: Math.round(c.clientWidth * dpr) || 300, h: Math.round(Number(c.getAttribute('data-chart')) * dpr), k: dpr });
    });
    $$('canvas[data-steps]').forEach(function (c) {
      drawSteps(c, { w: Math.round(c.clientWidth * dpr) || 300, h: Math.round(Number(c.getAttribute('data-steps')) * dpr), k: dpr });
    });
    if (!isOwner()) {
      $$('#main [data-edit]').forEach(function (el) { el.remove(); });
      $$('#main form[data-form="profile"] input').forEach(function (el) { el.disabled = true; });
      $$('#main select[data-f="kind"]').forEach(function (el) { el.disabled = true; });
      $$('#main form[data-form="visit"] input, #main form[data-form="visit"] textarea').forEach(function (el) { el.disabled = true; });
      $$('#main [data-act="item-del"], #main [data-act="photo-add"], #main .chip').forEach(function (el) { el.remove(); });
    }
    if (route.name === 'visit') loadPhotos();
    if (S.demo && route.name === 'share') genShare(); // 示例模式下自动生成，方便预览
  }

  /* ---------- 体重曲线 ---------- */

  function drawWeightChart(canvas, o) {
    var p = profile(), pre = Number(p.preWeightKg), edd = p.edd;
    var W = o.w, H = o.h, k = o.k;
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    var padL = 38 * k, padR = 12 * k, padT = 16 * k, padB = 26 * k;
    var pts = S.data.weights.map(function (w) { return { w: w, ga: edd ? PT.gaOn(w.date, edd) : null }; })
      .filter(function (x) { return x.ga && x.ga.total >= 0 && isFinite(Number(x.w.kg)); });
    var ref = gainRef(), row = ref.row, custom = ref.custom;
    var hasBand = !!(row || custom);
    var hasPre = pre > 0;
    var gains = pts.map(function (x) { return x.w.kg - pre; });
    var top = hasBand ? (custom ? Number(custom.high) : row.total[1]) : 12;
    var yMax = Math.max(top, Math.max.apply(null, gains.concat([0]))) + 2;
    var yMin = Math.min(0, Math.min.apply(null, gains.concat([0]))) - 2;
    function x(week) { return padL + (W - padL - padR) * week / 40; }
    function y(g) { return padT + (H - padT - padB) * (yMax - g) / (yMax - yMin); }

    ctx.lineWidth = 1;
    ctx.font = (11 * k) + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.strokeStyle = '#eceef1';
    ctx.fillStyle = '#737a87';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (var g = Math.ceil(yMin / 5) * 5; g <= yMax; g += 5) {
      ctx.beginPath(); ctx.moveTo(padL, y(g)); ctx.lineTo(W - padR, y(g)); ctx.stroke();
      ctx.fillText(String(g), padL - 6 * k, y(g));
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (var w = 0; w <= 40; w += 4) ctx.fillText(String(w), x(w), H - padB + 6 * k);
    ctx.textAlign = 'left';
    ctx.fillText(hasPre ? '增重 kg' : '体重 kg', 4 * k, 2 * k);
    ctx.textAlign = 'right';
    ctx.fillText('孕周', W - padR, 2 * k);

    if (hasBand && hasPre) {
      ctx.beginPath();
      for (var a = 0; a <= 80; a++) { var r1 = PT.gainRangeAt(a / 2, row, custom); if (a === 0) ctx.moveTo(x(a / 2), y(r1[1])); else ctx.lineTo(x(a / 2), y(r1[1])); }
      for (var b = 80; b >= 0; b--) { var r2 = PT.gainRangeAt(b / 2, row, custom); ctx.lineTo(x(b / 2), y(r2[0])); }
      ctx.closePath();
      ctx.fillStyle = 'rgba(201,79,124,.16)';
      ctx.fill();
      /* 上限和下限各画一条虚线，并写上文字 */
      ctx.strokeStyle = 'rgba(201,79,124,.85)'; ctx.lineWidth = 1.5 * k; ctx.setLineDash([5 * k, 4 * k]);
      [[1, '上限'], [0, '下限']].forEach(function (ln) {
        ctx.beginPath();
        for (var c = 0; c <= 80; c++) { var rr = PT.gainRangeAt(c / 2, row, custom), px = x(c / 2), py = y(rr[ln[0]]); if (c === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); }
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.font = (11 * k) + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = 'rgba(160,45,90,.95)';
      var rl = PT.gainRangeAt(36, row, custom);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom'; ctx.fillText('建议上限', x(39.5), y(rl[1]) - 2 * k);
      ctx.textBaseline = 'top'; ctx.fillText('建议下限', x(39.5), y(rl[0]) + 2 * k);
    }

    var colors = { ok: '#1f9d55', low: '#d97706', high: '#dc2626', '': '#c94f7c' };
    if (!pts.length) {
      ctx.fillStyle = '#737a87'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('记录体重后这里会显示曲线', W / 2, H / 2);
      return;
    }
    var vals = pts.map(function (q) { return hasPre ? q.w.kg - pre : q.w.kg; });
    var vy = hasPre ? y : function (v) { return padT + (H - padT - padB) * (yMax - v) / (yMax - yMin); };
    ctx.strokeStyle = colors['']; ctx.lineWidth = 2 * k;
    ctx.beginPath();
    pts.forEach(function (q, i) { var px = x(q.ga.total / 7), py = vy(vals[i]); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
    ctx.stroke();
    pts.forEach(function (q, i) {
      var info = weightInfo(q.w);
      ctx.beginPath();
      ctx.arc(x(q.ga.total / 7), vy(vals[i]), 3.5 * k, 0, Math.PI * 2);
      ctx.fillStyle = colors[hasBand ? info.status : ''] || colors[''];
      ctx.fill();
    });
    var li = pts.length - 1, lp = pts[li], lx = x(lp.ga.total / 7), ly = vy(vals[li]);
    ctx.fillStyle = '#1f2430';
    ctx.font = 'bold ' + (12 * k) + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = lx > W * 0.75 ? 'right' : 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(lp.w.kg + ' kg', lx, ly - 6 * k);
  }

  /* ---------- 保存与同步 ---------- */

  function apiBase() { return API + '/repos/' + encodeURIComponent(S.cfg.owner) + '/' + encodeURIComponent(S.cfg.repo); }

  /** query: 查询参数对象；tokenInQuery 为 true 时令牌改放在 access_token 参数里（授权头被拒时的备用写法） */
  function apiCall(method, path, body, query, tokenInQuery) {
    var q = Object.assign({}, query || {});
    if (tokenInQuery) q.access_token = S.cfg.token;
    var qs = Object.keys(q).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(q[k]); }).join('&');
    var url = apiBase() + '/contents/' + path.split('/').map(encodeURIComponent).join('/') + (qs ? '?' + qs : '');
    var headers = { 'Content-Type': 'application/json' };
    if (!tokenInQuery) headers.Authorization = 'Bearer ' + S.cfg.token;
    return fetch(url, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined });
  }

  /** 读取仓库里的文件；不存在返回 null */
  async function apiGetFile(path) {
    var ref = { ref: S.cfg.branch || 'master' };
    var r = await apiCall('GET', path, undefined, ref);
    if (r.status === 401) r = await apiCall('GET', path, undefined, ref, true);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var j = await r.json();
    return { sha: j.sha, text: PT.b64decodeText(j.content || '') };
  }

  /** 新建或更新仓库里的文本文件 */
  async function apiPutFile(path, text, message) {
    var cur = await apiGetFile(path);
    var body = { content: PT.b64encodeText(text), message: message, branch: S.cfg.branch || 'master' };
    var r;
    if (cur) { body.sha = cur.sha; r = await apiCall('PUT', path, body); if (r.status === 401) r = await apiCall('PUT', path, body, undefined, true); }
    else { r = await apiCall('POST', path, body); if (r.status === 401) r = await apiCall('POST', path, body, undefined, true); }
    if (!r.ok) {
      var msg = '';
      try { msg = (await r.json()).message || ''; } catch (e) { /* 忽略 */ }
      throw new Error('HTTP ' + r.status + (msg ? ' ' + String(msg).slice(0, 80) : ''));
    }
  }

  async function fetchStatic(path) {
    if (location.protocol === 'file:') return null;
    try {
      /* 网页托管服务会缓存文件约 10 分钟，加一个每次不同的参数，保证读到的是最新的记录 */
      var r = await fetch(path + (path.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), { cache: 'no-store' });
      return r.ok ? await r.text() : null;
    } catch (e) { return null; }
  }

  /* ---------- GitHub 接口 ---------- */

  function ghError(r) {
    if (r.status === 401) return new Error('GitHub 令牌无效或已过期');
    if (r.status === 403) return new Error('GitHub 拒绝了写入（令牌需要勾选 public_repo，或已超出调用次数限制）');
    if (r.status === 404) return new Error('找不到 GitHub 仓库，请检查用户名和仓库名');
    return new Error('GitHub HTTP ' + r.status);
  }
  function ghCall(method, path, body) {
    var g = gh();
    var url = 'https://api.github.com/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo) + '/contents/' + path.split('/').map(encodeURIComponent).join('/');
    return fetch(url, { method: method, headers: { 'Authorization': 'Bearer ' + g.token, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  }
  /** 读取 GitHub 仓库里的文件；不存在返回 null */
  async function ghGetFile(path) {
    var r = await ghCall('GET', path);
    if (r.status === 404) return null;
    if (!r.ok) throw ghError(r);
    var j = await r.json();
    return { sha: j.sha, text: PT.b64decodeText((j.content || '').replace(/\s/g, '')) };
  }
  /** 在 GitHub 仓库里新建或更新一个文本文件 */
  async function ghPutFile(path, text, message) {
    var cur = await ghGetFile(path);
    var body = { message: message, content: PT.b64encodeText(text) };
    if (cur) body.sha = cur.sha;
    var r = await ghCall('PUT', path, body);
    if (!r.ok) throw ghError(r);
  }

  /** 把当前数据加密后保存到本机；配置了仓库时再同步上去（GitHub 供家人查看，GitCode 作为备份） */
  async function persist() {
    S.data = PT.normalize(S.data);
    S.data.updatedAt = new Date().toISOString();
    var env = await PT.encryptWithKey(S.key, JSON.stringify(S.data), S.salt);
    localStorage.setItem(LS.vault, env);
    setSync('local');
    var targets = [];
    if (canSyncGH()) targets.push({ name: 'GitHub', put: ghPutFile, photos: S.ghPhotos });
    if (canSync()) targets.push({ name: 'GitCode', put: apiPutFile, photos: S.newPhotos });
    if (!targets.length) return true;
    setSync('syncing');
    var errs = [];
    for (var t = 0; t < targets.length; t++) {
      var tg = targets[t];
      try {
        await tg.put(DATA_PATH, env, '更新产检记录');
        var ids = Object.keys(tg.photos);
        for (var i = 0; i < ids.length; i++) {
          var id = ids[i];
          await tg.put(PHOTO_DIR + id + '.enc', tg.photos[id], '添加报告照片');
          delete tg.photos[id];
        }
      } catch (e) { errs.push(tg.name + '：' + e.message); }
    }
    if (errs.length) {
      setSync('error', errs.join('；'));
      toast('已保存在本机，但同步失败：' + errs.join('；'));
      return false;
    }
    setSync('synced');
    return true;
  }

  /** 读取仓库里的最新记录；比本机新就替换本机 */
  async function refreshRemote(quiet) {
    if (S.demo) return;
    var env = null;
    try {
      if (canSync()) { var f = await apiGetFile(DATA_PATH); env = f && f.text; }
      else if (canSyncGH()) { var g = await ghGetFile(DATA_PATH); env = g && g.text; }
      else env = await fetchStatic(DATA_PATH);
    } catch (e) { if (!quiet) toast('读取仓库失败：' + e.message); return; }
    if (!env) { if (!quiet && canAnySync()) toast('仓库里还没有记录'); return; }
    var e;
    try { e = JSON.parse(env); } catch (err) { return; }
    if (env === localStorage.getItem(LS.vault)) { if (canAnySync()) setSync('synced'); if (!quiet) toast('已是最新记录'); return; }
    var plain = null;
    try { plain = await PT.decryptWithKey(S.key, e); }
    catch (err) {
      if (!S.pass) return;
      try {
        var k2 = await PT.deriveKey(S.pass, e.salt, e.iter);
        plain = await PT.decryptWithKey(k2, e);
        S.key = k2; S.salt = e.salt;
      } catch (err2) { return; }
    }
    var remote;
    try { remote = PT.normalize(JSON.parse(plain)); } catch (err) { return; }
    if ((remote.updatedAt || '') > (S.data.updatedAt || '')) {
      S.data = remote;
      localStorage.setItem(LS.vault, env);
      toast('已更新为仓库里的最新记录');
      render();
    } else if (canAnySync()) {
      setSync('synced');
    }
  }

  /* ---------- 照片 ---------- */

  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var MAX = 1400, s = Math.min(1, MAX / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('无法读取这张图片')); };
      img.src = url;
    });
  }

  async function getPhoto(id) {
    if (S.photos[id]) return S.photos[id];
    var f = canSync() ? await apiGetFile(PHOTO_DIR + id + '.enc') : canSyncGH() ? await ghGetFile(PHOTO_DIR + id + '.enc') : { text: await fetchStatic(PHOTO_DIR + id + '.enc') };
    var env = f && f.text;
    if (!env) throw new Error('找不到照片');
    S.photos[id] = await PT.decryptWithKey(S.key, env);
    return S.photos[id];
  }
  async function loadPhotos() {
    if (!S.edit) return;
    for (var i = 0; i < S.edit.photos.length; i++) {
      var img = $('#photos .ph[data-id="' + S.edit.photos[i].id + '"] img');
      if (!img || img.src) continue;
      try { img.src = await getPhoto(S.edit.photos[i].id); }
      catch (e) { img.alt = '无法读取'; }
    }
  }

  /* ---------- 分享图 ---------- */

  function shareOpts() {
    try { return Object.assign({}, SHARE_DEFAULT, JSON.parse(localStorage.getItem(LS.share) || '{}')); }
    catch (e) { return Object.assign({}, SHARE_DEFAULT); }
  }

  function genShare() {
    var o = {};
    $$('#main [data-share]').forEach(function (c) { o[c.getAttribute('data-share')] = c.checked; });
    localStorage.setItem(LS.share, JSON.stringify(o));
    var p = profile(), today = PT.today(), ga = gaToday();
    var W = 750, pad = 40, k = 2, y = 0;
    var H = 190 + (o.next && PT.nextVisit(S.data) ? 70 : 0) + (o.count ? 50 : 0) + (o.curve ? 330 : 0) + 70;
    var c = $('#share-canvas') || document.createElement('canvas');
    c.id = 'share-canvas';
    var ctx = c.getContext('2d');
    c.width = W; c.height = H;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#f4e6ec'; ctx.fillRect(0, 0, W, 8);
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#c94f7c'; ctx.font = (15 * k) + 'px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('产检记录', pad, 36);
    ctx.fillStyle = '#1f2430'; ctx.font = 'bold ' + (26 * k) + 'px sans-serif';
    ctx.fillText(o.ga && ga ? PT.gaLabel(ga) : '孕期记录', pad, 98);
    ctx.fillStyle = '#737a87'; ctx.font = (14 * k) + 'px sans-serif';
    if (o.ga && p.edd) ctx.fillText('距预产期 ' + PT.diffDays(today, p.edd) + ' 天 · 预产期 ' + p.edd, pad, 134);
    y = 164;
    ctx.strokeStyle = '#e6e8ec'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(W - pad, y); ctx.stroke();
    y += 40;
    ctx.fillStyle = '#1f2430';
    var nv = PT.nextVisit(S.data);
    if (o.next && nv) {
      var d = PT.diffDays(today, nv.nextDate);
      ctx.fillText('下次产检：' + nv.nextDate + (d >= 0 ? '（' + (d === 0 ? '今天' : '还有 ' + d + ' 天') + '）' : ''), pad, y);
      y += 50;
    }
    if (o.count) { ctx.fillText('已做产检 ' + S.data.visits.length + ' 次', pad, y); y += 50; }
    if (o.curve) {
      ctx.fillText('体重变化', pad, y); y += 14;
      var cc = document.createElement('canvas');
      drawWeightChart(cc, { w: W - pad * 2, h: 280, k: k });
      ctx.drawImage(cc, pad, y);
      y += 300;
    }
    ctx.fillStyle = '#a2a8b3'; ctx.font = (12 * k) + 'px sans-serif';
    ctx.fillText('生成于 ' + today, pad, H - 24);
    $('#share-preview').hidden = false;
    $('#share-img').src = c.toDataURL('image/png');
    $('#share-tip').textContent = '手机上长按图片保存或发送；电脑上可右键另存为。';
  }

  /* ---------- 事件 ---------- */

  document.addEventListener('click', function (e) {
    var go = e.target.closest('[data-go]');
    if (go) { location.hash = '#' + go.getAttribute('data-go'); return; }
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'visit-new') { S.prefill = null; location.hash = '#visit/new'; }
    else if (act === 'visit-from-next') {
      var nv = PT.nextVisit(S.data);
      if (!nv) return;
      S.prefill = { date: nv.nextDate, items: splitItems(nv.nextItems) };
      location.hash = '#visit/new';
    }
    else if (act === 'item-add') { S.edit.items.push(PT.newItem('')); S.refOpen = {}; renderVisitParts(); }
    else if (act === 'ref-add') { S.refOpen = S.refOpen || {}; S.refOpen[Number(el.getAttribute('data-i'))] = true; renderVisitParts(); }
    else if (act === 'item-del') { S.edit.items.splice(Number(el.getAttribute('data-i')), 1); S.refOpen = {}; renderVisitParts(); }
    else if (act === 'chip-add') { S.edit.items.push(PT.newItem(el.getAttribute('data-name'))); S.refOpen = {}; renderVisitParts(); }
    else if (act === 'photo-add') { $('#photo-input').click(); }
    else if (act === 'photo-del') {
      var id = el.getAttribute('data-id');
      S.edit.photos = S.edit.photos.filter(function (p) { return p.id !== id; });
      delete S.newPhotos[id];
      delete S.ghPhotos[id];
      $('#photos').innerHTML = photosHtml();
    }
    else if (act === 'visit-del') {
      if (!confirm('删除这次产检记录？')) return;
      S.data.visits = S.data.visits.filter(function (v) { return v.id !== S.edit.id; });
      persist().then(function () { toast('已删除'); location.hash = '#visits'; });
    }
    else if (act === 'weight-del') {
      var date = el.getAttribute('data-date');
      if (!confirm('删除 ' + date + ' 的体重记录？')) return;
      S.data.weights = S.data.weights.filter(function (w) { return w.date !== date; });
      persist().then(render);
    }
    else if (act === 'share-gen') { genShare(); }
    else if (act === 'export') { exportPlain(); }
    else if (act === 'import') { $('#import-input').click(); }
    else if (act === 'passwd') { changePassword(); }
    else if (act === 'pull') { refreshRemote(false); }
  });

  document.addEventListener('input', function (e) {
    var el = e.target, f = el.getAttribute('data-f');
    if (!f || !S.edit) return;
    var m = /^item\.(\d+)\.(name|value|unit|low|high|note)$/.exec(f);
    if (m) {
      var it = S.edit.items[Number(m[1])];
      if (!it) return;
      it[m[2]] = el.value;
      if (m[2] === 'name') {
        var d = PT.ITEM_DEFAULTS[el.value];
        if (d && it.unit === '' && it.low === '' && it.high === '') {
          it.unit = d.unit || ''; it.low = d.low == null ? '' : d.low; it.high = d.high == null ? '' : d.high;
          renderVisitParts();
        }
      } else if (m[2] !== 'unit' && m[2] !== 'note') {
        var badge = el.closest('.item').querySelector('.ref .badge'), flag = PT.itemFlag(it);
        if (badge) {
          badge.className = 'badge' + (flag ? ' ' + flag : '');
          badge.textContent = flag === 'ok' ? '在范围内' : flag === 'low' ? '低于参考' : flag === 'high' ? '高于参考' : '';
        }
      }
      return;
    }
    if (route.name !== 'visit') return;
    S.edit[f] = el.value;
    if (f === 'date') $('#chips-wrap').innerHTML = chipsHtml();
  });

  document.addEventListener('submit', async function (e) {
    var form = e.target, name = form.getAttribute('data-form');
    if (!name) return;
    e.preventDefault();
    try {
      if (name === 'weight') {
        var date = form.date.value, kg = Number(form.kg.value);
        if (!PT.parseDate(date) || !(kg > 0)) { toast('请填写日期和体重'); return; }
        var old = S.data.weights.filter(function (w) { return w.date === date; })[0];
        if (old && !confirm(date + ' 已有体重记录 ' + old.kg + ' kg，要覆盖吗？')) return;
        S.data.weights = S.data.weights.filter(function (w) { return w.date !== date; });
        S.data.weights.push({ date: date, kg: Math.round(kg * 10) / 10, note: old ? old.note : '' });
        await persist();
        toast('已记录 ' + kg + ' kg');
        render();
      } else if (name === 'visit') {
        await saveVisit();
      } else if (name === 'profile') {
        saveProfile(form);
      } else if (name === 'sync') {
        await saveSync(form);
      } else if (name === 'syncgh') {
        await saveSyncGH(form);
      }
    } catch (err) {
      toast('保存失败：' + err.message);
    }
  });

  function renderVisitParts() {
    $('#chips-wrap').innerHTML = chipsHtml();
    $('#items').innerHTML = S.edit.items.map(itemRow).join('');
  }

  async function saveVisit() {
    var e = S.edit;
    if (!PT.parseDate(e.date)) { toast('请填写产检日期'); return; }
    e.items = PT.cleanItems(e.items);
    var idx = S.data.visits.map(function (v) { return v.id; }).indexOf(e.id);
    if (idx >= 0) S.data.visits[idx] = JSON.parse(JSON.stringify(e)); else S.data.visits.push(JSON.parse(JSON.stringify(e)));
    await persist();
    toast('已保存');
    location.hash = '#visits';
  }

  function saveProfile(form) {
    var p = S.data.profile, old = profile();
    var edd = form.edd.value, lmp = form.lmp.value;
    if (PT.parseDate(edd) && edd !== old.edd) { /* 以预产期为准 */ }
    else if (PT.parseDate(lmp) && lmp !== old.lmp) edd = PT.eddFromLmp(lmp);
    else if (!PT.parseDate(edd) && PT.parseDate(lmp)) edd = PT.eddFromLmp(lmp);
    p.edd = PT.parseDate(edd) ? edd : '';
    p.lmp = p.edd ? PT.lmpFromEdd(p.edd) : '';
    p.heightCm = form.heightCm.value === '' ? '' : Number(form.heightCm.value);
    p.preWeightKg = form.preWeightKg.value === '' ? '' : Number(form.preWeightKg.value);
    p.gainLow = form.gainLow.value === '' ? '' : Number(form.gainLow.value);
    p.gainHigh = form.gainHigh.value === '' ? '' : Number(form.gainHigh.value);
    p.hospital = form.hospital.value.trim();
    p.doctor = form.doctor.value.trim();
    persist().then(function () { toast('档案已保存'); render(); });
  }

  async function saveSync(form) {
    S.cfg.role = 'owner';
    S.cfg.owner = form.owner.value.trim(); S.cfg.repo = form.repo.value.trim();
    S.cfg.branch = form.branch.value.trim() || 'master'; S.cfg.token = form.token.value.trim();
    saveCfg();
    if (!canSync()) { toast('请填写用户名、仓库名和访问令牌'); render(); return; }
    setSync('syncing');
    try {
      await refreshRemote(true);
      await persist();
      toast('已连接仓库并同步');
    } catch (err) {
      setSync('error', err.message);
      toast('连接仓库失败：' + err.message);
    }
    render();
  }

  async function saveSyncGH(form) {
    S.cfg.role = 'owner';
    S.cfg.gh = { owner: form.owner.value.trim(), repo: form.repo.value.trim(), token: form.token.value.trim() };
    saveCfg();
    if (!canSyncGH()) { toast('请填写 GitHub 用户名、仓库名和访问令牌'); render(); return; }
    setSync('syncing');
    try {
      await refreshRemote(true);
      await persist();
      if (S.sync === 'synced') {
        toast('已同步到 GitHub，家人稍后就能看到');
        if (S.pass.length < 10) setTimeout(function () { toast('提醒：当前密码只有 ' + S.pass.length + ' 位。加密后的记录任何人都能下载，建议尽快改成长密码'); }, 3200);
      }
    } catch (err) {
      setSync('error', err.message);
      toast('连接 GitHub 失败：' + err.message);
    }
    render();
  }

  function exportPlain() {
    if (!confirm('导出的备份不加密，包含你的全部产检信息。请只保存在自己的设备上。继续？')) return;
    var blob = new Blob([JSON.stringify(S.data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'pregnancy-backup-' + PT.today() + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function changePassword() {
    var p1 = prompt('请输入新密码（至少 6 位）：');
    if (p1 == null) return;
    if (p1.length < 6) { toast('密码至少 6 位'); return; }
    if (prompt('请再输入一次新密码：') !== p1) { toast('两次输入不一致'); return; }
    S.salt = PT.newSalt();
    S.key = await PT.deriveKey(p1, S.salt);
    S.pass = p1;
    sessionStorage.setItem(LS.pass, p1);
    await persist();
    toast('密码已修改');
  }

  $('#import-input').addEventListener('change', function () {
    var file = this.files[0];
    this.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = async function () {
      try {
        var obj = JSON.parse(reader.result);
        if (obj && obj.data) obj = obj.data;
        var before = S.data.visits.length + S.data.weights.length;
        S.data = PT.mergeData(S.data, obj);
        var added = S.data.visits.length + S.data.weights.length - before;
        await persist();
        toast('导入完成，新增 ' + added + ' 条记录');
        render();
      } catch (err) { toast('导入失败：' + err.message); }
    };
    reader.readAsText(file);
  });

  $('#photo-input').addEventListener('change', async function () {
    var files = Array.prototype.slice.call(this.files);
    this.value = '';
    if (!S.edit) return;
    for (var i = 0; i < files.length; i++) {
      try {
        var data = await compressImage(files[i]), id = PT.uid();
        S.photos[id] = data;
        S.newPhotos[id] = await PT.encryptWithKey(S.key, data, S.salt);
        S.ghPhotos[id] = S.newPhotos[id];
        S.edit.photos.push({ id: id, name: files[i].name || '照片' });
      } catch (err) { toast(err.message); }
    }
    $('#photos').innerHTML = photosHtml();
    loadPhotos();
  });

  $('#btn-lock').addEventListener('click', function () {
    sessionStorage.removeItem(LS.pass);
    location.reload();
  });

  $('#btn-refresh').addEventListener('click', function () { refreshRemote(false); });

  window.addEventListener('hashchange', parseRoute);

  /* ---------- 启动与解锁 ---------- */

  function showLock(mode) {
    $('#view-lock').hidden = false;
    $('#app').hidden = true;
    var setup = mode === 'setup';
    $('#lock-title').textContent = setup ? '设置密码' : '产检记录';
    $('#lock-hint').textContent = setup ? '第一次使用，请设置一个密码。产检记录会用它加密后再保存。' : '请输入密码查看记录';
    $('#lock-pass2-wrap').hidden = !setup;
    $('#lock-btn').hidden = false;
    $('#lock-btn-edit').hidden = true; // 网页只读，不提供“解锁并编辑”
    $('#lock-btn-edit').textContent = setup ? '开始使用' : '我是记录者，解锁并编辑';
    $('#lock-note').hidden = !setup;
    S.lockMode = mode;
    $('#lock-pass').focus();
  }
  function lockError(msg) {
    $('#lock-err').textContent = msg;
    $('#lock-pass').value = '';
    $('#lock-pass2').value = '';
  }

  async function unlock(pass) {
    var e = JSON.parse(localStorage.getItem(LS.vault));
    if (!e || typeof e !== 'object' || !e.salt) {
      var fresh = await fetchStatic(DATA_PATH);
      if (fresh) { localStorage.setItem(LS.vault, fresh); e = JSON.parse(fresh); }
    }
    if (!e || typeof e !== 'object' || !e.salt) throw new Error('暂时读不到线上记录，请检查网络后重新打开');
    S.key = await PT.deriveKey(pass, e.salt, e.iter);
    S.data = PT.normalize(JSON.parse(await PT.decryptWithKey(S.key, e)));
    S.salt = e.salt; S.pass = pass;
    sessionStorage.setItem(LS.pass, pass);
  }

  function enter() {
    $('#view-lock').hidden = true;
    $('#app').hidden = false;
    document.body.classList.toggle('ro', !isOwner());
    $('#btn-refresh').hidden = isOwner();
    setSync(S.sync, S.syncMsg);
    parseRoute();
    refreshRemote(true);
  }

  $('#lock-btn').addEventListener('click', async function () {
    this.disabled = true;
    try { await unlock($('#lock-pass').value); S.cfg.role = 'viewer'; saveCfg(); enter(); }
    catch (err) { lockError(err.code === 'BAD_PASSWORD' ? '密码不正确' : '无法读取记录：' + err.message); }
    this.disabled = false;
  });

  $('#lock-btn-edit').addEventListener('click', async function () {
    this.disabled = true;
    var p1 = $('#lock-pass').value;
    try {
      if (S.lockMode === 'setup') {
        if (p1.length < 6) { lockError('密码至少 6 位'); return; }
        if (p1 !== $('#lock-pass2').value) { lockError('两次输入的密码不一致'); return; }
        S.salt = PT.newSalt();
        S.key = await PT.deriveKey(p1, S.salt);
        S.pass = p1;
        S.data = PT.emptyData();
        sessionStorage.setItem(LS.pass, p1);
        S.cfg.role = 'owner'; saveCfg();
        await persist();
        enter();
      } else {
        await unlock(p1);
        if (S.cfg.role !== 'owner') { S.cfg.role = 'owner'; saveCfg(); }
        enter();
      }
      $('#lock-err').textContent = '';
    } catch (err) { lockError(err.code === 'BAD_PASSWORD' ? '密码不正确' : '无法读取记录：' + err.message); }
    finally { this.disabled = false; }
  });

  async function boot() {
    S.demo = /[?&]demo=1/.test(location.search);
    loadCfg();
    if (S.demo) { S.data = PT.sampleData(); enter(); return; }
    var env = localStorage.getItem(LS.vault);
    if (!env) {
      env = await fetchStatic(DATA_PATH);
      if (env) localStorage.setItem(LS.vault, env);
    }
    var saved = sessionStorage.getItem(LS.pass);
    if (env && saved) {
      try { await unlock(saved); enter(); return; } catch (e) { sessionStorage.removeItem(LS.pass); }
    }
    showLock('unlock');
    if (!env) lockError('暂时读不到线上记录，请检查网络后重新打开');
  }

  boot().catch(function (e) {
    console.error(e);
    try { showLock(localStorage.getItem(LS.vault) ? 'unlock' : 'setup'); lockError('启动时出错：' + e.message); }
    catch (e2) { document.body.textContent = '页面启动失败：' + e.message; }
  });
})();
