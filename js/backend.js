// Appwrite まわり：匿名ログイン・部屋一覧・在室・シグナリング
import { Client, Account, TablesDB, Realtime, Functions, Query, ID } from 'https://cdn.jsdelivr.net/npm/appwrite@29.2.0/+esm';
import { APPWRITE, PRESENCE_TTL_SEC, SKYWAY } from './config.js';

const client = new Client().setEndpoint(APPWRITE.endpoint).setProject(APPWRITE.projectId);
const account = new Account(client);
const db = new TablesDB(client);
const realtime = new Realtime(client);
const functions = new Functions(client);

// SkyWay Auth Token を Appwrite Function で発行してもらう（失敗したら例外）
export async function fetchSkywayToken(roomId, peerId) {
  const ex = await functions.createExecution({
    functionId: SKYWAY.tokenFunctionId,
    body: JSON.stringify({ roomId, peerId }),
    async: false,
  });
  let res = {};
  try { res = JSON.parse(ex.responseBody || '{}'); } catch { /* 無視 */ }
  if (ex.responseStatusCode !== 200 || !res.token) {
    throw new Error(`skyway token: ${ex.responseStatusCode} ${res.error || ''}`);
  }
  return res.token;
}
const DB = APPWRITE.databaseId;
const T = APPWRITE.tables;

const isoAgo = (sec) => new Date(Date.now() - sec * 1000).toISOString();
const now = () => new Date().toISOString();

// 匿名セッションを用意（すでにあれば再利用）
export async function ensureSession() {
  try {
    return await account.get();
  } catch {
    await account.createAnonymousSession();
    return await account.get();
  }
}

// ---------- 部屋 ----------
export async function listRoomsWithCounts() {
  const [rooms, members] = await Promise.all([
    db.listRows({ databaseId: DB, tableId: T.rooms, queries: [Query.equal('hidden', false), Query.orderDesc('activeAt'), Query.limit(60)] }),
    db.listRows({
      databaseId: DB, tableId: T.members,
      queries: [Query.greaterThan('seenAt', isoAgo(PRESENCE_TTL_SEC)), Query.limit(500)],
    }),
  ]);
  const byRoom = {};
  for (const m of members.rows) (byRoom[m.roomId] ||= []).push(m);
  return rooms.rows.map((r) => ({ ...r, members: byRoom[r.$id] || [] }));
}

export async function getRoom(roomId) {
  return db.getRow({ databaseId: DB, tableId: T.rooms, rowId: roomId });
}

// 合言葉はハッシュにして保存する（部屋の一覧には出さない）
export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createRoom({ name, topic, maxMembers, createdBy, tag = '', pass = '' }) {
  const passHash = pass ? await sha256Hex(pass) : '';
  return db.createRow({
    databaseId: DB, tableId: T.rooms, rowId: ID.unique(),
    data: { name, topic, maxMembers, createdBy, tag, passHash, hidden: !!pass, activeAt: now() },
  });
}

export async function touchRoom(roomId) {
  try {
    await db.updateRow({ databaseId: DB, tableId: T.rooms, rowId: roomId, data: { activeAt: now() } });
  } catch { /* 部屋が消されていても無視 */ }
}

// ---------- 在室 ----------
export async function listMembers(roomId) {
  const res = await db.listRows({
    databaseId: DB, tableId: T.members,
    queries: [Query.equal('roomId', roomId), Query.greaterThan('seenAt', isoAgo(PRESENCE_TTL_SEC)), Query.limit(50)],
  });
  return res.rows;
}

export async function upsertMember(peerId, data) {
  return db.upsertRow({
    databaseId: DB, tableId: T.members, rowId: peerId,
    data: { ...data, peerId, seenAt: now() },
  });
}

export async function removeMember(peerId) {
  try { await db.deleteRow({ databaseId: DB, tableId: T.members, rowId: peerId }); } catch { /* 無視 */ }
}

