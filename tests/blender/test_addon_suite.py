import base64
import hashlib
import json
import os
import socket
import struct
import sys
import threading
import time
import unittest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
sys.path.insert(0, os.path.join(REPO_ROOT, "blender"))

import bpy  # noqa: E402
import iron_bastion_studio  # noqa: E402
from iron_bastion_studio import blender_compat  # noqa: E402
from iron_bastion_studio.live_client import WS_GUID, StudioLiveClient  # noqa: E402


class MockWebSocketServer(threading.Thread):
    def __init__(self, port=0):
        super().__init__(daemon=True)
        self.server_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.server_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.server_sock.bind(("127.0.0.1", port))
        self.port = self.server_sock.getsockname()[1]
        self.running = True
        self.received_messages = []

    @staticmethod
    def _recv_exact(conn, buf, n):
        while len(buf) < n:
            chunk = conn.recv(4096)
            if not chunk:
                return None
            buf.extend(chunk)
        out = bytes(buf[:n])
        del buf[:n]
        return out

    @staticmethod
    def _encode_server_text(data: bytes) -> bytes:
        n = len(data)
        if n < 126:
            return bytes([0x81, n]) + data
        return bytes([0x81, 126]) + struct.pack("!H", n) + data

    def run(self):
        self.server_sock.listen(1)
        while self.running:
            try:
                self.server_sock.settimeout(0.5)
                conn, _ = self.server_sock.accept()
            except OSError:
                continue
            buf = bytearray()
            while b"\r\n\r\n" not in buf:
                chunk = conn.recv(2048)
                if not chunk:
                    break
                buf.extend(chunk)
            sep = buf.find(b"\r\n\r\n")
            if sep == -1:
                conn.close()
                continue
            req = buf[:sep].decode("utf-8", errors="ignore")
            del buf[: sep + 4]
            key = ""
            for line in req.splitlines():
                if line.lower().startswith("sec-websocket-key:"):
                    key = line.split(":", 1)[1].strip()
            accept = base64.b64encode(
                hashlib.sha1((key + WS_GUID).encode("ascii"), usedforsecurity=False).digest()
            ).decode("ascii")
            conn.sendall(
                (
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
                ).encode("ascii")
            )
            while self.running:
                try:
                    hdr = self._recv_exact(conn, buf, 2)
                    if not hdr:
                        break
                    opcode = hdr[0] & 0x0F
                    if opcode == 0x8:
                        break
                    plen = hdr[1] & 0x7F
                    if plen == 126:
                        plen = struct.unpack("!H", self._recv_exact(conn, buf, 2))[0]
                    elif plen == 127:
                        plen = struct.unpack("!Q", self._recv_exact(conn, buf, 8))[0]
                    mask = self._recv_exact(conn, buf, 4)
                    payload = self._recv_exact(conn, buf, plen)
                    if mask is None or payload is None:
                        break
                    msg = json.loads(bytes(payload[i] ^ mask[i & 3] for i in range(plen)).decode("utf-8"))
                    self.received_messages.append(msg)
                    reply_type = "pong" if msg.get("type") == "ping" else "ack"
                    reply = json.dumps(
                        {
                            "v": 1,
                            "type": reply_type,
                            "role": "bridge",
                            "ts": int(time.time() * 1000),
                            "payload": msg.get("payload", {}),
                        }
                    ).encode("utf-8")
                    conn.sendall(self._encode_server_text(reply))
                except OSError:
                    break
            conn.close()

    def stop(self):
        self.running = False
        try:
            self.server_sock.close()
        except OSError:
            pass


class TestAddonSuite(unittest.TestCase):
    def test_01_blender_compat_and_version(self):
        self.assertTrue(blender_compat.get_blender_version() >= (4, 2, 0))
        self.assertTrue(blender_compat.has_gltf_io())
        p_three = (12.5, 6.25, -44.0)
        p_bl = blender_compat.three_to_blender(p_three)
        self.assertEqual(p_bl, (12.5, 44.0, 6.25))
        self.assertEqual(blender_compat.blender_to_three(p_bl), p_three)
        fov = blender_compat.focal_mm_to_fov_deg(35.0)
        self.assertAlmostEqual(blender_compat.fov_deg_to_focal_mm(fov), 35.0, places=5)

    def test_02_addon_registration(self):
        iron_bastion_studio.register()
        self.assertTrue(hasattr(bpy.types.Scene, "ib_bridge_host"))
        iron_bastion_studio.unregister()
        self.assertFalse(hasattr(bpy.types.Scene, "ib_bridge_host"))

    def test_03_camera_pose_in_scene(self):
        iron_bastion_studio.register()
        try:
            pos = (10.0, 15.0, -20.0)
            target = (10.0, 15.0, -40.0)
            blender_compat.apply_camera_pose(bpy.context, pos, target, focal_mm=40.0)
            pose = blender_compat.get_active_camera_pose(bpy.context)
            self.assertEqual(pose["source"], "blender")
            self.assertAlmostEqual(pose["focalMm"], 40.0, places=3)
            for a, b in zip(pose["pos"], pos):
                self.assertAlmostEqual(a, b, places=3)
            for a, b in zip(pose["target"], target):
                self.assertAlmostEqual(a, b, places=3)
        finally:
            iron_bastion_studio.unregister()

    def test_04_websocket_client_roundtrip(self):
        ext_port = os.environ.get("IB_TEST_BRIDGE_PORT")
        server = None
        if ext_port:
            port = int(ext_port)
        else:
            server = MockWebSocketServer(port=0)
            server.start()
            port = server.port
        try:
            client = StudioLiveClient(host="127.0.0.1", port=port)
            self.assertTrue(client.connect(timeout=2.0))
            self.assertTrue(client.ping(seq=7))
            self.assertTrue(
                client.send_message(
                    "camera.sync",
                    {"pos": [1.0, 8.0, 14.0], "target": [0.0, 6.0, -40.0], "focalMm": 24.0, "space": "three", "source": "blender"},
                )
            )
            deadline = time.time() + 2.0
            got_pong = False
            while time.time() < deadline and not got_pong:
                for m in client.poll_incoming():
                    if m.get("type") == "pong":
                        got_pong = True
                time.sleep(0.02)
            self.assertTrue(got_pong, "Expected PONG reply from WebSocket bridge")
            stats = client.get_stats()
            self.assertIsNotNone(stats["rtt_ms"])
            self.assertLess(stats["rtt_ms"], 200.0)
            client.disconnect()
            self.assertFalse(client.is_connected())
        finally:
            if server:
                server.stop()


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(TestAddonSuite)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
