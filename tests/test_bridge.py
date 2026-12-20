"""Offline contract tests for the Mijia bridge. No real account is used."""
from __future__ import annotations

import copy
import importlib.util
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from mijiaAPI import apis as mijia_apis

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("dsh_mijia_bridge", ROOT / "bridge" / "mijia_bridge.py")
bridge_mod = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(bridge_mod)


FAKE_AUTH = {
    "ua": "fake-agent",
    "ssecurity": "fake-ssecurity",
    "userId": "1000001",
    "cUserId": "fake-cuser",
    "serviceToken": "fake-service-token",
    "passToken": "fake-pass",
}

LIGHT_SPEC = {
    "version": 2,
    "name": "测试灯",
    "spec_type": "urn:test:light",
    "properties": [
        {"name": "on", "description": "开关", "type": "bool", "rw": "rw", "range": None, "value-list": None, "method": {"siid": 2, "piid": 1}},
        {"name": "brightness", "description": "亮度", "type": "int", "rw": "rw", "range": [1, 100, 1], "value-list": None, "method": {"siid": 2, "piid": 2}},
        {"name": "color-temp", "description": "色温", "type": "int", "rw": "rw", "range": [2700, 6500, 100], "value-list": None, "method": {"siid": 2, "piid": 3}},
        {"name": "mode", "description": "模式", "type": "string", "rw": "rw", "range": None, "value-list": [{"value": "day", "description": "日光"}, {"value": "night", "description": "夜灯"}], "method": {"siid": 2, "piid": 4}},
        {"name": "ratio", "description": "比例", "type": "float", "rw": "rw", "range": [0, 1, 0.1], "value-list": None, "method": {"siid": 2, "piid": 5}},
        {"name": "shade", "description": "只读状态", "type": "int", "rw": "r", "range": None, "value-list": None, "method": {"siid": 2, "piid": 6}},
        {"name": "write-only", "description": "只写", "type": "int", "rw": "w", "range": None, "value-list": None, "method": {"siid": 2, "piid": 7}},
    ],
    "actions": [
        {"name": "toggle", "description": "切换", "method": {"siid": 2, "aiid": 1}},
        {"name": "feed", "description": "喂食份数", "method": {"siid": 3, "aiid": 2}},
    ],
}


def _raw_device(did, name, home_id, spec_type="urn:test:light", online=True, model="test.light.v1"):
    return {"did": did, "name": name, "home_id": home_id, "spec_type": spec_type, "model": model, "isOnline": online, "token": "secret-device-token"}


