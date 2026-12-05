// 画面とアプリ全体の流れ
import * as api from './backend.js';
import { Mesh } from './rtc.js';
import { HEARTBEAT_SEC, APP_VERSION, SKYWAY, VOICE } from './config.js';
import { Voice } from './voice.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('mokumoku.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('mokumoku.' + k, JSON.stringify(v)); } catch { /* 無視 */ } },
};

// タブごとに別の参加者として扱う
const myId = 'p' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);

const me = {
  name: store.get('name', ''),
  goal: store.get('goal', ''),
  cam: false,
  mic: false,
  status: 'focus',
  joinedAt: 0,
};
let user = null;
let room = null; // いま入っている部屋
let mesh = null;
let signalSub = null;
let messageSub = null;
let localVideo = null; // MediaStreamTrack
let localAudio = null;
const infos = new Map(); // peerId -> { name, goal, cam, mic, status, joinedAt }
const tiles = new Map(); // peerId -> element
const timers = [];

$('ver').textContent = APP_VERSION;
$('myName').value = me.name;
$('myGoal').value = me.goal;

// ---------------- 共通 ----------------
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

function fmtMin(sec) {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}分`;
  return `${Math.floor(m / 60)}時間${m % 60}分`;
}
function fmtClock(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function todayKey() {
  const d = new Date();
  return `study.${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function renderToday() {
  const t = fmtMin(store.get(todayKey(), 0));
  $('todayTotal').textContent = t;
  $('todayTotal2').textContent = t;
}
renderToday();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

$('myName').addEventListener('input', (e) => { me.name = e.target.value.trim(); store.set('name', me.name); });
$('myGoal').addEventListener('input', (e) => { me.goal = e.target.value.trim(); store.set('goal', me.goal); });

// ---------------- ロビー ----------------
let lobbyRefreshTimer = null;
function scheduleLobbyRefresh() {
  clearTimeout(lobbyRefreshTimer);
  lobbyRefreshTimer = setTimeout(refreshLobby, 700);
}

// SFU の今月の入室回数（SkyWay 使用量の目安。実際の請求量ではない）
async function refreshUsage() {
  try {
    const n = await api.countJoinsThisMonth();
    $('usageNote').textContent = `今月のSFU入室 ${n}回（目安）`;
  } catch (e) {
    console.warn('usage', e);
  }
}

async function refreshLobby() {
  refreshUsage();
  try {
    const rooms = await api.listRoomsWithCounts();
    const total = rooms.reduce((n, r) => n + r.members.length, 0);
    $('onlineCount').textContent = total ? `いま ${total}人が勉強中` : 'いまは静かです';
    if (!$('lobby').hidden) renderRooms(rooms);
    $('lobbyError').hidden = true;
  } catch (e) {
    console.error(e);
    $('lobbyError').textContent = '部屋一覧を読み込めませんでした。少し待ってから再読み込みしてください。';
    $('lobbyError').hidden = false;
  }
}

// テーマで絞り込む（すべて／資格 など）
const TAGS = ['資格', '受験', '作業', '読書', '語学'];
let activeTag = '';
function renderTagFilter() {
  const box = $('tagFilter');
  if (box.childElementCount) return;
  for (const t of ['すべて', ...TAGS]) {
    const b = el('button', null, t);
    b.setAttribute('aria-pressed', String((t === 'すべて') === !activeTag));
    b.onclick = () => {
      activeTag = t === 'すべて' ? '' : t;
      for (const x of box.children) x.setAttribute('aria-pressed', String(x === b));
      refreshLobby();
    };
    box.append(b);
  }
}

function renderRooms(rooms) {
  renderTagFilter();
  const list = $('roomList');
  // 出てくるアニメーションは最初の表示だけ（定期更新のたびにチラつかないように）
  const firstPaint = !list.querySelector('.room-card');
  list.replaceChildren();
  // テーマで絞る
  if (activeTag) rooms = rooms.filter((r) => r.tag === activeTag);
  // 人がいる部屋を先に
  rooms.sort((a, b) => b.members.length - a.members.length || b.activeAt.localeCompare(a.activeAt));
  if (!rooms.length) {
    list.append(el('p', 'empty', 'まだ部屋がありません。最初の部屋をつくってみましょう。'));
    return;
  }
  rooms.forEach((r, idx) => {
    const n = r.members.length;
    const full = n >= r.maxMembers;
    const card = el('article', 'room-card' + (full ? ' full' : n ? ' live' : ''));
    if (firstPaint) card.style.animationDelay = `${Math.min(idx, 8) * 40}ms`;
    else card.style.animation = 'none';
    const top = el('div', 'card-top');
    top.append(el('span', 'no', `No.${String(idx + 1).padStart(2, '0')}`), el('span', 'state', full ? 'FULL' : n ? 'LIVE' : 'OPEN'));
    if (r.tag) top.insertBefore(el('span', 'tagchip', `#${r.tag}`), top.lastChild);
    card.append(top, el('h3', null, r.name), el('p', 'topic', r.topic || 'ひとことはありません'));
    if (r.passHash) {
      const lk = el('span', 'lock');
      lk.innerHTML = '<svg class="ic"><use href="#i-lock"/></svg>合言葉つき';
      card.append(lk);
    }
    if (n) card.append(el('div', 'names', r.members.map((m) => m.name).join('・') + ' が勉強中'));
    const who = el('div', 'who');
    const seats = el('div', 'seats');
    for (let i = 0; i < r.maxMembers; i++) seats.append(el('span', 'seat' + (i < n ? ' on' : '')));
    who.append(seats, el('span', null, `${n}/${r.maxMembers}`));
    const row = el('div', 'foot-row');
    const btn = el('button', 'btn' + (full ? '' : ' primary'), full ? '満員' : '入る');
    btn.disabled = full;
    btn.onclick = () => openPrecheck(r);
    row.append(who, btn);
    card.append(row);
    list.append(card);
  });
}

// ヒーローの時計
function renderClock() {
  const d = new Date();
  $('heroClock').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const wd = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()];
  $('heroDate').textContent = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} ${wd}`;
}
renderClock();
setInterval(renderClock, 5000);

$('openCreate').onclick = () => { $('createForm').hidden = false; $('createForm').name.focus(); };
$('cancelCreate').onclick = () => { $('createForm').hidden = true; };
$('createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireName()) return;
  const f = e.target;
  const btn = f.querySelector('button.primary');
  btn.disabled = true;
  try {
    const pass = f.pass.value.trim();
    const r = await api.createRoom({
      name: f.name.value.trim(),
      topic: f.topic.value.trim(),
      maxMembers: Number(f.max.value),
      createdBy: user.$id,
      tag: f.tag.value,
      pass,
    });
    f.reset();
    f.hidden = true;
    // 作った本人は合言葉を聞かれない
    openPrecheck(r, { skipPass: true });
  } catch (err) {
    console.error(err);
    toast('部屋をつくれませんでした');
  } finally {
    btn.disabled = false;
  }
});

function requireName() {
  if (me.name) return true;
  toast('先になまえを入れてください');
  $('myName').focus();
  return false;
}

// ---------------- 部屋に入る ----------------
// 戻り値：入れたら true。合言葉違い・満員などは opts.onFail に理由を渡して false
async function enterRoom(roomId, opts = {}) {
  if (room) return false;
  if (!requireName()) return false;
  try {
    const [r, members] = await Promise.all([api.getRoom(roomId), api.listMembers(roomId)]);
    if (members.length >= r.maxMembers) { opts.onFail?.('満員です'); return false; }
    if (r.passHash && !opts.skipPass) {
      if ((await api.sha256Hex(opts.pass || '')) !== r.passHash) { opts.onFail?.('合言葉が違います'); return false; }
    }
    room = r;
    location.hash = `#/r/${roomId}`;
    me.joinedAt = Date.now();
    me.status = 'focus';
    showRoom();
    quietUntil = Date.now() + 4000;
    // 入室前の確認で選んだ機器をオンにする（プレビューは止めてから取り直す）
    opts.onReady?.();
    if (opts.cam) await toggleCam();
    if (opts.mic) await toggleMic();

    const handlers = {
      // トラックの増減を確実に反映するため、毎回新しい MediaStream を渡す
      stream: (id, stream) => { ensureTile(id).querySelector('video').srcObject = new MediaStream(stream.getTracks()); },
      open: (id) => { mesh.sendTo(id, { t: 'hello', ...myInfo() }); tiles.get(id)?.classList.remove('connecting'); },
      message: onPeerMessage,
      close: (id) => removePeer(id),
      state: (id, s) => { if (s === 'connected') tiles.get(id)?.classList.remove('connecting'); },
    };
    mesh = await connectMedia(roomId, handlers);

    // 自分宛てのシグナルを先に聞きはじめてから在室登録する
    signalSub = await api.onSignals(myId, async ({ id, from, roomId: rid, payload }) => {
      api.deleteSignal(id);
      if (!room || rid !== room.$id) return;
      if (!infos.has(from)) infos.set(from, { name: '…', goal: '', cam: false, mic: false, status: 'focus', joinedAt: Date.now() });
      ensureTile(from).classList.add('connecting');
      try { await mesh.handle(from, payload); } catch (e) { console.error('signal', e); }
    });

    // チャット履歴を読み込んでから新着を購読（取りこぼし分は id で重複を防ぐ）
    messageSub = await api.onMessages(roomId, (m) => renderMessage(m));
    try {
      const history = await api.listMessages(roomId);
      for (const m of history) renderMessage(m, true);
      if (history.length) addSys('ここまでが過去のメッセージ');
    } catch (e) { console.warn('history', e); }

    await api.upsertMember(myId, { roomId, name: me.name, goal: me.goal });
    api.touchRoom(roomId);
    for (const m of members) knowMember(m);

    timers.push(setInterval(heartbeat, HEARTBEAT_SEC * 1000));
    timers.push(setInterval(tick, 1000));
    timers.push(setInterval(() => room && api.touchRoom(room.$id), 60_000));
    addSys('入室しました');
    renderEveryone();
    return true;
  } catch (e) {
    console.error(e);
    toast('部屋に入れませんでした');
    await leaveRoom(true);
    return false;
  }
}

