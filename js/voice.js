// VOICEVOX で文字を声にする。音は「声の送り先」に流す
// ・VOICEVOX エンジンは各自の PC で起動している前提（既定 http://127.0.0.1:50021）
// ・文章はエンジンにだけ送る。どこかの外部サーバーには送らない
// ・出力は MediaStreamTrack にして、部屋の音声として送る（声モード）
// ・エンジン起動時に CORS の許可が必要：--cors_policy_mode all または --allow_origin https://kaikomziu.github.io

const MAX_CHARS = 100; // 長すぎる文章は読み上げない（読み間違いと待ち時間を防ぐ）

export class Voice {
  constructor(baseUrl) {
    this.base = baseUrl.replace(/\/+$/, '');
    this.ac = null;
    this.dest = null; // 部屋に送る音声（MediaStreamDestination）
    this.monitor = null; // 自分のスピーカーへ
    this.queue = Promise.resolve();
    this.speakerId = 1;
  }

  // 1 回だけ作る。ボタンを押した操作の中で呼ぶ（ブラウザの自動再生制限のため）
  ensure() {
    if (this.ac) return;
    this.ac = new AudioContext();
    this.ac.resume().catch(() => {});
    this.dest = this.ac.createMediaStreamDestination();
    this.monitor = this.ac.createGain();
    this.monitor.gain.value = 0.9;
    this.monitor.connect(this.ac.destination); // 自分にも聞こえる
    this.monitor.connect(this.dest);           // 部屋にも届く
  }

  get track() {
    return this.dest ? this.dest.stream.getAudioTracks()[0] : null;
  }

  // 話し手の声の一覧（[{ id, label }]）
  async styles() {
    const res = await fetch(`${this.base}/speakers`);
    if (!res.ok) throw new Error(`speakers ${res.status}`);
    const list = await res.json();
    const out = [];
    for (const sp of list) for (const st of sp.styles) out.push({ id: st.id, label: `${sp.name}（${st.name}）` });
    return out;
  }

  // 文章を WAV にする（audio_query → synthesis）
  async synthesize(text) {
    const q = await fetch(`${this.base}/audio_query?text=${encodeURIComponent(text)}&speaker=${this.speakerId}`, { method: 'POST' });
    if (!q.ok) throw new Error(`audio_query ${q.status}`);
    const query = await q.json();
    const s = await fetch(`${this.base}/synthesis?speaker=${this.speakerId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(query),
    });
    if (!s.ok) throw new Error(`synthesis ${s.status}`);
    return s.arrayBuffer();
  }

  // 順番に読む（連続で送られても重ならない）
  speak(text) {
    const clean = String(text || '').trim().slice(0, MAX_CHARS);
    if (!clean || !this.ac) return Promise.resolve();
    this.queue = this.queue.then(async () => {
      try {
        const wav = await this.synthesize(clean);
        const buf = await this.ac.decodeAudioData(wav);
        await new Promise((resolve) => {
          const src = this.ac.createBufferSource();
          src.buffer = buf;
          src.connect(this.monitor);
          src.onended = resolve;
          src.start();
        });
      } catch (e) {
        console.warn('voice', e);
      }
    });
    return this.queue;
  }

  close() {
    this.queue = Promise.resolve();
    this.ac?.close().catch(() => {});
    this.ac = null;
    this.dest = null;
    this.monitor = null;
  }
}
