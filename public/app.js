/* =========================================================
   聚会邀请提报 v2 · 多候选 + 来回协商
   三种身份：
     organizer 组织者   —— 给候选、看异议、改组重发、看统计
     person    被邀请人 —— 在候选里挑、提异议打回、或整场推脱
     guest     只读看板
   数据层：优先 /api/*（node server.js），失败退回 localStorage 演示模式
   ========================================================= */

(function () {
  'use strict';

  const LS_KEY = 'party_invite_v2';
  const DIMS = ['time', 'place'];
  const DIM_LABEL = { time: '时间', place: '地点' };
  const STATUS_TEXT = { pending: '待表态', negotiating: '拉扯中', agreed: '已敲定', declined: '已推脱' };
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const state = {
    token: '',
    data: null,
    mode: 'api',
    filter: 'all',
    editingId: null,
    modal: null,
    expanded: {},
  };

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  /* ------------------------ 小工具 ------------------------ */
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function fmtDate(s) {
    if (!s) return '';
    const [y, m, d] = String(s).split('-');
    if (!y || !m || !d) return String(s);
    const dt = new Date(Number(y), Number(m) - 1, Number(d));
    return `${Number(m)}月${Number(d)}日 ${WEEK[dt.getDay()]}`;
  }
  function relTime(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '';
    const min = Math.floor((Date.now() - t) / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return `${min} 分钟前`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h} 小时前`;
    const d = Math.floor(h / 24);
    if (d < 30) return `${d} 天前`;
    const dt = new Date(iso);
    return `${dt.getMonth() + 1}月${dt.getDate()}日`;
  }
  const optText = (o) => (!o ? '' : o.dim === 'time' ? `${fmtDate(o.date)} ${o.time}` : o.label);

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
    }, 2600);
  }

  function setErr(msg) {
    const el = $('#modalErr');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  /* ------------------------ 数据层 ------------------------ */
  const api = {
    async call(path, opts) {
      const o = Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {});
      const url = `./api/${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(state.token)}`;
      const res = await fetch(url, o);
      let body;
      try { body = await res.json(); } catch (e) { body = { ok: false, error: '服务返回异常' }; }
      if (!res.ok || !body.ok) throw new Error((body && body.error) || `请求失败 (${res.status})`);
      return body.data;
    },
    state() { return this.call('state'); },
    create(ev) { return this.call('events', { method: 'POST', body: JSON.stringify(ev) }); },
    patch(id, p) { return this.call(`events/${id}`, { method: 'PATCH', body: JSON.stringify(p) }); },
    remove(id) { return this.call(`events/${id}`, { method: 'DELETE' }); },
  };

  /* 本地演示模式：同一个数据形状，存 localStorage */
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
    write(d) { localStorage.setItem(LS_KEY, JSON.stringify(d)); },
    seed() {
      const off = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
      const mk = (id, title, note, status, times, places, selection, objections, log, rounds) => ({
        id, title, note, status,
        options: []
          .concat(times.map((t, i) => ({ id: 't' + (i + 1), dim: 'time', date: t[0], time: t[1], addedBy: t[2] || 'organizer', byPerson: t[2] === 'person' })))
          .concat(places.map((p, i) => ({ id: 'p' + (i + 1), dim: 'place', label: p[0], addedBy: p[1] || 'organizer', byPerson: p[1] === 'person' }))),
        selection, final: null, objections, log, rounds,
        lastMove: 'organizer', reason: '', reasonNote: '',
        createdAt: new Date(Date.now() - 86400000).toISOString(),
      });
      const events = [
        mk('d1', '周四晚 · 桌游局', '新买的《阿瓦隆》，人齐就开', 'pending',
          [[off(3), '20:00'], [off(4), '19:30']], [['五道口 · 卡牌屋'], ['中关村 · 桌游吧']],
          { time: '', place: '' }, [],
          [{ round: 1, by: 'organizer', type: 'propose', text: '发出邀请：2 个时间、2 个地点', at: new Date().toISOString() }], 1),
        mk('d2', '生日饭局 · 江浙菜', '提前订了包间，别迟到', 'negotiating',
          [[off(-4), '12:00', 'person'], [off(2), '18:30'], [off(3), '19:00']],
          [['国贸 · 苏浙汇'], ['朝阳大悦城 · 外婆家']],
          { time: '', place: '' },
          [{ dim: 'place', reason: '离家太远', note: '国贸太远，带娃不方便', round: 2, by: 'person', at: new Date().toISOString(), resolved: false }],
          [
            { round: 1, by: 'organizer', type: 'propose', text: '发出邀请：2 个时间、2 个地点', at: new Date(Date.now() - 3600000 * 20).toISOString() },
            { round: 2, by: 'person', type: 'object', text: '对地点提异议：离家太远 —— 国贸太远，带娃不方便', at: new Date(Date.now() - 3600000 * 5).toISOString() },
          ], 2),
        mk('d3', '月底聚餐 · 火锅', '老规矩，AA', 'pending',
          [[off(12), '18:00'], [off(13), '18:30']], [['三里屯 · 大队长火锅'], ['西单 · 巴奴毛肚']],
          { time: '', place: '' }, [],
          [{ round: 1, by: 'organizer', type: 'propose', text: '发出邀请：2 个时间、2 个地点', at: new Date().toISOString() }], 1),
      ];
      return {
        version: 2,
        config: {
          partyName: '我们的聚会', organizerName: '我', personName: '老王', personTitle: '被邀请人',
          reasons: ['加班', '家里有事', '身体不舒服', '已有其他安排', '出差 / 不在本地', '太累了想休息', '临时变卦', '其他'],
        },
        events,
      };
    },
    /** 与服务端 snapshot 保持同样的出参形状 */
    snapshot(role) {
      const d = local.read();
      const events = d.events.slice()
        .sort((a, b) => {
          const act = (e) => (e.status === 'pending' || e.status === 'negotiating' ? 0 : 1);
          return act(a) - act(b) || String(b.createdAt).localeCompare(String(a.createdAt));
        })
        .map((ev) => {
          const o = JSON.parse(JSON.stringify(ev));
          if (role === 'guest') { o.note = ''; }
          const sel = o.selection || {};
          const opt = (id) => (o.options || []).find((x) => x.id === id);
          const complete = DIMS.every((dd) => sel[dd] && opt(sel[dd]));
          o.final = complete ? { time: sel.time, place: sel.place, timeText: optText(opt(sel.time)), placeText: optText(opt(sel.place)), agreedAt: o.final ? o.final.agreedAt : null } : null;
          if (complete && o.status !== 'agreed' && o.status !== 'declined') o.status = 'agreed';
          o.progress = { picked: DIMS.filter((dd) => sel[dd] && opt(sel[dd])), missing: DIMS.filter((dd) => !(sel[dd] && opt(sel[dd]))) };
          o.options = (o.options || []).map((x) => Object.assign({}, x, { text: optText(x) }));
          return o;
        });
      return {
        role, events,
        config: { partyName: d.config.partyName, personName: d.config.personName, personTitle: d.config.personTitle, organizerName: role === 'guest' ? '' : d.config.organizerName, reasons: d.config.reasons },
        stats: computeStats(d.events),
        serverTime: new Date().toISOString(),
      };
    },
    create(payload) {
      const d = local.read();
      let n = 0;
      const options = (payload.options || []).map((o) => {
        n += 1;
        const dim = o.dim === 'place' ? 'place' : 'time';
        const prefix = dim === 'time' ? 't' : 'p';
        return Object.assign({}, o, { id: prefix + n, addedBy: 'organizer', byPerson: false });
      });
      const ev = {
        id: 'e' + Date.now().toString(36),
        title: payload.title, note: payload.note || '', status: 'pending',
        options, selection: { time: '', place: '' }, final: null, objections: [],
        log: [{ round: 1, by: 'organizer', type: 'propose', text: `发出邀请：${options.filter((o) => o.dim === 'time').length} 个时间候选、${options.filter((o) => o.dim === 'place').length} 个地点候选`, at: new Date().toISOString() }],
        lastMove: 'organizer', rounds: 1, reason: '', reasonNote: '', createdAt: new Date().toISOString(),
      };
      d.events.push(ev);
      local.write(d);
      return ev;
    },
    patch(id, p) {
      const d = local.read();
      const ev = d.events.find((e) => e.id === id);
      if (!ev) throw new Error('找不到这条邀请');
      const log = (by, type, text) => ev.log.push({ round: ev.rounds || 1, by, type, text, at: new Date().toISOString() });

      if (p.action === 'revise' || p.options) {
        const old = ev.options || [];
        let n2 = 0;
        ev.options = (p.options || []).map((o) => {
          const same = old.find((x) => x.dim === o.dim && (o.dim === 'time' ? (x.date === o.date && x.time === o.time) : x.label === o.label));
          if (same) return same;
          n2 += 1;
          return Object.assign({}, o, { id: (o.dim === 'time' ? 't' : 'p') + (old.length + n2), addedBy: 'organizer', byPerson: false });
        });
        if (ev.status !== 'pending') ev.status = 'negotiating';
        (ev.objections || []).forEach((o) => { o.resolved = false; });
        if (ev.status === 'negotiating') ev.rounds = (ev.rounds || 1) + 1;
        log('organizer', 'repropose', '调整了候选清单，重新发回给对方');
        ev.lastMove = 'organizer';
        local.write(d);
        return ev;
      }

      if (p.action === 'decline') {
        ev.status = 'declined';
        ev.reason = p.reason; ev.reasonNote = p.reasonNote || '';
        ev.selection = { time: '', place: '' }; ev.final = null;
        log('person', 'decline', `整场推脱：${p.reason}${p.reasonNote ? ' —— ' + p.reasonNote : ''}`);
        ev.lastMove = 'person';
        local.write(d);
        return ev;
      }

      if (p.action === 'reply' || p.action === 'pick') {
        const sel = ev.selection || { time: '', place: '' };
        DIMS.forEach((dd) => { if (p.selection && p.selection[dd] !== undefined) sel[dd] = p.selection[dd] || ''; });
        ev.selection = sel;
        (p.newOptions || []).forEach((o) => {
          const prefix = o.dim === 'time' ? 't' : 'p';
          ev.options.push(Object.assign({}, o, { id: prefix + (ev.options.length + 1), addedBy: 'person', byPerson: true }));
        });
        let objCount = 0;
        for (const o of (p.objections || [])) {
          if (!o.reason) throw new Error(`对${DIM_LABEL[o.dim]}提了异议，但还没选理由`);
          ev.objections.push({ dim: o.dim, reason: o.reason, note: o.note || '', round: (ev.rounds || 1) + 1, by: 'person', at: new Date().toISOString(), resolved: false });
          objCount += 1;
          log('person', 'object', `对${DIM_LABEL[o.dim]}提异议：${o.reason}${o.note ? ' —— ' + o.note : ''}`);
        }
        const opt = (idd) => ev.options.find((x) => x.id === idd);
        const complete = DIMS.every((dd) => sel[dd] && opt(sel[dd]));
        if (complete && objCount === 0) {
          ev.status = 'agreed';
          ev.final = { time: sel.time, place: sel.place, agreedAt: new Date().toISOString() };
          log('person', 'agree', `达成一致：${optText(opt(sel.time))} · ${optText(opt(sel.place))}`);
        } else {
          ev.status = 'negotiating';
          ev.final = null;
          if (ev.rounds === 1) ev.rounds = 2;
          log('person', 'handback', '打回给组织者，等组织者给出新方案');
        }
        ev.lastMove = 'person';
        local.write(d);
        return ev;
      }
      local.write(d);
      return ev;
    },
    remove(id) {
      const d = local.read();
      d.events = d.events.filter((e) => e.id !== id);
      local.write(d);
    },
  };

  function computeStats(events) {
    const s = { total: events.length, pending: 0, negotiating: 0, agreed: 0, declined: 0, replied: 0, rate: 0, reasons: {}, reasonRank: [], reasonNotes: [], monthly: {}, avgRounds: 0 };
    let rs = 0; let rc = 0;
    events.forEach((ev) => {
      if (s[ev.status] !== undefined) s[ev.status] += 1;
      if (ev.status === 'agreed' || ev.status === 'declined') s.replied += 1;
      if (ev.status === 'declined' && ev.reason) {
        s.reasons[ev.reason] = (s.reasons[ev.reason] || 0) + 1;
        if (ev.reasonNote) s.reasonNotes.push({ kind: 'decline', title: ev.title, reason: ev.reason, note: ev.reasonNote, at: ev.createdAt });
      }
      (ev.objections || []).forEach((o) => {
        if (!o.reason) return;
        const key = `${DIM_LABEL[o.dim]}异议 · ${o.reason}`;
        s.reasons[key] = (s.reasons[key] || 0) + 1;
        if (o.note) s.reasonNotes.push({ kind: 'object', title: ev.title, reason: key, note: o.note, at: o.at });
      });
      if (ev.status === 'agreed') { rs += ev.rounds || 1; rc += 1; }
    });
    s.rate = s.replied ? Math.round((s.agreed / s.replied) * 1000) / 10 : 0;
    s.avgRounds = rc ? Math.round((rs / rc) * 10) / 10 : 0;
    const now = new Date();
    for (let i = 5; i >= 0; i -= 1) {
      const dd = new Date(now.getFullYear(), now.getMonth() - i, 1);
      s.monthly[`${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, '0')}`] = { agreed: 0, declined: 0, negotiating: 0, pending: 0 };
    }
    events.forEach((ev) => {
      const anchor = ev.final && ev.final.agreedAt ? ev.final.agreedAt : ev.createdAt;
      const k = String(anchor || '').slice(0, 7);
      if (s.monthly[k] && s.monthly[k][ev.status] !== undefined) s.monthly[k][ev.status] += 1;
    });
    s.reasonRank = Object.entries(s.reasons).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
    return s;
  }

  /* ------------------------ 渲染 ------------------------ */
  const role = () => state.data.role;

  function renderIdentity() {
    const chip = $('#roleChip');
    chip.dataset.role = role();
    $('#roleLabel').textContent = { organizer: '组织者', person: state.data.config.personTitle || '被邀请人', guest: '只读看板' }[role()];
    let icon = '👀'; let html = '';
    if (role() === 'organizer') {
      icon = '🧑‍💼';
      html = '你是 <b>组织者</b> —— 给一批候选发出邀请；TA 挑中了就自动敲定，有异议就打回来，你改组再发。';
    } else if (role() === 'person') {
      icon = '📮';
      html = `你是 <b>${esc(state.data.config.personName)}</b> —— 在候选里挑一个时间、一个地点；哪项不接受就打回去说明理由，谈拢为止。`;
    } else {
      html = `你在看 <b>${esc(state.data.config.partyName)}</b> 的公开看板 —— 只能看，不能改。`;
    }
    if (state.mode === 'local' && role() === 'organizer') {
      html += `<br><span style="color:#a9691a">当前是本地演示模式（数据只在这台设备）。要真正发链接给 TA，请用 <b>node server.js</b> 启动。</span>`;
    }
    $('#identityStrip').innerHTML = `<span class="is-icon">${icon}</span><span>${html}</span>`;
    $('#partyName').textContent = state.data.config.partyName || '聚会邀请提报';
  }

  function renderStats() {
    const s = state.data.stats;
    $('#rateValue').textContent = s.replied ? Math.round(s.rate) : 0;
    $('#rateSub').textContent = `已敲定 ${s.agreed} 场 / 已有结论 ${s.replied} 场`;
    $('#stAgreed').textContent = s.agreed;
    $('#stNegotiating').textContent = s.negotiating;
    $('#stDeclined').textContent = s.declined;
    $('#avgRounds').textContent = s.avgRounds || 0;
    $('#roundsSub').textContent = s.agreed ? `共谈成 ${s.agreed} 场` : '还没有谈成的';
    const C = 2 * Math.PI * 48;
    const donut = $('#donutFill');
    donut.style.strokeDasharray = C.toFixed(1);
    donut.style.strokeDashoffset = (C * (1 - s.rate / 100)).toFixed(1);
    donut.style.stroke = s.rate >= 70 ? 'var(--green)' : s.rate >= 40 ? 'var(--amber)' : 'var(--red)';
  }

  function renderReasonChart() {
    const rank = state.data.stats.reasonRank;
    const box = $('#reasonChart');
    if (!rank.length) { box.innerHTML = '<div class="rc-empty">还没有分歧 —— TA 最近很配合 🙂</div>'; return; }
    const max = Math.max(...rank.map((r) => r.count));
    box.innerHTML = rank.slice(0, 7).map((r) => {
      const isObj = r.name.includes('异议');
      return `<div class="rc-row" title="${esc(r.name)}：${r.count} 次">
        <div class="rc-name">${esc(r.name)}</div>
        <div class="rc-bar-wrap"><div class="rc-bar${isObj ? ' bar-obj' : ''}" style="width:${Math.max(12, (r.count / max) * 100)}%"><span>${r.count} 次</span></div></div>
        <div class="rc-count">${r.count}</div>
      </div>`;
    }).join('');
  }

  function renderMonthChart() {
    const m = state.data.stats.monthly;
    const keys = Object.keys(m);
    const max = Math.max(1, ...keys.map((k) => Object.values(m[k]).reduce((a, b) => a + b, 0)));
    $('#monthChart').innerHTML = keys.map((k) => {
      const item = m[k];
      const total = Object.values(item).reduce((a, b) => a + b, 0);
      const segs = ['agreed', 'declined', 'negotiating', 'pending'].filter((x) => item[x] > 0)
        .map((x) => `<div class="mc-seg s-${x}" style="flex-grow:${item[x]}"></div>`).join('');
      const h = total ? Math.max(8, (total / max) * 100) : 4;
      return `<div class="mc-col" title="${k}：敲定 ${item.agreed}、拉扯 ${item.negotiating}、推脱 ${item.declined}、待回 ${item.pending}">
        <div class="mc-slot"><div class="mc-stack" style="height:${h}%">${segs}</div></div>
        <div class="mc-label">${Number(k.split('-')[1])}月</div>
      </div>`;
    }).join('');
  }

  const statusPill = (st) => `<span class="status-pill p-${st}">${STATUS_TEXT[st] || st}</span>`;

  function renderDealZone(ev) {
    const opts = ev.options || [];
    const objections = (ev.objections || []).filter((o) => !o.resolved);
    const objDims = new Set(objections.map((o) => o.dim));
    const sel = ev.selection || {};
    const rows = DIMS.map((d) => {
      const list = opts.filter((o) => o.dim === d);
      const chips = list.map((o) => {
        const cls = ['o-chip'];
        if (o.byPerson) cls.push('by-person');
        if (sel[d] === o.id) cls.push('selected');
        if (ev.status !== 'agreed' && objDims.has(d)) cls.push('objected');
        return `<span class="${cls.join(' ')}">${esc(o.text)}${o.byPerson ? '<span class="tag">TA加的</span>' : ''}</span>`;
      }).join('');
      const mark = sel[d] ? '✓ ' : '';
      return `<div class="deal-row">
        <div class="deal-dim">${DIM_LABEL[d]}</div>
        <div class="deal-chips">${sel[d] ? `<span class="o-chip mine">${mark}${esc(optText(opts.find((o) => o.id === sel[d])))}</span>` : ''}${chips || '<span class="o-chip" style="opacity:.5">暂无候选</span>'}</div>
      </div>`;
    }).join('');
    return `<div class="deal-zone">${rows}</div>`;
  }

  function renderObjections(ev) {
    const list = (ev.objections || []).filter((o) => !o.resolved);
    if (!list.length || ev.status === 'agreed' || ev.status === 'declined') return '';
    return `<div class="objection-box">${list.map((o) => `
      <div class="obj-line">
        <span class="od">${DIM_LABEL[o.dim]}异议</span>
        ${o.target ? `<span class="ot">${esc(o.target)}</span>` : ''}
        <span class="o-reason">${esc(o.reason)}${o.note ? '：' + esc(o.note) : ''}</span>
      </div>
    `).join('')}</div>`;
  }

  function renderFinalCard(ev) {
    if (ev.status !== 'agreed' || !ev.final) return '';
    const f = ev.final;
    return `<div class="final-card">
      <div class="final-head">
        <div>
          <div class="final-title">🤝 最终方案 · 已达成一致</div>
          <div class="final-main">${esc(f.timeText)} · ${esc(f.placeText)}</div>
          <div class="final-meta">${ev.rounds || 1} 轮谈成${f.agreedAt ? ' · 敲定于 ' + relTime(f.agreedAt) : ''}</div>
        </div>
      </div>
      <div class="final-actions">
        <button class="btn btn-sm btn-ghost" data-act="copyFinal" data-id="${ev.id}">复制发群</button>
        ${role() === 'organizer' ? `<button class="btn btn-sm btn-ghost" data-act="reopen" data-id="${ev.id}">再谈一轮</button>` : ''}
      </div>
    </div>`;
  }

  function renderHistory(ev) {
    const open = !!state.expanded[ev.id];
    // 正序：从第 1 轮往下读，才看得出「怎么一步步谈成的」
    const logs = (ev.log || []).slice();
    return `<div class="history-wrap">
      <button class="history-toggle" data-act="toggleHistory" data-id="${ev.id}">
        ${open ? '▾' : '▸'} 拉扯记录 · ${logs.length} 条${ev.rounds > 1 ? ` · 第 ${ev.rounds} 轮` : ''}
      </button>
      ${open ? `<div class="history">${logs.map((l) => `
        <div class="h-item by-${l.by} t-${l.type}">
          <div class="h-round">R${l.round}</div>
          <div class="h-body">${esc(l.text)}<span class="h-time">${relTime(l.at)}</span></div>
        </div>`).join('')}</div>` : ''}
    </div>`;
  }

  function evActions(ev) {
    const acts = [];
    if (role() === 'person') {
      if (ev.status === 'pending' || ev.status === 'negotiating' || ev.status === 'agreed') {
        acts.push(`<button class="btn btn-sm btn-primary" data-act="reply" data-id="${ev.id}">${ev.status === 'pending' ? '挑一下 / 提异议' : ev.status === 'agreed' ? '改主意' : '继续谈'}</button>`);
      }
      if (ev.status !== 'declined') {
        acts.push(`<button class="btn btn-sm btn-red" data-act="decline" data-id="${ev.id}">整场推脱</button>`);
      }
    }
    if (role() === 'organizer') {
      if (ev.status === 'pending' || ev.status === 'negotiating' || ev.status === 'agreed') {
        acts.push(`<button class="btn btn-sm btn-ghost" data-act="revise" data-id="${ev.id}">改候选</button>`);
      }
      acts.push('<span class="spacer"></span>');
      acts.push(`<button class="btn btn-sm btn-ghost" data-act="del" data-id="${ev.id}">删除</button>`);
    }
    return acts.length ? `<div class="ev-actions">${acts.join('')}</div>` : '';
  }

  function renderEvents() {
    const all = state.data.events || [];
    const list = state.filter === 'all' ? all : all.filter((e) => e.status === state.filter);
    const box = $('#eventList');
    if (!list.length) {
      box.innerHTML = `<div class="empty"><span class="emoji">🗓️</span><p>${state.filter === 'all' ? '还没有邀请，先发起一场吧' : '这个分类下暂时是空的'}</p></div>`;
      return;
    }
    box.innerHTML = list.map((ev) => {
      const needMe =
        (role() === 'person' && (ev.status === 'pending' || ev.status === 'negotiating') && ev.lastMove === 'organizer') ||
        (role() === 'organizer' && ev.status === 'negotiating' && ev.lastMove === 'person');
      return `<div class="ev s-${ev.status}">
        <div class="ev-head">
          <div class="ev-head-main">
            <div class="ev-title-row">
              <span class="ev-title">${esc(ev.title)}</span>
              ${statusPill(ev.status)}
              <span class="round-badge">第 ${ev.rounds || 1} 轮</span>
              ${needMe ? '<span class="round-badge" style="background:#fff3d6;color:#a9691a">等你</span>' : ''}
            </div>
            ${ev.note ? `<div class="ev-note">${esc(ev.note)}</div>` : ''}
          </div>
        </div>
        ${renderDealZone(ev)}
        ${renderObjections(ev)}
        ${renderFinalCard(ev)}
        ${renderHistory(ev)}
        ${evActions(ev)}
      </div>`;
    }).join('');
  }

  function renderReasonWall() {
    const notes = state.data.stats.reasonNotes || [];
    const box = $('#reasonWall');
    if (!notes.length) { box.innerHTML = '<div class="empty" style="padding:26px 0"><span class="emoji">🌤️</span><p>还没有留下什么话</p></div>'; return; }
    box.innerHTML = notes.slice(0, 8).map((n) => `
      <div class="quote${n.kind === 'object' ? ' obj-quote' : ''}">
        <span class="q-quote-mark">”</span>
        <div class="q-text">${esc(n.note)}</div>
        <div class="q-meta">—— ${esc(n.reason)} · ${esc(n.title)}</div>
      </div>`).join('');
  }

  function renderRoleUi() {
    const r = role();
    $('#organizerCard').hidden = r !== 'organizer';
    $('.main-grid').classList.toggle('no-form', r !== 'organizer');
    $('#listTitle').textContent = r === 'person' ? '发给我的邀请' : '邀请记录';

    const personTodo = (state.data.events || []).filter((e) => (e.status === 'pending' || e.status === 'negotiating') && e.lastMove === 'organizer');
    $('#personBanner').hidden = r !== 'person' || !personTodo.length;
    $('#pendingCount').textContent = personTodo.length;

    const ball = (state.data.events || []).filter((e) => e.status === 'negotiating' && e.lastMove === 'person');
    $('#orgBanner').hidden = r !== 'organizer' || !ball.length;
    $('#ballCount').textContent = ball.length;

    const base = location.origin + location.pathname;
    const isLocal = state.mode === 'local';
    const tk = state.data.tokens || {};
    $('#personLink').value = isLocal ? '（本地演示模式无独立链接，请用 node server.js 启动）' : `${base}?t=${tk.person || ''}`;
    $('#orgLink').value = isLocal ? '（本地演示模式）' : `${base}?t=${tk.organizer || ''}`;
    $('#guestLink').value = base;
    $('#orgLinkRow').hidden = r !== 'organizer';
    if (r !== 'organizer') $('#shareCard').open = false;
    $('#roleSwitch').hidden = !isLocal;
    $$('#roleSwitch [data-role]').forEach((b) => b.classList.toggle('active', b.dataset.role === r));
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

  /* ------------------------ 加载 ------------------------ */
  async function load() {
    try {
      state.data = await api.state();
      state.mode = 'api';
    } catch (e) {
      state.mode = 'local';
      const r = localStorage.getItem('party_role') || 'organizer';
      state.data = local.snapshot(r);
    }
    render();
    resetForm();
  }

  async function refresh(silent) {
    try {
      state.data = await api.state();
      state.mode = 'api';
      render();
    } catch (e) {
      if (state.mode === 'local') { state.data = local.snapshot(role()); render(); }
      else if (!silent) toast('刷新失败：' + e.message, true);
    }
  }

  /* ------------------------ 组织者：候选编辑行 ------------------------ */
  function timeRow(v) {
    const div = document.createElement('div');
    div.className = 'opt-row';
    div.innerHTML = `
      <input type="date" class="o-date" value="${v && v.date ? v.date : ''}" />
      <input type="time" class="o-time" value="${v && v.time ? v.time : '19:00'}" />
      <button type="button" class="opt-del" title="删掉这个候选">✕</button>`;
    div.querySelector('.opt-del').addEventListener('click', () => {
      if ($('#timeRows').children.length <= 1) { setHint('至少留一个时间候选', 'err'); return; }
      div.remove();
    });
    return div;
  }
  function placeRow(v) {
    const div = document.createElement('div');
    div.className = 'opt-row';
    div.innerHTML = `
      <input type="text" class="o-label" placeholder="比如：望京 · 老街烧烤" maxlength="60" value="${v ? esc(v) : ''}" />
      <button type="button" class="opt-del" title="删掉这个候选">✕</button>`;
    div.querySelector('.opt-del').addEventListener('click', () => {
      if ($('#placeRows').children.length <= 1) { setHint('至少留一个地点候选', 'err'); return; }
      div.remove();
    });
    return div;
  }
  function addTime(v) { $('#timeRows').appendChild(timeRow(v)); }
  function addPlace(v) { $('#placeRows').appendChild(placeRow(v)); }

  function collectOptions() {
    const options = [];
    $$('#timeRows .opt-row').forEach((r) => {
      const date = r.querySelector('.o-date').value;
      const time = r.querySelector('.o-time').value;
      if (date && time) options.push({ dim: 'time', date, time });
    });
    $$('#placeRows .opt-row').forEach((r) => {
      const label = r.querySelector('.o-label').value.trim();
      if (label) options.push({ dim: 'place', label });
    });
    return options;
  }

  function setHint(msg, type) {
    const el = $('#formHint');
    el.textContent = msg || '';
    el.className = 'form-hint' + (type ? ' ' + type : '');
  }

  function resetForm() {
    const f = $('#inviteForm');
    f.reset();
    $('#timeRows').innerHTML = '';
    $('#placeRows').innerHTML = '';
    addTime({ date: todayStr(), time: '19:00' });
    addTime({ date: todayStr(), time: '20:00' });
    addPlace('');
    addPlace('');
    state.editingId = null;
    $('#formTitle').textContent = '发起一场新聚会';
    $('#formSub').textContent = '多给几个候选，TA 好挑';
    $('#submitBtn').textContent = '发出邀请';
    $('#resetForm').hidden = true;
  }

  function startRevise(ev) {
    state.editingId = ev.id;
    const f = $('#inviteForm');
    f.title.value = ev.title;
    f.note.value = ev.note || '';
    $('#timeRows').innerHTML = '';
    $('#placeRows').innerHTML = '';
    (ev.options || []).filter((o) => o.dim === 'time').forEach((o) => addTime(o));
    (ev.options || []).filter((o) => o.dim === 'place').forEach((o) => addPlace(o.label));
    if (!$('#timeRows').children.length) addTime({ date: todayStr(), time: '19:00' });
    if (!$('#placeRows').children.length) addPlace('');
    $('#formTitle').textContent = '改候选，再发一次';
    $('#formSub').textContent = `这是第 ${(ev.rounds || 1) + 1} 轮，看看 TA 的异议再调整`;
    $('#submitBtn').textContent = '重新发回给 TA';
    $('#resetForm').hidden = false;
    $('#organizerCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#organizerCard').animate([{ boxShadow: '0 0 0 0 rgba(74,91,214,.45)' }, { boxShadow: '0 0 0 8px rgba(74,91,214,0)' }], { duration: 900 });
  }

  async function submitForm(e) {
    e.preventDefault();
    const f = e.target;
    const title = f.title.value.trim();
    const note = f.note.value.trim();
    const options = collectOptions();
    if (!title) return setHint('聚会主题得填一下', 'err');
    if (!options.some((o) => o.dim === 'time')) return setHint('至少要有一个完整的时间候选（日期+时间）', 'err');
    if (!options.some((o) => o.dim === 'place')) return setHint('至少要有一个地点候选', 'err');

    const btn = $('#submitBtn');
    btn.disabled = true;
    try {
      if (state.mode === 'api') {
        if (state.editingId) await api.patch(state.editingId, { action: 'revise', title, note, options });
        else await api.create({ title, note, options });
      } else {
        if (state.editingId) local.patch(state.editingId, { action: 'revise', title, note, options });
        else local.create({ title, note, options });
      }
      const wasRevise = !!state.editingId;
      resetForm();
      await refresh(true);
      setHint(wasRevise ? '已重新发回，等 TA 再看一轮' : '邀请已发出，把链接发给 TA 吧', 'ok');
      toast(wasRevise ? '已重新发回 🔄' : '邀请已发出 🎉');
    } catch (err) {
      setHint(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------ 协商弹窗 ------------------------ */
  const modal = {
    el: null,
    draft: null,

    openReply(ev) {
      this.draft = {
        kind: 'reply',
        id: ev.id,
        selection: { time: (ev.selection || {}).time || '', place: (ev.selection || {}).place || '' },
        newOptions: [],
        objections: [],
        declineReason: '',
        declineNote: '',
      };
      this.el = ev;
      $('#modalTitle').textContent = '挑时间、挑地点';
      $('#modalSub').textContent = `第 ${ev.rounds || 1} 轮 · 挑齐两项就敲定；有不接受的项就打回去提异议`;
      this.renderReply();
      this.show();
    },

    openDecline(ev) {
      this.draft = { kind: 'decline', id: ev.id, declineReason: '', declineNote: '' };
      this.el = ev;
      $('#modalTitle').textContent = '整场推脱';
      $('#modalSub').textContent = '这次完全来不了？说清理由，对方能看到';
      this.renderDecline();
      this.show();
    },

    show() {
      setErr('');
      $('#modalMask').hidden = false;
      document.body.style.overflow = 'hidden';
    },
    close() {
      $('#modalMask').hidden = true;
      document.body.style.overflow = '';
      this.draft = null;
      this.el = null;
    },

    /* ---- 挑选 + 异议 ---- */
    renderReply() {
      const ev = this.el;
      const d = this.draft;
      const opts = ev.options || [];
      const reasons = state.data.config.reasons || [];

      const block = (dim) => {
        const list = opts.filter((o) => o.dim === dim);
        const obj = d.objections.find((o) => o.dim === dim);
        const items = list.map((o) => {
          const picked = d.selection[dim] === o.id;
          const isObj = !!obj && obj.oid === o.id;
          // 注意：不能把「不接受」按钮嵌在选中按钮里（button 内嵌 button 是非法 HTML，
          // 浏览器会把点击都算到外层），所以拆成同一行里两个并列的按钮
          return `<div class="pick-row">
            <button type="button" class="pick-item${picked ? ' picked' : ''}${isObj ? ' objected' : ''}" data-pick="${dim}" data-oid="${o.id}">
              <span class="pi-check">✓</span>
              <span class="pi-main">${esc(o.text)}${o.byPerson ? ' <span class="pi-tag">TA之前加的</span>' : ''}</span>
            </button>
            <button type="button" class="pi-obj${isObj ? ' on' : ''}" data-obj="${dim}" data-oid="${o.id}">${isObj ? '异议已填' : '不接受？'}</button>
          </div>`;
        }).join('');

        const addRow = dim === 'time'
          ? `<div class="add-opt">
               <input type="date" id="newDate_${dim}" />
               <input type="time" id="newTime_${dim}" value="19:00" />
               <button type="button" class="btn btn-ghost" data-add="${dim}">＋ 我提一个时间</button>
             </div>`
          : `<div class="add-opt">
               <input type="text" id="newLabel_${dim}" placeholder="我提一个地点，比如：公司楼下那家" maxlength="60" />
               <button type="button" class="btn btn-ghost" data-add="${dim}">＋ 加上</button>
             </div>`;

        const objPanel = obj ? `<div class="obj-block">
          <div class="obj-block-title">🙅 不接受的${DIM_LABEL[dim]}：${esc((list.find((x) => x.id === obj.oid) || {}).text || '这一项')}</div>
          <div class="obj-row">
            <div class="reason-chips">${reasons.map((r) => `<button type="button" class="rchip${obj.reason === r ? ' active' : ''}" data-objreason="${dim}" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
          </div>
          <div class="obj-row">
            <textarea class="obj-note" data-objnote="${dim}" placeholder="再说一句具体的（可不填），比如：那家太吵 / 那天要加班" maxlength="120" rows="2">${esc(obj.note || '')}</textarea>
          </div>
        </div>` : '';

        const mine = d.newOptions.filter((o) => o.dim === dim);
        const mineChips = mine.length
          ? `<div class="pick-list">${mine.map((o) => `<div class="pick-row"><div class="pick-item picked" style="cursor:default">
               <span class="pi-check">✓</span><span class="pi-main">${esc(optText(o))}<span class="pi-sub">你自己刚加的，已自动选中</span></span>
             </div></div>`).join('')}</div>`
          : '';

        return `<div class="pick-block">
          <div class="pick-head">
            <span class="pick-label">${dim === 'time' ? '🕒 选一个时间' : '📍 选一个地点'}</span>
            <span class="pick-hint">${d.selection[dim] ? '已选' : '还没选'}</span>
          </div>
          <div class="pick-list">${items}</div>
          ${mineChips}
          ${addRow}
          ${objPanel}
        </div>`;
      };

      $('#modalBody').innerHTML = `
        <div class="ev-summary">
          <div class="es-title">${esc(ev.title)}</div>
          ${ev.note ? `<div class="es-note">${esc(ev.note)}</div>` : ''}
          <div class="es-round">第 ${ev.rounds || 1} 轮 · 共 ${opts.filter((o) => o.dim === 'time').length} 个时间、${opts.filter((o) => o.dim === 'place').length} 个地点候选</div>
        </div>
        ${block('time')}
        ${block('place')}
        <p class="modal-tip">两项都挑齐且没填异议 → 直接敲定；有异议 → 整单打回给组织者，等下一轮。</p>
      `;
      $('#modalSubmit').textContent = '提交';
      $('#modalCancel').textContent = '取消';

      // 绑定：只绑一次。renderReply() 每次重绘都会走到这里，重复绑定会让
      // 一次点击触发 N 个监听器，状态互相覆盖（曾经导致「不接受」点不动）
      const body = $('#modalBody');
      if (!body.dataset.bound) {
        body.addEventListener('click', (e) => modal.onReplyClick(e));
        body.addEventListener('input', (e) => modal.onReplyInput(e));
        body.dataset.bound = '1';
      }
    },

    onReplyClick(e) {
      const d = this.draft;
      // 顺序关键：[data-obj] 嵌在 [data-pick] 里，必须先判内层
      const objBtn = e.target.closest('[data-obj]');
      if (objBtn) {
        const dim = objBtn.dataset.obj;
        const oid = objBtn.dataset.oid || '';
        const idx = d.objections.findIndex((o) => o.dim === dim);
        if (idx >= 0 && d.objections[idx].oid === oid) {
          d.objections.splice(idx, 1); // 再点一次撤销
        } else {
          if (idx >= 0) d.objections.splice(idx, 1);
          d.objections.push({ dim, oid, reason: '', note: '' });
          d.selection[dim] = ''; // 提异议即撤掉对该项的选择
        }
        this.renderReply();
        return;
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        const dim = pick.dataset.pick;
        const oid = pick.dataset.oid;
        d.selection[dim] = d.selection[dim] === oid ? '' : oid;
        // 换选之后，原来针对该项的异议自动撤掉（既然认同了这一项）
        d.objections = d.objections.filter((o) => o.dim !== dim || !d.selection[dim]);
        this.renderReply();
        return;
      }
      const rc = e.target.closest('[data-objreason]');
      if (rc) {
        const dim = rc.dataset.objreason;
        const o = d.objections.find((x) => x.dim === dim);
        if (o) { o.reason = o.reason === rc.dataset.r ? '' : rc.dataset.r; this.renderReply(); }
        return;
      }
      const add = e.target.closest('[data-add]');
      if (add) {
        const dim = add.dataset.add;
        if (dim === 'time') {
          const date = $('#newDate_time').value;
          const time = $('#newTime_time').value;
          if (!date || !time) { setErr('自己提的时间要填日期和时间'); return; }
          const o = { dim: 'time', date, time };
          const exists = (this.el.options || []).some((x) => x.dim === 'time' && x.date === date && x.time === time)
            || d.newOptions.some((x) => x.dim === 'time' && x.date === date && x.time === time);
          if (!exists) {
            d.newOptions.push(o);
            d.selection.time = '__new__' + d.newOptions.length;
          }
        } else {
          const label = $('#newLabel_place').value.trim();
          if (!label) { setErr('写一个地点再点加号'); return; }
          const exists = (this.el.options || []).some((x) => x.dim === 'place' && x.label === label)
            || d.newOptions.some((x) => x.dim === 'place' && x.label === label);
          if (!exists) {
            d.newOptions.push({ dim: 'place', label });
            d.selection.place = '__new__' + d.newOptions.length;
          }
        }
        setErr('');
        this.renderReply();
        return;
      }
    },

    onReplyInput(e) {
      const d = this.draft;
      const noteEl = e.target.closest('[data-objnote]');
      if (noteEl) {
        const dim = noteEl.dataset.objnote;
        const o = d.objections.find((x) => x.dim === dim);
        if (o) o.note = noteEl.value;
      }
    },

    /* ---- 整场推脱 ---- */
    renderDecline() {
      const reasons = state.data.config.reasons || [];
      const d = this.draft;
      $('#modalBody').innerHTML = `
        <div class="ev-summary">
          <div class="es-title">${esc(this.el.title)}</div>
          ${this.el.note ? `<div class="es-note">${esc(this.el.note)}</div>` : ''}
        </div>
        <div class="pick-block">
          <div class="pick-head"><span class="pick-label">是什么事？</span><span class="pick-hint">必选</span></div>
          <div class="reason-chips chips-neutral" id="declineChips">
            ${reasons.map((r) => `<button type="button" class="rchip${d.declineReason === r ? ' active' : ''}" data-dr="${esc(r)}">${esc(r)}</button>`).join('')}
          </div>
          <input class="obj-note" id="declineNote" placeholder="再补一句（可不填），比如：这周要赶项目" maxlength="120" value="${esc(d.declineNote || '')}" style="margin-top:8px" />
        </div>`;
      $('#modalSubmit').textContent = '就这样回复';
      $('#modalCancel').textContent = '再想想';
      $('#declineChips').addEventListener('click', (e) => {
        const b = e.target.closest('[data-dr]');
        if (!b) return;
        d.declineReason = d.declineReason === b.dataset.dr ? '' : b.dataset.dr;
        $$('#declineChips .rchip').forEach((c) => c.classList.toggle('active', c.dataset.dr === d.declineReason));
      });
      $('#declineNote').addEventListener('input', (e) => { d.declineNote = e.target.value; });
    },

    /* ---- 提交 ---- */
    async submit() {
      const d = this.draft;
      if (!d) return;
      const id = d.id;
      const btn = $('#modalSubmit');
      btn.disabled = true;
      try {
        // 提交前先把「提了异议却没选理由」挡下来，并把焦点带到那一块
        if (d.kind === 'reply') {
          const miss = d.objections.find((o) => !o.reason);
          if (miss) {
            setErr(`${DIM_LABEL[miss.dim]}的异议还没选理由 —— 上面那排里挑一个`);
            const block = document.querySelector(`[data-objreason="${miss.dim}"]`);
            if (block) {
              block.closest('.obj-block').scrollIntoView({ block: 'center', behavior: 'smooth' });
              block.closest('.obj-block').classList.add('flash');
              setTimeout(() => block.closest('.obj-block').classList.remove('flash'), 1200);
            }
            return;
          }
        }
        if (state.mode === 'api') {
          if (d.kind === 'decline') {
            await api.patch(id, { action: 'decline', reason: d.declineReason, reasonNote: d.declineNote.trim() });
          } else {
            // 把「自己加的候选」索引换成真实的内容
            const newOptions = d.newOptions.slice();
            const resolveSel = (v) => (String(v).startsWith('__new__') ? null : v);
            const sel = { time: resolveSel(d.selection.time), place: resolveSel(d.selection.place) };
            const objections = d.objections.map((o) => ({ dim: o.dim, oid: o.oid, reason: o.reason, note: (o.note || '').trim() }));
            // 自己加的新候选：如果选中的是某个新候选，直接用内容提交
            const payload = { action: 'reply', selection: sel, newOptions, objections };
            await api.patch(id, payload);
          }
        } else {
          if (d.kind === 'decline') local.patch(id, { action: 'decline', reason: d.declineReason, reasonNote: d.declineNote.trim() });
          else {
            const objections = d.objections.map((o) => ({ dim: o.dim, oid: o.oid, reason: o.reason, note: (o.note || '').trim() }));
            const sel = { time: d.selection.time, place: d.selection.place };
            local.patch(id, { action: 'reply', selection: sel, newOptions: d.newOptions, objections });
          }
        }
        const wasDecline = d.kind === 'decline';
        const wasAgree = !wasDecline && DIMS.every((x) => d.selection[x] && !String(d.selection[x]).startsWith('__new__')) && d.objections.length === 0;
        this.close();
        await refresh(true);
        if (wasDecline) toast('已回复：整场推脱');
        else if (wasAgree) toast('达成一致，敲定啦 🤝');
        else toast('已打回给组织者，等下一轮 🔄');
      } catch (err) {
        setErr(err.message);
      } finally {
        btn.disabled = false;
      }
    },
  };

  /* ------------------------ 事件绑定 ------------------------ */
  function bind() {
    $('#inviteForm').addEventListener('submit', submitForm);
    $('#addTime').addEventListener('click', () => addTime({ date: todayStr(), time: '19:00' }));
    $('#addPlace').addEventListener('click', () => addPlace(''));
    $('#resetForm').addEventListener('click', () => { resetForm(); setHint(''); });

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

      if (act === 'reply') return modal.openReply(ev);
      if (act === 'decline') return modal.openDecline(ev);
      if (act === 'revise') return startRevise(ev);
      if (act === 'toggleHistory') {
        state.expanded[id] = !state.expanded[id];
        renderEvents();
        return;
      }
      if (act === 'copyFinal') {
        const f = ev.final;
        const text = `【${ev.title}】定了！\n🕒 ${f.timeText}\n📍 ${f.placeText}${ev.rounds > 1 ? `\n（来回 ${ev.rounds} 轮谈成）` : ''}`;
        try { await navigator.clipboard.writeText(text); toast('最终方案已复制，去群里粘贴吧'); }
        catch (err) { toast('复制失败，请手动选择文字复制', true); }
        return;
      }
      if (act === 'reopen') {
        if (!confirm('再谈一轮？会清空当前敲定的时间地点，回到协商状态。')) return;
        try {
          if (state.mode === 'api') await api.patch(id, { action: 'revise', options: ev.options.map((o) => ({ dim: o.dim, date: o.date, time: o.time, label: o.label })) });
          else local.patch(id, { action: 'revise', options: ev.options });
          await refresh(true);
          toast('已回到协商状态，可以再改候选');
        } catch (err) { toast(err.message, true); }
        return;
      }
      if (act === 'del') {
        if (!confirm(`删除「${ev.title}」？这条的所有谈判记录也会一起消失。`)) return;
        try {
          if (state.mode === 'api') await api.remove(id); else local.remove(id);
          await refresh(true);
          toast('已删除');
        } catch (err) { toast(err.message, true); }
        return;
      }
    });

    $('#scrollToInbox').addEventListener('click', () => {
      const first = (state.data.events || []).find((e) => (e.status === 'pending' || e.status === 'negotiating') && e.lastMove === 'organizer');
      if (first) modal.openReply(first);
    });
    $('#scrollToBall').addEventListener('click', () => {
      const first = (state.data.events || []).find((e) => e.status === 'negotiating' && e.lastMove === 'person');
      if (first) startRevise(first);
    });

    $('#modalClose').addEventListener('click', () => modal.close());
    $('#modalCancel').addEventListener('click', () => {
      if (modal.draft && modal.draft.kind === 'reply') {
        const d = modal.draft;
        // 从「挑选」切到「整场推脱」
        modal.draft = { ...d, kind: 'decline', declineReason: '', declineNote: '' };
        modal.renderDecline();
        return;
      }
      modal.close();
    });
    $('#modalMask').addEventListener('click', (e) => { if (e.target.id === 'modalMask') modal.close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modalMask').hidden) modal.close(); });
    $('#modalSubmit').addEventListener('click', () => modal.submit());

    document.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-copy]');
      if (!b) return;
      const input = document.getElementById(b.dataset.copy);
      if (!input) return;
      try { await navigator.clipboard.writeText(input.value); toast('链接已复制'); }
      catch (err) { input.select(); document.execCommand && document.execCommand('copy'); toast('链接已复制'); }
    });

    $('#roleSwitch').addEventListener('click', (e) => {
      const b = e.target.closest('[data-role]');
      if (!b || state.mode !== 'local') return;
      localStorage.setItem('party_role', b.dataset.role);
      state.data = local.snapshot(b.dataset.role);
      render();
      toast('已切换身份：' + { organizer: '组织者', person: '被邀请人', guest: '只读看板' }[b.dataset.role]);
    });

    setInterval(() => refresh(true), 30000);
  }

  async function boot() {
    state.token = new URLSearchParams(location.search).get('t') || '';
    bind();
    await load();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