// ---------------- 入室前の確認（映りと音を見てから入る） ----------------
let pre = null; // { room, skipPass, vTrack, aTrack, ac, raf }

async function openPrecheck(r, { skipPass = false } = {}) {
  if (!requireName()) return;
  stopPre();
  pre = { room: r, skipPass, vTrack: null, aTrack: null, ac: null, raf: 0 };
  $('preRoomName').textContent = r.name;
  $('preName').value = me.name;
  $('prePassField').hidden = skipPass || !r.passHash;
  $('prePass').value = '';
  $('preCam').checked = false;
  $('preMic').checked = false;
  $('preError').hidden = true;
  setPreVideo(null);
  renderPreMic();
  $('preDialog').showModal();
}

function preErr(msg) {
  $('preError').textContent = msg;
  $('preError').hidden = false;
}

function setPreVideo(track) {
  const v = $('preVideo');
  v.srcObject = track ? new MediaStream([track]) : null;
  if (track) v.setAttribute('data-on', ''); else v.removeAttribute('data-on');
  $('preOff').hidden = !!track;
}

function renderPreMic() {
  $('preMicNote').hidden = !!pre?.aTrack;
  if (!pre?.aTrack) $('preLevel').style.width = '0';
}

$('preCam').onchange = async (e) => {
  if (!pre) return;
  if (!e.target.checked) { pre.vTrack?.stop(); pre.vTrack = null; setPreVideo(null); return; }
  try {
    pre.vTrack = await grab('video');
    setPreVideo(pre.vTrack);
  } catch {
    e.target.checked = false;
    toast('カメラを使えませんでした');
  }
};
$('preMic').onchange = async (e) => {
  if (!pre) return;
  if (!e.target.checked) { pre.aTrack?.stop(); pre.aTrack = null; stopPreMeter(); renderPreMic(); return; }
  try {
    pre.aTrack = await grab('audio');
    startPreMeter(pre.aTrack);
    renderPreMic();
  } catch {
    e.target.checked = false;
    toast('マイクを使えませんでした');
  }
};

