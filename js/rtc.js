// WebRTC メッシュ接続の管理
// ・シグナリングは Appwrite の signals テーブル経由（ICE はまとめて送る＝非トリクル）
// ・発信するのは peerId が小さい側だけ（同時発信の衝突を避ける）
// ・音声/映像の送信枠は最初に作り、オンオフは replaceTrack で切り替える（再ネゴなし）
import { ICE_SERVERS } from './config.js';

const ICE_WAIT_MS = 2500;

function waitIce(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(done, ICE_WAIT_MS);
    function done() {
      clearTimeout(t);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    function check() { if (pc.iceGatheringState === 'complete') done(); }
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export class Mesh {
  /**
   * @param {object} o
   * @param {string} o.myId
   * @param {(to:string, payload:object)=>Promise} o.send シグナル送信
   * @param {()=>({audio:MediaStreamTrack|null, video:MediaStreamTrack|null})} o.getTracks
   * @param {object} o.on コールバック群 { stream(id, MediaStream), message(id, obj), open(id), close(id), state(id, s) }
   */
  constructor({ myId, send, getTracks, on }) {
    this.myId = myId;
    this.send = send;
    this.getTracks = getTracks;
    this.on = on;
    this.peers = new Map(); // id -> { pc, dc, stream, audioTx, videoTx }
  }

  has(id) { return this.peers.has(id); }

  // 相手を知ったときに呼ぶ。ID が小さい側だけが発信する
  async meet(id) {
    if (id === this.myId || this.peers.has(id)) return;
    if (this.myId < id) await this.#call(id);
  }

  #create(id) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = { pc, dc: null, stream: new MediaStream(), audioTx: null, videoTx: null };
    this.peers.set(id, peer);

    pc.ontrack = (e) => {
      if (!peer.stream.getTracks().includes(e.track)) peer.stream.addTrack(e.track);
      this.on.stream?.(id, peer.stream);
    };
    pc.ondatachannel = (e) => this.#bindChannel(id, e.channel);
    pc.onconnectionstatechange = () => {
      this.on.state?.(id, pc.connectionState);
      if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && this.peers.get(id) === peer) this.drop(id);
    };
    return peer;
  }

  #bindChannel(id, dc) {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.dc = dc;
    dc.onopen = () => this.on.open?.(id);
    dc.onmessage = (e) => {
      try { this.on.message?.(id, JSON.parse(e.data)); } catch { /* 壊れたメッセージは捨てる */ }
    };
    // 張り直しで置き換わった古い接続の close では新しい接続を消さない
    dc.onclose = () => { if (this.peers.get(id) === peer) this.drop(id); };
  }

  #attachTracks(peer) {
    const { audio, video } = this.getTracks();
    peer.audioTx?.sender.replaceTrack(audio || null);
    peer.videoTx?.sender.replaceTrack(video || null);
  }

  async #call(id) {
    const peer = this.#create(id);
    const { pc } = peer;
    peer.audioTx = pc.addTransceiver('audio', { direction: 'sendrecv' });
    peer.videoTx = pc.addTransceiver('video', { direction: 'sendrecv' });
    this.#attachTracks(peer);
    this.#bindChannel(id, pc.createDataChannel('room'));
    await pc.setLocalDescription(await pc.createOffer());
    await waitIce(pc);
    await this.send(id, { type: 'offer', sdp: pc.localDescription.sdp });
  }

  // 届いたシグナルを処理
  async handle(from, payload) {
    if (payload.type === 'offer') {
      // 相手が張り直してきた場合は古い接続を捨てる
      if (this.peers.has(from)) this.drop(from, true);
      const peer = this.#create(from);
      const { pc } = peer;
      await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
      const [a, v] = pc.getTransceivers();
      peer.audioTx = pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio') || a;
      peer.videoTx = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video') || v;
      for (const t of [peer.audioTx, peer.videoTx]) if (t) t.direction = 'sendrecv';
      this.#attachTracks(peer);
      await pc.setLocalDescription(await pc.createAnswer());
      await waitIce(pc);
      await this.send(from, { type: 'answer', sdp: pc.localDescription.sdp });
    } else if (payload.type === 'answer') {
      const peer = this.peers.get(from);
      if (peer && peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
      }
    }
  }

  // カメラ・マイクの切り替えを全員に反映
  refreshTracks() {
    for (const peer of this.peers.values()) this.#attachTracks(peer);
  }

  broadcast(obj) {
    const s = JSON.stringify(obj);
    for (const { dc } of this.peers.values()) if (dc?.readyState === 'open') dc.send(s);
  }

  sendTo(id, obj) {
    const dc = this.peers.get(id)?.dc;
    if (dc?.readyState === 'open') dc.send(JSON.stringify(obj));
  }

  drop(id, silent = false) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    try { peer.dc?.close(); } catch { /* 無視 */ }
    try { peer.pc.close(); } catch { /* 無視 */ }
    if (!silent) this.on.close?.(id);
  }

  closeAll() {
    for (const id of [...this.peers.keys()]) this.drop(id, true);
  }
}