class FakeAPI:
    def __init__(self, auth=None):
        self.auth_data = copy.deepcopy(auth or {})
        self._dsh_dirty = False
        self.homes = [
            {
                "id": "h1", "name": "温馨之家", "uid": 1, "address": "不应输出的地址", "latitude": 30.1,
                "roomlist": [
                    {"id": "r1", "name": "客厅", "dids": ["d-light", "d-lamp"]},
                    {"id": "r2", "name": "卧室", "dids": ["d-ac"]},
                ],
            },
            {"id": "h2", "name": "工作室", "uid": 1, "roomlist": [{"id": "r3", "name": "书房", "dids": ["d-lamp2"]}]},
        ]
        self.owned = {
            "h1": [_raw_device("d-light", "客厅吸顶灯", "h1"), _raw_device("d-lamp", "氛围灯", "h1"), _raw_device("d-ac", "卧室空调", "h1", "urn:test:air-conditioner", online=False)],
            "h2": [_raw_device("d-lamp2", "氛围灯", "h2", model="test.lamp.v2")],
        }
        self.shared = [_raw_device("d-shared", "共享台灯", "shared")]
        self.props = {
            ("d-light", 2, 1): True, ("d-light", 2, 2): 80, ("d-light", 2, 3): 4000,
            ("d-light", 2, 4): "day", ("d-light", 2, 5): 0.5, ("d-light", 2, 6): 1,
        }
        self.set_calls = []
        self.action_calls = []
        self.run_scene_calls = []
        self.get_homes_calls = 0
        self.get_devices_calls = 0
        self.set_override = None
        self.get_override = None
        self.action_override = None
        self.scene_enabled = {"s1": True, "s2": True, "s3": True, "s4": True}
        self.scene_errors = set()
        self.run_scene_result = True
        self.mark_dirty_on_homes = False
        self.available = True
        self.available_checks = 0

    def get_homes_list(self):
        self.get_homes_calls += 1
        if self.mark_dirty_on_homes:
            self._dsh_dirty = True
            self.auth_data["serviceToken"] = "rotated-service-token"
        return copy.deepcopy(self.homes)

    def get_devices_list(self, home_id=None):
        self.get_devices_calls += 1
        return copy.deepcopy(self.owned.get(str(home_id), []))

    def get_shared_devices_list(self):
        return copy.deepcopy(self.shared)

    def get_devices_prop(self, data):
        if self.get_override:
            return self.get_override(data)
        key = (data["did"], data["siid"], data["piid"])
        if key not in self.props:
            return {"did": data["did"], "siid": data["siid"], "piid": data["piid"], "code": -400000000, "message": "未找到属性"}
        return {"did": data["did"], "siid": data["siid"], "piid": data["piid"], "code": 0, "value": self.props[key]}

    def set_devices_prop(self, data):
        self.set_calls.append(copy.deepcopy(data))
        if self.set_override:
            return self.set_override(data)
        self.props[(data["did"], data["siid"], data["piid"])] = data["value"]
        return {"did": data["did"], "siid": data["siid"], "piid": data["piid"], "code": 0, "message": "成功"}

    def run_action(self, data):
        self.action_calls.append(copy.deepcopy(data))
        if self.action_override:
            return self.action_override(data)
        return {"did": data["did"], "siid": data["siid"], "aiid": data["aiid"], "code": 0, "message": "成功"}

    def get_scenes_list(self, home_id=None):
        if home_id in self.scene_errors:
            raise RuntimeError("scene endpoint unavailable")
        if home_id == "h1":
            return [
                {"scene_id": "s1", "name": "回家模式", "home_id": "h1", "enabled": True},
                {"scene_id": "s2", "name": "起床模式", "home_id": "h1", "enabled": True},
            ]
        if home_id == "h2":
            return [
                {"scene_id": "s3", "name": "起床模式", "home_id": "h2", "enabled": True},
                {"scene_id": "s4", "name": "离家模式", "home_id": "h2", "enabled": True},
            ]
        return []

    def run_scene(self, scene_id, home_id):
        self.run_scene_calls.append((scene_id, home_id))
        return self.run_scene_result


class BridgeCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.api = FakeAPI(FAKE_AUTH)
        self.bridge = bridge_mod.MijiaBridge(api_factory=lambda auth: self.api, cache_dir=self.tmp.name)
        init = self.bridge.op_init({"auth": FAKE_AUTH})
        self.assertEqual(init["state"], "unchecked")
        self.spec_patch = patch.object(bridge_mod, "get_device_info", side_effect=self._spec)
        self.spec_patch.start()
        self.addCleanup(self.spec_patch.stop)

    def _spec(self, spec_type, cache_path=None):
        if spec_type == "urn:test:light":
            return copy.deepcopy(LIGHT_SPEC)
        raise bridge_mod.GetDeviceInfoError(spec_type)

    def call(self, op, params=None):
        return self.bridge.dispatch({"id": 1, "op": op, "params": params or {}})

    def ok(self, op, params=None):
        frame = self.call(op, params)
        self.assertTrue(frame.get("ok"), frame)
        return frame["result"]

    def err(self, op, params=None, code=None):
        frame = self.call(op, params)
        self.assertFalse(frame.get("ok"), frame)
        if code:
            self.assertEqual(frame["error"]["code"], code, frame)
        return frame["error"]