// プレビュー用の音量メーター（ダイアログが開いている間だけ動かす）
let preMeter = null;
function startPreMeter(track) {
  stopPreMeter();
  try {
    const ac = new AudioContext();
    ac.resume().catch(() => {});
    const an = ac.createAnalyser();
    an.fftSize = 512;
    ac.createMediaStreamSource(new MediaStream([track])).connect(an);
    const buf = new Uint8Array(an.fftSize);
    preMeter = { ac, raf: 0 };
    const loop = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      $('preLevel').style.width = Math.min(100, (peak / 128) * 160) + '%';
      preMeter.raf = requestAnimationFrame(loop);
    };
    loop();
  } catch { /* 無視 */ }
}
function stopPreMeter() {
  if (!preMeter) return;
  cancelAnimationFrame(preMeter.raf);
  preMeter.ac.close().catch(() => {});
  preMeter = null;
  $('preLevel').style.width = '0';
}

// プレビューの機器を止める（入室するときと閉じるときに呼ぶ）
function stopPre() {
  stopPreMeter();
  pre?.vTrack?.stop();
  pre?.aTrack?.stop();
  pre = null;
  setPreVideo(null);
}

$('preCancel').onclick = () => $('preDialog').close();
$('preDialog').addEventListener('close', stopPre);
// Enter キーで入る
$('preForm').addEventListener('submit', (e) => { e.preventDefault(); $('preGo').click(); });
$('preGo').onclick = async () => {
  if (!pre) return;
  const name = $('preName').value.trim();
  if (!name) { preErr('なまえを入れてください'); return; }
  me.name = name;
  store.set('name', name);
  $('myName').value = name;
  const { room: r, skipPass } = pre;
  const ok = await enterRoom(r.$id, {
    cam: $('preCam').checked,
    mic: $('preMic').checked,
    pass: $('prePass').value,
    skipPass,
    onFail: preErr,
    onReady: stopPre,
  });
  if (ok) $('preDialog').close();
};

// 映像・音声の経路を決める：SkyWay SFU が使えればそれを、だめなら P2P メッシュ
async function connectMedia(roomId, on) {
  const getTracks = () => ({ audio: localAudio, video: localVideo });
  if (SKYWAY.enabled) {
    try {
      const { Sfu } = await import('./sfu.js');
      const sfu = new Sfu({
        myId, getTracks, getInfo: myInfo, on,
        fetchToken: () => api.fetchSkywayToken(roomId, myId),
      });
      // join の途中で届くイベントが mesh を参照できるよう、先に入れておく
      mesh = sfu;
      await sfu.join(SKYWAY.roomPrefix + roomId);
      setNetMode('SFU');
      api.logJoin(roomId, 'sfu'); // 使用量の目安のため、SFU の入室を数える
      return sfu;
    } catch (e) {
      console.warn('SkyWay が使えないので P2P で接続します', e);
      mesh = null;
    }
  }
  setNetMode('P2P');
  return new Mesh({ myId, send: (to, payload) => api.sendSignal(roomId, myId, to, payload), getTracks, on });
}
function setNetMode(mode) {
  $('netMode').textContent = mode;
  $('netMode').title = mode === 'SFU' ? 'SkyWay の SFU サーバー経由で接続しています' : 'ブラウザ同士で直接接続しています';
}

function knowMember(m) {
  if (m.peerId === myId || !room || m.roomId !== room.$id) return;
  if (!infos.has(m.peerId)) {
    infos.set(m.peerId, { name: m.name, goal: m.goal, cam: false, mic: false, status: 'focus', joinedAt: Date.parse(m.$createdAt) || Date.now() });
    notifyNew('join');
  }
  const t = ensureTile(m.peerId);
  if (!mesh.has(m.peerId)) {
    t.classList.add('connecting');
    // SFU は meet() が値を返さないので、Promise にそろえてから例外を受ける
    Promise.resolve().then(() => mesh.meet(m.peerId)).catch((e) => console.error('meet', e));
  }
}

async function heartbeat() {
  if (!room) return;
  try {
    await api.upsertMember(myId, { roomId: room.$id, name: me.name, goal: me.goal });
    // 在室一覧にいない（落ちた）相手を片付ける
    const alive = new Set((await api.listMembers(room.$id)).map((m) => m.peerId));
    for (const id of [...tiles.keys()]) if (id !== myId && !alive.has(id)) removePeer(id);
    $('roomCount').textContent = `${tiles.size} / ${room.maxMembers}人`;
  } catch (e) { console.warn('heartbeat', e); }
}

function myInfo() {
  const tasks = getTasks();
  return {
    name: me.name, goal: me.goal, cam: me.cam, mic: me.mic, status: me.status, joinedAt: me.joinedAt,
    done: tasks.filter((t) => t.done).length, total: tasks.length,
  };
}

function onPeerMessage(id, msg) {
  if (msg.t === 'hello' || msg.t === 'state') {
    const prev = infos.get(id) || {};
    const next = { ...prev, ...pick(msg) };
    if (msg.t === 'hello' && !prev.greeted) {
      next.greeted = true;
      // 自分より先にいた人と、あとから来た人で文言を変える
      addSys(next.joinedAt < me.joinedAt ? `${next.name} さんがいます` : `${next.name} さんが来ました`);
    }
    infos.set(id, next);
    updateTile(id);
    renderEveryone();
  } else if (msg.t === 'bye') {
    mesh.drop(id);
  }
}
function pick(m) {
  return {
    name: String(m.name || '').slice(0, 24), goal: String(m.goal || '').slice(0, 60),
    cam: !!m.cam, mic: !!m.mic, status: m.status === 'rest' ? 'rest' : 'focus',
    joinedAt: Number(m.joinedAt) || Date.now(),
    done: Math.max(0, Math.min(99, Number(m.done) || 0)), total: Math.max(0, Math.min(99, Number(m.total) || 0)),
  };
}

function removePeer(id) {
  const name = infos.get(id)?.name;
  mesh?.drop(id, true);
  infos.delete(id);
  const t = tiles.get(id);
  if (t) { t.remove(); tiles.delete(id); if (name && name !== '…') addSys(`${name} さんが退室しました`); }
  if (room) $('roomCount').textContent = `${tiles.size} / ${room.maxMembers}人`;
}

