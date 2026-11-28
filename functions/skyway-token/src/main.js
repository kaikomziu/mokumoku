// SkyWay Auth Token（v3）を発行する Appwrite Function
// ・秘密鍵はブラウザに置けないので、ここ（サーバー側）で署名する
// ・ログイン済み（匿名含む）ユーザーだけが呼べる
// ・発行するトークンは「その部屋」「その参加者名」だけに使えるよう絞る
//
// 必要な環境変数（Appwrite コンソールの Function > Settings > Environment variables）
//   SKYWAY_APP_ID      … SkyWay のアプリケーションID
//   SKYWAY_SECRET_KEY  … SkyWay のシークレットキー（secret にチェック）
import crypto from 'node:crypto';

const TOKEN_TTL_SEC = 60 * 60 * 3; // 3時間（クライアントは期限前に取り直す）

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

// 公式ライブラリ（jsrsasign）と同じ鍵の解釈：16進数の文字列ならバイト列、それ以外はそのまま
const keyOf = (s) => (/^([0-9a-f]{2})+$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'latin1'));

function sign(payload, secret) {
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const body = b64url(payload);
  const sig = crypto.createHmac('sha256', keyOf(secret)).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

export default async ({ req, res, error }) => {
  const appId = process.env.SKYWAY_APP_ID;
  const secret = process.env.SKYWAY_SECRET_KEY;
  if (!appId || !secret) return res.json({ error: 'not_configured' }, 503);

  // クライアント SDK から呼ばれたときだけ付くヘッダー（＝ログイン済み）
  if (!req.headers['x-appwrite-user-id']) return res.json({ error: 'unauthorized' }, 401);

  let body = {};
  try { body = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : (req.bodyJson || {}); } catch { /* 無視 */ }
  const { roomId, peerId } = body;
  if (typeof roomId !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(roomId)
    || typeof peerId !== 'string' || !/^p[0-9a-f]{20}$/.test(peerId)) {
    return res.json({ error: 'bad_request' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + TOKEN_TTL_SEC,
    version: 3,
    scope: {
      appId,
      turn: { enabled: true },
      rooms: [{
        name: `mokumoku-${roomId}`,
        methods: ['create'],
        member: { name: peerId, methods: ['publish', 'subscribe', 'updateMetadata'] },
        sfu: { enabled: true },
      }],
    },
  };

  try {
    return res.json({ token: sign(payload, secret), exp: payload.exp });
  } catch (e) {
    error(String(e));
    return res.json({ error: 'sign_failed' }, 500);
  }
};
