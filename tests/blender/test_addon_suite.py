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
    def __init__(self, port=0, fragment_frames=False, oversized=False):
        super().__init__(daemon=True)
        self.server_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.server_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.server_sock.bind(("127.0.0.1", port))
        self.server_sock.listen(5)
        self.port = self.server_sock.getsockname()[1]
        self.running = True
        self.received_messages = []
        self.fragment_frames = fragment_frames
        self.oversized = oversized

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
    def _encode_server_text(data: bytes, fin=True, opcode=0x1) -> bytes:
        b0 = (0x80 if fin else 0x00) | (opcode & 0x0F)
        n = len(data)
        if n < 126:
            return bytes([b0, n]) + data
        elif n < 65536:
            return bytes([b0, 126]) + struct.pack("!H", n) + data
        else:
            return bytes([b0, 127]) + struct.pack("!Q", n) + data

    def run(self):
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

            if self.oversized:
                # Send frame header with length > MAX_FRAME_BYTES (e.g. 5 MB)
                huge_len = 5 * 1024 * 1024
                hdr = bytes([0x81, 127]) + struct.pack("!Q", huge_len)
                conn.sendall(hdr)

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

                    if self.fragment_frames:
                        full_txt = json.dumps({"v": 1, "type": "pong", "role": "bridge", "ts": 123}).encode(
                            "utf-8"
                        )
                        mid = len(full_txt) // 2
                        conn.sendall(self._encode_server_text(full_txt[:mid], fin=False, opcode=0x1))
                        conn.sendall(self._encode_server_text(full_txt[mid:], fin=True, opcode=0x0))
                    else:
                        reply_type = "pong" if msg.get("type") == "ping" else "ack"
                        reply = json.dumps(
                            {
                                "v": 1,
                                "type": reply_type,
                                "role": "bridge",
                                "ts": int(time.time() * 1000),
                                "payload": msg.get("payload", {}),
                            }
                        ).encode("ascii")
                        conn.sendall(self._encode_server_text(reply, fin=True, opcode=0x1))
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
    def test_01_blender_compat_vectors_and_fov(self):
        self.assertTrue(blender_compat.get_blender_version() >= (4, 2, 0))
        self.assertTrue(blender_compat.has_gltf_io())

        # Load fixtures
        fixture_path = os.path.join(REPO_ROOT, "tests", "fixtures", "studio_camera_vectors.json")
        with open(fixture_path, "r", encoding="utf-8") as f:
            data = json.load(f)

        # axisRoundTrips
        for item in data["axisRoundTrips"]:
            t_three = item["three"]
            t_bl = item["blender"]
            self.assertEqual(list(blender_compat.three_to_blender(t_three)), t_bl)
            self.assertEqual(list(blender_compat.blender_to_three(t_bl)), t_three)

        # effectiveVerticalFov
        for item in data["effectiveVerticalFov"]:
            eff_h = blender_compat.effective_vertical_sensor_mm(
                item["sensorFit"], item["sensorWidthMm"], item["sensorHeightMm"], item["aspect"]
            )
            self.assertAlmostEqual(eff_h, item["expectedVHeightMm"], places=4)
            fov = blender_compat.focal_mm_to_fov_deg(item["lensMm"], eff_h)
            self.assertAlmostEqual(fov, item["expectedFovDeg"], places=3)

        # rollRoundTrips
        for item in data["rollRoundTrips"]:
            pos = item["pos"]
            target = item["target"]
            expected_roll = item["rollRad"]
            # Apply pose with roll
            iron_bastion_studio.register()
            try:
                blender_compat.apply_camera_pose(bpy.context, pos, target, roll_rad=expected_roll)
                pose = blender_compat.get_active_camera_pose(bpy.context)
                self.assertAlmostEqual(pose["rollRad"], expected_roll, places=4)
            finally:
                iron_bastion_studio.unregister()

    def test_02_default_camera_and_non_destructive(self):
        iron_bastion_studio.register()
        try:
            scene = bpy.context.scene
            # Create a user production camera
            user_cam_data = bpy.data.cameras.new("User_Cam")
            user_cam_obj = bpy.data.objects.new("User_Cam", user_cam_data)
            scene.collection.objects.link(user_cam_obj)
            scene.camera = user_cam_obj

            # Set render resolution for default AUTO fit 16:9, lens 22mm
            scene.render.resolution_x = 1280
            scene.render.resolution_y = 720
            user_cam_data.sensor_width = 36.0
            user_cam_data.sensor_height = 24.0
            user_cam_data.sensor_fit = "AUTO"
            user_cam_data.lens = 22.0

            pose = blender_compat.get_active_camera_pose(bpy.context)
            self.assertAlmostEqual(pose["fovDeg"], 49.42635, places=3)

            # Now apply studio pose -> should create/use IB_Studio_Cam without mutating user's camera
            blender_compat.apply_camera_pose(bpy.context, (0.0, 8.0, 14.0), (0.0, 8.0, -20.0), focal_mm=24.0)
            self.assertEqual(scene.camera.name, "IB_Studio_Cam")
            self.assertEqual(scene.get("ib_prev_camera"), "User_Cam")
            self.assertEqual(user_cam_data.sensor_fit, "AUTO")
            self.assertAlmostEqual(user_cam_data.lens, 22.0, places=4)
            self.assertAlmostEqual(user_cam_data.sensor_width, 36.0, places=4)
        finally:
            iron_bastion_studio.unregister()

    def test_03_camera_pose_roundtrip_with_roll(self):
        iron_bastion_studio.register()
        try:
            pos = (10.0, 12.0, 18.0)
            target = (-4.0, 6.0, -32.0)
            roll = 0.436332
            blender_compat.apply_camera_pose(bpy.context, pos, target, focal_mm=35.0, roll_rad=roll)
            pose = blender_compat.get_active_camera_pose(bpy.context)
            self.assertAlmostEqual(pose["rollRad"], roll, places=3)
            self.assertAlmostEqual(pose["focalMm"], 35.0, places=3)
            for a, b in zip(pose["pos"], pos):
                self.assertAlmostEqual(a, b, places=2)
            # target derived in get_active_camera_pose is pos + fwd * 20
            # Let's check pos and focal/roll roundtrip
            for a, b in zip(pose["pos"], pos):
                self.assertAlmostEqual(a, b, places=2)
        finally:
            iron_bastion_studio.unregister()

    def test_04_websocket_client_roundtrip_and_disconnect(self):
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
            pong_ev = threading.Event()
            orig_enqueue = client._enqueue_incoming

            def _on_incoming(msg):
                orig_enqueue(msg)
                if msg.get("type") == "pong":
                    pong_ev.set()

            client._enqueue_incoming = _on_incoming
            self.assertTrue(client.connect(timeout=2.0))
            self.assertTrue(client.ping(seq=7))
            self.assertTrue(
                client.send_message(
                    "camera.sync",
                    {
                        "pos": [1.0, 8.0, 14.0],
                        "target": [0.0, 6.0, -40.0],
                        "focalMm": 24.0,
                        "space": "three",
                        "source": "blender",
                    },
                )
            )
            self.assertTrue(pong_ev.wait(timeout=2.0), "Expected PONG reply")
            self.assertTrue(any(m.get("type") == "pong" for m in client.poll_incoming()))
            thread_ref = client.recv_thread
            client.disconnect()
            self.assertFalse(client.is_connected())
            if thread_ref:
                thread_ref.join(timeout=1.0)
                self.assertFalse(thread_ref.is_alive())
        finally:
            if server:
                server.stop()

    def test_05_raw_frame_fragmentation_and_coalescing(self):
        server = MockWebSocketServer(port=0, fragment_frames=True)
        server.start()
        try:
            client = StudioLiveClient(host="127.0.0.1", port=server.port)
            self.assertTrue(client.connect(timeout=2.0))
            # Send rapid camera.sync frames to test coalescing
            for i in range(5):
                client._enqueue_incoming(
                    {
                        "v": 1,
                        "type": "camera.sync",
                        "role": "game",
                        "payload": {"pos": [float(i), 0.0, 0.0], "target": [0.0, 0.0, -10.0]},
                    }
                )
            # Also send ping to trigger fragmented pong from mock server
            pong_ev = threading.Event()
            orig_enqueue = client._enqueue_incoming

            def _on_incoming(msg):
                orig_enqueue(msg)
                if msg.get("type") == "pong":
                    pong_ev.set()

            client._enqueue_incoming = _on_incoming
            client.ping(seq=1)
            self.assertTrue(pong_ev.wait(timeout=2.0), "Expected reassembled fragmented PONG")
            incoming = client.poll_incoming()
            sync_items = [m for m in incoming if m.get("type") == "camera.sync"]
            pong_items = [m for m in incoming if m.get("type") == "pong"]
            self.assertEqual(len(sync_items), 1)
            self.assertEqual(sync_items[0]["payload"]["pos"][0], 4.0)
            self.assertGreaterEqual(len(pong_items), 1, "Expected reassembled fragmented PONG")
            client.disconnect()
        finally:
            server.stop()

    def test_05b_oversized_frame_disconnect(self):
        server = MockWebSocketServer(port=0, oversized=True)
        server.start()
        try:
            client = StudioLiveClient(host="127.0.0.1", port=server.port)
            self.assertTrue(client.connect(timeout=2.0))
            if client.recv_thread:
                client.recv_thread.join(timeout=2.0)
            self.assertFalse(client.is_connected())
            client.disconnect()
        finally:
            server.stop()

    def test_06_timer_pump_resilience(self):
        iron_bastion_studio.register()
        orig_apply = blender_compat.apply_camera_pose
        try:
            client = iron_bastion_studio.get_client()
            client.is_connected = lambda: True
            # 1. Malformed payload is safely ignored
            client._enqueue_incoming(
                {
                    "v": 1,
                    "type": "camera.sync",
                    "role": "game",
                    "payload": {"pos": "bad", "target": "bad"},
                }
            )
            interval = iron_bastion_studio._timer_pump()
            self.assertIsInstance(interval, float)
            self.assertGreaterEqual(interval, 0.016)

            # 2. Internal exception is caught, recorded, and timer stays alive
            def _boom(*_a, **_kw):
                raise RuntimeError("injected_timer_boom")

            blender_compat.apply_camera_pose = _boom
            client._enqueue_incoming(
                {
                    "v": 1,
                    "type": "camera.sync",
                    "role": "game",
                    "payload": {"pos": [1.0, 2.0, 3.0], "target": [0.0, 0.0, -10.0]},
                }
            )
            interval2 = iron_bastion_studio._timer_pump()
            self.assertIsInstance(interval2, float)
            self.assertEqual(iron_bastion_studio._last_timer_error, "injected_timer_boom")
        finally:
            blender_compat.apply_camera_pose = orig_apply
            iron_bastion_studio.unregister()

    def test_07_phase1_asset_validator_budgets_uv2_overlap_and_catalog(self):
        from pathlib import Path
        from iron_bastion_studio import ops_assets

        self.assertEqual(len(ops_assets.ENTITY_REGISTRY), 32)
        cat_file = Path(REPO_ROOT) / "assets-src" / "blender" / "blender_assets.cats.txt"
        self.assertTrue(cat_file.exists(), "Asset Browser catalog must exist")
        self.assertIn("VERSION 1", cat_file.read_text(encoding="utf-8"))

        # Validate seeded xfoil.blend passes cleanly AND carries a real non-empty 3D Asset Browser preview
        xfoil_blend = Path(REPO_ROOT) / "assets-src" / "blender" / "enemies" / "xfoil.blend"
        self.assertTrue(xfoil_blend.exists())
        bpy.ops.wm.open_mainfile(filepath=str(xfoil_blend))
        ok, summary, errors = ops_assets.validate_active_entity(bpy.context, "xfoil")
        self.assertTrue(ok, f"Expected xfoil.blend valid, got errors={errors}")
        self.assertTrue(summary["budgetOk"])
        self.assertEqual(summary["uv2OverlapPairs"], 0)
        xfoil_col = bpy.data.collections.get("IB_xfoil")
        self.assertIsNotNone(xfoil_col, "Seeded Asset Collection IB_xfoil must exist")
        self.assertIsNotNone(xfoil_col.asset_data, "IB_xfoil must be marked as Blender Asset")
        self.assertIsNotNone(xfoil_col.preview, "IB_xfoil must include a generated 3D Asset Browser preview")
        self.assertGreater(xfoil_col.preview.image_size[0], 0)
        self.assertTrue(any(xfoil_col.preview.image_pixels), "IB_xfoil 3D preview must have non-zero pixels")

        # Deliberately create 2 disconnected triangles stacked on the exact same UV2 coords -> must fail!
        bpy.ops.wm.read_factory_settings(use_empty=True)
        mesh_data = bpy.data.meshes.new("xfoil_m00")
        mesh_data.from_pydata(
            [(0, 0, 0), (1, 0, 0), (0, 1, 0), (5, 0, 0), (6, 0, 0), (5, 1, 0)],
            [],
            [(0, 1, 2), (3, 4, 5)],
        )
        mesh_data.uv_layers.new(name="UVMap")
        uv2 = mesh_data.uv_layers.new(name="UVMap_AO")
        coords = [(0.1, 0.1), (0.8, 0.1), (0.1, 0.8), (0.1, 0.1), (0.8, 0.1), (0.1, 0.8)]
        for i, uv in enumerate(coords):
            uv2.data[i].uv = uv
        obj = bpy.data.objects.new("xfoil_m00", mesh_data)
        bpy.context.scene.collection.objects.link(obj)
        ok_ov, sum_ov, errs_ov = ops_assets.validate_active_entity(bpy.context, "xfoil")
        self.assertFalse(ok_ov, "Stacked UV2 islands must fail validation")
        self.assertGreater(sum_ov["uv2OverlapPairs"], 0)
        self.assertTrue(any("overlapping UVMap_AO" in e for e in errs_ov))

        # Path confinement check still blocks traversal
        with self.assertRaises(ValueError):
            ops_assets.resolve_confined_live_glb(REPO_ROOT, "../escape")

    def test_08_phase2_level_editor_guides_bezier_s4_and_live_patch(self):
        import tempfile
        from pathlib import Path
        from iron_bastion_studio import gizmos_corridor, ops_level

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        server = MockWebSocketServer()
        server.start()
        try:
            scene = bpy.context.scene
            scene.ib_level_repo_root = REPO_ROOT

            # 1. Load Sector 1 JSON -> verify corridor cage, BOSS_BACKDROP_CULL_Z, ARENA_CLEAR_HALF_X & 22 props
            res_load = bpy.ops.ib_studio.level_load(sector_id=1)
            self.assertEqual(res_load, {"FINISHED"})
            guides_col = bpy.data.collections.get(gizmos_corridor.GUIDE_COLLECTION_NAME)
            self.assertIsNotNone(guides_col)
            guide_names = {o.name for o in guides_col.objects}
            self.assertIn("IB_Guide_CorridorCage", guide_names)
            self.assertIn("IB_Guide_BossCullPlane", guide_names)
            self.assertIn("IB_Guide_ArenaClear_L", guide_names)
            self.assertIn("IB_Guide_ArenaClear_R", guide_names)
            props_col = bpy.data.collections.get(ops_level.PROPS_COL)
            self.assertEqual(len(props_col.objects), 22)

            # 2. Add Prop + G-Ring + Bézier Wave Curve -> serialize back to valid Level Schema v1
            scene.cursor.location = (6.0, 120.0, 9.0)  # Blender Z-up -> Three (6, 9, -120)
            self.assertEqual(bpy.ops.ib_studio.level_add_prop(), {"FINISHED"})
            self.assertEqual(bpy.ops.ib_studio.level_add_ring(), {"FINISHED"})
            self.assertEqual(bpy.ops.ib_studio.level_add_bezier_wave(), {"FINISHED"})
            doc = ops_level.serialize_scene_to_level_doc(bpy.context)
            self.assertEqual(len(doc["scenery"]["props"]), 23)
            self.assertEqual(len(doc["rings"]), 6)
            self.assertEqual(len(doc["bezierCurves"]), 1)
            self.assertEqual(len(doc["bezierCurves"][0]["points"]), 3)

            # 3. 1-click New Sector S4+ inside isolated temp dir (zero pollution to committed repo)
            with tempfile.TemporaryDirectory() as tmp:
                (Path(tmp) / "assets" / "studio" / "levels").mkdir(parents=True)
                scene.ib_level_repo_root = tmp
                scene.ib_level_biome = "canyon"
                scene.ib_level_boss = "canyon_goliath"
                self.assertEqual(bpy.ops.ib_studio.level_new_sector(sector_id=4), {"FINISHED"})
                s4_path = Path(tmp) / "assets" / "studio" / "levels" / "sector_04.json"
                self.assertTrue(s4_path.exists())
                s4_doc = json.loads(s4_path.read_text(encoding="utf-8"))
                self.assertEqual(s4_doc["id"], 4)
                self.assertEqual(s4_doc["biome"], "canyon")
                self.assertGreaterEqual(len(s4_doc["bezierCurves"]), 2)
                self.assertGreaterEqual(len(s4_doc["scenery"]["props"]), 10)

            # 4. Live-Sync level.patch + Teleport Game to Blender Z over real WebSocket
            scene.ib_bridge_host = "127.0.0.1"
            scene.ib_bridge_port = server.port
            self.assertEqual(bpy.ops.ib_studio.connect(), {"FINISHED"})
            self.assertEqual(bpy.ops.ib_studio.level_push_live(), {"FINISHED"})
            self.assertEqual(bpy.ops.ib_studio.level_teleport_z(z_override=-142.5), {"FINISHED"})
            deadline = time.monotonic() + 3.0
            while len(server.received_messages) < 3 and time.monotonic() < deadline:
                iron_bastion_studio._timer_pump()
            types = [m.get("type") for m in server.received_messages]
            self.assertIn("level.patch", types)
            level_msgs = [m for m in server.received_messages if m.get("type") == "level.patch"]
            actions = [m.get("payload", {}).get("action") for m in level_msgs]
            self.assertIn("replace", actions)
            self.assertIn("teleport", actions)
            tp = [m for m in level_msgs if m["payload"].get("action") == "teleport"][0]
            self.assertAlmostEqual(tp["payload"]["z"], -142.5, places=2)

            # 5. R247-05: failed send_message reports CANCELLED & bridge ERROR updates ib_level_status
            client = iron_bastion_studio.get_client()
            pending = scene.get("ib_level_pending_id")
            client._enqueue_incoming(
                {
                    "v": 1,
                    "type": "error",
                    "role": "bridge",
                    "id": pending,
                    "payload": {"code": "level_patch_rejected", "reason": "level_patch_rate_limited"},
                }
            )
            iron_bastion_studio._timer_pump()
            self.assertIn("Live Error:", scene.ib_level_status)
            self.assertIn("level_patch_rate_limited", scene.ib_level_status)

            orig_send = client.send_message
            client.send_message = lambda *_a, **_kw: False
            try:
                with self.assertRaises(RuntimeError):
                    bpy.ops.ib_studio.level_push_live()
                self.assertIn("failed", scene.ib_level_status)
                with self.assertRaises(RuntimeError):
                    bpy.ops.ib_studio.level_teleport_z(z_override=-50.0)
                self.assertIn("failed", scene.ib_level_status)
            finally:
                client.send_message = orig_send
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_phase16_switch_autoconnect_and_autopush(self):
        iron_bastion_studio.register()
        server = MockWebSocketServer(port=0)
        server.start()
        client = iron_bastion_studio.get_client()
        client.url = f"ws://127.0.0.1:{server.port}"
        client.role = "blender"
        client._connected = True

        try:
            from iron_bastion_studio import ops_assets

            repo_root = ops_assets.detect_repo_root(bpy.context.scene)

            # 1. ops_assets.resolve_entity_blend_path valid vs traversal/unknown
            valid_p = ops_assets.resolve_entity_blend_path(repo_root, "xfoil")
            self.assertTrue(str(valid_p).endswith("xfoil.blend"))
            with self.assertRaises(ValueError):
                ops_assets.resolve_entity_blend_path(repo_root, "../../etc/passwd")
            with self.assertRaises(ValueError):
                ops_assets.resolve_entity_blend_path(repo_root, "unknown_ship")

            # 2. IB_OT_LoadEntityBlend dirty guard and load simulation
            bpy.context.scene.ib_asset_entity_id = "xfoil"
            bpy.context.scene.ib_asset_repo_root = repo_root
            bpy.context.scene.ib_bridge_port = server.port

            # Test load_entity_blend with force=True
            from iron_bastion_studio import ops_assets
            from unittest.mock import patch

            with patch.object(ops_assets, "load_entity_blend_in_window", return_value=(True, "ok")):
                res = bpy.ops.ib_studio.load_entity_blend(entity_id="xfoil", force=True)
                self.assertEqual(res, {"FINISHED"})

            # 3. maybe_auto_connect with environment variables
            orig_env = dict(os.environ)
            try:
                os.environ["IB_STUDIO_AUTO_CONNECT"] = "1"
                os.environ["IB_STUDIO_PORT"] = str(server.port)
                os.environ["IB_STUDIO_TOKEN"] = "test_token_123"
                os.environ["IB_STUDIO_HOST"] = "127.0.0.1"

                connected = iron_bastion_studio.maybe_auto_connect(force=True)
                self.assertTrue(connected)
            finally:
                os.environ.clear()
                os.environ.update(orig_env)

            # 4. studio.open_entity incoming WS message triggers switch & sends ack
            client._enqueue_incoming(
                {
                    "v": 1,
                    "type": "studio.open_entity",
                    "role": "bridge",
                    "id": "msg_open_1",
                    "payload": {"entityId": "xfoil", "force": True},
                }
            )
            iron_bastion_studio._timer_pump()

            # Verify ack was sent (event-driven wait via socket poll, zero blind sleep)
            deadline = time.monotonic() + 2.0
            ack_found = False
            while time.monotonic() < deadline:
                if any(
                    m.get("type") == "ack" and (m.get("payload") or {}).get("action") == "studio.open_entity"
                    for m in server.received_messages
                ):
                    ack_found = True
                    break
                iron_bastion_studio._timer_pump()
            self.assertTrue(ack_found)

            # 5. ops_assets.trigger_auto_push_on_save debounce & push
            bpy.context.scene.ib_asset_auto_push_on_save = False
            pushed_1, status_1 = ops_assets.trigger_auto_push_on_save(bpy.context, bypass_debounce=True)
            self.assertFalse(pushed_1)
            self.assertEqual(status_1, "disabled")

            bpy.context.scene.ib_asset_auto_push_on_save = True
            # First call with bypass_debounce
            pushed_2, _ = ops_assets.trigger_auto_push_on_save(bpy.context, bypass_debounce=True)
            self.assertTrue(pushed_2)
            # Immediate second call without bypass_debounce should be blocked by debounce timer
            pushed_3, status_3 = ops_assets.trigger_auto_push_on_save(bpy.context, bypass_debounce=False)
            self.assertFalse(pushed_3)
            self.assertEqual(status_3, "debounced")
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_phase15_materials_and_hitboxes_addon(self):
        iron_bastion_studio.register()
        server = MockWebSocketServer(port=0)
        server.start()
        client = iron_bastion_studio.get_client()
        client.url = f"ws://127.0.0.1:{server.port}"
        client.role = "blender"
        client._connected = True

        try:
            # Verify livery switch updates Emission Color + rudder/pilotVisor materials
            from iron_bastion_studio import ops_materials

            for m_name in (
                "mat_arwing_blueMat",
                "mat_arwing_rudder_L",
                "mat_arwing_rudder_R",
                "mat_arwing_pilotVisor",
            ):
                mat = bpy.data.materials.new(name=m_name)
                mat.use_nodes = True
            self.assertEqual(ops_materials.apply_livery_to_blender_scene("CORNERIA", "SATIN"), 4)
            blue_em_1 = tuple(
                bpy.data.materials["mat_arwing_blueMat"]
                .node_tree.nodes["Principled BSDF"]
                .inputs["Emission Color"]
                .default_value[:3]
            )
            self.assertEqual(ops_materials.apply_livery_to_blender_scene("STAR_WOLF", "METALLIC"), 4)
            blue_em_2 = tuple(
                bpy.data.materials["mat_arwing_blueMat"]
                .node_tree.nodes["Principled BSDF"]
                .inputs["Emission Color"]
                .default_value[:3]
            )
            self.assertGreater(
                blue_em_2[0], blue_em_1[0] + 0.4
            )  # Corneria blue -> Star Wolf crimson emission
            rudder_col = tuple(
                bpy.data.materials["mat_arwing_rudder_L"]
                .node_tree.nodes["Principled BSDF"]
                .inputs["Base Color"]
                .default_value[:3]
            )
            self.assertGreater(rudder_col[0], 0.6)

            bpy.ops.ib_studio.set_material_preview()
            bpy.ops.ib_studio.apply_arwing_livery()
            bpy.ops.ib_studio.push_material_patch()
            bpy.ops.ib_studio.reset_material_patch()

            # Verify IB_OT_RegisterCustomProp saves BOTH .glb and .blend in isolated temp dir
            import tempfile
            from pathlib import Path

            with tempfile.TemporaryDirectory() as tmp:
                (Path(tmp) / "assets" / "studio" / "levels").mkdir(parents=True)
                bpy.ops.mesh.primitive_cube_add(size=2.0)
                bpy.context.scene.ib_level_repo_root = tmp
                bpy.context.scene.ib_custom_prop_slug = "test_pylon"
                self.assertEqual(bpy.ops.ib_studio.register_custom_prop(), {"FINISHED"})
                self.assertTrue((Path(tmp) / "assets" / "studio" / "entities" / "test_pylon.glb").exists())
                self.assertTrue(
                    (Path(tmp) / "assets-src" / "blender" / "custom" / "test_pylon.blend").exists()
                )
                reg = json.loads(
                    (Path(tmp) / "assets" / "studio" / "entities" / "custom_props.json").read_text(
                        encoding="utf-8"
                    )
                )
                self.assertEqual(reg["props"][0]["id"], "custom:test_pylon")

            # Test hitbox OBB toggle
            bpy.context.scene.ib_asset_entity_id = "arwing_mk4"
            bpy.ops.ib_studio.toggle_hitbox_obb()
            self.assertTrue(
                any(
                    obj.name.startswith("IB_Hitbox_OBB") or obj.name.startswith("IB_OBB")
                    for obj in bpy.data.objects
                )
            )
            bpy.ops.ib_studio.toggle_hitbox_obb()
            self.assertFalse(any(obj.name.startswith("IB_Hitbox_OBB") for obj in bpy.data.objects))
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_phase3_biomes_addon(self):
        iron_bastion_studio.register()
        server = MockWebSocketServer(port=0)
        server.start()
        scene = bpy.context.scene
        scene.ib_asset_repo_root = str(REPO_ROOT)
        scene.ib_bridge_host = "127.0.0.1"
        scene.ib_bridge_port = server.port
        client = iron_bastion_studio.get_client()
        client.host = "127.0.0.1"
        client.port = server.port
        self.assertTrue(client.connect())

        try:
            from iron_bastion_studio import ops_biome

            scene.ib_biome_key = "ocean"
            self.assertEqual(bpy.ops.ib_studio.biome_load(), {"FINISHED"})
            sun_obj = bpy.data.objects.get(ops_biome.SUN_OBJ_NAME)
            self.assertIsNotNone(sun_obj)

            # Canonical SUN_DIR parity: sun shines from left-forward (X < 0, Y > 0, Z < 0)
            init_sun = ops_biome.blender_sun_dir_to_three(sun_obj)
            self.assertLess(init_sun[0], -0.45)
            self.assertGreater(init_sun[1], 0.25)
            self.assertLess(init_sun[2], -0.65)

            # 80% ISO Labo stage + 360° clouds world + rippled water + Labo Cam
            stage_col = bpy.data.collections.get("IB_Biome_LaboStage")
            self.assertIsNotNone(stage_col)
            self.assertGreaterEqual(len(stage_col.objects), 5)
            self.assertIsNotNone(scene.world.node_tree.nodes.get("IB_Sky_CloudMix"))
            self.assertIsNotNone(
                bpy.data.materials["IB_Biome_WaterPreviewMat"].node_tree.nodes.get("IB_Water_Bump")
            )
            self.assertEqual(bpy.ops.ib_studio.biome_labo_cam(), {"FINISHED"})
            self.assertEqual(scene.camera.name, "IB_Labo_Cam")
            scene.ib_biome_labo_stage = False
            self.assertEqual(len(stage_col.objects), 0)
            scene.ib_biome_labo_stage = True
            self.assertGreaterEqual(len(stage_col.objects), 5)

            # Sun direction round-trip Three -> Blender Euler -> Three
            target_dir = [0.44, 0.24, -0.865]
            norm = (target_dir[0] ** 2 + target_dir[1] ** 2 + target_dir[2] ** 2) ** 0.5
            expected = [v / norm for v in target_dir]
            sun_obj.rotation_euler = ops_biome.three_sun_dir_to_blender_euler(expected)
            bpy.context.view_layer.update()
            roundtrip = ops_biome.blender_sun_dir_to_three(sun_obj)
            for a, b in zip(expected, roundtrip, strict=True):
                self.assertAlmostEqual(a, b, places=3)

            # Build & push biome.patch live
            payload = ops_biome.build_biome_patch_from_scene(scene)
            self.assertEqual(payload["biomeKey"], "ocean")
            self.assertIn("lighting", payload["patch"])
            self.assertEqual(bpy.ops.ib_studio.biome_push(), {"FINISHED"})

            # Terres+Eaux guides + 128x256 R8 LUT compilation & live push
            self.assertEqual(bpy.ops.ib_studio.biome_create_landwater(), {"FINISHED"})
            lut = ops_biome.compile_land_water_lut(scene)
            self.assertEqual(lut["width"], 128)
            self.assertEqual(lut["height"], 256)
            self.assertGreater(lut["waterPct"], 5.0)
            self.assertEqual(bpy.ops.ib_studio.biome_compile_lut(), {"FINISHED"})

            # Path confinement rejects traversal & invalid biome keys (S4)
            self.assertIsNone(ops_biome.resolve_confined_biome_json(REPO_ROOT, "../evil"))
            self.assertIsNone(ops_biome.resolve_confined_biome_json(REPO_ROOT, "ocean/../../x"))
            self.assertIsNotNone(ops_biome.resolve_confined_biome_json(REPO_ROOT, "ocean"))

            # Repeated load + LUT compile cycles keep bpy.data.images strictly bounded (+0 leak after warmup)
            for bkey in ("ocean", "canyon", "amazon"):
                scene.ib_biome_key = bkey
                self.assertEqual(bpy.ops.ib_studio.biome_load(), {"FINISHED"})
            # Verify S3 Amazon builds side rainforest impostors, foliage cards, back-walls & gorge backdrop
            s3_names = {o.name for o in stage_col.objects}
            for req in (
                "IB_S3_ParallaxForest",
                "IB_S3_FoliageCards",
                "IB_S3_GorgeBackdrop",
                "IB_S3_BackWalls",
            ):
                self.assertIn(req, s3_names)
            img_count_warm = len(bpy.data.images)
            for bkey in ("ocean", "canyon", "amazon", "ocean"):
                scene.ib_biome_key = bkey
                self.assertEqual(bpy.ops.ib_studio.biome_load(), {"FINISHED"})
                ops_biome.ensure_biome_preview_stage(scene, lut_bytes=lut["rawBytes"])
            self.assertEqual(len(bpy.data.images), img_count_warm)
            self.assertNotIn("IB_S3_ParallaxForest", {o.name for o in stage_col.objects})

            # Cycles preset & render output confinement validation
            self.assertEqual(bpy.ops.ib_studio.biome_cycles_preset(mode="CYCLES"), {"FINISHED"})
            self.assertEqual(scene.render.engine, "CYCLES")
            self.assertTrue(scene.cycles.use_denoising)
            self.assertEqual(scene.cycles.transparent_max_bounces, 32)
            self.assertEqual(scene.cycles.samples, 64)
            self.assertEqual(bpy.ops.ib_studio.biome_cycles_preset(mode="EEVEE"), {"FINISHED"})
            self.assertNotEqual(scene.render.engine, "CYCLES")

            import importlib.util
            import tempfile

            render_spec = importlib.util.spec_from_file_location(
                "render_biome_hq", os.path.join(REPO_ROOT, "scripts/blender/render_biome_hq.py")
            )
            render_biome_hq = importlib.util.module_from_spec(render_spec)
            render_spec.loader.exec_module(render_biome_hq)

            valid_repo_path = os.path.realpath(os.path.join(REPO_ROOT, ".cache/studio/renders/test.png"))
            valid_tmp_path = os.path.realpath(os.path.join(tempfile.gettempdir(), "test_biome_hq.png"))
            self.assertEqual(
                render_biome_hq._confine_output_path(REPO_ROOT, valid_repo_path), valid_repo_path
            )
            self.assertEqual(render_biome_hq._confine_output_path(REPO_ROOT, valid_tmp_path), valid_tmp_path)
            with self.assertRaises(ValueError):
                render_biome_hq._confine_output_path(REPO_ROOT, "/etc/passwd")
            with self.assertRaises(ValueError):
                render_biome_hq._confine_output_path(REPO_ROOT, os.path.join(REPO_ROOT, "../outside.png"))

            # Wait briefly for mock WS server to record biome.patch messages
            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                if sum(1 for m in server.received_messages if m.get("type") == "biome.patch") >= 2:
                    break
            biome_msgs = [m for m in server.received_messages if m.get("type") == "biome.patch"]
            self.assertGreaterEqual(len(biome_msgs), 2)
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_phase5_fx_studio_operators_and_confinement(self):
        import shutil
        import tempfile

        from iron_bastion_studio import ops_fx

        server = MockWebSocketServer()
        server.start()
        try:
            iron_bastion_studio.register()
            scene = bpy.context.scene
            scene.ib_asset_repo_root = REPO_ROOT
            scene.ib_bridge_host = "127.0.0.1"
            scene.ib_bridge_port = server.port

            # Confinement checks
            p_path = ops_fx.resolve_confined_vfx_json(REPO_ROOT, "postfx_profiles.json")
            self.assertTrue(p_path.endswith(os.path.join("assets", "studio", "vfx", "postfx_profiles.json")))
            with self.assertRaises(ValueError):
                ops_fx.resolve_confined_vfx_json(REPO_ROOT, "../evil.json")
            with self.assertRaises(ValueError):
                ops_fx.resolve_confined_vfx_json(REPO_ROOT, "other.json")

            # Load & Save round-trip on isolated temp repo copy
            with tempfile.TemporaryDirectory() as tmp_root:
                dst_vfx = os.path.join(tmp_root, "assets", "studio", "vfx")
                shutil.copytree(os.path.join(REPO_ROOT, "assets", "studio", "vfx"), dst_vfx)
                self.assertEqual(
                    ops_fx.load_vfx_into_scene(scene, tmp_root, "cinematic_warm"), "cinematic_warm"
                )
                self.assertAlmostEqual(scene.ib_fx_exposure, 1.08, places=2)
                scene.ib_fx_exposure = 1.27
                # Multi-role HDR staging: edit playerBolt, switch to bossCoreCrimson & edit, then save
                scene.ib_fx_energy_role = "playerBolt"
                scene.ib_fx_energy_intensity = 3.25
                scene.ib_fx_energy_role = "bossCoreCrimson"
                scene.ib_fx_energy_intensity = 4.10
                ops_fx.save_vfx_from_scene(scene, tmp_root)
                with open(os.path.join(dst_vfx, "postfx_profiles.json"), encoding="utf-8") as fh:
                    saved = json.load(fh)
                with open(os.path.join(dst_vfx, "vfx_catalog.json"), encoding="utf-8") as fh:
                    saved_cat = json.load(fh)
                self.assertAlmostEqual(saved["profiles"]["cinematic_warm"]["exposure"], 1.27, places=2)
                self.assertAlmostEqual(max(saved_cat["factionEnergy"]["playerBolt"]), 3.25, places=1)
                self.assertAlmostEqual(max(saved_cat["factionEnergy"]["bossCoreCrimson"]), 4.10, places=1)

            # Verify resolve_fx_game_url confinement (rejects userinfo bypass) + game_connected state transition
            prev_fx_url = os.environ.get("IB_FX_GAME_URL")
            try:
                os.environ["IB_FX_GAME_URL"] = "http://127.0.0.1:8080@evil.com/?studio=1"
                url = ops_fx.resolve_fx_game_url(scene)
                self.assertNotIn("evil.com", url)
                self.assertIn("studio=1&fxStudio=1", url)
                self.assertIn(f"studioPort={server.port}", url)
            finally:
                if prev_fx_url is None:
                    os.environ.pop("IB_FX_GAME_URL", None)
                else:
                    os.environ["IB_FX_GAME_URL"] = prev_fx_url
            self.assertFalse(scene.ib_fx_game_connected)

            # Live operators over real MockWebSocketServer
            self.assertEqual(bpy.ops.ib_studio.connect(), {"FINISHED"})
            ops_fx.load_vfx_into_scene(scene, REPO_ROOT, "canonical")
            self.assertEqual(bpy.ops.ib_studio.fx_push(), {"FINISHED"})

            # Trailing-edge timer flush when slider push is throttled
            client = iron_bastion_studio.get_client()
            ops_fx._last_live_push_s = time.monotonic() + 10.0
            self.assertFalse(ops_fx.push_fx_patch_live(scene, client, force=False))
            self.assertTrue(ops_fx._pending_trailing_push)
            ops_fx._last_live_push_s = 0.0
            self.assertIsNone(ops_fx._flush_trailing_push())
            self.assertFalse(ops_fx._pending_trailing_push)
            scene.ib_fx_fxaa_split = True
            self.assertEqual(bpy.ops.ib_studio.fx_set_timescale(value=0.25), {"FINISHED"})
            self.assertAlmostEqual(scene.ib_fx_time_scale, 0.25, places=2)
            for eff in ("fireball", "blast_wave", "roll_warp", "boss_beam", "water_splash"):
                self.assertEqual(bpy.ops.ib_studio.fx_trigger(effect=eff), {"FINISHED"})
            self.assertEqual(bpy.ops.ib_studio.fx_set_timescale(value=1.0), {"FINISHED"})
            self.assertEqual(bpy.ops.ib_studio.fx_reset(), {"FINISHED"})

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                types = [m.get("type") for m in server.received_messages]
                if types.count("fx.trigger") >= 5 and "fx.reset" in types and "fx.fxaaSplit" in types:
                    break
            types = [m.get("type") for m in server.received_messages]
            self.assertIn("fx.patch", types)
            self.assertIn("fx.fxaaSplit", types)
            self.assertIn("fx.timeScale", types)
            self.assertGreaterEqual(types.count("fx.trigger"), 5)
            self.assertIn("fx.reset", types)
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_09_phase3_level_v2_spline_gizmos_security_and_live_patch(self):
        """Verify v2 Bishop math, guides, path confinement, operators, drag & live WS patch."""
        import math
        import tempfile
        from pathlib import Path

        from iron_bastion_studio import corridor_math, gizmos_corridor, ops_level

        # 1. Pure corridor_math Bishop orthogonality, C1 branch reconvergence & round-trip
        tpl = ops_level.build_new_v2_sector_template(4, biome="canyon", boss_arch="canyon_goliath")
        compiled = corridor_math.compile_corridor_spline(tpl["corridorSpline"])
        self.assertGreater(compiled["totalLength"], 2000.0)
        for frac in (0.0, 0.15, 0.35, 0.55, 0.75, 0.92, 1.0):
            fr = corridor_math.evaluate_corridor_spline(compiled, compiled["totalLength"] * frac)
            dot_tr = fr["tx"] * fr["rx"] + fr["ty"] * fr["ry"] + fr["tz"] * fr["rz"]
            dot_tu = fr["tx"] * fr["ux"] + fr["ty"] * fr["uy"] + fr["tz"] * fr["uz"]
            dot_ru = fr["rx"] * fr["ux"] + fr["ry"] * fr["uy"] + fr["rz"] * fr["uz"]
            self.assertLess(abs(dot_tr), 1e-9)
            self.assertLess(abs(dot_tu), 1e-9)
            self.assertLess(abs(dot_ru), 1e-9)

        fork_seg = tpl["segments"][1]
        hi_delta = corridor_math.compile_branch_delta(
            "high_ridge", fork_seg["branches"]["high_ridge"], fork_seg["startS"], fork_seg["reconvergeS"]
        )
        base_s0 = corridor_math.evaluate_corridor_spline(compiled, fork_seg["startS"])
        br_s0 = corridor_math.evaluate_corridor_spline(compiled, fork_seg["startS"], hi_delta)
        base_s1 = corridor_math.evaluate_corridor_spline(compiled, fork_seg["reconvergeS"])
        br_s1 = corridor_math.evaluate_corridor_spline(compiled, fork_seg["reconvergeS"], hi_delta)
        for key in ("px", "py", "pz"):
            self.assertAlmostEqual(br_s0[key], base_s0[key], places=9)
            self.assertAlmostEqual(br_s1[key], base_s1[key], places=9)
        self.assertLess(
            abs(corridor_math.eval_hermite(hi_delta["fKeys"], hi_delta["duVals"], hi_delta["duM"], 0.0)), 1e-9
        )
        self.assertLess(
            abs(corridor_math.eval_hermite(hi_delta["fKeys"], hi_delta["duVals"], hi_delta["duM"], 1.0)), 1e-9
        )
        self.assertLess(abs(hi_delta["duM"][0]), 1e-9)
        self.assertLess(abs(hi_delta["duM"][-1]), 1e-9)
        self.assertLess(abs(hi_delta["dvM"][0]), 1e-9)
        self.assertLess(abs(hi_delta["dvM"][-1]), 1e-9)

        for s_val, u_val, v_val in ((240.0, -12.5, 4.0), (880.0, 9.25, 0.0), (1450.0, -6.0, 7.5)):
            (wx, wy, wz), _ = corridor_math.rail_local_to_world_three(compiled, s_val, u_val, v_val)
            rs, ru, rv = corridor_math.world_three_to_rail_local(compiled, wx, wy, wz)
            self.assertLess(abs(rs - s_val), 1e-3)
            self.assertLess(abs(ru - u_val), 1e-3)
            self.assertLess(abs(rv - v_val), 1e-3)

        # Branch-aware round-trip
        (bwx, bwy, bwz), _ = corridor_math.rail_local_to_world_three(
            compiled, 1020.0, 0.0, 2.0, hi_delta, False
        )
        bs, bu, bv = corridor_math.world_three_to_rail_local(compiled, bwx, bwy, bwz, hi_delta, False)
        self.assertLess(abs(bs - 1020.0), 1e-2)
        self.assertLess(abs(bu - 0.0), 1e-2)
        self.assertLess(abs(bv - 2.0), 1e-2)

        # 2. Security path confinement & symlink rejection
        with tempfile.TemporaryDirectory() as tmp:
            lvl_dir = Path(tmp) / "assets" / "studio" / "levels"
            lvl_dir.mkdir(parents=True)
            ext_file = Path(tmp) / "secret.json"
            ext_file.write_text('{"leak": true}', encoding="utf-8")
            sym_path = lvl_dir / "sector_09.json"
            sym_path.symlink_to(ext_file)
            for bad_name in ("../sector_01.json", "evil.txt", "sector_09.json"):
                with self.assertRaises(ValueError):
                    ops_level.resolve_confined_level_path(lvl_dir, bad_name)

            # Valid confined write/read
            ops_level._write_confined_json(lvl_dir, "sector_05.json", tpl)
            loaded, _ = ops_level._read_confined_json(lvl_dir, "sector_05.json")
            self.assertEqual(loaded["schemaVersion"], 2)

        # 3. Blender v1 lossless round-trip + v2 load/serialize/operators/guides/drag/live WS
        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        server = MockWebSocketServer(port=0)
        server.start()
        try:
            scene = bpy.context.scene
            scene.ib_level_repo_root = REPO_ROOT

            # Lossless v1 check on sector_01.json
            self.assertEqual(bpy.ops.ib_studio.level_load(sector_id=1), {"FINISHED"})
            self.assertEqual(scene.ib_level_schema_version, "1")
            v1_doc = ops_level.serialize_scene_to_level_doc(bpy.context)
            self.assertEqual(v1_doc["schemaVersion"], 1)
            self.assertEqual(len(v1_doc["scenery"]["props"]), 22)

            # Create v2 sector in isolated temp dir
            with tempfile.TemporaryDirectory() as tmp:
                (Path(tmp) / "assets" / "studio" / "levels").mkdir(parents=True)
                scene.ib_level_repo_root = tmp
                scene.ib_level_biome = "canyon"
                scene.ib_level_boss = "canyon_goliath"
                self.assertEqual(
                    bpy.ops.ib_studio.level_new_v2_sector(sector_id=4, write_disk=True), {"FINISHED"}
                )
                self.assertEqual(scene.ib_level_schema_version, "2")
                self.assertTrue((Path(tmp) / "assets" / "studio" / "levels" / "sector_04.json").exists())

                # Verify v2 guides in IB_Level_Guides
                guides_col = bpy.data.collections.get(gizmos_corridor.GUIDE_COLLECTION_NAME)
                self.assertIsNotNone(guides_col)
                gnames = {o.name for o in guides_col.objects}
                for req in (
                    "IB_Guide_V2_BishopTube",
                    "IB_Guide_V2_Centerline",
                    "IB_Guide_V2_Telegraph_act2_fork",
                    "IB_Guide_V2_ForkGate_act2_fork",
                    "IB_Guide_V2_Reconverge_act2_fork",
                    "IB_Guide_V2_Branch_act2_fork_high_ridge",
                    "IB_Guide_V2_Branch_act2_fork_low_gorge",
                    "IB_Guide_V2_BossAnchor",
                    "IB_Guide_V2_BossCullPlane",
                ):
                    self.assertIn(req, gnames)

                # Lossless v2 round-trip check
                v2_doc = ops_level.serialize_scene_to_level_doc(bpy.context)
                self.assertEqual(v2_doc["schemaVersion"], 2)
                self.assertEqual(len(v2_doc["corridorSpline"]["points"]), 6)
                self.assertAlmostEqual(v2_doc["corridorSpline"]["points"][1]["rollDeg"], -12.0, places=3)
                self.assertEqual(len(v2_doc["segments"]), 3)
                self.assertAlmostEqual(v2_doc["bossArena"]["anchorS"], 1980.0, places=2)
                br_props = [p for p in v2_doc["scenery"]["props"] if p.get("branchId") == "high_ridge"]
                self.assertEqual(len(br_props), 1)
                self.assertTrue(br_props[0].get("exclusiveBranch"))
                self.assertAlmostEqual(br_props[0]["s"], 1020.0, places=3)

                # Confinement: reject trailing newline (\Z) and explicit backdropCullS: None
                with self.assertRaises(ValueError):
                    ops_level.resolve_confined_level_path(lvl_dir, "sector_01.json\n")

                # N-Panel point_index update callback must sync floor_y/roll/width before Apply Profile
                scene.ib_v2_point_index = 1
                self.assertAlmostEqual(scene.ib_v2_roll_deg, -12.0, places=2)
                self.assertAlmostEqual(scene.ib_v2_floor_y, 8.0, places=2)

                # Viewport drag updates (s, u, v) on the exact dragged prop
                props_col = bpy.data.collections.get(ops_level.PROPS_COL)
                first_prop = next(o for o in props_col.objects if not o.get("ib_prop_branch_id"))
                orig_s = float(first_prop["ib_prop_rail_s"])
                first_prop.location = (
                    first_prop.location[0] + 6.0,
                    first_prop.location[1] + 25.0,
                    first_prop.location[2] + 3.0,
                )
                drag_doc = ops_level.serialize_scene_to_level_doc(bpy.context)
                non_branch_props = [p for p in drag_doc["scenery"]["props"] if not p.get("branchId")]
                self.assertGreater(abs(non_branch_props[0]["s"] - orig_s), 5.0)

                # Exercise all v2 operators
                self.assertEqual(
                    bpy.ops.ib_studio.level_v2_add_spline_point(
                        advance_s=360.0, roll_deg=15.0, half_width=28.0
                    ),
                    {"FINISHED"},
                )
                self.assertEqual(
                    bpy.ops.ib_studio.level_v2_edit_point_profile(
                        point_index=1, dy=5.0, roll_deg=-22.0, half_width=30.0, speed_mul=1.2
                    ),
                    {"FINISHED"},
                )
                self.assertEqual(bpy.ops.ib_studio.level_v2_split_segment(split_s=340.0), {"FINISHED"})
                # Hard-lock telegraphLeadS >= 315 even when passing 100.0
                self.assertEqual(
                    bpy.ops.ib_studio.level_v2_add_branch_split(
                        segment_id="extra_fork",
                        start_s=1500.0,
                        reconverge_s=1850.0,
                        telegraph_lead_s=100.0,
                        left_branch_id="sky_pass",
                        right_branch_id="canyon_dip",
                    ),
                    {"FINISHED"},
                )
                self.assertEqual(
                    bpy.ops.ib_studio.level_v2_edit_branch_delta(
                        segment_id="extra_fork", branch_id="sky_pass", du=-28.0, dv=14.0, d_roll_deg=-12.0
                    ),
                    {"FINISHED"},
                )
                self.assertEqual(bpy.ops.ib_studio.level_v2_refresh_guides(), {"FINISHED"})

                post_doc = ops_level.serialize_scene_to_level_doc(bpy.context)
                self.assertEqual(len(post_doc["corridorSpline"]["points"]), 7)
                self.assertAlmostEqual(post_doc["corridorSpline"]["points"][1]["rollDeg"], -22.0, places=3)
                self.assertAlmostEqual(post_doc["corridorSpline"]["points"][1]["halfWidth"], 30.0, places=3)
                extra_seg = next(s for s in post_doc["segments"] if s["id"] == "extra_fork")
                self.assertGreaterEqual(extra_seg["telegraphLeadS"], 315.0)
                self.assertEqual(extra_seg["gates"][0]["uRange"][1], 0.0)
                self.assertEqual(extra_seg["gates"][1]["uRange"][0], 0.0)
                self.assertAlmostEqual(
                    extra_seg["branches"]["sky_pass"]["splineDelta"][1]["du"], -28.0, places=2
                )

                # Live WS push (replace + patch_only) & level_teleport_s
                scene.ib_bridge_host = "127.0.0.1"
                scene.ib_bridge_port = server.port
                self.assertEqual(bpy.ops.ib_studio.connect(), {"FINISHED"})
                self.assertEqual(bpy.ops.ib_studio.level_push_live(patch_only=False), {"FINISHED"})
                self.assertEqual(bpy.ops.ib_studio.level_push_live(patch_only=True), {"FINISHED"})
                self.assertEqual(bpy.ops.ib_studio.level_teleport_s(s_override=725.5), {"FINISHED"})

                deadline = time.monotonic() + 3.0
                while (
                    len([m for m in server.received_messages if m.get("type") == "level.patch"]) < 3
                    and time.monotonic() < deadline
                ):
                    iron_bastion_studio._timer_pump()
                lvl_msgs = [m for m in server.received_messages if m.get("type") == "level.patch"]
                actions = {m["payload"].get("action") for m in lvl_msgs}
                self.assertEqual(actions, {"replace", "patch", "teleport"})
                tp_msg = next(m for m in lvl_msgs if m["payload"].get("action") == "teleport")
                self.assertTrue(math.isclose(tp_msg["payload"]["s"], 725.5, abs_tol=1e-2))
                patch_msg = next(m for m in lvl_msgs if m["payload"].get("action") == "patch")
                self.assertIn("corridorSpline", patch_msg["payload"])
                self.assertIn("segments", patch_msg["payload"])
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_10_glm_review_fixes_security_guards_and_parity(self):
        """Cover B2, N1, N2, N3, N7, N8, N9, and T4 review fixes."""
        import math
        import tempfile
        from pathlib import Path

        from iron_bastion_studio import corridor_math, gizmos_corridor, ops_biome, ops_level

        # B2: atomic confined write + FIFO refusal + symlink refusal
        with tempfile.TemporaryDirectory() as tmp:
            lvl_dir = Path(tmp) / "assets" / "studio" / "levels"
            lvl_dir.mkdir(parents=True)
            out = ops_level._write_confined_json(lvl_dir, "sector_06.json", {"id": 6, "ok": True})
            self.assertTrue(out.exists())
            self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["id"], 6)
            self.assertEqual(list(lvl_dir.glob("*.tmp-*")), [])

            fifo_path = lvl_dir / "sector_07.json"
            os.mkfifo(fifo_path)
            with self.assertRaises(ValueError):
                ops_level._write_confined_json(lvl_dir, "sector_07.json", {"id": 7})

            ext_file = Path(tmp) / "outside.json"
            ext_file.write_text("{}", encoding="utf-8")
            sym_path = lvl_dir / "sector_08.json"
            sym_path.symlink_to(ext_file)
            with self.assertRaises(ValueError):
                ops_level._write_confined_json(lvl_dir, "sector_08.json", {"id": 8})

        # N1: branchId charset enforcement
        for bad_bid in ("a b", "x\ny", "fourché", "../escape", ""):
            self.assertFalse(ops_level._is_safe_branch_id(bad_bid), f"Should reject {bad_bid!r}")
        self.assertTrue(ops_level._is_safe_branch_id("high_ridge-01"))

        # N3: branch_split gates must cover u=0 and guard NaN/bool ranges
        dead_seg = {
            "id": "dead_fork",
            "kind": "branch_split",
            "startS": 100.0,
            "reconvergeS": 400.0,
            "branches": {"left_b": {}, "right_b": {}},
            "gates": [
                {"branchId": "left_b", "uRange": [-26.0, -5.0]},
                {"branchId": "right_b", "uRange": [5.0, 26.0]},
            ],
        }
        with self.assertRaises(ValueError):
            ops_level._sanitize_branch_split_segment(dead_seg, 100.0, 1000.0)
        nan_gate_seg = {
            "id": "nan_fork",
            "kind": "branch_split",
            "startS": 100.0,
            "reconvergeS": 400.0,
            "branches": {"left_b": {}, "right_b": {}},
            "gates": [
                {"branchId": "left_b", "uRange": [float("nan"), 0.0]},
                {"branchId": "right_b", "uRange": [True, 26.0], "vRange": [float("nan"), 10.0]},
            ],
        }
        san_nan, _ = ops_level._sanitize_branch_split_segment(nan_gate_seg, 100.0, 1000.0)
        self.assertEqual(san_nan["gates"], [])

        # N7: maxY = minY + 2.05 preserved without mutation
        clamped = ops_level._clamp_point_attrs({"minY": 3.0, "maxY": 5.05})
        self.assertAlmostEqual(clamped["minY"], 3.0, places=4)
        self.assertAlmostEqual(clamped["maxY"], 5.05, places=4)
        clamped_low = ops_level._clamp_point_attrs({"minY": 3.0, "maxY": 4.0})
        self.assertAlmostEqual(clamped_low["maxY"], 5.01, places=4)

        # N8: anti-NaN/bool guards in corridor_math & gizmos_corridor
        tpl = ops_level.build_new_v2_sector_template(4, biome="canyon", boss_arch="canyon_goliath")
        bad_steps_spline = dict(tpl["corridorSpline"], lutStepsPerSeg=float("nan"))
        compiled_nan = corridor_math.compile_corridor_spline(bad_steps_spline)
        self.assertEqual(compiled_nan["stepsPerSeg"], corridor_math.DEFAULT_CORRIDOR_LUT_STEPS)
        bad_bool_spline = dict(tpl["corridorSpline"], lutStepsPerSeg=True)
        compiled_bool = corridor_math.compile_corridor_spline(bad_bool_spline)
        self.assertEqual(compiled_bool["stepsPerSeg"], corridor_math.DEFAULT_CORRIDOR_LUT_STEPS)
        bad_coord_spline = json.loads(json.dumps(tpl["corridorSpline"]))
        bad_coord_spline["points"][0]["co"][1] = float("nan")
        with self.assertRaises(ValueError):
            corridor_math.compile_corridor_spline(bad_coord_spline)

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        try:
            scene = bpy.context.scene
            # v1 gizmos ignore NaN and bool
            created_v1 = gizmos_corridor.build_corridor_guides(
                {"boundX": float("nan"), "minY": True, "maxY": 20.5},
                {"backdropCullZ": float("nan"), "clearHalfX": True},
            )
            self.assertGreaterEqual(len(created_v1), 4)
            # v2 gizmos ignore NaN/bool anchorS, backdropCullS, backdropCullZ, clearHalfX
            created_v2 = gizmos_corridor.build_corridor_v2_guides(
                tpl["corridorSpline"],
                tpl["segments"],
                {
                    "anchorS": float("nan"),
                    "backdropCullS": float("nan"),
                    "backdropCullZ": True,
                    "clearHalfX": float("nan"),
                },
            )
            self.assertGreaterEqual(len(created_v2), 4)

            # N2: cap at 64 spline points & clamp RNA index at 63
            self.assertEqual(
                bpy.ops.ib_studio.level_new_v2_sector(sector_id=4, write_disk=False), {"FINISHED"}
            )
            sp_obj = ops_level._get_corridor_spline_obj()
            sp = sp_obj.data.splines[0]
            while len(sp.bezier_points) < ops_level.MAX_CORRIDOR_SPLINE_POINTS:
                self.assertEqual(bpy.ops.ib_studio.level_v2_add_spline_point(advance_s=100.0), {"FINISHED"})
            self.assertEqual(len(sp.bezier_points), 64)
            self.assertEqual(bpy.ops.ib_studio.level_v2_add_spline_point(advance_s=100.0), {"CANCELLED"})
            self.assertEqual(len(sp.bezier_points), 64)
            ops_level._sync_v2_point_props(scene, 999)
            self.assertEqual(scene.ib_v2_point_index, 63)

            # N9: malformed JSON in IB_OT_LevelLoad returns CANCELLED & preserves existing collections
            props_before = len(bpy.data.collections.get(ops_level.PROPS_COL).objects)
            with tempfile.TemporaryDirectory() as tmp:
                lvl_dir = Path(tmp) / "assets" / "studio" / "levels"
                lvl_dir.mkdir(parents=True)
                bad_doc = {
                    "schemaVersion": 2,
                    "id": 9,
                    "corridorSpline": {"points": [{"co": [0, 0, 0]}]},
                }
                (lvl_dir / "sector_09.json").write_text(json.dumps(bad_doc), encoding="utf-8")
                scene.ib_level_repo_root = tmp
                with self.assertRaises(RuntimeError):
                    bpy.ops.ib_studio.level_load(sector_id=9)
                self.assertEqual(len(bpy.data.collections.get(ops_level.PROPS_COL).objects), props_before)

                bad_v1 = {"schemaVersion": 1, "id": True, "scenery": []}
                (lvl_dir / "sector_10.json").write_text(json.dumps(bad_v1), encoding="utf-8")
                with self.assertRaises(RuntimeError):
                    bpy.ops.ib_studio.level_load(sector_id=10)
                self.assertEqual(len(bpy.data.collections.get(ops_level.PROPS_COL).objects), props_before)

            # T4: IB_OT_BiomeSave tolerates minimal custom biome JSON without KeyError
            with tempfile.TemporaryDirectory() as tmp:
                bdir = Path(tmp) / ops_biome.BIOME_DIR_REL
                bdir.mkdir(parents=True)
                (bdir / "index.json").write_text(
                    json.dumps({"biomes": [{"key": "custom_min", "name": "Minimal Custom"}]}),
                    encoding="utf-8",
                )
                bpath = bdir / "custom_min.json"
                bpath.write_text('{"name": "Minimal Custom"}', encoding="utf-8")
                scene.ib_asset_repo_root = tmp
                scene.ib_biome_key = "custom_min"
                self.assertEqual(bpy.ops.ib_studio.biome_save(), {"FINISHED"})
                saved = json.loads(bpath.read_text(encoding="utf-8"))
                self.assertIn("lighting", saved)
                self.assertIn("clouds", saved)
                self.assertIn("mist", saved["water"])
                self.assertTrue(math.isfinite(saved["water"]["mist"]["density"]))
        finally:
            iron_bastion_studio.unregister()

    def test_14_phase4_cinematics_timeline_rigs_vse_and_live_scrub(self):
        from iron_bastion_studio import export_cinematics, ops_cinematics

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        mock = MockWebSocketServer()
        mock.start()
        try:
            scene = bpy.context.scene
            scene.ib_asset_repo_root = REPO_ROOT

            # 1. Load S1 boss reveal -> camera rig, F-Curves, NLA, markers, safety gizmos, rigs, VSE audio
            res1 = ops_cinematics.load_cinematic_sequence(
                bpy.context, "s1_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True
            )
            self.assertEqual(scene.render.fps, 60)
            self.assertEqual(scene.frame_end, res1["frameEnd"])
            cam = bpy.data.objects.get(ops_cinematics.CAM_NAME)
            tgt = bpy.data.objects.get(ops_cinematics.TARGET_NAME)
            self.assertIsNotNone(cam)
            self.assertIsNotNone(tgt)
            self.assertEqual(cam.data.sensor_fit, "VERTICAL")
            self.assertAlmostEqual(cam.data.sensor_height, 24.0, places=3)
            self.assertTrue(any(c.type == "TRACK_TO" and c.target == tgt for c in cam.constraints))
            self.assertIsNotNone(cam.animation_data)
            self.assertGreater(len(list(cam.animation_data.nla_tracks)), 0)
            self.assertGreaterEqual(len(scene.timeline_markers), 3)
            self.assertIsNotNone(bpy.data.objects.get(ops_cinematics.SAFETY_FLOOR_NAME))
            self.assertIsNotNone(bpy.data.objects.get(ops_cinematics.SAFETY_SHIP_NAME))

            # Articulated rigs: Arwing + S1 Boss turrets
            arw_rig = bpy.data.objects.get(ops_cinematics.ARWING_RIG_NAME)
            self.assertIsNotNone(arw_rig)
            for bname in ("Root", "Wing_L", "Wing_R", "Aileron_L", "Aileron_R", "Rudder_L", "Rudder_R"):
                self.assertIn(bname, arw_rig.data.bones)
            tur_rig = bpy.data.objects.get(ops_cinematics.TURRET_RIG_NAME)
            self.assertIsNotNone(tur_rig)
            self.assertIn("Turret_0", tur_rig.data.bones)

            # VSE audio sync strip + real WAV file under .cache/studio/audio/
            wav_path = export_cinematics.resolve_confined_audio_wav(REPO_ROOT, "s1_boss_reveal")
            self.assertTrue(os.path.isfile(wav_path))
            self.assertGreater(os.path.getsize(wav_path), 1024)
            se = scene.sequence_editor
            self.assertIsNotNone(se)
            strips = getattr(se, "strips", None) or getattr(se, "sequences", None)
            self.assertIsNotNone(strips.get(ops_cinematics.VSE_STRIP_NAME))

            # 2. Load S3 boss reveal -> Mecha-Boa 30 vertebrae spine + Head/Jaws + wildlife preview
            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s3_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=True, sync_audio=True
            )
            boa_rig = bpy.data.objects.get(ops_cinematics.BOA_RIG_NAME)
            self.assertIsNotNone(boa_rig)
            vert_bones = [b.name for b in boa_rig.data.bones if b.name.startswith("Vertebra_")]
            self.assertEqual(len(vert_bones), 30)
            for bname in ("Head", "Jaw_Upper", "Jaw_Lower"):
                self.assertIn(bname, boa_rig.data.bones)
            self.assertIsNotNone(bpy.data.objects.get(ops_cinematics.WILDLIFE_NAME))

            # 3. Import All -> 14 named NLA Actions
            self.assertEqual(bpy.ops.ib_studio.cinema_import_all(), {"FINISHED"})
            cam_actions = [a.name for a in bpy.data.actions if a.name.startswith("IB_Cam_")]
            self.assertGreaterEqual(len(cam_actions), 14)

            # 4. Safety bounds violation detection & clamp
            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s1_boss_reveal", REPO_ROOT, load_stage=False, build_rigs=False, sync_audio=False
            )
            cam = bpy.data.objects.get(ops_cinematics.CAM_NAME)
            cam.location = (0.0, 0.0, 1.0)
            bpy.context.view_layer.update()
            bad = ops_cinematics.check_camera_safety(scene)
            self.assertFalse(bad["ok"])
            self.assertTrue(bad["floorViolation"])
            self.assertEqual(bpy.ops.ib_studio.cinema_clamp_safety(), {"FINISHED"})
            good = ops_cinematics.check_camera_safety(scene)
            self.assertGreaterEqual(good["floorClearanceM"], 2.2 - 1e-3)
            self.assertGreaterEqual(good["shipClearanceM"], 7.5 - 1e-3)

            # 5. Export + marker round-trip + ADR-0018 dwell rejection + path traversal rejection
            doc = export_cinematics.sample_timeline_to_cinematic_doc(
                bpy.context, "s1_boss_reveal", force_spline=True
            )
            self.assertEqual(doc["mode"], "SPLINE_KEYFRAMES")
            self.assertGreaterEqual(len(doc["keyframes"]), 2)
            parsed = export_cinematics.parse_marker_name(
                export_cinematics.format_marker_name(
                    {
                        "event": "COMMS_PUSH",
                        "payload": {
                            "speaker": "PEPPY|V",
                            "text": "Stay\nsharp",
                            "color": "#ffbe4d",
                            "freq": 440.0,
                            "duration": 4.25,
                        },
                    }
                )
            )
            self.assertEqual(parsed["event"], "COMMS_PUSH")
            self.assertEqual(parsed["payload"]["speaker"], "PEPPY/V")
            self.assertEqual(parsed["payload"]["text"], "Stay sharp")
            self.assertEqual(parsed["payload"]["color"], "#ffbe4d")
            self.assertAlmostEqual(parsed["payload"]["freq"], 440.0, places=3)
            self.assertAlmostEqual(parsed["payload"]["duration"], 4.25, places=3)

            # Invalid hex color falls back cleanly
            bad_col = export_cinematics.parse_marker_name(
                export_cinematics.format_marker_name(
                    {"event": "TRANSITION_VEIL", "payload": {"color": "red\n|evil", "opacity": 0.5}}
                )
            )
            self.assertEqual(bad_col["payload"]["color"], "#ffffff")

            # 5b. S3 Amazon RELATIVE_BOSS Y-axis parity round-trip (floor_z = 14.0 -> 0 drift)
            from iron_bastion_studio import blender_compat, biome_preview_stage

            s3_floor_z = biome_preview_stage.get_biome_floor_z("amazon")
            self.assertAlmostEqual(s3_floor_z, 14.0, places=3)
            saved_sec = scene.ib_cinema_sector
            saved_space = scene.ib_cinema_coord_space
            orig_y = 11.5
            try:
                scene.ib_cinema_sector = 3
                scene.ib_cinema_coord_space = "RELATIVE_BOSS"
                cam.animation_data_clear()
                cam.location = blender_compat.three_to_blender((6.0, s3_floor_z + orig_y, 12.0))
                arw_obj = bpy.data.objects.get(ops_cinematics.ARWING_ACTOR_NAME)
                boss_obj = bpy.data.objects.get(ops_cinematics.BOSS_ACTOR_NAME)
                arw_obj.animation_data_clear()
                boss_obj.animation_data_clear()
                arw_obj.location = blender_compat.three_to_blender((0.0, s3_floor_z + 6.5, 0.0))
                boss_obj.location = blender_compat.three_to_blender((0.0, s3_floor_z + 0.0, -86.0))
                bpy.context.view_layer.update()
                s3_doc = export_cinematics.sample_timeline_to_cinematic_doc(
                    bpy.context,
                    "s3_boss_reveal",
                    base_doc={"sector": 3, "coordSpace": "RELATIVE_BOSS", "fsmState": "BOSS_REVEAL"},
                    force_spline=True,
                )
                exported_y = s3_doc["keyframes"][0]["pos"][1]
                self.assertLess(abs(exported_y - orig_y), 1e-2)
                self.assertIn("actors", s3_doc)
                exported_arwing_y = s3_doc["actors"]["arwing"][0]["pos"][1]
                exported_boss_y = s3_doc["actors"]["boss"][0]["pos"][1]
                self.assertLess(abs(exported_arwing_y - 6.5), 1e-2)
                self.assertLess(abs(exported_boss_y - 0.0), 1e-2)
                re_cam, _re_look, _re_f, _re_r = ops_cinematics._eval_spline_pose(
                    s3_doc, 0.0, s3_floor_z, (0.0, s3_floor_z + 6.5, 0.0), (0.0, s3_floor_z, -86.0)
                )
                self.assertLess(abs(re_cam[1] - (s3_floor_z + orig_y)), 1e-2)
            finally:
                scene.ib_cinema_sector = saved_sec
                scene.ib_cinema_coord_space = saved_space

            # 5c. Hero spline real camera roll parity (-0.14 rad @ frame 45) & hidden boss beam meshes (S2/S3)
            ops_cinematics.load_cinematic_sequence(
                bpy.context,
                "s1_boss_reveal_hero_spline",
                REPO_ROOT,
                load_stage=False,
                build_rigs=False,
                sync_audio=False,
            )
            scene.frame_set(45)
            bpy.context.view_layer.update()
            roll_pose = blender_compat.get_active_camera_pose(bpy.context)
            self.assertLess(abs(roll_pose["rollRad"] - (-0.14)), 1e-2)

            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s2_boss_reveal", REPO_ROOT, load_stage=False, build_rigs=False, sync_audio=False
            )
            goliath_beam = bpy.data.objects.get("canyon_goliath_m42")
            self.assertIsNotNone(goliath_beam)
            self.assertTrue(goliath_beam.hide_viewport)

            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s3_boss_reveal", REPO_ROOT, load_stage=False, build_rigs=False, sync_audio=False
            )
            # All 4 glowing coil pods (segments 2, 5, 8, 11) must stay visible while beams/ibHiddenRest stay hidden
            for pod_mesh in ("mecha_boa_m31", "mecha_boa_m51", "mecha_boa_m71", "mecha_boa_m91"):
                pod_obj = bpy.data.objects.get(pod_mesh)
                self.assertIsNotNone(pod_obj, f"Missing S3 coil pod mesh {pod_mesh}")
                self.assertFalse(pod_obj.hide_viewport, f"S3 coil pod {pod_mesh} was wrongly hidden")

            # 5d. True 1:1 ISO track parity driven strictly by Blender Timeline (S1/S2/S3 @ f=60)
            import json as _json
            from mathutils import Vector as _Vec

            iso_dir = os.path.join(REPO_ROOT, "assets", "studio", "cinematics", "iso_tracks")

            # S1 iron_bastion @ f=60
            s1_iso = _json.load(open(os.path.join(iso_dir, "s1_boss_reveal.json"), encoding="utf-8"))
            s1_f60 = s1_iso["frames"][60]
            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s1_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=False, sync_audio=False
            )
            scene.frame_set(60)
            bpy.context.view_layer.update()
            s1_floor = biome_preview_stage.get_biome_floor_z("ocean")
            s1_cam = bpy.data.objects.get(ops_cinematics.CAM_NAME)
            s1_boss = bpy.data.objects.get(ops_cinematics.BOSS_ACTOR_NAME)
            exp_cam = _Vec(blender_compat.three_to_blender((s1_f60["cam"][0], s1_f60["cam"][1] + s1_floor, s1_f60["cam"][2])))
            self.assertLess((s1_cam.matrix_world.translation - exp_cam).length, 0.01)
            s1_rot_z = s1_boss.matrix_world.to_euler("XYZ").z
            self.assertLess(abs(s1_rot_z - 0.384), 0.01)

            # S2 canyon_goliath @ f=60
            s2_iso = _json.load(open(os.path.join(iso_dir, "s2_boss_reveal.json"), encoding="utf-8"))
            s2_f60 = s2_iso["frames"][60]
            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s2_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=False, sync_audio=False
            )
            scene.frame_set(60)
            bpy.context.view_layer.update()
            s2_boss = bpy.data.objects.get(ops_cinematics.BOSS_ACTOR_NAME)
            self.assertLess(abs(s2_boss.matrix_world.translation.x - s2_f60["boss"][0]), 0.01)

            # S3 mecha_boa @ f=60: real boa_head + 16 boa_seg_00..15 with meshes, world parity & 0 .001 leaks
            s3_iso = _json.load(open(os.path.join(iso_dir, "s3_boss_reveal.json"), encoding="utf-8"))
            s3_f60 = s3_iso["frames"][60]
            for _ in range(2):
                ops_cinematics.load_cinematic_sequence(
                    bpy.context, "s3_boss_reveal", REPO_ROOT, load_stage=True, build_rigs=False, sync_audio=False
                )
            scene.frame_set(60)
            bpy.context.view_layer.update()
            s3_floor = biome_preview_stage.get_biome_floor_z("amazon")
            s3_boss_t = s3_f60["boss"][0:3]
            s3_scale = float(s3_f60.get("bossScale", 1.0))
            boa_head = bpy.data.objects.get("boa_head")
            self.assertIsNotNone(boa_head)
            self.assertGreater(len([c for c in boa_head.children_recursive if c.type == "MESH"]), 0)
            exp_head = _Vec(blender_compat.three_to_blender((
                s3_boss_t[0] + s3_scale * s3_f60["boaHead"][0],
                s3_boss_t[1] + s3_scale * s3_f60["boaHead"][1] + s3_floor,
                s3_boss_t[2] + s3_scale * s3_f60["boaHead"][2],
            )))
            self.assertLess((boa_head.matrix_world.translation - exp_head).length, 0.01)
            for si in range(16):
                seg_obj = bpy.data.objects.get(f"boa_seg_{si:02d}")
                self.assertIsNotNone(seg_obj, f"Missing boa_seg_{si:02d}")
                self.assertGreater(len([c for c in seg_obj.children_recursive if c.type == "MESH"]), 0)
                seg_t = s3_f60["boaSegs"][si]
                exp_seg = _Vec(blender_compat.three_to_blender((
                    s3_boss_t[0] + s3_scale * seg_t[0],
                    s3_boss_t[1] + s3_scale * seg_t[1] + s3_floor,
                    s3_boss_t[2] + s3_scale * seg_t[2],
                )))
                self.assertLess((seg_obj.matrix_world.translation - exp_seg).length, 0.01)
            dup_boa = [o.name for o in bpy.data.objects if ".00" in o.name and o.name.startswith(("boa_", "mecha_boa"))]
            self.assertEqual(dup_boa, [], f"Duplicate boa objects found on reload: {dup_boa}")

            saved_end = scene.frame_end
            try:
                scene.frame_end = 30  # 0.5s < 2.2s ADR-0018 floor for BOSS_REVEAL
                with self.assertRaises(ValueError):
                    export_cinematics.sample_timeline_to_cinematic_doc(bpy.context, "s1_boss_reveal")
            finally:
                scene.frame_end = saved_end

            with self.assertRaises(ValueError):
                export_cinematics.resolve_confined_cinematic_json(REPO_ROOT, "../evil")

            # 6. Live scrub + spline push over WebSocket
            client = iron_bastion_studio.get_client()
            client.host = "127.0.0.1"
            client.port = mock.port
            self.assertTrue(client.connect())
            scene.ib_cinema_live_scrub = True
            ops_cinematics._last_scrub_ts = 0.0
            scene.frame_set(45)
            bpy.ops.ib_studio.cinema_scrub_live()
            bpy.ops.ib_studio.cinema_push_spline_live()
            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                cur = [m for m in mock.received_messages if m.get("type") == "cinematic.scrub"]
                if len(cur) >= 2 and any(m["payload"].get("action") == "patch" for m in cur):
                    break
                iron_bastion_studio._timer_pump()
            scrub_msgs = [m for m in mock.received_messages if m.get("type") == "cinematic.scrub"]
            self.assertGreaterEqual(len(scrub_msgs), 2)
            self.assertIn("pose", scrub_msgs[0]["payload"])
            self.assertEqual(scrub_msgs[0]["payload"]["fps"], 60)
            self.assertTrue(any(m["payload"].get("action") == "patch" for m in scrub_msgs))

            # 7. Review fixes: N1 sector==0, N2 focal clamp 14..48, QW4 fast VSE sync, m9 zero .001 leaks,
            #    M4 SaveJson preserves SPRING_PROFILE & updates index.json, m13 spline keyframe t parity
            import shutil
            import tempfile
            from pathlib import Path

            saved_sec0 = scene.ib_cinema_sector
            saved_lens = cam.data.lens
            try:
                scene.ib_cinema_sector = 0
                cam.data.lens = 99.0
                bpy.context.view_layer.update()
                p0 = ops_cinematics.build_scrub_payload(scene)
                self.assertEqual(p0["sector"], 0)
                self.assertEqual(p0["pose"]["focalMm"], 48.0)
                cam.data.lens = 8.0
                bpy.context.view_layer.update()
                p1 = ops_cinematics.build_scrub_payload(scene)
                self.assertEqual(p1["pose"]["focalMm"], 14.0)
            finally:
                scene.ib_cinema_sector = saved_sec0
                cam.data.lens = saved_lens

            # Zero .001 action leaks across repeated loads
            for _ in range(2):
                ops_cinematics.load_cinematic_sequence(
                    bpy.context, "s1_boss_reveal", REPO_ROOT, load_stage=False, build_rigs=True, sync_audio=False
                )
            dup_actions = [a.name for a in bpy.data.actions if ".00" in a.name and a.name.startswith("IB_")]
            self.assertEqual(dup_actions, [], f"Unexpected duplicate actions: {dup_actions}")

            # VSE sync must not alter scene.frame_current
            scene.frame_set(37)
            self.assertEqual(bpy.ops.ib_studio.cinema_sync_vse_audio(), {"FINISHED"})
            self.assertEqual(scene.frame_current, 37)

            # m13: round-trip preserves original spline keyframe timestamps
            hero_base = export_cinematics.load_cinematic_json(REPO_ROOT, "s1_boss_reveal_hero_spline")
            ops_cinematics.load_cinematic_sequence(
                bpy.context, "s1_boss_reveal_hero_spline", REPO_ROOT, load_stage=False, build_rigs=False, sync_audio=False
            )
            hero_out = export_cinematics.sample_timeline_to_cinematic_doc(
                bpy.context, "s1_boss_reveal_hero_spline", base_doc=hero_base, force_spline=False
            )
            out_ts = [kf["t"] for kf in hero_out["keyframes"]]
            for base_kf in hero_base["keyframes"]:
                expected_t = round(round(base_kf["t"] * 60.0) / 60.0, 4)
                self.assertTrue(
                    any(abs(t - expected_t) <= 1e-3 for t in out_ts),
                    f"Missing rounded base keyframe t={expected_t} in {out_ts[:10]}",
                )

            # M4: IB_OT_CinemaSaveJson default preserves SPRING_PROFILE & updates index.json metadata
            with tempfile.TemporaryDirectory() as tmp:
                dst_dir = Path(tmp) / "assets" / "studio" / "cinematics"
                src_dir = Path(REPO_ROOT) / "assets" / "studio" / "cinematics"
                shutil.copytree(src_dir, dst_dir)
                orig_root = scene.ib_asset_repo_root
                try:
                    scene.ib_asset_repo_root = tmp
                    ops_cinematics.load_cinematic_sequence(
                        bpy.context, "s1_boss_reveal", tmp, load_stage=False, build_rigs=False, sync_audio=False
                    )
                    self.assertEqual(bpy.ops.ib_studio.cinema_save_json(), {"FINISHED"})
                    saved_spring = export_cinematics.load_cinematic_json(tmp, "s1_boss_reveal")
                    self.assertEqual(saved_spring["mode"], "SPRING_PROFILE")
                    self.assertIn("springProfile", saved_spring)
                    # Force spline conversion updates index.json entry mode
                    self.assertEqual(bpy.ops.ib_studio.cinema_save_json(convert_to_spline=True), {"FINISHED"})
                    idx_after = export_cinematics.load_cinematic_index(tmp)
                    entry = next(s for s in idx_after["sequences"] if s["id"] == "s1_boss_reveal")
                    self.assertEqual(entry["mode"], "SPLINE_KEYFRAMES")
                finally:
                    scene.ib_asset_repo_root = orig_root
        finally:
            mock.stop()
            iron_bastion_studio.unregister()
            bpy.ops.wm.read_factory_settings(use_empty=True)


