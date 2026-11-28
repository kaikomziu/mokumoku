# もくもく自習室

ブラウザだけで入れるオンライン自習室。静的サイト（ビルド不要）。

## しくみ
- **部屋一覧・在室・シグナリング**：Appwrite（TablesDB `mokumoku`、匿名ログイン）
  - `rooms`：部屋（name / topic / maxMembers / createdBy / activeAt）
  - `members`：在室者。行ID = タブごとの peerId。10秒ごとに `seenAt` を更新し、35秒以内なら在室扱い
  - `signals`：WebRTC の offer / answer。宛先が読んだら削除。Realtime で自分宛てだけ購読
  - `messages`：部屋のチャット・進捗報告（kind = chat / progress）。3日で掃除。入室時に最新60件を読む
- **映像・音声・状態共有**：WebRTC メッシュ（ブラウザ同士で直接）。ICE はまとめて送る非トリクル方式
  - 発信するのは peerId が小さい側だけ（衝突回避）
  - カメラ・マイクのオンオフは `replaceTrack` で切り替え（再ネゴなし）。状態はデータチャネルで共有
- STUN のみ（TURN なし）。厳しい NAT 同士だと繋がらないことがある

## ファイル
- `js/config.js` 接続先・定数・バージョン
- `js/backend.js` Appwrite まわり
- `js/rtc.js` WebRTC メッシュ
- `js/app.js` 画面と流れ（ロビー / 部屋 / ポモドーロ / チャット / 今日のタスク進捗）

## ローカル実行
```
python -m http.server 5174
```
http://localhost:5174 を開く（Appwrite に登録済みのホストは localhost と kaikomziu.github.io）。
