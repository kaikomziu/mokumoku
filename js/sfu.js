// SkyWay SFU で映像・音声をやりとりする
// ・rtc.js（P2P メッシュ）と同じ形のメソッドを持たせて、app.js から差し替えて使えるようにする
// ・SFU ではデータ通信が使えないので、名前・目標・状態などは「メンバーのメタデータ」で共有する
// ・SkyWay のメンバー名 = こちらの peerId
import {
  SkyWayContext, SkyWayRoom, LocalAudioStream, LocalVideoStream,
} from 'https://cdn.jsdelivr.net/npm/@skyway-sdk/room@2.5.1/+esm';

export class Sfu {
  /**
   * @param {object} o
   * @param {string} o.myId
   * @param {()=>Promise<string>} o.fetchToken SkyWay Auth Token を取る
   * @param {()=>({audio:MediaStreamTrack|null, video:MediaStreamTrack|null})} o.getTracks
   * @param {()=>object} o.getInfo 自分の状態（メタデータに載せる）
   * @param {object} o.on { stream(id, MediaStream), message(id, obj), open(id), close(id) }
   */
  constructor({ myId, fetchToken, getTracks, getInfo, on }) {
    this.myId = myId;
    this.fetchToken = fetchToken;
    this.getTracks = getTracks;
    this.getInfo = getInfo;
    this.on = on;
    this.ctx = null;
    this.room = null;
    this.me = null;
    this.members = new Set(); // 相手の peerId
    this.streams = new Map(); // peerId -> MediaStream
    this.subs = new Map(); // publicationId -> { peer, track }
    this.pubs = {}; // audio / video -> { pub, track }
    this.queue = Promise.resolve();
    this.metaTimer = null;
  }

  async join(roomName) {
    this.ctx = await SkyWayContext.Create(await this.fetchToken());
    // トークンの期限が近づいたら取り直す
    this.ctx.onTokenUpdateReminder.add(async () => {
      try { await this.ctx.updateAuthToken(await this.fetchToken()); } catch (e) { console.warn('token update', e); }
    });
    this.room = await SkyWayRoom.FindOrCreate(this.ctx, { type: 'sfu', name: roomName });
    this.me = await this.room.join({ name: this.myId, metadata: JSON.stringify(this.getInfo()) });

    const r = this.room;
    r.onMemberJoined.add(({ member }) => this.#addMember(member));
    r.onMemberLeft.add(({ member }) => this.#removeMember(member.name));
    r.onMemberMetadataUpdated.add(({ member, metadata }) => this.#meta(member.name, metadata, 'state'));
    r.onStreamPublished.add(({ publication }) => this.#subscribe(publication));
    r.onStreamUnpublished.add(({ publication }) => this.#unsubscribed(publication.id));

    for (const m of r.members) if (m.id !== this.me.id) this.#addMember(m);
    for (const p of r.publications) this.#subscribe(p);
    await this.refreshTracks();
  }

  has(id) { return this.members.has(id); }
  meet() { /* SFU ではこちらから発信しない */ }
  async handle() { /* シグナリングは SkyWay がやる */ }

  #addMember(member) {
    const id = member.name;
    if (!id || id === this.myId || this.members.has(id)) return;
    this.members.add(id);
    this.on.open?.(id);
    this.#meta(id, member.metadata, 'hello');
  }

  #removeMember(id) {
    if (!this.members.delete(id)) return;
    this.streams.delete(id);
    this.on.close?.(id);
  }

  #meta(id, metadata, t) {
    if (!id || id === this.myId || !metadata) return;
    try { this.on.message?.(id, { ...JSON.parse(metadata), t }); } catch { /* 壊れたメタデータは無視 */ }
  }

  async #subscribe(publication) {
    const peer = publication.publisher?.name;
    if (!peer || peer === this.myId || this.subs.has(publication.id)) return;
    if (publication.contentType === 'data') return;
    try {
      this.subs.set(publication.id, { peer, track: null });
      const { stream } = await this.me.subscribe(publication.id);
      const ms = this.streams.get(peer) || new MediaStream();
      this.streams.set(peer, ms);
      ms.addTrack(stream.track);
      this.subs.set(publication.id, { peer, track: stream.track });
      this.on.stream?.(peer, ms);
    } catch (e) {
      this.subs.delete(publication.id);
      console.warn('subscribe', e);
    }
  }

  #unsubscribed(pubId) {
    const s = this.subs.get(pubId);
    if (!s) return;
    this.subs.delete(pubId);
    const ms = this.streams.get(s.peer);
    if (ms && s.track) {
      ms.removeTrack(s.track);
      this.on.stream?.(s.peer, ms);
    }
  }

  // カメラ・マイクのオンオフ・切り替えを publish に反映（順番に処理）
  refreshTracks() {
    this.queue = this.queue.then(() => this.#syncTracks()).catch((e) => console.warn('publish', e));
    return this.queue;
  }

  async #syncTracks() {
    if (!this.me) return;
    const tracks = this.getTracks();
    for (const kind of ['audio', 'video']) {
      const track = tracks[kind];
      const cur = this.pubs[kind];
      const make = () => (kind === 'audio' ? new LocalAudioStream(track) : new LocalVideoStream(track));
      if (track && !cur) {
        const pub = await this.me.publish(make(), { type: 'sfu' });
        this.pubs[kind] = { pub, track };
      } else if (track && cur.track !== track) {
        cur.pub.replaceStream(make());
        cur.track = track;
      } else if (!track && cur) {
        delete this.pubs[kind];
        await this.me.unpublish(cur.pub).catch(() => {});
      }
    }
  }

  // 状態の共有：メタデータを更新（連続で呼ばれても少しまとめる）
  broadcast(obj) {
    if (obj?.t !== 'state' && obj?.t !== 'hello') return;
    clearTimeout(this.metaTimer);
    this.metaTimer = setTimeout(() => {
      this.me?.updateMetadata(JSON.stringify(this.getInfo())).catch((e) => console.warn('metadata', e));
    }, 250);
  }
  sendTo(_id, obj) { this.broadcast(obj); }

  drop(id, silent = false) {
    if (!this.members.has(id)) return;
    this.members.delete(id);
    this.streams.delete(id);
    if (!silent) this.on.close?.(id);
  }

  async closeAll() {
    clearTimeout(this.metaTimer);
    const me = this.me, ctx = this.ctx;
    this.me = null;
    this.members.clear();
    this.streams.clear();
    this.subs.clear();
    this.pubs = {};
    try { await me?.leave(); } catch { /* 無視 */ }
    try { ctx?.dispose(); } catch { /* 無視 */ }
  }
}
