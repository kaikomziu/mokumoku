// Appwrite の接続先（プロジェクトIDは公開して問題ない値）
export const APPWRITE = {
  endpoint: 'https://sgp.cloud.appwrite.io/v1',
  projectId: '6b01a1c500206040e819',
  databaseId: 'mokumoku',
  tables: { rooms: 'rooms', members: 'members', signals: 'signals', messages: 'messages' },
};

// 在室判定：この秒数以内にハートビートがあれば「いる」とみなす
export const PRESENCE_TTL_SEC = 35;
export const HEARTBEAT_SEC = 10;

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

export const APP_VERSION = '0.5.0';
