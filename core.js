/* 产检记录 —— 核心逻辑。
 * 不依赖界面，可以在 Node 中单独测试（test/run.js）。
 * 在浏览器里作为普通脚本加载，暴露为 window.PT。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PT = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var G = typeof globalThis !== 'undefined' ? globalThis : this; // 浏览器和 Node 都能拿到 crypto

  /* ---------- 日期与孕周 ---------- */

  var DAY = 86400000;

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /** 'YYYY-MM-DD' -> 当地时间零点的 Date；格式不对返回 null */
  function parseDate(s) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s == null ? '' : s).trim());
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null; // 2 月 30 日这类
    return d;
  }

  function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return fmtDate(new Date()); }
  function addDays(s, n) { var d = parseDate(s); d.setDate(d.getDate() + n); return fmtDate(d); }

  /** b - a 的天数 */
  function diffDays(a, b) { return Math.round((parseDate(b) - parseDate(a)) / DAY); }

  /** 某一天的孕周。以预产期倒推：预产期当天 = 280 天。 */
  function gaOn(dateStr, edd) {
    if (!parseDate(dateStr) || !parseDate(edd)) return null;
    var t = 280 - diffDays(dateStr, edd);
    return { total: t, weeks: Math.floor(t / 7), days: ((t % 7) + 7) % 7 };
  }

  function gaLabel(ga) {
    if (!ga) return '';
    if (ga.total < 0) return '孕前';
    return '孕 ' + ga.weeks + ' 周 + ' + ga.days + ' 天';
  }

  function eddFromLmp(lmp) { return parseDate(lmp) ? addDays(lmp, 280) : null; }
  function lmpFromEdd(edd) { return parseDate(edd) ? addDays(edd, -280) : null; }

  /* ---------- 体重 ---------- */

  /* 默认值依据《妊娠期妇女体重增长推荐值标准》（WS/T 801—2022）。
   * 2026 年 12 月 24 日已对照医院发给用户的该标准原件照片核对（单胎），数字一致。
   * total: 整个孕期建议增重范围（kg）；rate: 孕中晚期每周增重范围（kg/周）。
   * 这组数字可在“我的”页面按医生建议修改。
   */
  var GAIN_TABLE = [
    { max: 18.5, label: '低体重', total: [11.0, 16.0], rate: [0.37, 0.56] },
    { max: 24.0, label: '正常体重', total: [8.0, 14.0], rate: [0.26, 0.48] },
    { max: 28.0, label: '超重', total: [7.0, 11.0], rate: [0.22, 0.37] },
    { max: Infinity, label: '肥胖', total: [5.0, 9.0], rate: [0.15, 0.30] }
  ];
  var EARLY_MAX = 2.0; // 孕早期（13 周以内）建议增重上限

  function calcBmi(kg, cm) {
    kg = Number(kg); cm = Number(cm);
    if (!(kg > 0) || !(cm > 0)) return null;
    var h = cm / 100;
    return kg / (h * h);
  }

  function gainTable(bmiValue) {
    bmiValue = Number(bmiValue);
    for (var i = 0; i < GAIN_TABLE.length; i++) if (bmiValue < GAIN_TABLE[i].max) return GAIN_TABLE[i];
    return null;
  }

  /** 第 week 周时的建议增重范围 [下限, 上限]（kg）。
   * 用直线近似：孕 13 周内 0～2 kg，之后按每周范围递增，不超过孕期总范围。
   * custom: { low, high } 用户自定义的孕期总增重范围，优先使用。
   */
  function gainRangeAt(week, row, custom) {
    var total, rate;
    if (custom && isFinite(Number(custom.low)) && isFinite(Number(custom.high))) {
      total = [Number(custom.low), Number(custom.high)];
      /* 每周增重速度：有对应档位时按档位的每周范围等比例缩放（总范围相同则与标准一致）；
       * 没有对应档位（例如没填身高）时用直线近似 */
      rate = row && row.total[0] > 0 && row.total[1] > EARLY_MAX
        ? [row.rate[0] * total[0] / row.total[0], row.rate[1] * (total[1] - EARLY_MAX) / (row.total[1] - EARLY_MAX)]
        : [(total[0] - 0) / 27, (total[1] - EARLY_MAX) / 27];
    } else {
      if (!row) return null;
      total = row.total; rate = row.rate;
    }
    if (week <= 13) return [0, Math.min(EARLY_MAX, total[1])];
    var w = Math.min(week, 40) - 13;
    return [Math.min(rate[0] * w, total[0]), Math.min(EARLY_MAX + rate[1] * w, total[1])];
  }

  function gainStatus(gain, range) {
    if (!range || gain === '' || gain == null || !isFinite(Number(gain))) return '';
    if (gain < range[0]) return 'low';
    if (gain > range[1]) return 'high';
    return 'ok';
  }

  /* ---------- 检查项目 ---------- */

  /* 常见项目的默认参考范围。不同医院检验单可能不同，每次记录里都可以改。
   * low 为 0 表示没有有意义的下限。
   */
  var ITEM_DEFAULTS = {
    '收缩压': { unit: 'mmHg', low: 90, high: 140 },
    '舒张压': { unit: 'mmHg', low: 60, high: 90 },
    '血红蛋白': { unit: 'g/L', low: 110, high: 160 },
    '空腹血糖': { unit: 'mmol/L', low: 3.9, high: 5.1 },
    '餐后 1 小时血糖': { unit: 'mmol/L', low: 0, high: 10.0 },
    '餐后 2 小时血糖': { unit: 'mmol/L', low: 0, high: 8.5 },
    '胎心率': { unit: '次/分', low: 110, high: 160 },
    '宫高': { unit: 'cm' },
    '腹围': { unit: 'cm' },
    '体重': { unit: 'kg' }
  };

  /** 检查项目按分组归类，保持原有顺序；没有分组的项目归入“其他” */
  function groupItems(items) {
    var out = [], index = {};
    (Array.isArray(items) ? items : []).forEach(function (it) {
      var g = it && it.group ? it.group : '其他';
      if (index[g] == null) { index[g] = out.length; out.push({ name: g, items: [] }); }
      out[index[g]].items.push(it);
    });
    return out;
  }

  /** 一次产检的名称：列出这次做的各项检查（按分组），例如“糖耐量试验、铁蛋白、尿常规”。
  *  B 超那一组用检查类型代替（例如“大排畸”）；只有一组时直接用检查类型。 */
  function visitTitle(v) {
    if (!v) return '';
    var names = groupItems(v.items).map(function (g) { return g.name; });
    if (!names.length) return v.kind || '产检记录';
    if (names.length === 1) return v.kind || names[0];
    if (v.kind && names.indexOf(v.kind) < 0) {
      var bi = names.indexOf('B 超');
      if (bi >= 0) names[bi] = v.kind; else names.unshift(v.kind);
    }
    return names.join('、');
  }

  /* 按孕周排列的常见产检安排，只用于勾选提示，具体以医院安排为准。
   * 2026 年 12 月 24 日按用户提供的一份海淀妇幼产检安排（别人整理的）调整了 23 周以后的内容。
   */
  var SCHEDULE = [
    { week: [6, 13], name: '建档与首次检查', items: ['血常规', '尿常规', '血型', '空腹血糖', '肝肾功能', '甲状腺功能', '乙肝、梅毒、HIV 筛查', 'B 超（核对孕周）'] },
    { week: [11, 13], name: 'NT 检查', items: ['B 超（NT）', '基因检测抽血'] },
    { week: [12, 22], name: '无创 DNA', items: ['无创 DNA（NIPT）'] },
    { week: [22, 24], name: '大排畸', items: ['系统超声（大排畸）'] },
    { week: [23, 26], name: '糖耐量试验', items: ['糖耐量试验（OGTT）', '空腹血糖', '餐后 1 小时血糖', '餐后 2 小时血糖', '胎儿心脏彩超'] },
    { week: [27, 29], name: '孕晚期 B 超', items: ['B 超（胎儿生长、胎位）', '尿常规'] },
    { week: [30, 32], name: '小排畸与抽血', items: ['B 超（小排畸）', '空腹抽血（肝功能、血糖、糖化血红蛋白、血常规、不规则抗体）', '尿常规'] },
    { week: [33, 34], name: '孕晚期检查', items: ['肝胆胰脾 B 超', '心脏彩超（孕妇）', '尿常规'] },
    { week: [35, 35], name: '35 周检查', items: ['胎心监护', '尿常规', '抽血'] },
    { week: [36, 36], name: '36 周检查', items: ['B 族链球菌（GBS）', '骨盆测量', '胎心监护', '心电图', 'B 超（胎儿生长、胎位）', '尿常规'] },
    { week: [37, 41], name: '每周产检', items: ['胎心监护', '尿常规', 'B 超（胎儿生长、胎位）'] }
  ];
  var ROUTINE_ITEMS = ['收缩压', '舒张压', '体重', '宫高', '腹围', '胎心率'];

  /* 一份按孕周排列的产检安排（孕周 + 2 天），来自用户提供的别人在海淀妇幼的记录，2026 年 12 月 24 日。
   * 只用于在网页上标出“已做 / 待做”，具体以医生预约为准。
   */
  var PLAN = [
    { week: 7, items: '验血、血型、尿常规、心电图' },
    { week: 9, items: 'B 超、建档' },
    { week: 12, items: '抽血、尿常规、NT、基因检测抽血' },
    { week: 15, items: '尿常规、无创 DNA（抽血）' },
    { week: 19, items: 'B 超、尿常规' },
    { week: 23, items: '大排畸、尿常规' },
    { week: 25, items: '血常规、糖耐量试验、胎儿心脏彩超、尿常规' },
    { week: 28, items: 'B 超、尿常规' },
    { week: 31, items: '空腹抽血（肝功能、血糖、糖化血红蛋白、血常规、不规则抗体）、小排畸、尿常规' },
    { week: 34, items: '肝胆胰脾 B 超、心脏彩超、尿常规' },
    { week: 35, items: '抽血、胎心监护、尿常规' },
    { week: 36, items: 'B 族链球菌筛查、骨盆测量、胎心监护、尿常规、心电图、B 超' },
    { week: 37, items: 'B 超、胎心监护、尿常规、抽血' },
    { week: 38, items: '尿常规、胎心监护' }
  ];
  var PLAN_MATCH_DAYS = 10; // 产检记录的日期与安排日期相差不超过这么多天，就算完成了这一项安排

  /** 把安排表和已有的产检记录对照。status：done 已做，booked 已预约，todo 待做，missed 日期已过但记录里没有，nodate 没有预产期无法推算日期 */
  function planStatus(p, visits, todayStr) {
    var lmp = parseDate(p && p.lmp) ? p.lmp : (p && parseDate(p.edd) ? lmpFromEdd(p.edd) : null);
    var list = (Array.isArray(visits) ? visits : []).filter(function (v) { return parseDate(v.date); });
    var out = PLAN.map(function (row) {
      var st = { week: row.week, date: lmp ? addDays(lmp, row.week * 7 + 2) : '', items: row.items, status: 'nodate', matched: '', booked: '', next: false, visitId: null, visitKind: '' };
      if (!lmp) return st;
      var best = null, bestDiff = Infinity;
      list.forEach(function (v) { var d = Math.abs(diffDays(st.date, v.date)); if (d <= PLAN_MATCH_DAYS && d < bestDiff) { best = v; bestDiff = d; } });
      if (best) { st.status = 'done'; st.matched = best.date; st.visitId = best.id || null; st.visitKind = best.kind || ''; return st; }
      if (st.date < todayStr) { st.status = 'missed'; return st; }
      st.status = 'todo';
      var nv = nextVisit({ visits: list });
      if (nv && Math.abs(diffDays(st.date, nv.nextDate)) <= PLAN_MATCH_DAYS) { st.status = 'booked'; st.booked = nv.nextDate; }
      return st;
    });
    for (var i = 0; i < out.length; i++) {
      if (out[i].status === 'todo' || out[i].status === 'booked') { out[i].next = true; break; }
    }
    return out;
  }

  /** 第 week 周建议勾选的项目（去重，保持顺序） */
  function recommendedItems(week) {
    var out = [], seen = {};
    function add(x) { if (!seen[x]) { seen[x] = true; out.push(x); } }
    if (week >= 13) ROUTINE_ITEMS.forEach(add);
    if (isFinite(week)) SCHEDULE.forEach(function (s) { if (week >= s.week[0] && week <= s.week[1]) s.items.forEach(add); });
    return out;
  }

  /** 新建一行检查项目，带上默认单位和参考范围 */
  function newItem(name) {
    var d = ITEM_DEFAULTS[name] || {};
    return { name: name || '', value: '', unit: d.unit || '', low: d.low == null ? '' : d.low, high: d.high == null ? '' : d.high };
  }

  /** 保存前整理检查项目：去掉既没有名称也没有结果的行；文字说明（note）有内容才保留 */
  function cleanItems(items) {
    return (Array.isArray(items) ? items : []).filter(function (i) {
      return i && (i.name || (i.value != null && i.value !== '') || i.note);
    }).map(function (i) {
      var out = {
        name: i.name || '', value: i.value == null ? '' : i.value, unit: i.unit || '',
        low: i.low == null ? '' : i.low, high: i.high == null ? '' : i.high
      };
      if (i.note) out.note = i.note;
      if (i.group) out.group = i.group; // 检查分组，例如“糖耐量试验”“血常规”
      if (i.okValues) out.okValues = i.okValues; // 文字结果的正常值，例如阴性项目写 ['-']
      return out;
    });
  }

  /** 'low' 低于参考，'high' 高于参考，'ok' 在范围内，'' 没有可判断的结果。
   *  文字结果（例如尿常规的“-”、B 超的“V”）按 okValues 判断：在其中是 'ok'，不在其中是 'high'（异常）。 */
  function itemFlag(item) {
    if (item && Array.isArray(item.okValues) && item.okValues.length && item.value !== '' && item.value != null) {
      return item.okValues.indexOf(String(item.value).trim()) >= 0 ? 'ok' : 'high';
    }
    if (!item || item.value === '' || item.value == null || !isFinite(Number(item.value))) return '';
    var v = Number(item.value), lo = Number(item.low), hi = Number(item.high);
    var hasLow = item.low !== '' && item.low != null && isFinite(lo);
    var hasHigh = item.high !== '' && item.high != null && isFinite(hi);
    if (!hasLow && !hasHigh) return '';
    if (hasLow && v < lo) return 'low';
    if (hasHigh && v > hi) return 'high';
    return 'ok';
  }

  /* ---------- 数据 ---------- */

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  function emptyData() {
    return { version: 1, profile: { hospital: '北京海淀妇幼' }, visits: [], weights: [], updatedAt: null };
  }

  function newVisit(date) {
    return {
      id: uid(), date: date || today(), hospital: '', doctor: '', items: [], noteDoctor: '', noteSelf: '',
      nextDate: '', nextItems: '', photos: [], source: 'manual'
    };
  }

  /** 清理并排序：产检按日期升序，体重和步数按日期升序且同一天只留最后一条 */
  function normalize(data) {
    var d = data && typeof data === 'object' ? data : {};
    var out = {
      version: 1,
      profile: d.profile && typeof d.profile === 'object' ? d.profile : {},
      visits: (Array.isArray(d.visits) ? d.visits : []).filter(function (v) { return v && parseDate(v.date); }),
      weights: [],
      steps: [],
      updatedAt: d.updatedAt || null
    };
    var byDate = {};
    (Array.isArray(d.weights) ? d.weights : []).forEach(function (w) {
      if (w && parseDate(w.date) && Number(w.kg) > 0) byDate[w.date] = { date: w.date, kg: Number(w.kg), note: w.note || '' };
    });
    Object.keys(byDate).sort().forEach(function (k) { out.weights.push(byDate[k]); });
    var byDay = {};
    (Array.isArray(d.steps) ? d.steps : []).forEach(function (s) {
      if (s && parseDate(s.date) && Number(s.steps) >= 0) byDay[s.date] = { date: s.date, steps: Math.round(Number(s.steps)) };
    });
    Object.keys(byDay).sort().forEach(function (k) { out.steps.push(byDay[k]); });
    out.visits.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    out.visits.forEach(function (v) { if (!v.id) v.id = uid(); if (!Array.isArray(v.items)) v.items = []; if (!Array.isArray(v.photos)) v.photos = []; });
    return out;
  }

  /** 把 incoming 合并进 base：产检按 id、体重和步数按日期，incoming 优先；档案只覆盖有值的字段 */
  function mergeData(base, incoming) {
    var out = normalize(base), inc = normalize(incoming);
    inc.visits.forEach(function (v) {
      var i = out.visits.map(function (x) { return x.id; }).indexOf(v.id);
      if (i >= 0) out.visits[i] = v; else out.visits.push(v);
    });
    inc.weights.forEach(function (w) {
      var i = out.weights.map(function (x) { return x.date; }).indexOf(w.date);
      if (i >= 0) out.weights[i] = w; else out.weights.push(w);
    });
    inc.steps.forEach(function (s) {
      var i = out.steps.map(function (x) { return x.date; }).indexOf(s.date);
      if (i >= 0) out.steps[i] = s; else out.steps.push(s);
    });
    ['edd', 'lmp', 'heightCm', 'preWeightKg', 'gainLow', 'gainHigh', 'hospital', 'doctor', 'supplements', 'bloodType'].forEach(function (k) {
      if (inc.profile[k] != null && inc.profile[k] !== '') out.profile[k] = inc.profile[k];
    });
    return normalize(out);
  }

  /** 下一次产检：以最近一次填了“下次产检日期”的记录为准（日期已过也照常返回，由页面提示） */
  function nextVisit(data) {
    var best = null;
    data.visits.forEach(function (v) {
      if (parseDate(v.nextDate) && (!best || v.date > best.date)) best = v;
    });
    return best;
  }

  /* ---------- 加密 ---------- */

  var KDF_ITER = 310000;

  function subtle() {
    if (G.crypto && G.crypto.subtle) return G.crypto.subtle;
    return require('crypto').webcrypto.subtle; // Node 18
  }
  var textEnc = new (typeof TextEncoder !== 'undefined' ? TextEncoder : require('util').TextEncoder)();
  var textDec = new (typeof TextDecoder !== 'undefined' ? TextDecoder : require('util').TextDecoder)();

  function randomBytes(n) {
    var b = new Uint8Array(n);
    if (G.crypto && G.crypto.getRandomValues) G.crypto.getRandomValues(b);
    else require('crypto').webcrypto.getRandomValues(b);
    return b;
  }

  function b64enc(bytes) {
    var s = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    if (typeof btoa === 'function') return btoa(s);
    return require('buffer').Buffer.from(s, 'binary').toString('base64');
  }
  function b64dec(str) {
    str = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var bin = typeof atob === 'function' ? atob(str) : require('buffer').Buffer.from(str, 'base64').toString('binary');
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function b64encodeText(text) { return b64enc(textEnc.encode(text)); }
  function b64decodeText(b64) { return textDec.decode(b64dec(b64)); }

  /** 用密码和盐推导 AES 密钥 */
  async function deriveKey(password, saltB64, iterations) {
    var keyMaterial = await subtle().importKey('raw', textEnc.encode(String(password)), 'PBKDF2', false, ['deriveKey']);
    return subtle().deriveKey(
      { name: 'PBKDF2', salt: b64dec(saltB64), iterations: iterations || KDF_ITER, hash: 'SHA-256' },
      keyMaterial, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }

  function newSalt() { return b64enc(randomBytes(16)); }

  /** 加密成一段可保存的文本（JSON），盐和迭代次数也写在里面 */
  async function encryptWithKey(key, plain, saltB64) {
    var iv = randomBytes(12);
    var ct = await subtle().encrypt({ name: 'AES-GCM', iv: iv }, key, textEnc.encode(plain));
    return JSON.stringify({ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: KDF_ITER, salt: saltB64, iv: b64enc(iv), data: b64enc(new Uint8Array(ct)) });
  }

  /** 解密 encryptWithKey 的输出。密码不对或内容损坏时抛出 code 为 BAD_PASSWORD 的错误 */
  async function decryptWithKey(key, envelope) {
    var e = typeof envelope === 'string' ? JSON.parse(envelope) : envelope;
    try {
      var pt = await subtle().decrypt({ name: 'AES-GCM', iv: b64dec(e.iv) }, key, b64dec(e.data));
      return textDec.decode(pt);
    } catch (err) {
      var bad = new Error('密码不正确，或数据已损坏');
      bad.code = 'BAD_PASSWORD';
      throw bad;
    }
  }

  async function encryptString(plain, password) {
    var salt = newSalt();
    return encryptWithKey(await deriveKey(password, salt), plain, salt);
  }

  async function decryptString(envelope, password) {
    var e = typeof envelope === 'string' ? JSON.parse(envelope) : envelope;
    return decryptWithKey(await deriveKey(password, e.salt, e.iter), e);
  }

  /* ---------- 示例数据（仅用于 ?demo=1 预览和测试） ---------- */

  function sampleData() {
    var edd = addDays(today(), 84); // 让示例落在孕 28 周
    var pre = 52, h = 163;
    var p = { edd: edd, heightCm: h, preWeightKg: pre, hospital: '北京海淀妇幼', doctor: '' };
    function d(week) { return addDays(edd, week * 7 - 280); }
    var gains = [[4, 0], [6, 0.3], [8, 0.2], [10, 0.4], [12, 0.6], [14, 0.9], [16, 1.4], [18, 2.1], [20, 2.9], [22, 3.7], [24, 4.5], [26, 5.3], [28, 6.1]];
    function it(name, value, unit, note) { var x = newItem(name); x.value = value; if (unit) x.unit = unit; if (note) x.note = note; return x; }
    var visits = [
      { id: 'demo-1', date: d(7), source: 'screenshot', items: [it('B 超（核对孕周）', '', '', '宫内早孕，可见胎心搏动')],
        noteDoctor: '宫内早孕，孕周与停经天数相符。继续服用叶酸。', noteSelf: '下次做 NT，需要提前预约。', nextDate: d(12), nextItems: 'NT、早期唐氏筛查、血常规、尿常规' },
      { id: 'demo-2', date: d(12), source: 'screenshot', items: [it('B 超（NT）', '1.2', 'mm'), it('早期唐氏筛查', '', '', '低风险'), it('血红蛋白', '125')],
        noteDoctor: 'NT 值在正常范围，早期唐筛低风险。', noteSelf: '医生建议 16 周做唐氏筛查，或直接做无创 DNA。', nextDate: d(16), nextItems: '唐氏筛查 / 无创 DNA' },
      { id: 'demo-3', date: d(16), source: 'screenshot', items: [it('唐氏筛查', '', '', '低风险'), it('收缩压', '108'), it('舒张压', '68')],
        noteDoctor: '低风险，常规产检。', noteSelf: '', nextDate: d(22), nextItems: '系统超声（大排畸）' },
      { id: 'demo-4', date: d(22), source: 'screenshot', items: [it('系统超声（大排畸）', '', '', '未见明显异常')],
        noteDoctor: '胎儿各系统结构未见明显异常。', noteSelf: '24～28 周做糖耐，需要空腹，提前挂号。', nextDate: d(25), nextItems: '糖耐量试验（空腹）' },
      { id: 'demo-5', date: d(25), source: 'screenshot', items: [it('空腹血糖', '4.6'), it('餐后 1 小时血糖', '7.8'), it('餐后 2 小时血糖', '6.9'), it('血红蛋白', '118')],
        noteDoctor: '糖耐量试验结果正常，无妊娠期糖尿病。血红蛋白略低于孕前，注意补铁。', noteSelf: '问一下是否需要补铁剂。', nextDate: d(28), nextItems: '常规产检' },
      { id: 'demo-6', date: d(28), source: 'manual', items: [it('收缩压', '112'), it('舒张压', '74'), it('宫高', '27'), it('腹围', '92'), it('胎心率', '140')],
        noteDoctor: '血压正常，宫高与孕周相符，胎心正常。', noteSelf: '30 周做 B 超看胎位。', nextDate: d(30), nextItems: 'B 超（胎儿生长、胎位）、血常规、尿常规' }
    ];
    var steps = [];
    for (var i = 13; i >= 0; i--) steps.push({ date: addDays(today(), -i), steps: 6000 + (i * 1379) % 5000 });
    return normalize({ version: 1, profile: p, visits: visits, weights: gains.map(function (g) { return { date: d(g[0]), kg: Math.round((pre + g[1]) * 10) / 10 }; }), steps: steps, updatedAt: new Date().toISOString() });
  }

  return {
    parseDate: parseDate, fmtDate: fmtDate, today: today, addDays: addDays, diffDays: diffDays,
    gaOn: gaOn, gaLabel: gaLabel, eddFromLmp: eddFromLmp, lmpFromEdd: lmpFromEdd,
    GAIN_TABLE: GAIN_TABLE, calcBmi: calcBmi, gainTable: gainTable, gainRangeAt: gainRangeAt, gainStatus: gainStatus,
    ITEM_DEFAULTS: ITEM_DEFAULTS, SCHEDULE: SCHEDULE, recommendedItems: recommendedItems, newItem: newItem, itemFlag: itemFlag,
    cleanItems: cleanItems, PLAN: PLAN, planStatus: planStatus, groupItems: groupItems, visitTitle: visitTitle,
    uid: uid, emptyData: emptyData, newVisit: newVisit, normalize: normalize, mergeData: mergeData, nextVisit: nextVisit,
    KDF_ITER: KDF_ITER, newSalt: newSalt, deriveKey: deriveKey, encryptWithKey: encryptWithKey, decryptWithKey: decryptWithKey,
    encryptString: encryptString, decryptString: decryptString, b64encodeText: b64encodeText, b64decodeText: b64decodeText,
    sampleData: sampleData
  };
});
