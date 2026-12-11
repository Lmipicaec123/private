/* =========================================================
   聚会邀请提报 · 前端逻辑
   三种身份：
     organizer（组织者）—— 发起/编辑邀请、采纳改期、看全部统计
     person（被邀请人）—— 对每条邀请审批：同意/推脱/要求改期
     guest（访客）     —— 只读看板
   数据层：优先调用 /api/*（Node 服务），失败时退回 localStorage（直接双击 html 也能玩）
   ========================================================= */

(function () {
  'use strict';

  const LS_KEY = 'party_invite_db_v1';
  const STATUS_TEXT = {
    pending: '待回复',
    accepted: '已同意',
    declined: '已推脱',
    rescheduled: '待改期',
  };
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const state = {
    role: 'guest',
    token: '',
    data: null,
    mode: 'api',        // api | local
    filter: 'all',
    editingId: null,    // 组织者正在编辑的邀请 id
    modalEventId: null,
    modalStatus: '',
    modalReason: '',
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  /* ------------------------ 小工具 ------------------------ */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function parseDate(s) {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function dayParts(s) {
    const d = parseDate(s);
    return {
      day: String(d.getDate()).padStart(2, '0'),
      mon: `${d.getMonth() + 1}月`,
      wk: WEEK[d.getDay()],
    };
  }

  function relTime(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '';
    const diff = Date.now() - t;
    const min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return `${min} 分钟前`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h} 小时前`;
    const day = Math.floor(h / 24);
    if (day < 30) return `${day} 天前`;
    const d = new Date(iso);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  function daysUntil(s) {
    const a = parseDate(s);
    const b = parseDate(todayStr());
    return Math.round((a - b) / 86400000);
  }

  let toastTimer = null;
  function toast(msg, isErr) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (isErr ? ' err' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.className = 'toast';
      setTimeout(() => { el.hidden = true; }, 260);
    }, 2400);
  }

  /* ------------------------ 数据层 ------------------------ */

  const api = {
    async call(path, opts) {
      const o = Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {});
      const url = `./api/${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(state.token)}`;
      const res = await fetch(url, o);
      let body = null;
      try { body = await res.json(); } catch (e) { body = { ok: false, error: '服务返回异常' }; }
      if (!res.ok || !body.ok) throw new Error((body && body.error) || `请求失败 (${res.status})`);
      return body.data;
    },
    state() { return this.call('state'); },
    create(ev) { return this.call('events', { method: 'POST', body: JSON.stringify(ev) }); },
    patch(id, payload) { return this.call(`events/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }); },
    remove(id) { return this.call(`events/${id}`, { method: 'DELETE' }); },
    config(payload) { return this.call('config', { method: 'PATCH', body: JSON.stringify(payload) }); },
  };

  /**
   * 本地模式（无后端时的兜底）：
   * 与服务端同一套数据形状，写进 localStorage，方便直接双击 index.html 试玩。
   * 局限：不同设备之间不共享数据；想跨设备审批请用 node server.js 启动。
   */
  const local = {
    read() {
      try {
        const raw = localStorage.getItem(LS_KEY);
        if (raw) return JSON.parse(raw);
      } catch (e) { /* ignore */ }
      const d = local.seed();
      local.write(d);
      return d;
    },
    write(d) {
      d.meta = d.meta || {};
      d.meta.updatedAt = new Date().toISOString();
      localStorage.setItem(LS_KEY, JSON.stringify(d));
    },
    seed() {
      const off = (n) => {
        const d = new Date();
        d.setDate(d.getDate() + n);
        return d.toISOString().slice(0, 10);
      };
      return {
        version: 1,
        config: {
          partyName: '我们的聚会',
          organizerName: '我',
          personName: '老王',
          personTitle: '被邀请人',
          reasons: ['加班', '家里有事', '身体不舒服', '已有其他安排', '出差 / 不在本地', '太累了想休息', '临时变卦', '其他'],
        },
        events: [
          { id: 'd1', title: '周五下班小聚 · 烧烤', date: off(-21), time: '19:00', place: '望京 · 老街烧烤', note: '就咱们几个老熟人', status: 'accepted', reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: new Date().toISOString() },
          { id: 'd2', title: '周末爬山 + 野餐', date: off(-14), time: '09:30', place: '香山北门集合', note: '', status: 'declined', reason: '加班', reasonNote: '季度模型要交付，周末蹲公司', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: new Date().toISOString(), createdAt: new Date().toISOString() },
          { id: 'd3', title: '生日饭局 · 江浙菜', date: off(-7), time: '18:30', place: '国贸 · 苏浙汇', note: '订了包间', status: 'rescheduled', reason: '家里有事', reasonNote: '孩子发烧，走不开', proposedDate: off(-5), proposedTime: '19:00', proposedPlace: '', replyAt: new Date().toISOString(), createdAt: new Date().toISOString() },
          { id: 'd4', title: '周四晚 · 桌游局', date: off(3), time: '20:00', place: '五道口 · 卡牌屋', note: '人齐就开', status: 'pending', reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: new Date().toISOString() },
          { id: 'd5', title: '月底聚餐 · 火锅', date: off(12), time: '18:00', place: '三里屯 · 大队长火锅', note: 'AA', status: 'pending', reason: '', reasonNote: '', proposedDate: '', proposedTime: '', proposedPlace: '', replyAt: '', createdAt: new Date().toISOString() },
        ],
        meta: {},
      };
    },
    snapshot(role) {
      const d = local.read();
      const events = d.events.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));
      return {
        role,
        config: {
          partyName: d.config.partyName, personName: d.config.personName,
          personTitle: d.config.personTitle,
          organizerName: role === 'guest' ? '' : d.config.organizerName,
          reasons: d.config.reasons,
        },
        events: events.map((ev) => {
          const o = Object.assign({}, ev);
          if (role === 'guest') delete o.reasonNote;
          return o;
        }),
        stats: computeStats(d.events),
        serverTime: new Date().toISOString(),
      };
    },
    create(ev) {
      const d = local.read();
      const item = Object.assign({
        id: 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        status: 'pending', reason: '', reasonNote: '', proposedDate: '', proposedTime: '',
        proposedPlace: '', replyAt: '', createdAt: new Date().toISOString(),
      }, ev);
      d.events.push(item);
      local.write(d);
      return item;
    },
    patch(id, payload) {
      const d = local.read();
      const ev = d.events.find((e) => e.id === id);
      if (!ev) throw new Error('找不到这条邀请');
      if (payload.action === 'acceptProposal') {
        if (ev.proposedDate) ev.date = ev.proposedDate;
        if (ev.proposedTime) ev.time = ev.proposedTime;
        if (ev.proposedPlace) ev.place = ev.proposedPlace;
        ev.status = 'accepted';
        ev.reason = ''; ev.reasonNote = '';
        ev.proposedDate = ''; ev.proposedTime = ''; ev.proposedPlace = '';
        ev.replyAt = new Date().toISOString();
      } else if (payload.status) {
        ev.status = payload.status;
        if (payload.status === 'declined' || payload.status === 'rescheduled') {
          ev.reason = payload.reason || '';
          ev.reasonNote = payload.reasonNote || '';
        } else {
          ev.reason = ''; ev.reasonNote = '';
        }
        if (payload.status === 'rescheduled') {
          ev.proposedDate = payload.proposedDate || '';
          ev.proposedTime = payload.proposedTime || '';
          ev.proposedPlace = payload.proposedPlace || '';
        } else {
          ev.proposedDate = ''; ev.proposedTime = ''; ev.proposedPlace = '';
        }
        ev.replyAt = payload.status === 'pending' ? '' : new Date().toISOString();
      } else {
        ['title', 'date', 'time', 'place', 'note'].forEach((f) => {
          if (payload[f] !== undefined) ev[f] = payload[f];
        });
      }
      local.write(d);
      return ev;
    },
    remove(id) {
      const d = local.read();
      d.events = d.events.filter((e) => e.id !== id);
      local.write(d);
    },
    config(payload) {
      const d = local.read();
      Object.assign(d.config, payload);
      local.write(d);
      return { config: d.config };
    },
  };

  function computeStats(events) {
    const s = { total: events.length, pending: 0, accepted: 0, declined: 0, rescheduled: 0, replied: 0, rate: 0, reasons: {}, reasonRank: [], reasonNotes: [], monthly: {} };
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
    const now = new Date();
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      s.monthly[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] = { accepted: 0, declined: 0, rescheduled: 0, pending: 0 };
    }
    events.forEach((ev) => {
      const k = String(ev.date || '').slice(0, 7);
      if (s.monthly[k] && s.monthly[k][ev.status] !== undefined) s.monthly[k][ev.status] += 1;
    });
    s.reasonRank = Object.entries(s.reasons).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
    return s;
  }

  /* ------------------------ 渲染 ------------------------ */

  function renderIdentity() {
    const { role, config } = state.data;
    const chip = $('#roleChip');
    chip.dataset.role = role;
    const roleName = { organizer: '组织者', person: config.personTitle || '被邀请人', guest: '只读看板' }[role];
    $('#roleLabel').textContent = roleName;

    let icon = '👀';
    let html = '';
    if (role === 'organizer') {
      icon = '🧑‍💼';
      html = `你正在以 <b>组织者</b> 的身份查看 —— 可以发起邀请、编辑时间地点、采纳 TA 的改期建议、看全部统计。`;
      if (state.mode === 'local') {
        html += ` <br><span style="color:#a9691a">当前是本地演示模式（数据只存在这台设备的浏览器里）。想真正把链接发给 TA，请用 <b>node server.js</b> 启动。</span>`;
      }
    } else if (role === 'person') {
      icon = '📮';
      html = `你是 <b>${esc(config.personName)}</b> —— 这里有 ${esc(config.organizerName || '对方')} 发来的聚会邀请，点「回复」告诉 TA 来不来。`;
    } else {
      icon = '👀';
      html = `你在看 <b>${esc(config.partyName)}</b> 的公开看板 —— 只能查看，不能修改。`;
    }
    $('#identityStrip').innerHTML = `<span class="is-icon">${icon}</span><span>${html}</span>`;
  }

  function renderStats() {
    const s = state.data.stats;
    $('#rateValue').textContent = s.replied ? s.rate.toFixed(0) : '0';
    $('#rateSub').textContent = `已回复 ${s.replied} 场 / 共 ${s.total} 场`;
    $('#stAccepted').textContent = s.accepted;
    $('#stDeclined').textContent = s.declined;
    $('#stRescheduled').textContent = s.rescheduled;
    $('#stPending').textContent = s.pending;

    const C = 2 * Math.PI * 48;
    const donut = $('#donutFill');
    donut.style.strokeDasharray = C.toFixed(1);
    donut.style.strokeDashoffset = (C * (1 - s.rate / 100)).toFixed(1);
    donut.style.stroke = s.rate >= 70 ? 'var(--green)' : s.rate >= 40 ? 'var(--amber)' : 'var(--red)';

    $('#partyName').textContent = state.data.config.partyName || '聚会邀请提报';
  }

  function renderReasonChart() {
    const rank = state.data.stats.reasonRank;
    const box = $('#reasonChart');
    if (!rank.length) {
      box.innerHTML = `<div class="rc-empty">还没有推脱记录 —— TA 最近很给你面子 🙂</div>`;
      return;
    }
    const max = Math.max(...rank.map((r) => r.count));
    box.innerHTML = rank.slice(0, 6).map((r) => `
      <div class="rc-row" title="${esc(r.name)}：${r.count} 次">
        <div class="rc-name">${esc(r.name)}</div>
        <div class="rc-bar-wrap">
          <div class="rc-bar" style="width:${Math.max(10, (r.count / max) * 100)}%">
            <span>${r.count} 次</span>
          </div>
        </div>
        <div class="rc-count">${Math.round((r.count / state.data.stats.total) * 100)}%</div>
      </div>
    `).join('');
  }

  function renderMonthChart() {
    const m = state.data.stats.monthly;
    const keys = Object.keys(m);
    const max = Math.max(1, ...keys.map((k) => Object.values(m[k]).reduce((a, b) => a + b, 0)));
    $('#monthChart').innerHTML = keys.map((k) => {
      const item = m[k];
      const total = Object.values(item).reduce((a, b) => a + b, 0);
      const segs = ['accepted', 'declined', 'rescheduled', 'pending']
        .filter((s) => item[s] > 0)
        .map((s) => `<div class="mc-seg s-${s}" style="flex-grow:${item[s]}"></div>`)
        .join('');
      const h = total ? Math.max(10, (total / max) * 100) : 5;
      const label = `${Number(k.split('-')[1])}月`;
      return `<div class="mc-col" title="${k}：同意 ${item.accepted}、推脱 ${item.declined}、改期 ${item.rescheduled}、待回 ${item.pending}">
        <div class="mc-stack" style="height:${h}%">${segs}</div>
        <div class="mc-label">${label}</div>
      </div>`;
    }).join('');
  }

  function statusPill(status) {
    return `<span class="status-pill p-${status}">${STATUS_TEXT[status] || status}</span>`;
  }

  function renderEvents() {
    const all = state.data.events;
    const role = state.data.role;
    const list = state.filter === 'all' ? all : all.filter((e) => e.status === state.filter);
    const box = $('#eventList');

    if (!list.length) {
      box.innerHTML = `<div class="empty"><span class="emoji">🗓️</span><p>${state.filter === 'all' ? '还没有邀请，先发起一场吧' : '这个分类下暂时是空的'}</p></div>`;
      return;
    }

    box.innerHTML = list.map((ev) => {
      const dp = dayParts(ev.date);
      const dd = daysUntil(ev.date);
      const whenTip = dd === 0 ? '就是今天' : dd === 1 ? '明天' : dd > 0 ? `${dd} 天后` : `${-dd} 天前`;

      let reply = '';
      if (ev.status === 'accepted') {
        reply = `<div class="ev-reply"><span class="reply-tag t-accepted">已同意</span><span class="reply-text">${ev.replyAt ? relTime(ev.replyAt) + '回复' : '答应来了'}</span></div>`;
      } else if (ev.status === 'declined') {
        reply = `<div class="ev-reply"><span class="reply-tag t-declined">有事推脱</span><span class="reply-text">理由：${esc(ev.reason || '未填写')}</span>
          ${ev.reasonNote ? `<span class="reply-note">「${esc(ev.reasonNote)}」</span>` : ''}</div>`;
      } else if (ev.status === 'rescheduled') {
        const proposal = [ev.proposedDate ? ev.proposedDate : '', ev.proposedTime ? ev.proposedTime : '', ev.proposedPlace ? ev.proposedPlace : '']
          .filter(Boolean).join(' · ');
        reply = `<div class="ev-reply"><span class="reply-tag t-rescheduled">要求改期</span><span class="reply-text">${esc(ev.reason || '')}${proposal ? '，建议改成：' + esc(proposal) : ''}</span>
          ${ev.reasonNote ? `<span class="reply-note">「${esc(ev.reasonNote)}」</span>` : ''}</div>`;
        if (role === 'organizer') {
          reply += `<div class="proposal-box">
            <span>TA 希望改到：${esc(proposal || '（未填写）')}</span>
            <button class="btn btn-sm btn-amber" data-act="acceptProposal" data-id="${ev.id}">采纳这个建议</button>
          </div>`;
        }
      } else {
        reply = `<div class="ev-reply"><span class="reply-tag" style="background:var(--blue-soft);color:#2563c9">待回复</span><span class="reply-text">邀请已发出，还等 TA 回话</span></div>`;
      }

      let actions = '';
      if (role === 'person' && ev.status === 'pending') {
        actions = `<button class="btn btn-sm btn-primary" data-act="reply" data-id="${ev.id}">回复</button>`;
      } else if (role === 'person') {
        actions = `<button class="btn btn-sm btn-ghost" data-act="reply" data-id="${ev.id}">改主意</button>`;
      } else if (role === 'organizer') {
        actions = `<button class="btn btn-sm btn-ghost" data-act="edit" data-id="${ev.id}">编辑</button>
                   <button class="btn btn-sm btn-ghost" data-act="del" data-id="${ev.id}">删除</button>`;
        if (ev.status === 'pending') {
          actions += `<button class="btn btn-sm btn-primary" data-act="remind" data-id="${ev.id}">催一下</button>`;
        }
      }

      return `<div class="ev s-${ev.status}">
        <div class="ev-date">
          <div class="d-day">${dp.day}</div>
          <div class="d-mon">${dp.mon}</div>
          <div class="d-wk">${dp.wk}</div>
        </div>
        <div class="ev-body">
          <div class="ev-title-row">
            <span class="ev-title">${esc(ev.title)}</span>
            ${statusPill(ev.status)}
          </div>
          <div class="ev-meta">
            <span>🕒 ${esc(ev.time)}</span>
            <span>📍 ${esc(ev.place)}</span>
            <span>⏳ ${whenTip}</span>
          </div>
          ${ev.note ? `<div class="ev-note">${esc(ev.note)}</div>` : ''}
          ${reply}
        </div>
        <div class="ev-actions">${actions}</div>
      </div>`;
    }).join('');
  }

  function renderReasonWall() {
    const notes = state.data.stats.reasonNotes || [];
    const box = $('#reasonWall');
    if (!notes.length) {
      box.innerHTML = `<div class="empty" style="padding:26px 0"><span class="emoji">🌤️</span><p>还没有推脱留言</p></div>`;
      return;
    }
    box.innerHTML = notes.slice(0, 8).map((n) => `
      <div class="quote">
        <span class="q-quote-mark">”</span>
        <div class="q-text">${esc(n.note)}</div>
        <div class="q-meta">—— ${esc(n.reason)} · ${esc(n.title)} · ${esc(n.date)}</div>
      </div>
    `).join('');
  }

  function renderRoleUi() {
    const role = state.data.role;
    $('#organizerCard').hidden = role !== 'organizer';
    $('.main-grid').classList.toggle('no-form', role !== 'organizer');
    $('#personBanner').hidden = role !== 'person' || state.data.stats.pending === 0;
    $('#pendingCount').textContent = state.data.stats.pending;
    $('#formPersonName').textContent = state.data.config.personName || 'TA';
    $('#listTitle').textContent = role === 'person' ? '发给我的邀请' : '邀请记录';

    const base = location.origin + location.pathname;
    const isLocal = state.mode === 'local';
    $('#personLink').value = isLocal ? '（本地演示模式无独立链接，请启动 node server.js）' : `${base}?t=${(state.data.tokens || {}).person || ''}`;
    $('#orgLink').value = isLocal ? '（本地演示模式）' : `${base}?t=${(state.data.tokens || {}).organizer || ''}`;
    $('#guestLink').value = base;
    $('#orgLinkRow').hidden = role !== 'organizer';
    if (role !== 'organizer') $('#shareCard').open = false;
    // 身份切换只在本地演示模式出现
    $('#roleSwitch').hidden = !isLocal;
    $$('#roleSwitch [data-role]').forEach((b) => b.classList.toggle('active', b.dataset.role === role));
  }

  function render() {
    renderIdentity();
    renderStats();
    renderReasonChart();
    renderMonthChart();
    renderEvents();
    renderReasonWall();
    renderRoleUi();
  }

  /* ------------------------ 加载 / 刷新 ------------------------ */

  async function load() {
    try {
      const d = await api.state();
      state.mode = 'api';
      state.data = d;
    } catch (e) {
      // 后端不可用 → 本地兜底
      state.mode = 'local';
      const role = localStorage.getItem('party_role') || 'organizer';
      state.role = role;
      state.data = local.snapshot(role);
      state.data.organizerToken = 'local-org';
      state.data.personToken = 'local-person';
    }
    render();
  }

  async function refresh(silent) {
    try {
      const d = await api.state();
      state.data = d;
      state.mode = 'api';
      render();
    } catch (e) {
      if (state.mode === 'local') {
        state.data = local.snapshot(state.role);
        render();
      } else if (!silent) {
        toast('刷新失败：' + e.message, true);
      }
    }
  }

  /* ------------------------ 组织者：新建 / 编辑 ------------------------ */

  function fillForm(ev) {
    const f = $('#inviteForm');
    if (!ev) {
      f.reset();
      f.time.value = '19:00';
      f.date.value = todayStr();
      state.editingId = null;
      $('#formTitle').textContent = '发起一场新聚会';
      $('#submitBtn').textContent = '发出邀请';
      $('#resetForm').hidden = true;
      return;
    }
    state.editingId = ev.id;
    f.title.value = ev.title;
    f.date.value = ev.date;
    f.time.value = ev.time;
    f.place.value = ev.place;
    f.note.value = ev.note || '';
    $('#formTitle').textContent = '编辑这场聚会';
    $('#submitBtn').textContent = '保存修改';
    $('#resetForm').hidden = false;
  }

  function setHint(msg, type) {
    const el = $('#formHint');
    el.textContent = msg || '';
    el.className = 'form-hint' + (type ? ' ' + type : '');
  }

  async function submitForm(e) {
    e.preventDefault();
    const f = e.target;
    const payload = {
      title: f.title.value.trim(),
      date: f.date.value,
      time: f.time.value,
      place: f.place.value.trim(),
      note: f.note.value.trim(),
    };
    if (!payload.title || !payload.date || !payload.time || !payload.place) {
      setHint('主题、日期、时间、地点都得填一下', 'err');
      return;
    }
    const btn = $('#submitBtn');
    btn.disabled = true;
    try {
      if (state.mode === 'api') {
        if (state.editingId) await api.patch(state.editingId, payload);
        else await api.create(payload);
      } else {
        if (state.editingId) local.patch(state.editingId, payload);
        else local.create(payload);
      }
      const wasEdit = !!state.editingId;
      fillForm(null);
      await refresh(true);
      setHint(wasEdit ? '已保存，TA 看到的会是最新时间地点' : '邀请已发出，把审批链接发给 TA 吧', 'ok');
      toast(wasEdit ? '修改已保存' : '邀请已发出 🎉');
    } catch (err) {
      setHint(err.message, 'err');
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------ 审批弹窗 ------------------------ */

  const modal = {
    open(ev) {
      state.modalEventId = ev.id;
      state.modalStatus = ev.status === 'pending' ? '' : ev.status;
      state.modalReason = ev.reason || '';
      const dp = dayParts(ev.date);
      $('#modalSummary').innerHTML = `
        <div class="es-title">${esc(ev.title)}</div>
        <div class="es-meta">📅 ${esc(ev.date)}（${dp.wk}） ${esc(ev.time)} &nbsp;·&nbsp; 📍 ${esc(ev.place)}</div>
        ${ev.note ? `<div class="es-note">${esc(ev.note)}</div>` : ''}
      `;
      // 理由芯片
      $('#reasonChips').innerHTML = (state.data.config.reasons || [])
        .map((r) => `<button type="button" class="rchip${r === state.modalReason ? ' active' : ''}" data-r="${esc(r)}">${esc(r)}</button>`)
        .join('');
      $('#reasonInput').value = '';
      $('#reasonNote').value = ev.reasonNote || '';
      $('#propDate').value = ev.proposedDate || '';
      $('#propTime').value = ev.proposedTime || '';
      $('#propPlace').value = ev.proposedPlace || '';
      $('#modalErr').textContent = '';
      this.setStatus(state.modalStatus);
      $('#modalMask').hidden = false;
      document.body.style.overflow = 'hidden';
    },
    close() {
      $('#modalMask').hidden = true;
      document.body.style.overflow = '';
      state.modalEventId = null;
    },
    setStatus(s) {
      state.modalStatus = s;
      $$('#statusSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.s === s));
      const needReason = s === 'declined' || s === 'rescheduled';
      $('#reasonBlock').hidden = !needReason;
      $('#proposeBlock').hidden = s !== 'rescheduled';
      $('#modalErr').textContent = '';
    },
    currentReason() {
      const active = $('#reasonChips .rchip.active');
      const typed = $('#reasonInput').value.trim();
      return typed || (active ? active.dataset.r : '');
    },
    async submit() {
      if (!state.modalStatus) { $('#modalErr').textContent = '先选一个回复吧'; return; }
      const payload = { status: state.modalStatus };
      if (state.modalStatus === 'declined' || state.modalStatus === 'rescheduled') {
        payload.reason = this.currentReason();
        payload.reasonNote = $('#reasonNote').value.trim();
        if (!payload.reason) { $('#modalErr').textContent = '请选一个理由，或自己写一个'; return; }
      }
      if (state.modalStatus === 'rescheduled') {
        payload.proposedDate = $('#propDate').value;
        payload.proposedTime = $('#propTime').value;
        payload.proposedPlace = $('#propPlace').value.trim();
        if (!payload.proposedDate && !payload.proposedTime && !payload.proposedPlace) {
          $('#modalErr').textContent = '至少填一个你方便的时间或地点';
          return;
        }
      }
      const btn = $('#modalSubmit');
      btn.disabled = true;
      try {
        if (state.mode === 'api') await api.patch(state.modalEventId, payload);
        else local.patch(state.modalEventId, payload);
        this.close();
        await refresh(true);
        toast({ accepted: '已回复：同意 ✅', declined: '已回复：有事推脱', rescheduled: '已提出改期建议 🔁' }[payload.status]);
      } catch (err) {
        $('#modalErr').textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    },
  };

  /* ------------------------ 事件绑定 ------------------------ */

  function bind() {
    $('#inviteForm').addEventListener('submit', submitForm);
    $('#resetForm').addEventListener('click', () => { fillForm(null); setHint(''); });

    $('#filters').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      $$('#filters .chip').forEach((c) => c.classList.remove('active'));
      b.classList.add('active');
      state.filter = b.dataset.filter;
      renderEvents();
    });

    $('#eventList').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = b.dataset.id;
      const ev = (state.data.events || []).find((x) => x.id === id);
      if (!ev) return;
      const act = b.dataset.act;

      if (act === 'reply') { modal.open(ev); return; }
      if (act === 'edit') {
        fillForm(ev);
        $('#organizerCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (act === 'remind') {
        const text = `${ev.title}（${ev.date} ${ev.time}，${ev.place}）还等你回个话～ 同意 / 推脱 / 改期都行：${$('#personLink').value}`;
        try {
          await navigator.clipboard.writeText(text);
          toast('催办文案已复制，去微信粘贴给 TA 吧');
        } catch (err) {
          toast('复制失败，请手动复制下方分享链接', true);
          $('#shareCard').open = true;
        }
        return;
      }
      if (act === 'acceptProposal') {
        if (!confirm('采纳建议后，这场聚会会改成 TA 提的时间/地点，并记为「已同意」。确定吗？')) return;
        try {
          if (state.mode === 'api') await api.patch(id, { action: 'acceptProposal' });
          else local.patch(id, { action: 'acceptProposal' });
          await refresh(true);
          toast('已按 TA 的建议改好，记为已同意 ✅');
        } catch (err) { toast(err.message, true); }
        return;
      }
      if (act === 'del') {
        if (!confirm(`删除「${ev.title}」？删除后这条记录和统计里的数据都会消失。`)) return;
        try {
          if (state.mode === 'api') await api.remove(id);
          else local.remove(id);
          await refresh(true);
          toast('已删除');
        } catch (err) { toast(err.message, true); }
        return;
      }
    });

    $('#scrollToInbox').addEventListener('click', () => {
      const first = (state.data.events || []).find((e) => e.status === 'pending');
      if (first) { modal.open(first); } else { $('#eventList').scrollIntoView({ behavior: 'smooth' }); }
    });

    // 弹窗
    $('#modalClose').addEventListener('click', () => modal.close());
    $('#modalCancel').addEventListener('click', () => modal.close());
    $('#modalMask').addEventListener('click', (e) => { if (e.target.id === 'modalMask') modal.close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modalMask').hidden) modal.close(); });
    $('#statusSeg').addEventListener('click', (e) => {
      const b = e.target.closest('.seg-btn');
      if (b) modal.setStatus(b.dataset.s);
    });
    $('#reasonChips').addEventListener('click', (e) => {
      const b = e.target.closest('.rchip');
      if (!b) return;
      const was = b.classList.contains('active');
      $$('#reasonChips .rchip').forEach((c) => c.classList.remove('active'));
      if (!was) b.classList.add('active');
      $('#reasonInput').value = '';
    });
    $('#reasonInput').addEventListener('input', () => {
      if ($('#reasonInput').value.trim()) {
        $$('#reasonChips .rchip').forEach((c) => c.classList.remove('active'));
      }
    });
    $('#modalSubmit').addEventListener('click', () => modal.submit());

    // 复制
    document.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-copy]');
      if (!b) return;
      const input = document.getElementById(b.dataset.copy);
      if (!input) return;
      try {
        await navigator.clipboard.writeText(input.value);
        toast('链接已复制');
      } catch (err) {
        input.select();
        document.execCommand && document.execCommand('copy');
        toast('链接已复制');
      }
    });

    // 每 30 秒静默刷新，看对方最新回复
    setInterval(() => refresh(true), 30000);

    // 本地模式下的身份切换（仅演示用，方便一个人看三种视图）
    $('#roleSwitch').addEventListener('click', (e) => {
      const b = e.target.closest('[data-role]');
      if (!b || state.mode !== 'local') return;
      localStorage.setItem('party_role', b.dataset.role);
      state.role = b.dataset.role;
      state.data = local.snapshot(state.role);
      render();
      fillForm(null);
      toast('已切换身份：' + { organizer: '组织者', person: '被邀请人', guest: '只读看板' }[b.dataset.role]);
    });
  }

  /* ------------------------ 启动 ------------------------ */

  async function boot() {
    const params = new URLSearchParams(location.search);
    state.token = params.get('t') || '';
    bind();
    await load();
    fillForm(null);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
