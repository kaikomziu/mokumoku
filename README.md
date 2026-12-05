# もくもく自習室

ブラウザだけで入れるオンライン自習室。静的サイト（ビルド不要）。

## しくみ
- **部屋一覧・在室・シグナリング**：Appwrite（TablesDB `mokumoku`、匿名ログイン）
  - `rooms`：部屋（name / topic / maxMembers / createdBy / activeAt）
  - `members`：在室者。行ID = タブごとの peerId。10秒ごとに `seenAt` を更新し、35秒以内なら在室扱い
  - `signals`：WebRTC の offer / answer。宛先が読んだら削除。Realtime で自分宛てだけ購読
  - `messages`：部屋のチャット・進捗報告（kind = chat / progress）。3日で掃除。入室時に最新60件を読む
- **映像・音声（第一候補）**：SkyWay SFU（`js/sfu.js`、@skyway-sdk/room）
  - SkyWay のルーム名 = `mokumoku-<Appwrite の roomId>`、メンバー名 = peerId
  - SFU ではデータ通信が使えないので、名前・目標・状態・進捗は**メンバーのメタデータ**で共有
  - SkyWay の TURN も有効なので、厳しい NAT でも繋がりやすい
  - トークンは Appwrite Function `skyway-token`（`functions/skyway-token`）が発行。部屋名とメンバー名を絞った v3 トークン、有効3時間（期限前に取り直す）
- **映像・音声（予備）**：SkyWay が使えない（Function 未設定など）ときは WebRTC メッシュ（`js/rtc.js`）に自動で戻る
  - ICE はまとめて送る非トリクル方式、発信は peerId が小さい側だけ、状態はデータチャネルで共有。STUN のみ
- 部屋の上の小さな表示（SFU / P2P）で、いまどちらで繋がっているか分かる

## SkyWay の設定
Appwrite コンソール → Functions → `skyway-token` → Settings → Environment variables に次の2つを追加し、Deployments から最新を Redeploy する（変数は再デプロイで反映）
- `SKYWAY_APP_ID`：SkyWay のアプリケーションID
- `SKYWAY_SECRET_KEY`：SkyWay のシークレットキー（Secret にチェック）

Function のコードを更新したときは `functions/skyway-token` を tar.gz にしてデプロイする。

## 機能（v0.6.0）
- **入室前の確認**：カメラ・マイクの映りと音量を見てから入る。URL で直接来たときも通る
- **合言葉つき部屋**：合言葉はハッシュにして保存。一覧には出ず、リンクと合言葉を知る人だけ入れる
- **テーマ**：資格・受験・作業・読書・語学で一覧を絞り込み
- **通知音**：誰か来た・メッセージが来たときに鳴る（右上のベルでオフ可）。タブが裏なら題名に未読数を出す
- **ミュート**（自分の画面だけ）：相手の名前をタップすると、その人の音とメッセージを隠す。参加者 ID で判定するので、同じ名前の人がいても区別できる。ページを開き直すと解除される
- **言葉のフィルター**：一部の強い言葉を「＊」に置き換えて送る（単語リストは `js/app.js` の `NG_WORDS`）
- **環境音**：雨・カフェ・焚き火を自分だけに流す（ブラウザで生成、ファイル不要）。ヘッドホン推奨
- **在室の見直し**：ハートビートを 8 秒、在室の期限を 28 秒にして、落ちた人が残る時間を短くした
- **スマホ**：映像を横にスクロールできるように変更
- **SkyWay の利用量の目安（v0.7.0）**：SFU に入った回数を `joins` テーブルに 1 件ずつ記録し、画面の下に「今月のSFU入室 N回（目安）」を出す。SkyWay の実際の使用量・請求量とは一致しない。SkyWay の画面で正確な量を確認すること

## 読み上げ（v0.9.0・追加ソフト不要）
- 下のボタン「読み上げ」をオンにすると、届いたチャットを**自分の画面で**読み上げる（Windows の日本語の声。ブラウザ標準の機能）
- 読み上げは受け取る側の PC で行うので、音は部屋に送らない。ミュートした人の文章は読まない
- 送る側は何もしなくてよい（文字が届いて、相手の画面で読まれる）

## 声モード（VOICEVOX・v0.8.0）
- 喋れない人が、チャットに送った文章を VOICEVOX で声にして、部屋の音声として届ける
- 使うには、各自の PC で VOICEVOX エンジンを起動しておく（既定 `http://127.0.0.1:50021`）
- エンジンは CORS の許可が必要。起動時に `--cors_policy_mode all` を付ける（またはこのサイトを `--allow_origin https://kaikomziu.github.io` で許可する）
- 文章は自分の PC の VOICEVOX にだけ送られる。声モード中はマイクは使えない
- 進捗の報告は読み上げない（チャットの文章だけ）。100 文字を超える分は読まない
- 実際の声の出力・エンジンの起動オプションは、実機の VOICEVOX で確認すること（この環境では VOICEVOX を動かしていない。偽のエンジンで流れだけ確かめた）

## ファイル
- `js/config.js` 接続先・定数・バージョン
- `js/backend.js` Appwrite まわり
- `js/voice.js` VOICEVOX（読み上げ・声の出力）
- `js/sfu.js` SkyWay SFU
- `js/rtc.js` WebRTC メッシュ（予備）
- `functions/skyway-token/` SkyWay トークン発行（Appwrite Function, node-22）
- `js/app.js` 画面と流れ（ロビー / 部屋 / ポモドーロ / チャット / 今日のタスク進捗）

## ローカル実行
```
python -m http.server 5174
```
http://localhost:5174 を開く（Appwrite に登録済みのホストは localhost と kaikomziu.github.io）。