// 古い在室行・古い部屋・取り残しシグナルを少しずつ掃除（だれかが開いたついでに）
export async function sweepStale() {
  const del = async (tableId, queries) => {
    try {
      const res = await db.listRows({ databaseId: DB, tableId, queries: [...queries, Query.limit(25)] });
      await Promise.all(res.rows.map((r) => db.deleteRow({ databaseId: DB, tableId, rowId: r.$id }).catch(() => {})));
    } catch { /* 無視 */ }
  };
  await Promise.all([
    del(T.members, [Query.lessThan('seenAt', isoAgo(300))]),
    del(T.signals, [Query.lessThan('$createdAt', isoAgo(120))]),
    del(T.rooms, [Query.lessThan('activeAt', isoAgo(60 * 60 * 24 * 7))]),
    del(T.messages, [Query.lessThan('$createdAt', isoAgo(60 * 60 * 24 * 3))]),
  ]);
}

// ---------- SFU の入室回数（SkyWay 使用量の目安） ----------
// SkyWay の使用量は API で取れないため、SFU に入った回数をこちらで数える
export async function logJoin(roomId, mode = 'sfu') {
  try {
    await db.createRow({ databaseId: DB, tableId: T.joins, rowId: ID.unique(), data: { roomId, mode } });
  } catch (e) { console.warn('logJoin', e); }
}

// 今月の入室回数（今月1日 0:00 以降の行数）
export async function countJoinsThisMonth() {
  const d = new Date();
  const start = new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
  const res = await db.listRows({
    databaseId: DB, tableId: T.joins,
    queries: [Query.greaterThanEqual('$createdAt', start), Query.limit(1)],
  });
  return res.total;
}

// ---------- チャット・進捗報告 ----------
// 部屋の最近のメッセージ（古い順で返す）
export async function listMessages(roomId, limit = 60) {
  const res = await db.listRows({
    databaseId: DB, tableId: T.messages,
    queries: [Query.equal('roomId', roomId), Query.orderDesc('$createdAt'), Query.limit(limit)],
  });
  return res.rows.reverse();
}

export async function postMessage({ roomId, peerId, name, text, kind = 'chat' }) {
  return db.createRow({
    databaseId: DB, tableId: T.messages, rowId: ID.unique(),
    data: { roomId, peerId, name, text: text.slice(0, 300), kind },
  });
}

export function onMessages(roomId, handler) {
  return realtime.subscribe(
    `tablesdb.${DB}.tables.${T.messages}.rows`,
    (ev) => {
      if (!ev.events.some((e) => e.endsWith('.create'))) return;
      if (ev.payload.roomId === roomId) handler(ev.payload);
    },
    [Query.equal('roomId', [roomId])],
  );
}

// ---------- シグナリング ----------
export async function sendSignal(roomId, from, to, payload) {
  return db.createRow({
    databaseId: DB, tableId: T.signals, rowId: ID.unique(),
    data: { roomId, from, to, data: JSON.stringify(payload) },
  });
}

export async function deleteSignal(id) {
  try { await db.deleteRow({ databaseId: DB, tableId: T.signals, rowId: id }); } catch { /* 無視 */ }
}

// 自分宛てのシグナルを購読
export function onSignals(peerId, handler) {
  return realtime.subscribe(
    `tablesdb.${DB}.tables.${T.signals}.rows`,
    (ev) => {
      if (!ev.events.some((e) => e.endsWith('.create'))) return;
      const row = ev.payload;
      if (row.to !== peerId) return;
      let payload;
      try { payload = JSON.parse(row.data); } catch { return; }
      handler({ id: row.$id, from: row.from, roomId: row.roomId, payload });
    },
    [Query.equal('to', [peerId])],
  );
}

// 在室テーブルの変化を購読（部屋一覧・入退室の検知に使う）
export function onMembers(handler) {
  return realtime.subscribe(`tablesdb.${DB}.tables.${T.members}.rows`, (ev) => {
    const kind = ev.events.find((e) => /\.(create|update|delete|upsert)$/.test(e))?.split('.').pop();
    handler(kind, ev.payload);
  });
}

export function onRooms(handler) {
  return realtime.subscribe(`tablesdb.${DB}.tables.${T.rooms}.rows`, (ev) => handler(ev.payload));
}