async function leaveRoom(silent = false) {
  if (!room && !mesh) return;
  const rid = room?.$id;
  mesh?.broadcast({ t: 'bye' });
  mesh?.closeAll();
  mesh = null;
  try { await signalSub?.unsubscribe(); } catch { /* 無視 */ }
  signalSub = null;
  try { await messageSub?.unsubscribe(); } catch { /* 無視 */ }
  messageSub = null;
  seenMsg.clear();
  unread = 0; renderUnread();
  timers.splice(0).forEach(clearInterval);
  stopVoiceMode();
  stopCam(); stopMic();
  stopAmb(); ambIdx = 0; renderAmb();
  room = null;
  infos.clear();
  tiles.clear();
  $('tiles').replaceChildren();
  $('chatLog').replaceChildren();
  resetTimer();
  if (rid) await api.removeMember(myId);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  showLobby();
  if (!silent) toast('おつかれさまでした');
}

$('leave').onclick = () => leaveRoom();
window.addEventListener('pagehide', () => {
  if (!room) return;
  mesh?.broadcast({ t: 'bye' });
  api.removeMember(myId);
});

function showRoom() {
  $('lobby').hidden = true;
  $('room').hidden = false;
  $('roomName').textContent = room.name;
  $('roomTopic').textContent = room.topic || '';
  document.title = `${room.name} · もくもく自習室`;
  ensureTile(myId);
  $('roomCount').textContent = `1 / ${room.maxMembers}人`;
  sessionSec = 0;
  renderStats();
}
function showLobby() {
  $('room').hidden = true;
  $('lobby').hidden = false;
  document.title = 'もくもく自習室';
  renderToday();
  refreshLobby();
}

$('copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); toast('リンクをコピーしました'); }
  catch { toast(location.href); }
};

// ---------------- タイル ----------------
function ensureTile(id) {
  let t = tiles.get(id);
  if (t) return t;
  t = el('div', 'tile' + (id === myId ? ' me' : ''));
  const v = document.createElement('video');
  v.autoplay = true; v.playsInline = true;
  if (id === myId) v.muted = true;
  else if (prefs.spk && v.setSinkId) v.setSinkId(prefs.spk).catch(() => {});
  const av = el('div', 'avatar'); av.append(el('span'));
  const info = el('div', 'info');
  const left = el('div');
  const tp = el('div', 'tprog'); tp.append(el('span'));
  left.append(el('div', 'name'), el('div', 'goal'), tp);
  const right = el('div');
  right.append(el('div', 'badge'), el('div', 'elapsed'));
  info.append(left, right);
  const muteTag = el('div', 'mute-tag', '相手をミュート中');
  muteTag.hidden = true;
  t.append(v, av, el('div', 'mic-off', 'ミュート'), muteTag, info);
  tiles.set(id, t);
  if (id !== myId) {
    const nm = t.querySelector('.name');
    nm.style.cursor = 'pointer';
    nm.title = 'タップで、この人の音をミュート／解除（自分の画面だけ）';
    nm.onclick = () => toggleMuteName(id, infos.get(id)?.name);
  }
  // 自分のタイルは常に先頭
  if (id === myId) $('tiles').prepend(t); else $('tiles').append(t);
  updateTile(id);
  if (room) $('roomCount').textContent = `${tiles.size} / ${room.maxMembers}人`;
  return t;
}

function updateTile(id) {
  const t = tiles.get(id);
  if (!t) return;
  const i = id === myId ? myInfo() : infos.get(id);
  if (!i) return;
  const name = id === myId ? `${i.name}（自分）` : i.name;
  t.querySelector('.name').textContent = name;
  // 相手のミュート（自分の画面で、その人の音だけ止める）
  const muted = id !== myId && mutedIds.has(id);
  t.classList.toggle('muted', muted);
  const vid = t.querySelector('video');
  if (id !== myId) vid.muted = muted;
  t.querySelector('.mute-tag').hidden = !muted;
  t.querySelector('.goal').textContent = i.goal || '';
  t.querySelector('.avatar span').textContent = (i.name || '?').slice(0, 1);
  t.querySelector('.badge').textContent = i.status === 'rest' ? '休憩中' : '集中';
  t.classList.toggle('resting', i.status === 'rest');
  t.classList.toggle('cam-on', !!i.cam);
  t.querySelector('.mic-off').hidden = !!i.mic;
  t.querySelector('.elapsed').textContent = fmtMin((Date.now() - i.joinedAt) / 1000);
  // タスクがあれば進捗バーと「2/5」を出す
  const tp = t.querySelector('.tprog');
  tp.hidden = !i.total;
  tp.firstChild.style.width = i.total ? `${(i.done / i.total) * 100}%` : '0';
  t.querySelector('.goal').textContent = (i.total ? `${i.done}/${i.total}　` : '') + (i.goal || '');
}

// ---------------- カメラ・マイク ----------------
// 選んだ機器（なければ既定の機器）でトラックを取る。選んだ機器が外されていたら既定に戻す
const prefs = { cam: store.get('camId', ''), mic: store.get('micId', ''), spk: store.get('spkId', '') };