class InventoryTests(BridgeCase):
    def test_list_homes_normalizes_without_sensitive_fields(self):
        result = self.ok("list_homes")
        self.assertEqual(result["total"], 2)
        h1 = result["homes"][0]
        self.assertEqual(h1["id"], "h1")
        self.assertEqual(h1["device_count"], 3)
        self.assertEqual(h1["rooms"], [{"id": "r1", "name": "客厅", "device_count": 2}, {"id": "r2", "name": "卧室", "device_count": 1}])
        text = json.dumps(result, ensure_ascii=False)
        for secret in ("不应输出的地址", "latitude", "uid"):
            self.assertNotIn(secret, text)

    def test_list_devices_maps_rooms_and_shared(self):
        result = self.ok("list_devices")
        self.assertEqual(result["total"], 5)
        by_did = {d["did"]: d for d in result["devices"]}
        self.assertEqual(by_did["d-light"]["room_name"], "客厅")
        self.assertEqual(by_did["d-light"]["home_name"], "温馨之家")
        self.assertTrue(by_did["d-light"]["online"])
        self.assertFalse(by_did["d-ac"]["online"])
        self.assertEqual(by_did["d-shared"]["home_name"], "共享设备")
        self.assertIsNone(by_did["d-shared"]["room_name"])
        self.assertTrue(by_did["d-shared"]["shared"])
        self.assertNotIn("secret-device-token", json.dumps(result))
        # One homes request + one device request per owned home.
        self.assertEqual(self.api.get_homes_calls, 1)
        self.assertEqual(self.api.get_devices_calls, 2)

    def test_filters_and_pagination(self):
        self.assertEqual([d["did"] for d in self.ok("list_devices", {"home": "温馨之家", "room": "客厅"})["devices"]], ["d-light", "d-lamp"])
        self.assertEqual([d["did"] for d in self.ok("list_devices", {"room": "r3"})["devices"]], ["d-lamp2"])
        self.assertEqual([d["did"] for d in self.ok("list_devices", {"online_only": True, "home": "h1"})["devices"]], ["d-light", "d-lamp"])
        self.assertEqual([d["did"] for d in self.ok("list_devices", {"home": "shared"})["devices"]], ["d-shared"])
        one = self.ok("list_devices", {"limit": 1})
        self.assertEqual(one["returned"], 1)
        self.assertTrue(one["truncated"])
        self.assertEqual(one["total"], 5)
        found = self.ok("list_devices", {"query": "台灯"})
        self.assertEqual([d["did"] for d in found["devices"]], ["d-shared"])
        self.err("list_devices", {"home": "不存在"}, "HOME_NOT_FOUND")
        self.err("list_devices", {"room": "不存在"}, "ROOM_NOT_FOUND")

    def test_device_resolution_ambiguity(self):
        self.err("get_device_spec", {"device": "氛围灯"}, "AMBIGUOUS_DEVICE")
        one = self.ok("get_device_spec", {"device": "氛围灯", "home": "h2"})
        self.assertEqual(one["device"]["did"], "d-lamp2")
        by_did = self.ok("get_device_spec", {"device": "d-lamp"})
        self.assertEqual(by_did["device"]["did"], "d-lamp")
        self.err("get_device_spec", {"device": "不存在的灯"}, "DEVICE_NOT_FOUND")
        self.err("get_device_spec", {"device": "客厅吸顶灯", "home": "工作室"}, "DEVICE_NOT_FOUND")


