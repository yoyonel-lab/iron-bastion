import base64
import hashlib
import json
import os
import queue
import socket
import struct
import threading
import time

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class StudioLiveClient:
    """Pure stdlib RFC 6455 WebSocket client for Iron Bastion Studio Bridge (no pip deps)."""

    def __init__(self, host="127.0.0.1", port=4174):
        self.host = host
        self.port = int(port)
        self.sock = None
        self.running = False
        self.recv_thread = None
        self.incoming_queue = queue.Queue()
        self.stats = {"sent": 0, "received": 0, "errors": 0, "rtt_ms": None, "peers": {}}
        self.lock = threading.RLock()

    def is_connected(self):
        with self.lock:
            return self.sock is not None and self.running

    def connect(self, timeout=3.0):
        with self.lock:
            if self.sock and self.running:
                return True
            sock = None
            try:
                sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                sock.settimeout(timeout)
                sock.connect((self.host, self.port))

                sec_key = base64.b64encode(os.urandom(16)).decode("ascii")
                expected_accept = base64.b64encode(
                    hashlib.sha1((sec_key + WS_GUID).encode("ascii"), usedforsecurity=False).digest()
                ).decode("ascii")
                req = (
                    f"GET / HTTP/1.1\r\n"
                    f"Host: {self.host}:{self.port}\r\n"
                    f"Upgrade: websocket\r\n"
                    f"Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Key: {sec_key}\r\n"
                    f"Sec-WebSocket-Version: 13\r\n\r\n"
                )
                sock.sendall(req.encode("ascii"))

                raw_hdr = bytearray()
                while b"\r\n\r\n" not in raw_hdr and len(raw_hdr) < 8192:
                    chunk = sock.recv(1024)
                    if not chunk:
                        break
                    raw_hdr.extend(chunk)
                sep = raw_hdr.find(b"\r\n\r\n")
                if sep == -1:
                    sock.close()
                    return False
                header_text = raw_hdr[:sep].decode("utf-8", errors="ignore")
                leftover = bytes(raw_hdr[sep + 4 :])
                if "101 " not in header_text or expected_accept not in header_text:
                    sock.close()
                    return False

                sock.settimeout(None)
                self.sock = sock
                self.running = True
                self.recv_thread = threading.Thread(target=self._recv_loop, args=(leftover,), daemon=True)
                self.recv_thread.start()
            except OSError:
                self.stats["errors"] += 1
                if sock:
                    try:
                        sock.close()
                    except OSError:
                        pass
                return False

        self.send_message("hello", {"clientVersion": "phase0", "capabilities": ["camera.sync", "ping"]})
        return True

    def disconnect(self):
        with self.lock:
            self.running = False
            sock = self.sock
            self.sock = None
            if sock:
                try:
                    sock.sendall(self._encode_frame(b"", opcode=0x8))
                except OSError:
                    pass
                try:
                    sock.close()
                except OSError:
                    pass

    def send_message(self, msg_type, payload=None, msg_id=None):
        envelope = {
            "v": 1,
            "type": msg_type,
            "role": "blender",
            "ts": int(time.time() * 1000),
            "payload": payload if isinstance(payload, dict) else {},
        }
        if msg_id:
            envelope["id"] = str(msg_id)
        frame = self._encode_frame(json.dumps(envelope).encode("utf-8"), opcode=0x1)
        with self.lock:
            if not self.sock:
                return False
            try:
                self.sock.sendall(frame)
                self.stats["sent"] += 1
                return True
            except OSError:
                self.stats["errors"] += 1
                return False

    def ping(self, seq=1):
        return self.send_message("ping", {"seq": seq, "sentAt": int(time.time() * 1000)}, msg_id=f"ping-{seq}")

    def poll_incoming(self):
        out = []
        while True:
            try:
                out.append(self.incoming_queue.get_nowait())
            except queue.Empty:
                break
        return out

    def get_stats(self):
        with self.lock:
            return dict(self.stats)

    @staticmethod
    def _encode_frame(payload: bytes, opcode=0x1):
        frame = bytearray()
        frame.append(0x80 | (opcode & 0x0F))
        length = len(payload)
        mask_key = os.urandom(4)
        if length < 126:
            frame.append(0x80 | length)
        elif length < 65536:
            frame.append(0x80 | 126)
            frame.extend(struct.pack("!H", length))
        else:
            frame.append(0x80 | 127)
            frame.extend(struct.pack("!Q", length))
        frame.extend(mask_key)
        frame.extend(payload[i] ^ mask_key[i & 3] for i in range(length))
        return bytes(frame)

    def _handle_text_frame(self, text: str):
        try:
            obj = json.loads(text)
        except json.JSONDecodeError:
            return
        m_type = obj.get("type")
        payload = obj.get("payload") or {}
        with self.lock:
            self.stats["received"] += 1
            if m_type == "pong" and isinstance(payload.get("sentAt"), (int, float)):
                self.stats["rtt_ms"] = max(0.0, time.time() * 1000.0 - float(payload["sentAt"]))
            elif m_type == "ack" and isinstance(payload.get("peers"), dict):
                self.stats["peers"] = dict(payload["peers"])
        self.incoming_queue.put(obj)

    @staticmethod
    def _pop_frame(buf: bytearray):
        if len(buf) < 2:
            return None
        b0, b1 = buf[0], buf[1]
        opcode = b0 & 0x0F
        masked = (b1 & 0x80) != 0
        plen = b1 & 0x7F
        hdr = 2
        if plen == 126:
            if len(buf) < 4:
                return None
            plen = struct.unpack("!H", buf[2:4])[0]
            hdr = 4
        elif plen == 127:
            if len(buf) < 10:
                return None
            plen = struct.unpack("!Q", buf[2:10])[0]
            hdr = 10
        mask_off = hdr
        if masked:
            hdr += 4
        if len(buf) < hdr + plen:
            return None
        raw = bytes(buf[hdr : hdr + plen])
        if masked:
            mk = buf[mask_off : mask_off + 4]
            raw = bytes(raw[i] ^ mk[i & 3] for i in range(plen))
        del buf[: hdr + plen]
        return opcode, raw

    def _recv_loop(self, initial_bytes=b""):
        buf = bytearray(initial_bytes)
        while self.running:
            try:
                while True:
                    frame = self._pop_frame(buf)
                    if frame is None:
                        break
                    opcode, raw = frame
                    if opcode == 0x8:
                        self.running = False
                        break
                    if opcode == 0x9:
                        with self.lock:
                            if self.sock:
                                self.sock.sendall(self._encode_frame(raw, opcode=0xA))
                    elif opcode == 0x1:
                        self._handle_text_frame(raw.decode("utf-8", errors="ignore"))

                if not self.running:
                    break
                sock = self.sock
                if not sock:
                    break
                chunk = sock.recv(4096)
                if not chunk:
                    break
                buf.extend(chunk)
            except OSError:
                break
        with self.lock:
            self.sock = None
            self.running = False