async function grab(kind) {
  const base = kind === 'video'
    ? { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { max: 15 } }
    : { echoCancellation: true, noiseSuppression: true };
  const id = kind === 'video' ? prefs.cam : prefs.mic;
  const get = (c) => navigator.mediaDevices.getUserMedia({ [kind]: c });
  let s;
  try {
    s = await get(id ? { ...base, deviceId: { exact: id } } : base);
  } catch (e) {
    if (!id || (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError')) throw e;
    s = await get(base);
  }
  return kind === 'video' ? s.getVideoTracks()[0] : s.getAudioTracks()[0];
}

async function toggleCam() {
  if (me.cam) { stopCam(); }
  else {
    try {
      localVideo = await grab('video');
      me.cam = true;
      tiles.get(myId).querySelector('video').srcObject = new MediaStream([localVideo]);
    } catch (e) {
      console.warn(e);
      toast('カメラを使えませんでした');
      return;
    }
  }
  afterMediaChange();
}
function stopCam() {
  localVideo?.stop();
  localVideo = null;
  me.cam = false;
  const v = tiles.get(myId)?.querySelector('video');
  if (v) v.srcObject = null;
}
async function toggleMic() {
  if (voiceOn) { toast('声モードの間はマイクを使えません'); return; }
  if (me.mic) { stopMic(); }
  else {
    try {
      localAudio = await grab('audio');
      me.mic = true;
    } catch (e) {
      console.warn(e);
      toast('マイクを使えませんでした');
      return;
    }
  }
  afterMediaChange();
}
function stopMic() {
  localAudio?.stop();
  localAudio = null;
  me.mic = false;
}
function afterMediaChange() {
  $('camBtn').setAttribute('aria-pressed', me.cam);
  $('micBtn').setAttribute('aria-pressed', me.mic);
  mesh?.refreshTracks();
  broadcastState();
  startMeter();
  if ($('devDialog').open) fillDevices();
}

// ---------------- デバイス設定 ----------------
const canPickSpeaker = 'setSinkId' in HTMLMediaElement.prototype;
if (!canPickSpeaker) $('spkField').hidden = true;

async function fillDevices() {
  let list = [];
  try { list = await navigator.mediaDevices.enumerateDevices(); } catch { /* 無視 */ }
  const fill = (sel, kind, chosen, word) => {
    const devs = list.filter((d) => d.kind === kind && d.deviceId);
    sel.replaceChildren(new Option('いつもの機器（既定）', ''));
    devs.forEach((d, i) => { if (d.deviceId !== 'default') sel.add(new Option(d.label || `${word} ${i + 1}`, d.deviceId)); });
    sel.value = [...sel.options].some((o) => o.value === chosen) ? chosen : '';
    return devs;
  };
  const all = [
    ...fill($('camSel'), 'videoinput', currentId(localVideo, prefs.cam), 'カメラ'),
    ...fill($('micSel'), 'audioinput', currentId(localAudio, prefs.mic), 'マイク'),
    ...(canPickSpeaker ? fill($('spkSel'), 'audiooutput', prefs.spk, 'スピーカー') : []),
  ];
  // 許可前は機器の名前が空になる
  $('labelNote').hidden = all.every((d) => d.label);
}
// いま使っている機器を優先して選択状態にする
function currentId(track, saved) {
  return track?.getSettings().deviceId && saved ? track.getSettings().deviceId : saved;
}

async function switchDevice(kind, id) {
  if (kind === 'spk') {
    prefs.spk = id; store.set('spkId', id);
    applySpeaker();
    return;
  }
  const video = kind === 'cam';
  prefs[kind] = id;
  store.set(video ? 'camId' : 'micId', id);
  // オフのときは保存だけ。次にオンにしたとき使われる
  if (video ? !me.cam : !me.mic) return;
  try {
    const track = await grab(video ? 'video' : 'audio');
    if (video) {
      localVideo?.stop();
      localVideo = track;
      tiles.get(myId).querySelector('video').srcObject = new MediaStream([track]);
    } else {
      localAudio?.stop();
      localAudio = track;
    }
    mesh?.refreshTracks();
    startMeter();
    toast(video ? 'カメラを切り替えました' : 'マイクを切り替えました');
  } catch (e) {
    console.warn(e);
    toast(video ? 'そのカメラは使えませんでした' : 'そのマイクは使えませんでした');
  }
}

function applySpeaker() {
  if (!canPickSpeaker) return;
  for (const [id, t] of tiles) {
    if (id === myId) continue;
    t.querySelector('video').setSinkId(prefs.spk).catch(() => {});
  }
}

$('camSel').onchange = (e) => switchDevice('cam', e.target.value);
$('micSel').onchange = (e) => switchDevice('mic', e.target.value);
$('spkSel').onchange = (e) => switchDevice('spk', e.target.value);
$('devBtn').onclick = () => { fillDevices(); $('devDialog').showModal(); startMeter(); };
$('devDialog').addEventListener('close', stopMeter);
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if ($('devDialog').open) fillDevices(); });

// マイクの音量メーター（設定画面を開いているときだけ動かす）
let meter = null;
function startMeter() {
  stopMeter();
  const open = $('devDialog').open;
  $('meterNote').hidden = !!localAudio;
  if (!open || !localAudio) return;
  try {
    const ac = new AudioContext();
    ac.resume().catch(() => {});
    const an = ac.createAnalyser();
    an.fftSize = 512;
    ac.createMediaStreamSource(new MediaStream([localAudio])).connect(an);
    const buf = new Uint8Array(an.fftSize);
    const loop = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      $('micLevel').style.width = Math.min(100, (peak / 128) * 160) + '%';
      meter.raf = requestAnimationFrame(loop);
    };
    meter = { ac, raf: 0 };
    loop();
  } catch { /* 無視 */ }
}
function stopMeter() {
  if (!meter) return;
  cancelAnimationFrame(meter.raf);
  meter.ac.close().catch(() => {});
  meter = null;
  $('micLevel').style.width = '0';
}
function broadcastState() {
  updateTile(myId);
  mesh?.broadcast({ t: 'state', ...myInfo() });
}
$('camBtn').onclick = toggleCam;
$('micBtn').onclick = toggleMic;
$('goalBtn').onclick = () => {
  const g = prompt('今日やること', me.goal);
  if (g == null) return;
  me.goal = g.trim().slice(0, 60);
  store.set('goal', me.goal);
  $('myGoal').value = me.goal;
  broadcastState();
  heartbeat();
};

// ---------------- 読み上げ（届いたチャットを、この画面で読む。ブラウザ標準の声・追加ソフト不要） ----------------
let ttsEnabled = store.get('tts', false);
function applyTts() { $('ttsBtn').setAttribute('aria-pressed', String(ttsEnabled)); }
applyTts();
$('ttsBtn').onclick = () => {
  if (!('speechSynthesis' in window)) { toast('このブラウザは読み上げに対応していません'); return; }
  ttsEnabled = !ttsEnabled;
  store.set('tts', ttsEnabled);
  applyTts();
  if (ttsEnabled) speakText('読み上げをオンにしました');
  else speechSynthesis.cancel();
};

// 日本語の声を選ぶ（Windows に入っているもの）。なければブラウザの既定の声
function pickJaVoice() {
  const list = speechSynthesis.getVoices();
  return list.find((v) => v.lang && v.lang.startsWith('ja')) || null;
}