class SpecAndStateTests(BridgeCase):
    def test_spec_is_normalized(self):
        result = self.ok("get_device_spec", {"device": "客厅吸顶灯"})
        props = {p["name"]: p for p in result["properties"]}
        self.assertEqual(props["on"]["type"], "bool")
        self.assertEqual(props["on"]["access"], "rw")
        self.assertEqual(props["on"]["siid"], 2)
        self.assertEqual(props["on"]["piid"], 1)
        self.assertEqual(props["brightness"]["range"], [1, 100, 1])
        self.assertEqual(props["mode"]["values"], [{"value": "day", "description": "日光"}, {"value": "night", "description": "夜灯"}])
        self.assertEqual([a["name"] for a in result["actions"]], ["toggle", "feed"])
        self.assertEqual(result["actions"][1]["aiid"], 2)

    def test_spec_missing_or_unavailable(self):
        self.err("get_device_spec", {"device": "卧室空调"}, "SPEC_UNAVAILABLE")

    def test_read_state_selected_and_all(self):
        result = self.ok("get_device_state", {"device": "d-light", "properties": ["on", "brightness"]})
        self.assertEqual(result["count"], 2)
        self.assertEqual(result["results"], [{"property": "on", "ok": True, "value": True}, {"property": "brightness", "ok": True, "value": 80}])
        # Underscore spelling is an alias for hyphenated spec names.
        alias = self.ok("get_device_state", {"device": "d-light", "properties": ["color_temp"]})
        self.assertEqual(alias["results"][0]["value"], 4000)
        every = self.ok("get_device_state", {"device": "d-light"})
        names = [r["property"] for r in every["results"]]
        self.assertEqual(names, ["on", "brightness", "color-temp", "mode", "ratio", "shade"])
        self.assertNotIn("write-only", names)

    def test_read_state_errors(self):
        self.err("get_device_state", {"device": "d-light", "properties": ["write-only"]}, "PROPERTY_NOT_READABLE")
        self.err("get_device_state", {"device": "d-light", "properties": ["nope"]}, "PROPERTY_NOT_FOUND")
        self.err("get_device_state", {"device": "d-light", "properties": []}, "INVALID_ARGUMENT")

    def test_read_device_failure_is_per_property(self):
        self.api.get_override = lambda data: {"code": -704042001, "message": "设备不在线"} if data["piid"] == 2 else {
            "code": 0, "value": self.api.props[(data["did"], data["siid"], data["piid"])]
        }
        result = self.ok("get_device_state", {"device": "d-light", "properties": ["on", "brightness"]})
        self.assertTrue(result["results"][0]["ok"])
        self.assertFalse(result["results"][1]["ok"])
        self.assertEqual(result["results"][1]["code"], -704042001)


class WriteTests(BridgeCase):
    def test_set_boolean_and_type_coercion(self):
        r = self.ok("set_device_state", {"device": "客厅吸顶灯", "property": "on", "value": False})
        self.assertTrue(r["confirmed"])
        self.assertIs(r["value"], False)
        self.assertIs(self.api.props[("d-light", 2, 1)], False)
        self.ok("set_device_state", {"device": "d-light", "property": "on", "value": "0"})
        self.assertIs(self.api.props[("d-light", 2, 1)], False)
        self.ok("set_device_state", {"device": "d-light", "property": "on", "value": 1})
        self.assertIs(self.api.props[("d-light", 2, 1)], True)
        self.err("set_device_state", {"device": "d-light", "property": "on", "value": "maybe"}, "INVALID_VALUE")

    def test_set_numeric_range_step_and_types(self):
        r = self.ok("set_device_state", {"device": "d-light", "property": "brightness", "value": 45})
        self.assertEqual(r["value"], 45)
        self.assertEqual(self.api.set_calls[-1], {"did": "d-light", "siid": 2, "piid": 2, "value": 45})
        self.err("set_device_state", {"device": "d-light", "property": "brightness", "value": 0}, "VALUE_OUT_OF_RANGE")
        self.err("set_device_state", {"device": "d-light", "property": "brightness", "value": 101}, "VALUE_OUT_OF_RANGE")
        self.err("set_device_state", {"device": "d-light", "property": "brightness", "value": "50"}, "INVALID_VALUE")
        self.err("set_device_state", {"device": "d-light", "property": "brightness", "value": True}, "INVALID_VALUE")
        self.err("set_device_state", {"device": "d-light", "property": "color-temp", "value": 2750}, "VALUE_OUT_OF_RANGE")
        self.assertEqual(self.api.set_calls.__len__(), 1)
        self.ok("set_device_state", {"device": "d-light", "property": "color-temp", "value": 2800})
        self.ok("set_device_state", {"device": "d-light", "property": "ratio", "value": 0.3})
        self.err("set_device_state", {"device": "d-light", "property": "ratio", "value": 0.35}, "VALUE_OUT_OF_RANGE")
        self.err("set_device_state", {"device": "d-light", "property": "ratio", "value": float("nan")}, "INVALID_VALUE")

    def test_set_enum_and_permissions(self):
        self.err("set_device_state", {"device": "d-light", "property": "mode", "value": "invalid"}, "VALUE_NOT_ALLOWED")
        self.ok("set_device_state", {"device": "d-light", "property": "mode", "value": "night"})
        self.err("set_device_state", {"device": "d-light", "property": "shade", "value": 2}, "PROPERTY_NOT_WRITABLE")
        self.err("set_device_state", {"device": "d-light", "property": "missing", "value": 2}, "PROPERTY_NOT_FOUND")
        self.err("set_device_state", {"device": "d-light", "property": "on"}, "INVALID_ARGUMENT")

    def test_set_received_unconfirmed_and_rejection(self):
        self.api.set_override = lambda data: {"did": data["did"], "code": 1, "message": "成功"}
        r = self.ok("set_device_state", {"device": "d-light", "property": "on", "value": True})
        self.assertFalse(r["confirmed"])
        self.assertEqual(r["code"], 1)
        self.assertIn("warning", r)
        self.api.set_override = lambda data: {"did": data["did"], "code": -704220043, "message": "设备拒绝"}
        self.err("set_device_state", {"device": "d-light", "property": "on", "value": True}, "DEVICE_REJECTED")

    def test_set_auth_expired_marks_bridge(self):
        def fail(data):
            raise bridge_mod.LoginError(-1, "刷新Token失败")
        self.api.set_override = fail
        self.err("set_device_state", {"device": "d-light", "property": "on", "value": True}, "AUTH_EXPIRED")
        self.assertEqual(self.bridge._state, "needs_login")

    def test_action_with_and_without_args(self):
        r = self.ok("run_action", {"device": "d-light", "action": "toggle"})
        self.assertTrue(r["confirmed"])
        self.assertNotIn("value", self.api.action_calls[-1])
        r = self.ok("run_action", {"device": "d-light", "action": "feed", "args": [2]})
        self.assertEqual(self.api.action_calls[-1]["value"], [2])
        self.assertEqual(r["args"], [2])
        self.err("run_action", {"device": "d-light", "action": "feed", "args": 2}, "INVALID_ARGUMENT")
        self.err("run_action", {"device": "d-light", "action": "nope"}, "ACTION_NOT_FOUND")
        self.api.action_override = lambda data: {"code": 1, "message": "成功"}
        r = self.ok("run_action", {"device": "d-light", "action": "toggle"})
        self.assertFalse(r["confirmed"])
        self.assertIn("warning", r)
        self.api.action_override = lambda data: {"code": -704220043, "message": "设备拒绝"}
        self.err("run_action", {"device": "d-light", "action": "toggle"}, "ACTION_REJECTED")


