/**
 * 聚会邀请提报 · 本地数据服务
 * 零依赖 Node 服务：托管静态页面 + 提供数据接口 + 落盘 JSON
 *
 * 启动：node server.js
 * 端口：默认 4173，可用环境变量 PORT 覆盖
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'data.json');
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

/* ------------------------------ 数据层 ------------------------------ */

const REASONS = ['加班', '家里有事', '身体不舒服', '已有其他安排', '出差 / 不在本地', '太累了想休息', '临时变卦', '其他'];

function uid(prefix = '') {
  return prefix + crypto.randomBytes(6).toString('hex');
}

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function seed() {
  const personName = '老王';
  const events = [
    {
      id: 'ev_demo1', title: '周五下班小聚 · 烧烤', date: todayISO(-21),
      time: '19:00', place: '望京 · 老街烧烤', note: '就咱们几个老熟人，撸串喝茶',
      status: 'accepted', reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: '',
    },
    {
      id: 'ev_demo2', title: '周末爬山 + 野餐', date: todayISO(-14),
      time: '09:30', place: '香山北门集合', note: '天气预报说晴，带好水',
      status: 'declined', reason: '加班', reasonNote: '季度模型要交付，周末得蹲公司', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: '',
    },
    {
      id: 'ev_demo3', title: '生日饭局 · 江浙菜', date: todayISO(-7),
      time: '18:30', place: '国贸 · 苏浙汇', note: '提前订了包间，别迟到',
      status: 'rescheduled', reason: '家里有事', reasonNote: '孩子发烧，实在走不开',
      proposedDate: todayISO(-5), proposedTime: '19:00', proposedPlace: '', replyAt: '', createdAt: '',
    },
    {
      id: 'ev_demo4', title: '周四晚 · 桌游局', date: todayISO(3),
      time: '20:00', place: '五道口 · 卡牌屋', note: '新买的《阿瓦隆》，人齐就开',
      status: 'pending', reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: '',
    },
    {
      id: 'ev_demo5', title: '月底聚餐 · 火锅', date: todayISO(12),
      time: '18:00', place: '三里屯 · 大队长火锅', note: '老规矩，AA',
      status: 'pending', reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: '',
    },
  ];
  return {
    version: 1,
    config: {
      partyName: '我们的聚会',
      organizerName: '我',
      personName,
      personTitle: '被邀请人',
      reasons: REASONS.slice(),
    },
    events,
    meta: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  };
}

let db = null;

function load() {
  if (db) return db;
  if (fs.existsSync(DATA_FILE)) {
    try {
      db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      // 容错：补齐缺失字段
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
  db.meta.updatedAt = new Date().toISOString();
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

/* ------------------------------ 工具函数 ------------------------------ */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('请求体不是合法 JSON'));
      }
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

/** 按角色裁剪事件字段：访客看不到私密备注/理由细节由前端控制，这里做最小化过滤 */
function publicEvent(ev, role) {
  const base = {
    id: ev.id,
    title: ev.title,
    date: ev.date,
    time: ev.time,
    place: ev.place,
    note: ev.note,
    status: ev.status,
    reason: ev.reason,
    reasonNote: ev.reasonNote,
    proposedDate: ev.proposedDate,
    proposedTime: ev.proposedTime,
    proposedPlace: ev.proposedPlace,
    replyAt: ev.replyAt,
    createdAt: ev.createdAt,
  };
  if (role === 'guest') {
    // 访客只要看得懂的公开信息即可
    delete base.reasonNote;
  }
  return base;
}

function statsOf(events) {
  const s = {
    total: events.length,
    pending: 0, accepted: 0, declined: 0, rescheduled: 0,
    replied: 0, rate: 0,
    reasons: {}, reasonNotes: [],
    monthly: {},
  };
  events.forEach((ev) => {
    if (s[ev.status] !== undefined) s[ev.status] += 1;
    if (ev.status !== 'pending') s.replied += 1;
    if (ev.status === 'declined' || ev.status === 'rescheduled') {
      const key = (ev.reason || '其他').trim() || '其他';
      s.reasons[key] = (s.reasons[key] || 0) + 1;
      if (ev.reasonNote) s.reasonNotes.push({ id: ev.id, title: ev.title, date: ev.date, reason: key, note: ev.reasonNote });
    }
  });
  s.rate = s.replied ? Math.round((s.accepted / s.replied) * 1000) / 10 : 0;
  // 按月聚合（近 6 个月）
  const now = new Date();
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    s.monthly[key] = { accepted: 0, declined: 0, rescheduled: 0, pending: 0 };
  }
  events.forEach((ev) => {
    if (!ev.date) return;
    const key = String(ev.date).slice(0, 7);
    if (s.monthly[key] && s.monthly[key][ev.status] !== undefined) s.monthly[key][ev.status] += 1;
  });
  // 理由排行（降序）
  s.reasonRank = Object.entries(s.reasons)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  return s;
}