function speakText(text) {
  if (!ttsEnabled || !('speechSynthesis' in window) || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP';
  u.rate = 1.05;
  const v = pickJaVoice();
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

// ---------------- 声モード（VOICEVOX でチャットを話し、部屋の音声として届ける） ----------------
let voice = null;   // Voice（声の生成と再生）
let voiceOn = false; // 声モード中か
const voiceUrl = () => store.get('voiceUrl', VOICE.defaultUrl);
const voiceSpeaker = () => store.get('voiceSpeaker', VOICE.defaultSpeaker);

function setVoiceMsg(text) {
  $('voiceMsg').textContent = text;
  $('voiceMsg').hidden = !text;
}

function getVoice() {
  if (!voice) voice = new Voice(voiceUrl());
  voice.base = voiceUrl().replace(/\/+$/, '');
  voice.speakerId = voiceSpeaker();
  return voice;
}

async function loadSpeakers() {
  const sel = $('voiceSpeakerSel');
  sel.replaceChildren();
  try {
    const list = await new Voice(voiceUrl()).styles();
    for (const s of list) sel.add(new Option(s.label, String(s.id)));
    sel.value = String(voiceSpeaker());
    if (!sel.value && list.length) sel.value = String(list[0].id);
    setVoiceMsg('VOICEVOX に接続できました');
  } catch (e) {
    console.warn('voicevox', e);
    setVoiceMsg('VOICEVOX に接続できません。起動しているか、アドレスと CORS の設定を確かめてください（操作の方法は右のメモ）');
  }
}

$('voiceBtn').onclick = () => {
  $('voiceUrl').value = voiceUrl();
  $('voiceOnChk').checked = voiceOn;
  setVoiceMsg('');
  $('voiceDialog').showModal();
  loadSpeakers();
};
$('voiceConnect').onclick = () => {
  store.set('voiceUrl', $('voiceUrl').value.trim() || VOICE.defaultUrl);
  loadSpeakers();
};
$('voiceSpeakerSel').onchange = (e) => {
  store.set('voiceSpeaker', Number(e.target.value));
  if (voice) voice.speakerId = Number(e.target.value);
};
$('voiceTest').onclick = () => {
  const v = getVoice();
  v.ensure();
  v.speak('こんにちは。テストです。').catch(() => {});
  setVoiceMsg('テスト再生しています…');
};
$('voiceOnChk').onchange = (e) => (e.target.checked ? startVoiceMode() : stopVoiceMode());

function startVoiceMode() {
  if (!room) {
    toast('部屋に入ってから使えます');
    $('voiceOnChk').checked = false;
    return;
  }
  // マイクはいったん止めて、声の音声に切り替える
  if (me.mic) stopMic();
  const v = getVoice();
  v.ensure();
  if (!v.track) { toast('声の出力を準備できませんでした'); $('voiceOnChk').checked = false; return; }
  localAudio = v.track;
  me.mic = true; // 相手からは「マイクがオン」に見える（声が届いている）
  voiceOn = true;
  $('voiceBtn').setAttribute('aria-pressed', 'true');
  afterMediaChange();
  toast('声モードです。チャットに送ると話します');
}

function stopVoiceMode() {
  if (!voiceOn) return;
  voiceOn = false;
  localAudio = null;
  me.mic = false;
  voice?.close();
  voice = null;
  $('voiceBtn').setAttribute('aria-pressed', 'false');
  $('voiceOnChk').checked = false;
  afterMediaChange();
}

// ---------------- 環境音（自分だけに流す。ファイルは使わず、ブラウザで作る） ----------------
const AMB_MODES = [['off', 'OFF'], ['rain', '雨'], ['cafe', 'カフェ'], ['fire', '焚き火']];
let ambIdx = 0;
let amb = null; // { ac, nodes, timer }

function noiseSource(ac, brown) {
  const len = ac.sampleRate * 2;
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  return src;
}

function stopAmb() {
  if (!amb) return;
  clearInterval(amb.timer);
  for (const n of amb.nodes) { try { n.stop(); } catch { /* 無視 */ } }
  amb.ac.close().catch(() => {});
  amb = null;
}

function startAmb(mode) {
  stopAmb();
  if (mode === 'off') return;
  try {
    const ac = new AudioContext();
    const master = ac.createGain();
    master.gain.value = 0.22;
    master.connect(ac.destination);
    const nodes = [];
    let timer = null;
    if (mode === 'rain') {
      const src = noiseSource(ac, false);
      const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
      src.connect(f).connect(master); nodes.push(src); src.start();
    } else if (mode === 'cafe') {
      const src = noiseSource(ac, true);
      const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 600; f.Q.value = 0.6;
      src.connect(f).connect(master); nodes.push(src); src.start();
    } else if (mode === 'fire') {
      // パチパチ：高めのノイズを短く、不規則に鳴らす
      const src = noiseSource(ac, false);
      const f = ac.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2500;
      const g = ac.createGain(); g.gain.value = 0;
      src.connect(f).connect(g).connect(master); nodes.push(src); src.start();
      timer = setInterval(() => {
        const t = ac.currentTime;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.1 + Math.random() * 0.5, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08 + Math.random() * 0.1);
      }, 120 + Math.random() * 300);
    }
    amb = { ac, nodes, timer };
  } catch (e) {
    console.warn('環境音', e);
  }
}

function renderAmb() {
  const [key, label] = AMB_MODES[ambIdx];
  $('ambLabel').textContent = key === 'off' ? '環境音' : label;
  $('ambBtn').setAttribute('aria-pressed', String(key !== 'off'));
}
$('ambBtn').onclick = () => {
  ambIdx = (ambIdx + 1) % AMB_MODES.length;
  renderAmb();
  startAmb(AMB_MODES[ambIdx][0]);
  // ヘッドホンでないとマイクに拾われて、相手にも聞こえてしまう
  if (ambIdx) toast('環境音を自分だけに流しています（ヘッドホン推奨）');
};

// ---------------- ポモドーロ・勉強時間 ----------------
const FOCUS = 25 * 60, REST = 5 * 60;
let phase = 'focus'; // focus | rest
let remain = FOCUS;
let running = false;
let sessionSec = 0;

function renderTimer() {
  $('timerClock').textContent = fmtClock(remain);
  const total = phase === 'rest' ? REST : FOCUS;
  $('timerMode').textContent = !running && remain === FOCUS && phase === 'focus' ? 'READY' : phase === 'rest' ? 'BREAK' : 'FOCUS';
  // 残り時間に合わせてリングを減らす
  $('timerRing').style.strokeDashoffset = String(339.29 * (1 - remain / total));
  $('timerStart').textContent = running ? '一時停止' : remain === (phase === 'rest' ? REST : FOCUS) ? 'はじめる' : '再開';
  document.querySelector('.timer').classList.toggle('resting', phase === 'rest');
}
function resetTimer() {
  running = false; phase = 'focus'; remain = FOCUS;
  if (me.status !== 'focus') { me.status = 'focus'; broadcastState(); }
  renderTimer();
}
$('timerStart').onclick = () => { running = !running; renderTimer(); };
$('timerReset').onclick = resetTimer;

function chime() {
  try {
    const ac = new AudioContext();
    [0, 0.25].forEach((d, i) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = i ? 660 : 880;
      g.gain.setValueAtTime(0.0001, ac.currentTime + d);
      g.gain.exponentialRampToValueAtTime(0.15, ac.currentTime + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + d + 0.6);
      o.connect(g).connect(ac.destination);
      o.start(ac.currentTime + d); o.stop(ac.currentTime + d + 0.7);
    });
  } catch { /* 無視 */ }
}