class SceneTests(BridgeCase):
    def test_list_scenes(self):
        result = self.ok("list_scenes")
        self.assertEqual(result["total"], 4)
        self.assertEqual(result["scenes"][0], {"scene_id": "s1", "name": "回家模式", "home_id": "h1", "home_name": "温馨之家", "enabled": True})
        only = self.ok("list_scenes", {"home": "h2"})
        self.assertEqual([s["scene_id"] for s in only["scenes"]], ["s3", "s4"])
        self.err("list_scenes", {"home": "shared"}, "HOME_NOT_FOUND")

    def test_list_scenes_partial_failure(self):
        self.api.scene_errors.add("h2")
        result = self.ok("list_scenes")
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["warnings"][0]["home_id"], "h2")
        self.api.scene_errors.add("h1")
        self.err("list_scenes", {}, "SCENES_UNAVAILABLE")

    def test_run_scene_by_name_id_and_ambiguity(self):
        r = self.ok("run_scene", {"scene": "回家模式"})
        self.assertTrue(r["executed"])
        self.assertEqual(self.api.run_scene_calls[-1], ("s1", "h1"))
        self.ok("run_scene", {"scene": "s4"})
        self.assertEqual(self.api.run_scene_calls[-1], ("s4", "h2"))
        self.ok("run_scene", {"scene": "起床模式", "home": "工作室"})
        self.assertEqual(self.api.run_scene_calls[-1], ("s3", "h2"))
        self.err("run_scene", {"scene": "起床模式"}, "AMBIGUOUS_SCENE")
        self.err("run_scene", {"scene": "不存在"}, "SCENE_NOT_FOUND")
        self.api.run_scene_result = False
        self.err("run_scene", {"scene": "离家模式"}, "SCENE_FAILED")


