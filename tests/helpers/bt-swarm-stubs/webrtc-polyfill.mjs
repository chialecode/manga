// The loopback test swarm reaches peers over TCP, never WebRTC. webtorrent imports this module unconditionally, so this stand-in keeps the native
// WebRTC library out of the test process.
const unavailable = () => { throw new Error("WebRTC is not available in the test swarm"); };
export class RTCPeerConnection { constructor() { unavailable(); } }
export class RTCSessionDescription { constructor() { unavailable(); } }
export class RTCIceCandidate { constructor() { unavailable(); } }