class TestStudioUiSafeZones(unittest.TestCase):
    @staticmethod
    def _minimal_png_bytes():
        import zlib

        def _chunk(ctype, data):
            body = ctype + data
            return struct.pack("!I", len(data)) + body + struct.pack("!I", zlib.crc32(body) & 0xFFFFFFFF)

        ihdr = struct.pack("!IIBBBBB", 2, 2, 8, 6, 0, 0, 0)
        raw_rows = b"\x00" + b"\x38\xd6\xff\xff" * 2 + b"\x00" + b"\x00\x00\x00\x00" * 2
        idat = zlib.compress(raw_rows)
        return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")

    def test_01_safezones_16_9_and_20_9_and_clear(self):
        from iron_bastion_studio import gizmos_safezones

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        try:
            scene = bpy.context.scene
            scene.ib_asset_repo_root = REPO_ROOT

            scene.ib_ui_aspect_preset = "16:9"
            self.assertEqual(bpy.ops.ib_studio.ui_apply_safezones(), {"FINISHED"})
            self.assertEqual(scene.render.resolution_x, 1920)
            self.assertEqual(scene.render.resolution_y, 1080)
            col = bpy.data.collections.get(gizmos_safezones.SAFEZONE_COLLECTION_NAME)
            self.assertIsNotNone(col)
            self.assertGreaterEqual(len(col.objects), 10)
            cam = scene.camera
            self.assertIsNotNone(cam)
            for obj in col.objects:
                self.assertEqual(obj.parent, cam)
                self.assertTrue(obj.hide_render)
                self.assertTrue(obj.get("ib_safezone"))

            # Verify frustum plane calculation matches AUTO horizontal fit on 16:9
            pw, ph = gizmos_safezones.compute_frustum_plane_size(cam.data, 16.0 / 9.0, dist=1.2)
            self.assertGreater(pw, ph)
            self.assertAlmostEqual(pw / ph, 16.0 / 9.0, places=4)

            scene.ib_ui_aspect_preset = "20:9"
            self.assertEqual(bpy.ops.ib_studio.ui_apply_safezones(), {"FINISHED"})
            self.assertEqual(scene.render.resolution_x, 2400)
            self.assertEqual(scene.render.resolution_y, 1080)
            names = {o.name for o in bpy.data.collections[gizmos_safezones.SAFEZONE_COLLECTION_NAME].objects}
            self.assertIn("IB_SZ_touchLeft", names)
            self.assertIn("IB_SZ_touchRight", names)

            self.assertEqual(bpy.ops.ib_studio.ui_clear_safezones(), {"FINISHED"})
            self.assertIsNone(bpy.data.collections.get(gizmos_safezones.SAFEZONE_COLLECTION_NAME))
            self.assertFalse(scene.ib_ui_show_safezones)
        finally:
            iron_bastion_studio.unregister()

    def test_02_hud_backdrop_reload_and_confinement(self):
        import tempfile
        from iron_bastion_studio import gizmos_safezones

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        try:
            with tempfile.TemporaryDirectory() as tmp_root:
                live_dir = os.path.join(tmp_root, ".cache", "studio", "live")
                os.makedirs(live_dir, exist_ok=True)
                snap_path = os.path.join(live_dir, "hud_snapshot.png")
                with open(snap_path, "wb") as fh:
                    fh.write(self._minimal_png_bytes())

                ok, path1 = gizmos_safezones.apply_hud_backdrop(bpy.context, repo_root=tmp_root, alpha=0.65)
                self.assertTrue(ok)
                self.assertEqual(path1, os.path.realpath(snap_path))
                cam_data = bpy.context.scene.camera.data
                self.assertTrue(cam_data.show_background_images)
                slots = [
                    bg
                    for bg in cam_data.background_images
                    if bg.image and bg.image.name == gizmos_safezones.HUD_BACKDROP_IMAGE_NAME
                ]
                self.assertEqual(len(slots), 1)
                self.assertAlmostEqual(slots[0].alpha, 0.65, places=3)

                # Reload must reuse single image datablock and single slot
                img_count_before = len(bpy.data.images)
                ok2, _ = gizmos_safezones.apply_hud_backdrop(bpy.context, repo_root=tmp_root, alpha=0.45)
                self.assertTrue(ok2)
                self.assertEqual(len(bpy.data.images), img_count_before)
                slots_after = [
                    bg
                    for bg in cam_data.background_images
                    if bg.image and bg.image.name == gizmos_safezones.HUD_BACKDROP_IMAGE_NAME
                ]
                self.assertEqual(len(slots_after), 1)
                self.assertAlmostEqual(slots_after[0].alpha, 0.45, places=3)

                # Traversal & non-PNG rejection
                with self.assertRaises(ValueError):
                    gizmos_safezones.apply_hud_backdrop(bpy.context, repo_root=tmp_root, image_path="../outside.png")
                with self.assertRaises(ValueError):
                    gizmos_safezones.resolve_confined_live_png(tmp_root, "hud_snapshot.jpg")
                with self.assertRaises(ValueError):
                    gizmos_safezones.resolve_confined_ui_json(tmp_root, "../evil.json")

                gizmos_safezones.clear_hud_backdrop(bpy.context)
                self.assertEqual(len(cam_data.background_images), 0)
        finally:
            iron_bastion_studio.unregister()

    def test_03_ui_ws_operators_and_incoming_patch(self):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        server = MockWebSocketServer()
        server.start()
        try:
            scene = bpy.context.scene
            scene.ib_asset_repo_root = REPO_ROOT
            scene.ib_bridge_host = "127.0.0.1"
            scene.ib_bridge_port = server.port
            self.assertEqual(bpy.ops.ib_studio.connect(), {"FINISHED"})

            scene.ib_ui_aspect_preset = "16:9"
            self.assertEqual(bpy.ops.ib_studio.ui_request_hud_snapshot(), {"FINISHED"})

            scene.ib_ui_preview_state = "MOBILE"
            self.assertEqual(bpy.ops.ib_studio.ui_set_screen_state(), {"FINISHED"})
            self.assertEqual(scene.ib_ui_aspect_preset, "20:9")

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                ui_msgs = [m for m in server.received_messages if m.get("type") == "ui.patch"]
                scopes = [m.get("payload", {}).get("scope") for m in ui_msgs]
                if "hud_snapshot_request" in scopes and "state" in scopes:
                    break
                time.sleep(0.01)  # sleep-allow: blender-job-poll (yield CPU while awaiting mock WS message)
            ui_msgs = [m for m in server.received_messages if m.get("type") == "ui.patch"]
            scopes = [m.get("payload", {}).get("scope") for m in ui_msgs]
            self.assertIn("hud_snapshot_request", scopes)
            self.assertIn("state", scopes)
            state_msg = next(m for m in ui_msgs if m.get("payload", {}).get("scope") == "state")
            self.assertEqual(state_msg["payload"]["previewState"], "MOBILE")
            self.assertTrue(state_msg["payload"]["mobileViewport"])

            # Incoming ui.patch syncs state & aspect without re-entrant echo
            scene.ib_ui_show_safezones = True
            self.assertTrue(
                iron_bastion_studio.ops_ui.handle_incoming_ui_patch(
                    scene, {"scope": "state", "previewState": "BOSS"}, repo_root=REPO_ROOT
                )
            )
            self.assertEqual(scene.ib_ui_preview_state, "BOSS")
            self.assertEqual(scene.ib_ui_aspect_preset, "16:9")
            self.assertEqual(scene.render.resolution_x, 1920)
        finally:
            iron_bastion_studio.unregister()
            server.stop()

    def test_04_iso_ui_world_widgets_override_and_token_roundtrip(self):
        import tempfile
        from iron_bastion_studio import gizmos_safezones, ops_ui

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        try:
            scene = bpy.context.scene
            scene.ib_asset_repo_root = REPO_ROOT

            # 1. Stage ocean CORRIDOR -> Arwing z=6.5, vFOV ~61.93°, rails hidden
            info_ocean = gizmos_safezones.stage_iso_ui_world(
                bpy.context, repo_root=REPO_ROOT, biome_key="ocean", preview_state="CORRIDOR", activate_viewport=False
            )
            self.assertEqual(info_ocean["biomeKey"], "ocean")
            self.assertAlmostEqual(info_ocean["floorZ"], 0.0, places=3)
            self.assertAlmostEqual(info_ocean["fovDeg"], 61.93, places=1)
            self.assertFalse(info_ocean["bossSpawned"])
            arwing = bpy.data.objects.get("IB_Labo_Arwing")
            self.assertIsNotNone(arwing)
            self.assertAlmostEqual(arwing.location.z, 6.5, places=3)
            rails = bpy.data.objects.get("IB_Corridor_Rails")
            if rails is not None:
                self.assertTrue(rails.hide_viewport)
                self.assertTrue(rails.hide_render)

            # 2. Stage amazon CORRIDOR -> floorZ=14.0, Arwing z=20.5
            info_amz = gizmos_safezones.stage_iso_ui_world(
                bpy.context, repo_root=REPO_ROOT, biome_key="amazon", preview_state="CORRIDOR", activate_viewport=False
            )
            self.assertEqual(info_amz["biomeKey"], "amazon")
            self.assertAlmostEqual(info_amz["floorZ"], 14.0, places=3)
            arwing_amz = bpy.data.objects.get("IB_Labo_Arwing")
            self.assertIsNotNone(arwing_amz)
            self.assertAlmostEqual(arwing_amz.location.z, 20.5, places=3)

            # 3. Stage ocean BOSS -> spawns IB_UI_Stage_Boss, then CORRIDOR removes it
            info_boss = gizmos_safezones.stage_iso_ui_world(
                bpy.context, repo_root=REPO_ROOT, biome_key="ocean", preview_state="BOSS", activate_viewport=False
            )
            self.assertTrue(info_boss["bossSpawned"])
            self.assertIsNotNone(bpy.data.objects.get(gizmos_safezones.UI_BOSS_OBJ_NAME))
            info_corr = gizmos_safezones.stage_iso_ui_world(
                bpy.context, repo_root=REPO_ROOT, biome_key="ocean", preview_state="CORRIDOR", activate_viewport=False
            )
            self.assertFalse(info_corr["bossSpawned"])
            self.assertIsNone(bpy.data.objects.get(gizmos_safezones.UI_BOSS_OBJ_NAME))

            # 4. widgets_override produces exact 1:1 wireframe zone count (Frame + Action + Title + 1 widget)
            ov = {"vitals": {"x": 0.05, "y": 0.05, "w": 0.2, "h": 0.1, "color": "#52e5ff", "visible": True}}
            sz = gizmos_safezones.apply_safezones(
                bpy.context, aspect_preset="16:9", repo_root=REPO_ROOT, widgets_override=ov, visible=True
            )
            self.assertEqual(sz["zoneCount"], 4)
            self.assertIsNotNone(bpy.data.objects.get("IB_SZ_vitals"))

            # 5. Theme & HUD JSON round-trip via COLOR_GAMMA exact sRGB mapping
            self.assertTrue(ops_ui.load_ui_jsons_into_scene(scene, REPO_ROOT))
            tokens = ops_ui.collect_theme_tokens_from_scene(scene)
            self.assertEqual(tokens["--cyan"], "#38d6ff")
            hud_vars = ops_ui.collect_hud_vars_from_scene(scene)
            self.assertEqual(hud_vars["--hud-pad-x"], "20px")
            self.assertEqual(hud_vars["--banner-top"], "98px")

            # 6. Incoming hud_snapshot_ready caches measuredWidgets + updates WCAG summary
            with tempfile.TemporaryDirectory() as tmp_root:
                live_dir = os.path.join(tmp_root, ".cache", "studio", "live")
                os.makedirs(live_dir, exist_ok=True)
                with open(os.path.join(live_dir, "hud_snapshot.png"), "wb") as fh:
                    fh.write(self._minimal_png_bytes())
                scene.ib_ui_show_safezones = True
                ok = ops_ui.handle_incoming_ui_patch(
                    scene,
                    {
                        "scope": "hud_snapshot_ready",
                        "aspectPreset": "16:9",
                        "rev": 7,
                        "wcagWorstRatio": 5.84,
                        "wcagPassAA": True,
                        "measuredWidgets": ov,
                    },
                    repo_root=tmp_root,
                )
                self.assertTrue(ok)
                self.assertTrue(scene.ib_ui_wcag_pass)
                self.assertIn("5.84:1", scene.ib_ui_wcag_summary)
                self.assertEqual(len(bpy.data.collections[gizmos_safezones.SAFEZONE_COLLECTION_NAME].objects), 4)
                self.assertEqual(ops_ui._latest_measured_widgets.get("16:9"), ov)
        finally:
            iron_bastion_studio.unregister()
            self.assertFalse(bpy.app.timers.is_registered(ops_ui._debounced_render_timer))
            self.assertFalse(bpy.app.timers.is_registered(ops_ui._apply_bg_render_timer))
            self.assertEqual(ops_ui._latest_measured_widgets, {})

    def test_05_invalidate_bg_render_drops_inflight_worker_result(self):
        from unittest.mock import patch
        from iron_bastion_studio import ops_ui

        bpy.ops.wm.read_factory_settings(use_empty=True)
        iron_bastion_studio.register()
        try:
            started = threading.Event()
            release = threading.Event()

            def _slow_bridge(*_args, **_kwargs):
                started.set()
                release.wait(timeout=2.0)
                return 200, {"aspectPreset": "16:9", "rev": 99}

            with ops_ui._bg_queue_lock:
                ops_ui._active_render_gen = 1
                ops_ui._bg_render_queue.clear()

            with patch.object(ops_ui, "_bridge_http_json_raw", side_effect=_slow_bridge):
                worker = threading.Thread(
                    target=ops_ui._run_bg_render_worker,
                    args=(1, 4174, "tok", REPO_ROOT, {"previewState": "CORRIDOR"}),
                    daemon=True,
                )
                worker.start()
                self.assertTrue(started.wait(timeout=2.0))
                ops_ui._invalidate_bg_render()
                release.set()
                worker.join(timeout=2.0)

            with ops_ui._bg_queue_lock:
                self.assertEqual(ops_ui._active_render_gen, 0)
                self.assertEqual(ops_ui._bg_render_queue, [])
        finally:
            iron_bastion_studio.unregister()


if __name__ == "__main__":
    loader = unittest.defaultTestLoader
    suite = unittest.TestSuite(
        [
            loader.loadTestsFromTestCase(TestAddonSuite),
            loader.loadTestsFromTestCase(TestStudioUiSafeZones),
        ]
    )
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