class AuthTests(BridgeCase):
    def test_not_configured_and_logout(self):
        bridge = bridge_mod.MijiaBridge(api_factory=lambda auth: self.api, cache_dir=self.tmp.name)
        self.assertEqual(bridge.op_status({})["state"], "not_configured")
        self.assertEqual(bridge.dispatch({"op": "list_homes"})["error"]["code"], "NOT_CONFIGURED")
        out = bridge.dispatch({"op": "logout"})
        self.assertTrue(out["ok"])
        self.assertEqual(out["result"]["state"], "not_configured")

    def test_dirty_auth_is_exported_once(self):
        self.api.mark_dirty_on_homes = True
        frame = self.call("list_homes")
        self.assertTrue(frame["ok"])
        self.assertIs(frame.get("auth_changed"), True)
        exported = self.ok("export_auth")
        self.assertEqual(exported["auth"]["serviceToken"], "rotated-service-token")
        self.api.mark_dirty_on_homes = False
        self.assertIsNone(self.ok("list_homes").get("auth_changed"))

    def test_connection_states(self):
        self.api.mark_dirty_on_homes = False
        self.api.available = True
        result = self.ok("status")
        self.assertEqual(result["state"], "connected")
        self.assertTrue(result["authenticated"])
        self.assertFalse(result["login_required"])
        self.assertNotIn("auth", result)

        bridge = bridge_mod.MijiaBridge(api_factory=lambda auth: self.api, cache_dir=self.tmp.name)
        bridge.op_init({"auth": {"ua": "x"}})
        result = bridge.op_status({})
        self.assertEqual(result["state"], "needs_login")

    def test_unreachable_on_network_error(self):
        class NetworkError(Exception):
            pass

        def unavailable():
            raise NetworkError("连接超时")

        self.api.available = False
        self.api._refresh_token = unavailable
        self.bridge.op_init({"auth": FAKE_AUTH})
        result = self.ok("status")
        self.assertEqual(result["state"], "unreachable")
        self.assertEqual(result["detail"], "连接超时")


class LoginTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.release = threading.Event()
        self.fail_with = None
        self.login_calls = []
        self.login_auth = dict(FAKE_AUTH, serviceToken="fresh-service-token", saveTime=123)

        class LoginAPI:
            def __init__(self, auth):
                self.auth_data = copy.deepcopy(auth)
                self._dsh_dirty = False
                self.available = True
                login_calls = outer.login_calls

                def wait(data):
                    login_calls.append(copy.deepcopy(data))
                    outer.release.wait(timeout=3)
                    if outer.fail_with is not None:
                        raise outer.fail_with
                    self._dsh_dirty = True
                    self.auth_data = copy.deepcopy(outer.login_auth)
                    return self.auth_data

                self._complete_qr_login = wait

            def _get_qr_login_data(self):
                return {"loginUrl": "https://example.invalid/login?private=lp-url", "qr": "https://example.invalid/qr.png", "lp": "https://example.invalid/long-poll?private=secret"}

        outer = self
        self.api = LoginAPI({})
        self.bridge = bridge_mod.MijiaBridge(api_factory=lambda auth: self.api, cache_dir=self.tmp.name)
        self.bridge.op_init({})

    def test_qr_pending_then_connected_exports_auth(self):
        start = self.bridge.dispatch({"id": 1, "op": "login_start", "params": {}})
        self.assertTrue(start["ok"], start)
        result = start["result"]
        self.assertEqual(result["state"], "pending")
        self.assertTrue(Path(result["qr_path"]).is_file())
        self.assertGreater(Path(result["qr_path"]).stat().st_size, 100)
        self.assertEqual(result["qr_url"], "https://example.invalid/qr.png")
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("auth", result)
        again = self.bridge.op_login_start({})
        self.assertEqual(again["qr_path"], result["qr_path"])
        self.assertEqual(len(self.login_calls), 1)
        self.assertEqual(self.login_calls[0], {"lp": "https://example.invalid/long-poll?private=secret"})
        pending = self.bridge.dispatch({"id": 2, "op": "status", "params": {"wait_seconds": 0}})
        self.assertEqual(pending["result"]["state"], "pending")
        self.release.set()
        status = self.bridge.dispatch({"id": 3, "op": "status", "params": {"wait_seconds": 2}})
        self.assertTrue(status["ok"], status)
        self.assertEqual(status["result"]["state"], "connected")
        self.assertIs(status.get("auth_changed"), True)
        self.assertNotIn("fresh-service-token", json.dumps(status["result"]))
        exported = self.bridge.dispatch({"id": 4, "op": "export_auth", "params": {}})
        self.assertEqual(exported["result"]["auth"]["serviceToken"], "fresh-service-token")
        self.assertIsNone(self.bridge.dispatch({"op": "status"}).get("auth_changed"))

    def test_qr_timeout_reports_needs_login(self):
        self.fail_with = bridge_mod.LoginError(-1, "超时，请重试")
        start = self.bridge.op_login_start({})
        self.assertEqual(start["state"], "pending")
        self.release.set()
        deadline = time.time() + 3
        while self.bridge._login_alive() and time.time() < deadline:
            time.sleep(0.01)
        result = self.bridge.op_status({})
        self.assertEqual(result["state"], "needs_login")
        self.assertTrue(result["login_required"])
        self.assertIn("超时", result["detail"])

    def test_logout_invalidates_inflight_login(self):
        start = self.bridge.op_login_start({})
        self.assertEqual(start["state"], "pending")
        out = self.bridge.op_logout({})
        self.assertEqual(out["state"], "not_configured")
        self.assertFalse(Path(start["qr_path"]).exists())
        self.release.set()
        time.sleep(0.05)
        self.assertEqual(self.bridge.op_status({})["state"], "not_configured")
        self.assertIsNone(self.bridge._api)

    def test_cancel_invalidates_inflight_login_without_credentials(self):
        start = self.bridge.op_login_start({})
        self.assertEqual(start["state"], "pending")
        result = self.bridge.op_login_cancel({})
        self.assertEqual(result["state"], "not_configured")
        self.assertFalse(Path(start["qr_path"]).exists())
        self.release.set()
        time.sleep(0.05)
        self.assertEqual(self.bridge.op_status({})["state"], "not_configured")
        self.assertIsNone(self.bridge._api)