function snapshot(role) {
  const d = load();
  const events = d.events
    .slice()
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)))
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
    serverTime: new Date().toISOString(),
  };
  // 只有组织者能拿到分享链接所需的 token
  if (role === 'organizer') {
    out.tokens = { organizer: d.config.organizerToken, person: d.config.personToken };
  }
  return out;
}

function badRequest(res, msg) {
  return json(res, 400, { ok: false, error: msg });
}

/* ------------------------------ 路由 ------------------------------ */

async function handleApi(req, res, url) {
  const role = roleOf(url.searchParams.get('t') || '');
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const sub = parts[0] || '';
  const method = req.method.toUpperCase();

  // GET /api/state —— 拉取当前角色可见的全量数据
  if (sub === 'state' && method === 'GET') {
    return json(res, 200, { ok: true, data: snapshot(role) });
  }

  // POST /api/events —— 发起邀请（仅组织者）
  if (sub === 'events' && method === 'POST') {
    if (role !== 'organizer') return json(res, 403, { ok: false, error: '只有组织者可以发起邀请' });
    const body = await readBody(req);
    const title = String(body.title || '').trim();
    const date = String(body.date || '').trim();
    const time = String(body.time || '').trim();
    const place = String(body.place || '').trim();
    if (!title) return badRequest(res, '请填写聚会主题');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest(res, '请选择合法的日期');
    if (!time) return badRequest(res, '请填写时间');
    if (!place) return badRequest(res, '请填写地点');
    const ev = {
      id: uid('ev_'),
      title, date, time, place,
      note: String(body.note || '').trim(),
      status: 'pending',
      reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '',
      replyAt: '', createdAt: new Date().toISOString(),
    };
    db.events.push(ev);
    persist();
    return json(res, 200, { ok: true, data: publicEvent(ev, role) });
  }

  // PATCH /api/events/:id —— 审批回复（被邀请人） / 组织者改邀请信息
  if (parts[0] === 'events' && parts[1] && method === 'PATCH') {
    const ev = db.events.find((e) => e.id === parts[1]);
    if (!ev) return json(res, 404, { ok: false, error: '找不到这条邀请' });
    const body = await readBody(req);

    if (role === 'person') {
      const status = String(body.status || '');
      if (!['accepted', 'declined', 'rescheduled', 'pending'].includes(status)) {
        return badRequest(res, '无效的审批结果');
      }
      if (status === 'declined' || status === 'rescheduled') {
        const reason = String(body.reason || '').trim();
        if (!reason) return badRequest(res, '请选择或填写理由');
        ev.reason = reason;
        ev.reasonNote = String(body.reasonNote || '').trim();
      } else {
        ev.reason = '';
        ev.reasonNote = '';
      }
      if (status === 'rescheduled') {
        const pd = String(body.proposedDate || '').trim();
        const pt = String(body.proposedTime || '').trim();
        const pp = String(body.proposedPlace || '').trim();
        if (!pd && !pt && !pp) return badRequest(res, '要求改期时，至少提出一个新时间或新地点');
        ev.proposedDate = /^\d{4}-\d{2}-\d{2}$/.test(pd) ? pd : '';
        ev.proposedTime = pt;
        ev.proposedPlace = pp;
      } else {
        ev.proposedDate = ''; ev.proposedTime = ''; ev.proposedPlace = '';
      }
      ev.status = status;
      ev.replyAt = status === 'pending' ? '' : new Date().toISOString();
      persist();
      return json(res, 200, { ok: true, data: publicEvent(ev, role) });
    }

    if (role === 'organizer') {
      // 采纳被邀请人提出的改期建议
      if (body.action === 'acceptProposal') {
        if (ev.proposedDate) ev.date = ev.proposedDate;
        if (ev.proposedTime) ev.time = ev.proposedTime;
        if (ev.proposedPlace) ev.place = ev.proposedPlace;
        ev.status = 'accepted';
        ev.reason = '';
        ev.reasonNote = '';
        ev.proposedDate = ''; ev.proposedTime = ''; ev.proposedPlace = '';
        ev.replyAt = new Date().toISOString();
        persist();
        return json(res, 200, { ok: true, data: publicEvent(ev, role) });
      }
      // 编辑邀请信息
      const fields = ['title', 'date', 'time', 'place', 'note'];
      const changed = {};
      fields.forEach((f) => {
        if (body[f] !== undefined) {
          const v = String(body[f]).trim();
          if (f === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) { changed.__bad = true; return; }
          if ((f === 'title' || f === 'date' || f === 'time' || f === 'place') && !v) { changed.__bad = true; return; }
          changed[f] = v;
        }
      });
      if (changed.__bad) return badRequest(res, '必填项不能为空，日期格式需为 YYYY-MM-DD');
      delete changed.__bad;
      Object.assign(ev, changed);
      persist();
      return json(res, 200, { ok: true, data: publicEvent(ev, role) });
    }

    return json(res, 403, { ok: false, error: '当前身份无权修改这条邀请' });
  }

  // DELETE /api/events/:id —— 删除邀请（仅组织者）
  if (parts[0] === 'events' && parts[1] && method === 'DELETE') {
    if (role !== 'organizer') return json(res, 403, { ok: false, error: '只有组织者可以删除邀请' });
    const idx = db.events.findIndex((e) => e.id === parts[1]);
    if (idx < 0) return json(res, 404, { ok: false, error: '找不到这条邀请' });
    db.events.splice(idx, 1);
    persist();
    return json(res, 200, { ok: true });
  }

  // PATCH /api/config —— 改配置（仅组织者）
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

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, rel);
  // 防目录穿越
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      // 分享单页（?t=... 或任意路径）统一回落到 index.html，方便直接粘贴链接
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
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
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
  const nics = os.networkInterfaces();
  Object.values(nics).forEach((list) => {
    (list || []).forEach((n) => {
      if (n.family === 'IPv4' && !n.internal) out.push(n.address);
    });
  });
  return out;
}

load();

server.listen(PORT, '0.0.0.0', () => {
  const cfg = db.config;
  const lines = [];
  lines.push('');
  lines.push('  聚会邀请提报 已启动');
  lines.push('  ─────────────────────────────────────────────');
  lines.push(`  本机打开：      http://localhost:${PORT}/?t=${cfg.organizerToken}`);
  lanIPs().forEach((ip) => {
    lines.push(`  手机同一 WiFi： http://${ip}:${PORT}/?t=${cfg.organizerToken}`);
  });
  lines.push(`  ${cfg.personName} 的审批链接：`);
  lines.push(`                  http://localhost:${PORT}/?t=${cfg.personToken}`);
  lanIPs().forEach((ip) => {
    lines.push(`                  http://${ip}:${PORT}/?t=${cfg.personToken}`);
  });
  lines.push(`  只读看板：      http://localhost:${PORT}/`);
  lines.push('  ─────────────────────────────────────────────');
  lines.push('  数据文件：data.json（可备份/迁移）  按 Ctrl+C 停止');
  lines.push('');
  console.log(lines.join('\n'));
});
