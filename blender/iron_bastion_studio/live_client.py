import base64
import hashlib
import json
import os
import socket
import struct
import threading
import time
from collections import deque

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_FRAME_BYTES = 4 * 1024 * 1024
MAX_INCOMING_QUEUE = 256


class StudioLiveClient:
    """Pure stdlib RFC 6455 WebSocket client for Iron Bastion Studio Bridge (no pip deps)."""

    def __init__(self, host="127.0.0.1", port=4174, token=None):
        self.host = host
        self.port = int(port)
        self.token = (
            (os.environ.get("IB_STUDIO_TOKEN") or os.environ.get("STUDIO_BRIDGE_TOKEN", ""))
            if token is None
            else str(token)
        )
        self.sock = None
        self.running = False
        self.recv_thread = None
        self.incoming_queue = deque(maxlen=MAX_INCOMING_QUEUE)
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

                sock.settimeout(0.5)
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

        hello_payload = {
            "clientVersion": "phase1.6",
            "capabilities": ["camera.sync", "ping", "mesh.reload", "material.patch", "level.patch", "studio.open_entity"],
        }
        if self.token:
            hello_payload["token"] = self.token
        self.send_message("hello", hello_payload)
        return True

    def disconnect(self):
        with self.lock:
            self.running = False
            sock = self.sock
            self.sock = None
        if sock:
            try:
                sock.sendall(self._encode_frame(struct.pack("!H", 1000), opcode=0x8))
            except OSError:
                pass
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass
        t = self.recv_thread
        if t and t is not threading.current_thread():
            try:
                t.join(timeout=2.0)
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
        with self.lock:
            out = list(self.incoming_queue)
            self.incoming_queue.clear()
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

    def _enqueue_incoming(self, obj):
        if not isinstance(obj, dict):
            return
        m_type = obj.get("type")
        with self.lock:
            if m_type == "camera.sync":
                # Latest-wins coalescing for queued camera.sync
                for i, item in enumerate(self.incoming_queue):
                    if isinstance(item, dict) and item.get("type") == "camera.sync":
                        self.incoming_queue[i] = obj
                        return
            if len(self.incoming_queue) >= MAX_INCOMING_QUEUE:
                self.incoming_queue.popleft()
            self.incoming_queue.append(obj)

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
        self._enqueue_incoming(obj)

    @staticmethod
    def _pop_frame(buf: bytearray):
        if len(buf) < 2:
            return None
        b0, b1 = buf[0], buf[1]
        rsv = b0 & 0x70
        if rsv != 0:
            raise ValueError("ws_rsv_nonzero")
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
        if plen > MAX_FRAME_BYTES:
            raise ValueError("ws_frame_too_large")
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
        fin = (b0 & 0x80) != 0
        return fin, opcode, raw

    def _recv_loop(self, initial_bytes=b""):
        buf = bytearray(initial_bytes)
        fragment_opcode = None
        fragment_buffer = bytearray()
        close_status = 1000

        try:
            while self.running:
                try:
                    while True:
                        res = self._pop_frame(buf)
                        if res is None:
                            break
                        fin, opcode, raw = res
                        if opcode == 0x8:
                            self.running = False
                            break
                        elif opcode == 0x9:
                            with self.lock:
                                if self.sock:
                                    self.sock.sendall(self._encode_frame(raw, opcode=0xA))
                        elif opcode == 0xA:
                            pass
                        elif opcode in (0x1, 0x2):
                            if not fin:
                                fragment_opcode = opcode
                                fragment_buffer = bytearray(raw)
                            elif opcode == 0x1:
                                self._handle_text_frame(raw.decode("utf-8", errors="ignore"))
                        elif opcode == 0x0 and fragment_opcode is not None:
                            fragment_buffer.extend(raw)
                            if len(fragment_buffer) > MAX_FRAME_BYTES:
                                raise ValueError("ws_frame_too_large")
                            if fin:
                                f_op = fragment_opcode
                                f_data = bytes(fragment_buffer)
                                fragment_opcode = None
                                fragment_buffer = bytearray()
                                if f_op == 0x1:
                                    self._handle_text_frame(f_data.decode("utf-8", errors="ignore"))
                except ValueError as exc:
                    close_status = 1009 if str(exc) == "ws_frame_too_large" else 1002
                    self.running = False
                    with self.lock:
                        if self.sock:
                            try:
                                self.sock.sendall(self._encode_frame(struct.pack("!H", close_status), opcode=0x8))
                            except OSError:
                                pass
                    break

                if not self.running:
                    break
                try:
                    sock = self.sock
                    if not sock:
                        break
                    chunk = sock.recv(4096)
                    if not chunk:
                        break
                    buf.extend(chunk)
                except socket.timeout:
                    continue
                except OSError:
                    break
        finally:
            with self.lock:
                sock = self.sock
                self.sock = None
                self.running = False
            if sock:
                try:
                    sock.close()
                except OSError:
                    pass
