/**
 * 聚会邀请提报 v2 · 多候选 + 来回协商
 * 零依赖 Node 服务：托管静态页面 + 数据接口 + 落盘 JSON
 *
 * 一次邀请的协商模型：
 *   organizer 给出若干「时间候选」和「地点候选」
 *   person   从候选中各挑一个 → 全部挑齐即达成一致
 *             或对某一项提异议（附理由 / 或自己补新候选）→ 整单打回
 *   organizer 看到异议后，换推荐 / 加新候选 → 再发回
 *   …… 来回若干轮，直到 person 挑齐 → status = agreed，写入 final
 *
 * 启动：node server.js
 * 端口：默认 4173，可用环境变量 PORT 覆盖
 * 数据目录：默认 ./data.json，可用环境变量 DATA_DIR 指向持久化卷（云托管必配）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
// 云托管上代码目录是临时的（每次发版重建），所以数据必须能落到挂载卷里。
// 本地不设 DATA_DIR 时行为不变，还是写在项目根目录的 data.json。
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : ROOT;
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const REASONS = ['加班', '家里有事', '身体不舒服', '已有其他安排', '出差 / 不在本地', '太累了想休息', '临时变卦', '其他'];
const DIMS = ['time', 'place'];
const DIM_LABEL = { time: '时间', place: '地点' };

/* ------------------------------ 基础工具 ------------------------------ */

const uid = (p = '') => p + crypto.randomBytes(5).toString('hex');

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}
const nowISO = () => new Date().toISOString();

/** 候选 ID 在事件内唯一：t1 t2 / p1 p2 */
function nextOptId(ev, dim) {
  const prefix = dim === 'time' ? 't' : 'p';
  const used = (ev.options || [])
    .filter((o) => o.dim === dim)
    .map((o) => Number(String(o.id).replace(/\D/g, '')) || 0);
  const max = used.length ? Math.max(...used) : 0;
  return prefix + (max + 1);
}

/* ------------------------------ 种子数据 ------------------------------ */