function tick() {
  if (!room) return;
  if (running) {
    remain -= 1;
    if (remain <= 0) {
      chime();
      phase = phase === 'focus' ? 'rest' : 'focus';
      remain = phase === 'rest' ? REST : FOCUS;
      me.status = phase === 'rest' ? 'rest' : 'focus';
      toast(phase === 'rest' ? '休憩しましょう' : '集中タイムです');
      broadcastState();
    }
    renderTimer();
  }
  if (me.status !== 'rest') {
    sessionSec += 1;
    store.set(todayKey(), store.get(todayKey(), 0) + 1);
    renderStats();
  }
  for (const id of tiles.keys()) updateTile(id);
  if (Date.now() % 5000 < 1000) renderEveryone();
}
function renderStats() {
  $('sessionTotal').textContent = fmtMin(sessionSec);
  renderToday();
}

// ---------------- 通知音・タブのお知らせ ----------------
let soundOn = store.get('sound', true);
let quietUntil = 0; // 入室直後は、いま居る人の分で鳴らさない
let missed = 0;
const baseTitle = () => document.title.replace(/^\(\d+\) /, '');
function applySoundBtn() { $('soundBtn').setAttribute('aria-pressed', String(soundOn)); }
applySoundBtn();
$('soundBtn').onclick = () => {
  soundOn = !soundOn;
  store.set('sound', soundOn);
  applySoundBtn();
  if (soundOn) ping(660);
};
function ping(freq) {
  if (!soundOn) return;
  try {
    const ac = new AudioContext();
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.1, ac.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.35);
    o.connect(g).connect(ac.destination);
    o.start(); o.stop(ac.currentTime + 0.4);
    setTimeout(() => ac.close().catch(() => {}), 600);
  } catch { /* 無視 */ }
}
// kind: 'join'（入室）／'msg'（メッセージ）
function notifyNew(kind) {
  if (Date.now() < quietUntil) return;
  ping(kind === 'join' ? 520 : 780);
  if (document.hidden) {
    missed++;
    document.title = `(${missed}) ${baseTitle()}`;
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && missed) { missed = 0; document.title = baseTitle(); }
});

// ---------------- 言葉のフィルター・ミュート（自分の画面だけ） ----------------
const NG_WORDS = ['死ね', 'しね', 'バカ', 'ばか', 'きもい', 'うざい', 'ブス', 'ゴミ'];
function filterText(text) {
  let out = text;
  for (const w of NG_WORDS) out = out.split(w).join('＊'.repeat(w.length));
  return out;
}
// ミュートは参加者 ID で判定する（同じ名前の人がいても区別できる）。この画面のあいだだけ有効
const mutedIds = new Set();
function toggleMuteName(peerId, name) {
  if (!peerId || peerId === myId) return;
  if (mutedIds.has(peerId)) { mutedIds.delete(peerId); toast(`${name || '相手'} さんのミュートを解除しました`); }
  else { mutedIds.add(peerId); toast(`${name || '相手'} さんをミュートしました（自分の画面だけ）`); }
  for (const id of tiles.keys()) updateTile(id);
  // 表示中のメッセージも反映する
  for (const li of $('chatLog').querySelectorAll('li.msg[data-peer]')) {
    li.classList.toggle('muted-msg', mutedIds.has(li.dataset.peer));
  }
}

// ---------------- チャット（Appwrite に保存、あとから来た人にも見える） ----------------
const seenMsg = new Set();
let unread = 0;

function hhmm(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function renderMessage(m, fromHistory = false) {
  if (seenMsg.has(m.$id)) return;
  seenMsg.add(m.$id);
  const mine = m.peerId === myId;
  const muted = !mine && mutedIds.has(m.peerId);
  const li = el('li', `msg${mine ? ' mine' : ''}${m.kind === 'progress' ? ' progress' : ''}${muted ? ' muted-msg' : ''}`);
  li.dataset.peer = m.peerId;
  const meta = el('div', 'meta');
  const who = el('b', null, mine ? '自分' : m.name);
  // 名前をタップするとミュート・解除
  if (!mine) { who.title = 'タップでミュート／解除'; who.onclick = () => toggleMuteName(m.peerId, m.name); }
  meta.append(who, el('span', null, hhmm(m.$createdAt)));
  const bubble = el('div', 'bubble');
  if (m.kind === 'progress') {
    bubble.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>';
    bubble.append(el('span', null, m.text));
  } else {
    bubble.textContent = m.text;
  }
  li.append(meta, bubble);
  appendLog(li);
  // 届いたチャットを、この画面で読み上げる（読み上げをオンにしている人だけ）
  if (!fromHistory && !mine && m.kind === 'chat' && !muted) speakText(`${m.name}さん。${m.text.slice(0, 100)}`);
  if (!fromHistory && !mine) {
    notifyNew('msg');
    if ($('paneChat').hidden) { unread++; renderUnread(); }
  }
}
function addSys(text) { appendLog(el('li', 'sys', text)); }
function appendLog(li) {
  const log = $('chatLog');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.append(li);
  while (log.children.length > 150) log.firstChild.remove();
  if (nearBottom || li.classList.contains('mine')) log.scrollTop = log.scrollHeight;
}
function renderUnread() {
  $('unread').hidden = !unread;
  $('unread').textContent = unread > 9 ? '9+' : String(unread);
}

async function send(text, kind = 'chat') {
  if (!room || !text) return;
  text = filterText(text);
  // 声モードのときは、チャットの文章を VOICEVOX で話す（進捗の報告は話さない）
  if (voiceOn && kind === 'chat') voice?.speak(text);
  try {
    const m = await api.postMessage({ roomId: room.$id, peerId: myId, name: me.name, text, kind });
    renderMessage(m);
  } catch (e) {
    console.warn(e);
    toast('送信できませんでした');
  }
}

$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  $('chatInput').value = '';
  send(text);
});

