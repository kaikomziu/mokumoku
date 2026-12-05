// Appwrite の接続先（プロジェクトIDは公開して問題ない値）
export const APPWRITE = {
  endpoint: 'https://sgp.cloud.appwrite.io/v1',
  projectId: '6b01a1c500206040e819',
  databaseId: 'mokumoku',
  tables: { rooms: 'rooms', members: 'members', signals: 'signals', messages: 'messages', joins: 'joins' },
};

// 在室判定：この秒数以内にハートビートがあれば「いる」とみなす
// 在室の判定。ハートビートを短くして、落ちた人の「幽霊」が残る時間を減らす
export const PRESENCE_TTL_SEC = 28;
export const HEARTBEAT_SEC = 8;

// WebRTC の STUN サーバー（TURN なし。厳しいNATでは繋がらないことがある）
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

// SkyWay（SFU）。トークンは Appwrite Function で発行。使えないときは P2P メッシュに戻る
export const SKYWAY = {
  enabled: true,
  tokenFunctionId: 'skyway-token',
  roomPrefix: 'mokumoku-',
};

// VOICEVOX（読み上げ）。エンジンは各自の PC で起動する。既定のポートは 50021
export const VOICE = {
  defaultUrl: 'http://127.0.0.1:50021',
  defaultSpeaker: 1,
};

export const APP_VERSION = '0.8.0';