class MemoryAPITests(unittest.TestCase):
    def test_empty_auth_can_start_qr_login(self):
        """A first login must construct its API without existing cookies."""
        with tempfile.TemporaryDirectory() as tmp:
            api = bridge_mod.MemoryMijiaAPI({}, tmp)
            self.assertFalse(api._dsh_dirty)
            self.assertFalse(hasattr(api, "session"))
            self.assertEqual(list(Path(tmp).iterdir()), [])
            qr_data = {"qr": "https://example.invalid/qr.png", "lp": "https://example.invalid/poll"}
            with patch.object(api, "_get_location", return_value={"code": 1, "location": "https://example.invalid/login-url"}), \
                    patch.object(mijia_apis.requests, "get", return_value=object()) as get, \
                    patch.object(api, "_handle_ret", return_value=qr_data):
                self.assertIs(api._get_qr_login_data(), qr_data)
                get.assert_called_once()
                self.assertTrue(get.call_args.args[0].startswith(api.login_url))

    def test_incomplete_auth_does_not_initialize_a_session(self):
        with tempfile.TemporaryDirectory() as tmp:
            for auth in ({"cUserId": ""}, {"serviceToken": "fake-service-token"}, {"cUserId": "fake-cuser"}):
                api = bridge_mod.MemoryMijiaAPI(auth, tmp)
                self.assertFalse(hasattr(api, "session"), auth)
                self.assertFalse(api._dsh_dirty)

    def test_memory_api_never_writes_auth_and_flags_dirty(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = bridge_mod.MemoryMijiaAPI(FAKE_AUTH, tmp)
            self.assertIn("cUserId=fake-cuser", api.session.headers["Cookie"])
            self.assertIn("serviceToken=fake-service-token", api.session.headers["Cookie"])
            self.assertFalse(Path(tmp, ".memory-only-auth").exists())
            api.auth_data["serviceToken"] = "new"
            api._save_auth_data()
            self.assertTrue(api._dsh_dirty)
            self.assertIn("saveTime", api.auth_data)
            self.assertFalse(Path(tmp, ".memory-only-auth").exists())
            self.assertEqual(list(Path(tmp).iterdir()), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
