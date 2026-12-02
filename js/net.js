// Peer-to-peer rooms using PeerJS (free public signalling server; game traffic goes directly
// between headsets). The room creator is the "host" and everyone connects to them.
/* global Peer */

const PREFIX = 'fyldetag-v1-';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // no I, L, O to avoid confusion

export function randomCode() {
  let s = '';
  for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}

export class Net {
  constructor() {
    this.peer = null;
    this.isHost = false;
    this.conns = new Map();   // host: peerId -> DataConnection
    this.hostConn = null;     // client: connection to host
    this.myId = null;
    this.onMessage = () => {};   // (fromId, msg)
    this.onJoin = () => {};      // host: (peerId)
    this.onLeave = () => {};     // host: (peerId) / client: ('host')
  }

  available() { return typeof Peer !== 'undefined'; }

  host(code) {
    return new Promise((resolve, reject) => {
      this.isHost = true;
      const peer = new Peer(PREFIX + code);
      this.peer = peer;
      const timer = setTimeout(() => reject(new Error('Could not reach the room server. Check your internet and try again.')), 15000);
      peer.on('open', (id) => { clearTimeout(timer); this.myId = id; resolve(id); });
      peer.on('error', (err) => {
        clearTimeout(timer);
        if (err.type === 'unavailable-id') reject(new Error('That room code is taken, trying another.'));
        else reject(err);
      });
      peer.on('connection', (conn) => {
        conn.on('open', () => { this.conns.set(conn.peer, conn); this.onJoin(conn.peer); });
        conn.on('data', (d) => this.onMessage(conn.peer, d));
        conn.on('close', () => { this.conns.delete(conn.peer); this.onLeave(conn.peer); });
        conn.on('error', () => { this.conns.delete(conn.peer); this.onLeave(conn.peer); });
      });
    });
  }

  join(code) {
    return new Promise((resolve, reject) => {
      this.isHost = false;
      const peer = new Peer();
      this.peer = peer;
      let done = false;
      const fail = (e) => { if (!done) { done = true; reject(e); } };
      const timer = setTimeout(() => fail(new Error('No room found with that code (or the connection is blocked).')), 15000);
      peer.on('error', (err) => {
        clearTimeout(timer);
        if (err.type === 'peer-unavailable') fail(new Error('No room found with that code.'));
        else fail(err);
      });
      peer.on('open', (id) => {
        this.myId = id;
        const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
        this.hostConn = conn;
        conn.on('open', () => { clearTimeout(timer); done = true; resolve(id); });
        conn.on('data', (d) => this.onMessage('host', d));
        conn.on('close', () => this.onLeave('host'));
      });
    });
  }

  // client -> host
  sendToHost(msg) { if (this.hostConn && this.hostConn.open) this.hostConn.send(msg); }
  // host -> everyone
  broadcast(msg) { for (const c of this.conns.values()) if (c.open) c.send(msg); }
}