function seed() {
  const personName = '老王';
  const events = [
    {
      id: 'ev_demo1', title: '周五下班小聚 · 烧烤', note: '就咱们几个老熟人，撸串喝茶',
      status: 'agreed',
      options: [
        { id: 't1', dim: 'time', date: todayISO(-21), time: '19:00', addedBy: 'organizer', byPerson: false },
        { id: 't2', dim: 'time', date: todayISO(-20), time: '18:30', addedBy: 'organizer', byPerson: false },
        { id: 'p1', dim: 'place', label: '望京 · 老街烧烤', addedBy: 'organizer', byPerson: false },
        { id: 'p2', dim: 'place', label: '五道口 · 聚点', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: 't1', place: 'p1' },
      final: { time: 't1', place: 'p1', agreedAt: nowISO() },
      objections: [],
      log: [
        { round: 1, by: 'organizer', type: 'propose', text: '发出邀请，给了 2 个时间、2 个地点可选', at: nowISO() },
        { round: 1, by: 'person', type: 'agree', text: '挑定了：周五 19:00 · 望京老街烧烤', at: nowISO() },
      ],
      lastMove: 'person', rounds: 1, reason: '', reasonNote: '', createdAt: nowISO(),
    },
    {
      id: 'ev_demo2', title: '周末爬山 + 野餐', note: '天气预报说晴，带好水',
      status: 'declined',
      options: [
        { id: 't1', dim: 'time', date: todayISO(-14), time: '09:30', addedBy: 'organizer', byPerson: false },
        { id: 'p1', dim: 'place', label: '香山北门集合', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: '', place: '' },
      final: null,
      objections: [],
      log: [
        { round: 1, by: 'organizer', type: 'propose', text: '发出邀请', at: nowISO() },
        { round: 2, by: 'person', type: 'decline', text: '整场推脱：加班 —— 季度模型要交付，周末得蹲公司', at: nowISO() },
      ],
      lastMove: 'person', rounds: 2, reason: '加班', reasonNote: '季度模型要交付，周末得蹲公司', createdAt: nowISO(),
    },
    {
      id: 'ev_demo3', title: '生日饭局 · 江浙菜', note: '提前订了包间，别迟到',
      status: 'negotiating',
      options: [
        { id: 't1', dim: 'time', date: todayISO(-7), time: '18:30', addedBy: 'organizer', byPerson: false },
        { id: 't2', dim: 'time', date: todayISO(-5), time: '19:00', addedBy: 'organizer', byPerson: false },
        { id: 't3', dim: 'time', date: todayISO(-4), time: '12:00', addedBy: 'person', byPerson: true },
        { id: 'p1', dim: 'place', label: '国贸 · 苏浙汇', addedBy: 'organizer', byPerson: false },
        { id: 'p2', dim: 'place', label: '朝阳大悦城 · 外婆家', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: 't2', place: '' },
      final: null,
      objections: [
        { dim: 'place', oid: 'p1', reason: '离家太远', target: '国贸 · 苏浙汇', note: '国贸太远，带娃不方便', round: 2, by: 'person', at: nowISO(), resolved: false },
      ],
      log: [
        { round: 1, by: 'organizer', type: 'propose', text: '发出邀请：2 个时间、2 个地点', at: nowISO() },
        { round: 2, by: 'person', type: 'pick', text: '认可时间：07-XX 19:00', at: nowISO() },
        { round: 2, by: 'person', type: 'object', text: '对地点提异议：离家太远 —— 国贸太远，带娃不方便', at: nowISO() },
        { round: 3, by: 'organizer', type: 'repropose', text: '补了 1 个新地点候选，重新发回', at: nowISO() },
      ],
      lastMove: 'organizer', rounds: 3, reason: '', reasonNote: '', createdAt: nowISO(),
    },
    {
      id: 'ev_demo4', title: '周四晚 · 桌游局', note: '新买的《阿瓦隆》，人齐就开',
      status: 'pending',
      options: [
        { id: 't1', dim: 'time', date: todayISO(3), time: '20:00', addedBy: 'organizer', byPerson: false },
        { id: 't2', dim: 'time', date: todayISO(4), time: '19:30', addedBy: 'organizer', byPerson: false },
        { id: 'p1', dim: 'place', label: '五道口 · 卡牌屋', addedBy: 'organizer', byPerson: false },
        { id: 'p2', dim: 'place', label: '中关村 · 桌游吧', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: '', place: '' },
      final: null, objections: [],
      log: [{ round: 1, by: 'organizer', type: 'propose', text: '发出邀请：2 个时间、2 个地点', at: nowISO() }],
      lastMove: 'organizer', rounds: 1, reason: '', reasonNote: '', createdAt: nowISO(),
    },
    {
      id: 'ev_demo5', title: '月底聚餐 · 火锅', note: '老规矩，AA',
      status: 'pending',
      options: [
        { id: 't1', dim: 'time', date: todayISO(12), time: '18:00', addedBy: 'organizer', byPerson: false },
        { id: 't2', dim: 'time', date: todayISO(13), time: '18:30', addedBy: 'organizer', byPerson: false },
        { id: 'p1', dim: 'place', label: '三里屯 · 大队长火锅', addedBy: 'organizer', byPerson: false },
        { id: 'p2', dim: 'place', label: '西单 · 巴奴毛肚', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: '', place: '' },
      final: null, objections: [],
      log: [{ round: 1, by: 'organizer', type: 'propose', text: '发出邀请：2 个时间、2 个地点', at: nowISO() }],
      lastMove: 'organizer', rounds: 1, reason: '', reasonNote: '', createdAt: nowISO(),
    },
    /* ---- 下面两条是更早的历史记录，用来让「月度分布」有走势可看 ---- */
    {
      id: 'ev_demo6', title: '国庆后 · 涮肉', note: '降温了，吃点热的',
      status: 'agreed',
      options: [
        { id: 't1', dim: 'time', date: todayISO(-62), time: '18:30', addedBy: 'organizer', byPerson: false },
        { id: 'p1', dim: 'place', label: '牛街 · 聚宝源', addedBy: 'organizer', byPerson: false },
        { id: 'p2', dim: 'place', label: '南锣鼓巷 · 老满', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: 't1', place: 'p1' },
      final: { time: 't1', place: 'p1', agreedAt: nowISO() },
      objections: [],
      log: [
        { round: 1, by: 'organizer', type: 'propose', text: '发出邀请', at: nowISO() },
        { round: 1, by: 'person', type: 'agree', text: '挑定了：牛街聚宝源', at: nowISO() },
      ],
      lastMove: 'person', rounds: 1, reason: '', reasonNote: '', createdAt: nowISO(),
    },
    {
      id: 'ev_demo7', title: '中秋 · 家里做饭', note: '我下厨，你带酒',
      status: 'declined',
      options: [
        { id: 't1', dim: 'time', date: todayISO(-84), time: '17:00', addedBy: 'organizer', byPerson: false },
        { id: 'p1', dim: 'place', label: '我家', addedBy: 'organizer', byPerson: false },
      ],
      selection: { time: '', place: '' },
      final: null, objections: [],
      log: [
        { round: 1, by: 'organizer', type: 'propose', text: '发出邀请', at: nowISO() },
        { round: 2, by: 'person', type: 'decline', text: '整场推脱：已有其他安排 —— 要回老家过节', at: nowISO() },
      ],
      lastMove: 'person', rounds: 2, reason: '已有其他安排', reasonNote: '要回老家过节', createdAt: nowISO(),
    },
  ];
  return {
    version: 2,
    config: {
      partyName: '我们的聚会',
      organizerName: '我',
      personName,
      personTitle: '被邀请人',
      reasons: REASONS.slice(),
    },
    events,
    meta: { createdAt: nowISO(), updatedAt: nowISO() },
  };
}

/** v1 事件（单时间/单地点）→ v2 结构 */
function migrateV1(ev) {
  const options = [
    { id: 't1', dim: 'time', date: ev.date || '', time: ev.time || '', addedBy: 'organizer', byPerson: false },
    { id: 'p1', dim: 'place', label: ev.place || '', addedBy: 'organizer', byPerson: false },
  ];
  if (ev.proposedDate || ev.proposedTime) {
    options.push({ id: 't2', dim: 'time', date: ev.proposedDate || ev.date || '', time: ev.proposedTime || ev.time || '', addedBy: 'person', byPerson: true });
  }
  if (ev.proposedPlace) {
    options.push({ id: 'p2', dim: 'place', label: ev.proposedPlace, addedBy: 'person', byPerson: true });
  }
  const status = ev.status === 'rescheduled' ? 'negotiating' : (ev.status || 'pending');
  const selection = { time: '', place: '' };
  let final = null;
  if (ev.status === 'accepted') {
    selection.time = 't1'; selection.place = 'p1';
    final = { time: 't1', place: 'p1', agreedAt: ev.replyAt || nowISO() };
  }
  const objections = ev.reason && ev.status === 'rescheduled'
    ? [{ dim: ev.proposedPlace ? 'place' : 'time', reason: ev.reason, note: ev.reasonNote || '', round: 1, by: 'person', at: ev.replyAt || nowISO(), resolved: false }]
    : [];
  return {
    id: ev.id, title: ev.title, note: ev.note || '',
    status: final ? 'agreed' : status === 'accepted' ? 'agreed' : status,
    options, selection, final, objections,
    log: [
      { round: 1, by: 'organizer', type: 'propose', text: '发出邀请', at: ev.createdAt || nowISO() },
      ev.replyAt ? { round: 1, by: 'person', type: 'note', text: `对方回复：${ev.status}${ev.reason ? '（' + ev.reason + '）' : ''}`, at: ev.replyAt } : null,
    ].filter(Boolean),
    lastMove: ev.replyAt ? 'person' : 'organizer',
    rounds: 1,
    reason: ev.reason || '', reasonNote: ev.reasonNote || '',
    createdAt: ev.createdAt || nowISO(),
  };
}

/* ------------------------------ 数据读写 ------------------------------ */

let db = null;

function load() {
  if (db) return db;
  if (fs.existsSync(DATA_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (raw.version === 2) {
        db = raw;
      } else {
        const fresh = seed();
        fresh.config = Object.assign(fresh.config, raw.config || {});
        fresh.events = Array.isArray(raw.events) ? raw.events.map(migrateV1) : [];
        db = fresh;
      }
      db.config = Object.assign(seed().config, db.config || {});
      db.events = Array.isArray(db.events) ? db.events : [];
      if (!db.config.organizerToken) db.config.organizerToken = uid('org_');
      if (!db.config.personToken) db.config.personToken = uid('per_');
      return db;
    } catch (e) {
      console.error('[warn] data.json 解析失败，使用示例数据重建:', e.message);
    }
  }
  db = seed();
  db.config.organizerToken = uid('org_');
  db.config.personToken = uid('per_');
  persist();
  return db;
}

function persist() {
  if (!db) return;
  db.version = 2;
  db.meta.updatedAt = nowISO();
  // 挂载卷首次启动时目录可能还不存在；写失败不要静默吞掉，否则数据丢了都不知道
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {
    if (e.code !== 'EEXIST') console.error('[error] 无法创建数据目录', DATA_DIR, e.message);
  }
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

/* ------------------------------ 候选与结果 ------------------------------ */

function optOf(ev, id) {
  return (ev.options || []).find((o) => o.id === id) || null;
}

/** 候选的人话描述 */
function describeOpt(opt) {
  if (!opt) return '';
  if (opt.dim === 'time') return `${opt.date} ${opt.time}`;
  return opt.label;
}

/** 当前已挑定的最终组合（全部维度都选中才算） */
function currentFinal(ev) {
  const sel = ev.selection || {};
  const ok = DIMS.every((d) => sel[d] && optOf(ev, sel[d]));
  if (!ok) return null;
  return {
    time: sel.time,
    place: sel.place,
    timeText: describeOpt(optOf(ev, sel.time)),
    placeText: describeOpt(optOf(ev, sel.place)),
    agreedAt: (ev.final && ev.final.agreedAt) || null,
  };
}

/** 已挑中的维度 / 仍缺的维度 */
function progressOf(ev) {
  const sel = ev.selection || {};
  const picked = DIMS.filter((d) => sel[d] && optOf(ev, sel[d]));
  return { picked, missing: DIMS.filter((d) => !picked.includes(d)) };
}

/* ------------------------------ 统计 ------------------------------ */

function statsOf(events) {
  const s = {
    total: events.length,
    pending: 0, negotiating: 0, agreed: 0, declined: 0,
    replied: 0, rate: 0,
    reasons: {}, reasonNotes: [],
    monthly: {}, rounds: {}, avgRounds: 0,
  };
  let roundSum = 0;
  let roundCnt = 0;

  events.forEach((ev) => {
    if (s[ev.status] !== undefined) s[ev.status] += 1;
    const settled = ev.status === 'agreed' || ev.status === 'declined';
    if (settled) s.replied += 1;
    // 推脱理由只统计「整场拒绝」
    if (ev.status === 'declined') {
      const key = (ev.reason || '其他').trim() || '其他';
      s.reasons[key] = (s.reasons[key] || 0) + 1;
      if (ev.reasonNote) s.reasonNotes.push({ id: ev.id, title: ev.title, reason: key, note: ev.reasonNote, at: ev.createdAt });
    }
    // 异议理由也进排行榜（带标记区分）
    (ev.objections || []).forEach((o) => {
      if (!o.reason) return;
      const key = `${DIM_LABEL[o.dim] || ''}异议 · ${o.reason}`;
      s.reasons[key] = (s.reasons[key] || 0) + 1;
    });
    if (ev.status === 'agreed') {
      roundSum += ev.rounds || 1;
      roundCnt += 1;
      s.rounds[ev.rounds || 1] = (s.rounds[ev.rounds || 1] || 0) + 1;
    }
  });

  s.rate = s.replied ? Math.round((s.agreed / s.replied) * 1000) / 10 : 0;
  s.avgRounds = roundCnt ? Math.round((roundSum / roundCnt) * 10) / 10 : 0;

  const now = new Date();
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    s.monthly[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] = { agreed: 0, declined: 0, negotiating: 0, pending: 0 };
  }
  events.forEach((ev) => {
    const anchor = ev.final && ev.final.agreedAt ? ev.final.agreedAt : ev.createdAt;
    const key = String(anchor || '').slice(0, 7);
    if (s.monthly[key] && s.monthly[key][ev.status] !== undefined) s.monthly[key][ev.status] += 1;
  });

  s.reasonRank = Object.entries(s.reasons)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  return s;
}

/* ------------------------------ 出参 ------------------------------ */

function publicEvent(ev, role) {
  const out = JSON.parse(JSON.stringify(ev));
  if (role === 'guest') {
    // 访客只看热闹：隐去备注类私密内容与整场推脱的详细说法
    out.note = '';
    delete out.reasonNote;
    out.objections = (out.objections || []).map((o) => ({ dim: o.dim, reason: o.reason, target: o.target, round: o.round, resolved: o.resolved }));
    out.log = out.log || [];
  }
  out.final = currentFinal(ev);
  out.progress = progressOf(ev);
  out.options = (ev.options || []).map((o) => Object.assign({}, o, { text: describeOpt(o) }));
  return out;
}

function snapshot(role) {
  const d = load();
  const events = d.events
    .slice()
    .sort((a, b) => {
      // 需要行动的排前面：待回复 / 协商中（轮到谁一目了然），然后按时间倒序
      const active = (e) => (e.status === 'pending' || e.status === 'negotiating' ? 0 : 1);
      return active(a) - active(b) || String(b.createdAt).localeCompare(String(a.createdAt));
    })
    .map((ev) => publicEvent(ev, role));
  const out = {
    role,
    config: {
      partyName: d.config.partyName,
      personName: d.config.personName,
      personTitle: d.config.personTitle,
      organizerName: role === 'guest' ? '' : d.config.organizerName,
      reasons: d.config.reasons,
    },
    events,
    stats: statsOf(d.events),
    serverTime: nowISO(),
  };
  if (role === 'organizer') {
    out.tokens = { organizer: d.config.organizerToken, person: d.config.personToken };
  }
  return out;
}

/* ------------------------------ HTTP 小工具 ------------------------------ */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    // 上公网后加的基础安全头：防 MIME 嗅探、防被别的站 iframe 套走
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 256 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      raw += c;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function roleOf(token) {
  const cfg = load().config;
  if (token && token === cfg.organizerToken) return 'organizer';
  if (token && token === cfg.personToken) return 'person';
  return 'guest';
}

/* ------------------------------ 协商动作 ------------------------------ */

/** 校验并规范化前端传来的候选数组 */
function normalizeOptions(list, who) {
  const out = [];
  const seen = new Set();
  (Array.isArray(list) ? list : []).forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const dim = raw.dim === 'place' ? 'place' : 'time';
    if (dim === 'time') {
      const date = String(raw.date || '').trim();
      const time = String(raw.time || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time) return;
      const key = `${date} ${time}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ dim, date, time, addedBy: who, byPerson: who === 'person' });
    } else {
      const label = String(raw.label || '').trim();
      if (!label) return;
      if (seen.has('P:' + label)) return;
      seen.add('P:' + label);
      out.push({ dim, label, addedBy: who, byPerson: who === 'person' });
    }
  });
  return out;
}

/** 组织者：改候选清单（可增可删可换），并按当前选择校验要不要回到 pending */
function organizerRevise(ev, body, res) {
  const newOpts = normalizeOptions(body.options, 'organizer');
  const times = newOpts.filter((o) => o.dim === 'time');
  const places = newOpts.filter((o) => o.dim === 'place');
  if (!times.length) return badRequest(res, '至少留一个时间候选');
  if (!places.length) return badRequest(res, '至少留一个地点候选');

  // 保留原有候选的 id（前端带回 id 的沿用），新增的重新编号
  const oldList = ev.options || [];
  const merged = [];
  newOpts.forEach((o) => {
    const old = oldList.find((x) => x.dim === o.dim && (
      o.dim === 'time' ? (x.date === o.date && x.time === o.time) : x.label === o.label
    ));
    merged.push(Object.assign({}, o, { id: old ? old.id : nextOptId({ options: merged.concat(oldList) }, o.dim) }));
  });
  // 去掉被删候选对应的选择
  const sel = ev.selection || {};
  DIMS.forEach((d) => {
    if (sel[d] && !merged.some((o) => o.id === sel[d])) sel[d] = '';
  });
  ev.selection = sel;
  ev.options = merged;

  const addedCount = merged.filter((m) => !oldList.some((o) => o.id === m.id)).length;

  if (ev.status === 'agreed') {
    // 已达成一致后又改：重新进入协商
    ev.status = 'negotiating';
    ev.final = null;
  } else if (ev.status === 'declined') {
    ev.status = 'negotiating';
    ev.reason = ''; ev.reasonNote = '';
  } else if (ev.status === 'pending' && !(ev.log || []).some((l) => l.by === 'person')) {
    ev.status = 'pending';
  } else {
    ev.status = 'negotiating';
  }

  // 异议标记为待处理
  (ev.objections || []).forEach((o) => { o.resolved = false; });
  // 组织者这一手，记为新一轮
  if (ev.status === 'negotiating') ev.rounds = (ev.rounds || 1) + 1;

  pushLog(ev, 'organizer', 'repropose',
    addedCount > 0
      ? `调整了候选，新增 ${addedCount} 个选项，重新发回给对方`
      : '调整了候选清单，重新发回给对方');
  ev.lastMove = 'organizer';
  persist();
  return json(res, 200, { ok: true, data: publicEvent(ev, 'organizer') });
}

function pushLog(ev, by, type, text) {
  ev.log = ev.log || [];
  ev.log.push({ round: ev.rounds || 1, by, type, text, at: nowISO() });
}

/** 被邀请人：挑选 / 提异议 / 整场推脱 */
function personRespond(ev, body, res) {
  const action = String(body.action || '');
  const options = ev.options || [];

  if (action === 'decline') {
    const reason = String(body.reason || '').trim();
    if (!reason) return badRequest(res, '整场推脱请选一个理由');
    ev.status = 'declined';
    ev.reason = reason;
    ev.reasonNote = String(body.reasonNote || '').trim();
    ev.selection = { time: '', place: '' };
    ev.final = null;
    pushLog(ev, 'person', 'decline', `整场推脱：${reason}${ev.reasonNote ? ' —— ' + ev.reasonNote : ''}`);
    ev.lastMove = 'person';
    persist();
    return json(res, 200, { ok: true, data: publicEvent(ev, 'person') });
  }

  if (action !== 'reply' && action !== 'pick') return badRequest(res, '未知的操作');

  // 1) 逐维度挑选（可部分挑选）
  const sel = ev.selection || { time: '', place: '' };
  DIMS.forEach((d) => {
    if (body.selection && body.selection[d] !== undefined) {
      const id = String(body.selection[d] || '');
      if (!id) { sel[d] = ''; return; }
      const opt = options.find((o) => o.id === id && o.dim === d);
      if (!opt) throwBad(`${DIM_LABEL[d]}选项不存在`);
      sel[d] = id;
    }
  });
  ev.selection = sel;

  // 2) 新增自己提的候选
  const added = normalizeOptions(body.newOptions, 'person');
  added.forEach((o) => {
    const dup = options.some((x) => x.dim === o.dim && (
      o.dim === 'time' ? (x.date === o.date && x.time === o.time) : x.label === o.label
    ));
    if (!dup) options.push(Object.assign({}, o, { id: nextOptId(ev, o.dim) }));
  });
  ev.options = options;

  // 3) 异议
  const objs = Array.isArray(body.objections) ? body.objections : [];
  let objectCount = 0;
  for (const raw of objs) {
    const dim = raw.dim === 'place' ? 'place' : raw.dim === 'time' ? 'time' : null;
    if (!dim) continue;
    const reason = String(raw.reason || '').trim();
    if (!reason) return badRequest(res, `${DIM_LABEL[dim]}的异议还没选理由`);
    const oid = raw.oid && optOf(ev, raw.oid) ? String(raw.oid) : '';
    const objOpt = oid ? optOf(ev, oid) : null;
    const objText = objOpt ? describeOpt(objOpt) : '';
    ev.objections = ev.objections || [];
    ev.objections.push({
      dim, oid, reason,
      target: objText,
      note: String(raw.note || '').trim(),
      round: (ev.rounds || 1) + 1,
      by: 'person',
      at: nowISO(),
      resolved: false,
    });
    objectCount += 1;
    const label = objText ? `${DIM_LABEL[dim]}「${objText}」` : DIM_LABEL[dim];
    pushLog(ev, 'person', 'object', `不接受${label}：${reason}${raw.note ? ' —— ' + String(raw.note).trim() : ''}`);
  }

  // 4) 判定结果
  const pickedNow = DIMS.filter((d) => sel[d] && optOf(ev, sel[d]));
  const complete = pickedNow.length === DIMS.length;

  if (complete && objectCount === 0) {
    // 全部挑齐且无新异议 → 达成一致
    ev.status = 'agreed';
    ev.final = { time: sel.time, place: sel.place, agreedAt: nowISO() };
    ev.reason = ''; ev.reasonNote = '';
    if (ev.final) {
      pushLog(ev, 'person', 'agree',
        `达成一致：${describeOpt(optOf(ev, sel.time))} · ${describeOpt(optOf(ev, sel.place))}`);
    }
    ev.lastMove = 'person';
    persist();
    return json(res, 200, { ok: true, data: publicEvent(ev, 'person') });
  }

  if (objectCount > 0 || (pickedNow.length > 0 && !complete) || added.length > 0) {
    // 有异议 / 有挑中的部分 / 自己补了候选 → 打回组织者，进入下一轮
    if (ev.status !== 'negotiating' && ev.status !== 'agreed') ev.rounds = (ev.rounds || 1) + 1;
    ev.status = 'negotiating';
    ev.final = null;
    if (pickedNow.length) {
      pushLog(ev, 'person', 'pick',
        `认可了${pickedNow.map((d) => DIM_LABEL[d]).join('、')}：${pickedNow.map((d) => describeOpt(optOf(ev, sel[d]))).join(' · ')}`);
    }
    if (added.length) {
      pushLog(ev, 'person', 'addOption', `自己补了 ${added.length} 个候选：${added.map(describeOpt).join('、')}`);
    }
    pushLog(ev, 'person', 'handback', `打回给组织者，等组织者给出新方案`);
    ev.lastMove = 'person';
    persist();
    return json(res, 200, { ok: true, data: publicEvent(ev, 'person') });
  }

  return badRequest(res, '请至少挑一项，或提一条异议');
}

function throwBad(msg) { const e = new Error(msg); e.bad = true; throw e; }
function badRequest(res, msg) { return json(res, 400, { ok: false, error: msg }); }

/* ------------------------------ 路由 ------------------------------ */

async function handleApi(req, res, url) {
  const role = roleOf(url.searchParams.get('t') || '');
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const sub = parts[0] || '';
  const method = req.method.toUpperCase();

  if (sub === 'state' && method === 'GET') {
    return json(res, 200, { ok: true, data: snapshot(role) });
  }

  // 新建邀请（组织者）
  if (sub === 'events' && method === 'POST') {
    if (role !== 'organizer') return json(res, 403, { ok: false, error: '只有组织者可以发起邀请' });
    const body = await readBody(req);
    const title = String(body.title || '').trim();
    if (!title) return badRequest(res, '请填写聚会主题');

    // 兼容两种传法：options 数组，或 times/places 两个数组
    let rawOptions = body.options;
    if (!rawOptions) {
      rawOptions = []
        .concat((body.times || []).map((t) => Object.assign({ dim: 'time' }, t)))
        .concat((body.places || []).map((p) => Object.assign({ dim: 'place' }, p)));
    }
    const normalized = normalizeOptions(rawOptions, 'organizer');
    const times = normalized.filter((o) => o.dim === 'time');
    const places = normalized.filter((o) => o.dim === 'place');
    if (!times.length) return badRequest(res, '至少给一个时间候选');
    if (!places.length) return badRequest(res, '至少给一个地点候选');

    const ev = {
      id: uid('ev_'),
      title,
      note: String(body.note || '').trim(),
      status: 'pending',
      options: [],
      selection: { time: '', place: '' },
      final: null,
      objections: [],
      log: [],
      lastMove: 'organizer',
      rounds: 1,
      reason: '', reasonNote: '',
      createdAt: nowISO(),
    };
    normalized.forEach((o) => ev.options.push(Object.assign({}, o, { id: nextOptId(ev, o.dim) })));
    pushLog(ev, 'organizer', 'propose', `发出邀请：${times.length} 个时间候选、${places.length} 个地点候选`);
    db.events.push(ev);
    persist();
    return json(res, 200, { ok: true, data: publicEvent(ev, role) });
  }

  // 单条邀请的协商动作
  if (parts[0] === 'events' && parts[1] && method === 'PATCH') {
    const ev = db.events.find((e) => e.id === parts[1]);
    if (!ev) return json(res, 404, { ok: false, error: '找不到这条邀请' });
    const body = await readBody(req);
    try {
      if (role === 'person') return personRespond(ev, body, res);
      if (role === 'organizer') {
        // 编辑基本信息
        if (body.action === 'edit' || (!body.action && (body.title !== undefined || body.note !== undefined))) {
          if (body.title !== undefined) {
            const t = String(body.title).trim();
            if (!t) return badRequest(res, '聚会主题不能为空');
            ev.title = t;
          }
          if (body.note !== undefined) ev.note = String(body.note).trim();
          if (body.options) return organizerRevise(ev, body, res);
          persist();
          return json(res, 200, { ok: true, data: publicEvent(ev, 'organizer') });
        }
        if (body.action === 'revise' || body.options) return organizerRevise(ev, body, res);
        if (body.action === 'cancel') {
          // 撤回邀请，回到发起前的状态
          if (!ev.log || !ev.log.length) return badRequest(res, '没有可撤回的内容');
          ev.status = 'pending';
          ev.rounds = 1;
          ev.selection = { time: '', place: '' };
          ev.final = null;
          ev.objections = [];
          ev.log = [{ round: 1, by: 'organizer', type: 'propose', text: '重新发出邀请', at: nowISO() }];
          ev.lastMove = 'organizer';
          persist();
          return json(res, 200, { ok: true, data: publicEvent(ev, 'organizer') });
        }
        return badRequest(res, '未知的操作');
      }
      return json(res, 403, { ok: false, error: '当前身份无权修改这条邀请' });
    } catch (e) {
      if (e.bad) return badRequest(res, e.message);
      throw e;
    }
  }

  // 删除邀请
  if (parts[0] === 'events' && parts[1] && method === 'DELETE') {
    if (role !== 'organizer') return json(res, 403, { ok: false, error: '只有组织者可以删除邀请' });
    const idx = db.events.findIndex((e) => e.id === parts[1]);
    if (idx < 0) return json(res, 404, { ok: false, error: '找不到这条邀请' });
    db.events.splice(idx, 1);
    persist();
    return json(res, 200, { ok: true });
  }

  // 配置
  if (sub === 'config' && method === 'PATCH') {
    if (role !== 'organizer') return json(res, 403, { ok: false, error: '只有组织者可以修改设置' });
    const body = await readBody(req);
    if (body.partyName !== undefined) db.config.partyName = String(body.partyName).trim() || '我们的聚会';
    if (body.personName !== undefined) db.config.personName = String(body.personName).trim() || 'TA';
    if (body.personTitle !== undefined) db.config.personTitle = String(body.personTitle).trim() || '被邀请人';
    if (body.organizerName !== undefined) db.config.organizerName = String(body.organizerName).trim() || '我';
    if (Array.isArray(body.reasons) && body.reasons.length) {
      db.config.reasons = body.reasons.map((r) => String(r).trim()).filter(Boolean).slice(0, 20);
    }
    persist();
    return json(res, 200, { ok: true, data: { config: snapshot('organizer').config } });
  }

  return json(res, 404, { ok: false, error: '接口不存在' });
}

/* ------------------------------ 静态资源 ------------------------------ */

function serveStatic(req, res, url) {
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch (e) {
    // 形如 /%E0%A4%A 的坏编码会让 decodeURIComponent 抛异常，不能让它把进程带崩
    res.writeHead(400); res.end('Bad Request');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';

  // 上公网后路径穿越是真威胁：必须用 path.relative 判断，
  // 简单 startsWith 会放过 /public-evil 这种兄弟目录
  const filePath = path.resolve(PUBLIC_DIR, '.' + path.posix.normalize(rel));
  const relToPublic = path.relative(PUBLIC_DIR, filePath);
  if (relToPublic.startsWith('..') || path.isAbsolute(relToPublic)) {
    res.writeHead(403); res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, buf) => {
    if (err) {
      if (!path.extname(filePath)) {
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
          if (e2) { res.writeHead(404); res.end('Not Found'); return; }
          res.writeHead(200, { 'Content-Type': MIME['.html'] });
          res.end(html);
        });
        return;
      }
      res.writeHead(404); res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
    });
    res.end(buf);
  });
}

// host 头也可能被伪造（比如 Host: a b），拿它当 base 一样会炸，所以也得校验
function baseOrigin(req) {
  const raw = String(req.headers.host || '');
  if (/^[A-Za-z0-9.\-]+(:\d{1,5})?$/.test(raw)) {
    try {
      return new URL(`http://${raw}`).origin;
    } catch (e) { /* 落到下面兜底 */ }
  }
  return 'http://localhost';
}

const server = http.createServer((req, res) => {
  // 上公网后任何人都能发畸形 URL（//、/\、非法百分号编码…）。
  // new URL 对 "//" 这种会直接抛 ERR_INVALID_URL，不兜住就是一个远程 DoS。
  let url;
  try {
    url = new URL(req.url, baseOrigin(req));
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((e) => {
      console.error('[api error]', e);
      json(res, 500, { ok: false, error: e.message || '服务器内部错误' });
    });
    return;
  }
  serveStatic(req, res, url);
});

function lanIPs() {
  const out = [];
  Object.values(os.networkInterfaces()).forEach((list) => {
    (list || []).forEach((n) => {
      if (n.family === 'IPv4' && !n.internal) out.push(n.address);
    });
  });
  return out;
}

load();

/** 猜一下当前跑在哪个云平台、公网地址是什么，好把完整链接打出来 */
function publicBase() {
  const env = process.env;
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/$/, '');            // 手动指定
  if (env.RENDER_EXTERNAL_URL) return env.RENDER_EXTERNAL_URL.replace(/\/$/, ''); // Render
  if (env.RAILWAY_PUBLIC_DOMAIN) return `https://${env.RAILWAY_PUBLIC_DOMAIN}`;   // Railway
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}`;                  // Vercel
  if (env.FLY_APP_NAME) return `https://${env.FLY_APP_NAME}.fly.dev`;      // Fly.io
  if (env.ZEABUR_WEB_URL) return env.ZEABUR_WEB_URL.replace(/\/$/, '');    // Zeabur
  return '';
}

server.listen(PORT, '0.0.0.0', () => {
  const cfg = db.config;
  const base = publicBase();
  const at = (p) => (base ? `${base}${p}` : `http://localhost:${PORT}${p}`);
  const lines = [''];
  lines.push('  聚会邀请提报 · 多候选协商版 已启动');
  lines.push('  ─────────────────────────────────────────────');
  lines.push(`  我的后台：      ${at(`/?t=${cfg.organizerToken}`)}`);
  lines.push(`  ${cfg.personName} 的审批：`);
  lines.push(`                  ${at(`/?t=${cfg.personToken}`)}`);
  if (!base) {
    lanIPs().forEach((ip) => {
      lines.push(`  手机同一 WiFi： http://${ip}:${PORT}/?t=${cfg.personToken}`);
    });
  }
  lines.push(`  只读看板：      ${at('/')}`);
  lines.push('  ─────────────────────────────────────────────');
  lines.push(`  数据目录：${DATA_DIR}`);
  lines.push(base
    ? '  云托管模式：把上面「审批」那条链接发给对方即可'
    : '  本地模式：收到对方回复后刷新页面就能看到');
  lines.push('');
  console.log(lines.join('\n'));
});