// タブ切り替え
function showTab(which) {
  const chat = which === 'chat';
  $('tabChat').setAttribute('aria-selected', chat);
  $('tabProg').setAttribute('aria-selected', !chat);
  $('paneChat').hidden = !chat;
  $('paneProg').hidden = chat;
  if (chat) {
    unread = 0; renderUnread();
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
  } else {
    renderTasks(); renderEveryone();
  }
}
$('tabChat').onclick = () => showTab('chat');
$('tabProg').onclick = () => showTab('prog');

// ---------------- 進捗（今日のタスク） ----------------
const tasksKey = () => 'tasks.' + todayKey().slice(6);
function getTasks() { return store.get(tasksKey(), []); }
function setTasks(list) {
  store.set(tasksKey(), list);
  renderTasks();
  broadcastState();
  renderEveryone();
}

function renderTasks() {
  const list = getTasks();
  const done = list.filter((t) => t.done).length;
  $('myProgText').textContent = `${done} / ${list.length}`;
  $('myProgBar').style.width = list.length ? `${(done / list.length) * 100}%` : '0';
  const ul = $('taskList');
  ul.replaceChildren();
  if (!list.length) { ul.append(el('li', 'task-empty', '今日やることを分けて書くと、進み具合がみんなに見えます。')); return; }
  for (const t of list) {
    const li = el('li', 'task' + (t.done ? ' done' : ''));
    const chk = el('button', 'chk');
    chk.setAttribute('aria-label', t.done ? '未完了に戻す' : '完了にする');
    chk.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>';
    chk.onclick = () => toggleTask(t.id);
    const del = el('button', 'del');
    del.setAttribute('aria-label', '削除');
    del.innerHTML = '<svg class="ic"><use href="#i-x"/></svg>';
    del.onclick = () => setTasks(getTasks().filter((x) => x.id !== t.id));
    li.append(chk, el('span', 'txt', t.text), del);
    ul.append(li);
  }
}

function toggleTask(id) {
  const list = getTasks();
  const t = list.find((x) => x.id === id);
  if (!t) return;
  t.done = !t.done;
  setTasks(list);
  // 終えたらチャットにも流す
  if (t.done) {
    const done = list.filter((x) => x.done).length;
    send(`「${t.text}」を終えました（${done}/${list.length}）`, 'progress');
    if (done === list.length) toast('今日のタスクをぜんぶ終えました。おつかれさま！');
  }
}

$('taskForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('taskInput').value.trim();
  if (!text) return;
  const list = getTasks();
  if (list.length >= 30) { toast('タスクは30個までです'); return; }
  list.push({ id: Date.now().toString(36), text, done: false });
  $('taskInput').value = '';
  setTasks(list);
});

$('reportForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('reportInput').value.trim();
  if (!text) return;
  $('reportInput').value = '';
  const list = getTasks();
  const head = list.length ? `【${list.filter((t) => t.done).length}/${list.length}】` : '';
  send(head + text, 'progress');
  showTab('chat');
});

// みんなの進み具合
function renderEveryone() {
  if (!room || $('paneProg').hidden) return;
  const ul = $('everyone');
  ul.replaceChildren();
  const people = [[myId, myInfo()], ...[...infos.entries()].filter(([id]) => tiles.has(id))];
  for (const [id, i] of people) {
    const li = el('li', i.status === 'rest' ? 'resting' : '');
    const nm = el('span', 'who-name');
    nm.append(el('i'), document.createTextNode(id === myId ? `${i.name}（自分）` : i.name));
    const num = el('span', 'who-num', `${i.total ? `${i.done}/${i.total}・` : ''}${fmtMin((Date.now() - i.joinedAt) / 1000)}`);
    li.append(nm, num);
    if (i.goal) li.append(el('span', 'who-goal', i.goal));
    const bar = el('div', 'bar'); const s = el('span');
    s.style.width = i.total ? `${(i.done / i.total) * 100}%` : '0';
    bar.append(s);
    li.append(bar);
    ul.append(li);
  }
}

// ---------------- 起動 ----------------
async function boot() {
  try {
    user = await api.ensureSession();
  } catch (e) {
    console.error(e);
    $('onlineCount').textContent = '接続できません';
    $('lobbyError').textContent = 'サーバーに接続できませんでした。時間をおいて再読み込みしてください。';
    $('lobbyError').hidden = false;
    return;
  }
  await api.onMembers((kind, m) => {
    scheduleLobbyRefresh();
    if (!room || m.roomId !== room.$id || m.peerId === myId) return;
    if (kind === 'delete') removePeer(m.peerId);
    else knowMember(m);
  });
  await api.onRooms(() => scheduleLobbyRefresh());
  setInterval(() => { if (!room) refreshLobby(); }, 20_000);
  api.sweepStale();
  await refreshLobby();

  const m = location.hash.match(/^#\/r\/([\w.-]+)/);
  if (m) {
    // 直接リンクで来たときも、入室前の確認（合言葉つき部屋なら合言葉の入力）を通す
    try {
      const r = await api.getRoom(m[1]);
      openPrecheck(r);
    } catch {
      toast('部屋が見つかりませんでした');
    }
  }
}
boot();
