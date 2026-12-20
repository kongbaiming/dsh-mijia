#!/usr/bin/env python3
"""DSH Mijia bridge.

The bridge keeps the Xiaomi session in memory and speaks newline-delimited JSON
over stdin/stdout. Credentials are persisted by DSH in the main process, never
by this process. stdout is reserved for protocol frames.
"""
from __future__ import annotations

import copy
import json
import logging
import math
import os
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

try:
    import qrcode
    from mijiaAPI import APIError, LoginError, get_device_info, mijiaAPI
    from mijiaAPI.errors import GetDeviceInfoError
except Exception as exc:  # pragma: no cover - exercised by the subprocess smoke test
    print(json.dumps({"event": "fatal", "message": f"依赖导入失败: {exc}"}, ensure_ascii=False), flush=True)
    raise SystemExit(2)


VERSION = "0.1.0"
BRIDGE_VERSION = 1
REQUIRED_AUTH_KEYS = ("ua", "ssecurity", "userId", "cUserId", "serviceToken")
QR_TTL_SECONDS = 120
logger = logging.getLogger("dsh-mijia")


class BridgeError(Exception):
    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


def _text(value: Any) -> str:
    return "" if value is None else str(value)


def _key(value: Any) -> str:
    return _text(value).strip().casefold()


def _safe_error(exc: BaseException) -> str:
    """Produce a short user-facing error without cookies or tracebacks."""
    if isinstance(exc, (LoginError, APIError)):
        code = getattr(exc, "args", (None,))[0] if getattr(exc, "args", None) else None
        message = getattr(exc, "args", (None, None))[1] if len(getattr(exc, "args", ())) > 1 else ""
        text = _text(message).strip()[:240]
        return f"{exc.__class__.__name__}({code}): {text}" if text else f"{exc.__class__.__name__}({code})"
    if isinstance(exc, GetDeviceInfoError):
        return "无法从 miot-spec.org 获取设备规格，请稍后重试"
    text = _text(exc).strip()
    return text[:240] if text else exc.__class__.__name__


class MemoryMijiaAPI(mijiaAPI):
    """mijiaAPI that never writes an auth file and flags session changes."""

    def __init__(self, auth: dict[str, Any], cache_dir: str) -> None:
        missing_path = str(Path(cache_dir) / ".memory-only-auth")
        super().__init__(missing_path)
        self.auth_data = copy.deepcopy(auth)
        # Upstream only initializes its requests session after a successful
        # QR login (or when refreshing an existing token).  Initializing it
        # with an empty or incomplete auth cache raises KeyError: 'cUserId'.
        # Keep the upstream lifecycle for new logins; restore a session here
        # only when both credentials required by _init_session are present.
        if isinstance(self.auth_data, dict) and all(
            isinstance(self.auth_data.get(key), str) and self.auth_data[key].strip()
            for key in ("cUserId", "serviceToken")
        ):
            self._init_session()
        self._dsh_dirty = False

    def _save_auth_data(self) -> None:  # noqa: D102 - deliberately no disk write
        self.auth_data["saveTime"] = int(time.time() * 1000)
        self._dsh_dirty = True


class MijiaBridge:
    def __init__(self, api_factory: Any = None, cache_dir: str | None = None) -> None:
        self._api_factory = api_factory
        self._cache_dir = cache_dir or tempfile.mkdtemp(prefix="dsh-mijia-")
        self._owns_cache_dir = cache_dir is None
        self._qr_dir = Path(self._cache_dir) / "qr"
        self._api: Any = None
        self._state = "not_configured"
        self._login_required = True
        self._connected_confirmed = False
        self._dirty = False
        self._generation = 0
        self._login: dict[str, Any] | None = None
        self._login_thread: threading.Thread | None = None
        self._login_done = threading.Event()
        self._lock = threading.RLock()
        self._out_lock = threading.Lock()
        self._started_at = time.time()
        self._last_error: str | None = None
        self._stopped = False

    # ---------- protocol ----------
    def emit(self, frame: dict[str, Any]) -> None:
        with self._out_lock:
            sys.stdout.write(json.dumps(frame, ensure_ascii=False, separators=(",", ":")) + "\n")
            sys.stdout.flush()

    def _api_factory_fn(self) -> Any:
        if self._api_factory is not None:
            return self._api_factory
        return lambda auth: MemoryMijiaAPI(auth, self._cache_dir)

    @staticmethod
    def _valid_auth(auth: Any) -> bool:
        return isinstance(auth, dict) and all(
            isinstance(auth.get(key), (str, int)) and _text(auth.get(key)).strip() != ""
            for key in REQUIRED_AUTH_KEYS
        )

    def _new_api(self, auth: dict[str, Any]) -> Any:
        api = self._api_factory_fn()(copy.deepcopy(auth))
        return api

    def _mark_dirty(self) -> None:
        self._dirty = True
        if getattr(self._api, "_dsh_dirty", False):
            self._dirty = True
        login_api = (self._login or {}).get("api")
        if getattr(login_api, "_dsh_dirty", False):
            self._dirty = True

    def _refresh_dirty(self) -> None:
        if getattr(self._api, "_dsh_dirty", False):
            self._dirty = True
        api = self._api
        if api is not None:
            api._dsh_dirty = False

    # ---------- lifecycle/auth ----------
    def op_init(self, params: dict[str, Any]) -> dict[str, Any]:
        auth = params.get("auth")
        with self._lock:
            self._generation += 1
            self._login = None
            self._login_thread = None
            self._login_done.clear()
            self._api = None
            self._connected_confirmed = False
            self._dirty = False
            self._last_error = None
            if self._valid_auth(auth):
                self._api = self._new_api(auth)
                self._state = "unchecked"
                self._login_required = False
            elif auth:
                self._state = "needs_login"
                self._login_required = True
                self._last_error = "保存的米家凭据格式不完整"
            else:
                self._state = "not_configured"
                self._login_required = True
            return {"state": self._state, "initialized": True}

    def _clear_qr(self) -> None:
        try:
            self._qr_dir.mkdir(parents=True, exist_ok=True)
            for item in self._qr_dir.glob("login-*.png"):
                item.unlink(missing_ok=True)
        except OSError:
            pass

    def _login_alive(self) -> bool:
        return self._login_thread is not None and self._login_thread.is_alive()

    def _check_connection(self) -> str:
        """Validate credentials on demand. Called under the lock."""
        api = self._api
        if api is None:
            return self._state
        if self._state == "connected" and self._connected_confirmed:
            return self._state
        try:
            available = bool(api.available)
            if not available:
                # `available` swallows reasons. Call refresh once to distinguish
                # an expired token from a transport error.
                api._refresh_token()
            self._state = "connected"
            self._login_required = False
            self._connected_confirmed = True
            self._last_error = None
        except LoginError as exc:
            self._state = "needs_login"
            self._login_required = True
            self._connected_confirmed = False
            self._last_error = _safe_error(exc)
        except Exception as exc:  # network/transport errors
            self._state = "unreachable"
            self._connected_confirmed = False
            self._last_error = _safe_error(exc)
        finally:
            self._refresh_dirty()
        return self._state

    def _pending_result(self) -> dict[str, Any]:
        login = self._login or {}
        remaining = max(0, int(math.ceil(float(login.get("expires_at", 0)) - time.time())))
        return {
            "state": "pending",
            "authenticated": False,
            "login_required": False,
            "qr_path": login.get("qr_path"),
            "qr_url": login.get("qr_url"),
            "expires_in": remaining,
            "message": "请用米家 App 扫描二维码并在手机上确认登录。二维码会过期，过期后请重新发起登录。",
        }

    def _qr_png(self, text: str, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=10, border=2)
        qr.add_data(text)
        qr.make(fit=True)
        image = qr.make_image(fill_color="black", back_color="white")
        image.save(str(path))

    def op_status(self, params: dict[str, Any]) -> dict[str, Any]:
        wait = params.get("wait_seconds", 0)
        try:
            wait = max(0, min(15, int(wait)))
        except (TypeError, ValueError):
            wait = 0
        if wait:
            self._login_done.wait(wait)
        with self._lock:
            thread = self._login_thread
            alive = self._login_alive()
            if alive:
                login = self._login or {}
                if time.time() >= float(login.get("expires_at", 0)):
                    # The HTTP long poll may outlive our local QR display. Do
                    # not kill the thread; report the QR as expired.
                    result = self._pending_result()
                    result["state"] = "expired"
                    result["login_required"] = True
                    result["message"] = "二维码已过期或确认超时，请重新发起登录。"
                    return result
                return self._pending_result()
            if thread is not None and self._login is not None:
                # The worker ended. Let status surface a terminal result.
                login = self._login
                state = login.get("result_state")
                if state == "connected" and self._api is not None:
                    self._state = "connected"
                    self._login_required = False
                    self._connected_confirmed = True
                    self._login = None
                    self._refresh_dirty()
                    return self._status_payload()
                if state == "error":
                    self._state = "needs_login"
                    self._login_required = True
                    self._last_error = login.get("error")
                    self._login = None
                    return self._status_payload()
                if state == "expired":
                    self._state = "needs_login"
                    self._login_required = True
                    self._last_error = "二维码已过期或确认超时"
                    self._login = None
                    return self._status_payload()
            if self._state == "pending":
                self._state = "needs_login"
                self._login_required = True
            if self._api is not None and self._state in ("unchecked", "unreachable"):
                self._check_connection()
            return self._status_payload()

    def _status_payload(self) -> dict[str, Any]:
        messages = {
            "connected": "已连接米家账号。",
            "not_configured": "尚未登录米家账号，请先启动扫码登录。",
            "needs_login": "米家登录已失效，需要重新扫码登录。",
            "unreachable": "无法连接米家服务，请检查网络后重试。",
            "unchecked": "已加载米家凭据，尚未验证连接。",
        }
        result: dict[str, Any] = {
            "state": self._state,
            "authenticated": self._state == "connected",
            "login_required": self._state in ("not_configured", "needs_login"),
            "message": messages.get(self._state, "米家登录状态未知。"),
        }
        if self._last_error:
            result["detail"] = self._last_error
        return result

    def op_login_start(self, params: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if self._login_alive() and self._login is not None:
                pending = self._pending_result()
                if pending["expires_in"] > 0:
                    return pending
            # A previous long-poll worker may still be winding down after its
            # local QR expired. Invalidate its result before starting anew.
            self._generation += 1
            generation = self._generation
            self._login = None
            self._login_thread = None
            self._login_done.clear()
            self._clear_qr()
            try:
                login_api = self._new_api(self._api.auth_data if self._api is not None else {})
                data = login_api._get_qr_login_data()
            except LoginError as exc:
                self._state = "needs_login"
                self._login_required = True
                self._last_error = _safe_error(exc)
                raise BridgeError("LOGIN_FAILED", f"无法获取登录二维码：{self._last_error}")
            except Exception as exc:
                self._state = "unreachable"
                self._last_error = _safe_error(exc)
                raise BridgeError("NETWORK_ERROR", "无法连接小米登录服务，请检查网络后重试。", detail=self._last_error)
            if data.get("refreshed"):
                self._api = login_api
                self._state = "connected"
                self._login_required = False
                self._connected_confirmed = True
                self._last_error = None
                self._dirty = True
                self._refresh_dirty()
                return {
                    "state": "connected",
                    "authenticated": True,
                    "login_required": False,
                    "already_authenticated": True,
                    "message": "现有米家登录仍有效，无需重新扫码。",
                }
            if not data.get("loginUrl") or not data.get("lp"):
                self._state = "needs_login"
                self._last_error = "小米登录服务返回了不完整的二维码数据"
                raise BridgeError("LOGIN_FAILED", "无法获取有效的登录二维码，请稍后重试。")
            self._qr_dir.mkdir(parents=True, exist_ok=True)
            qr_path = self._qr_dir / f"login-{generation}.png"
            try:
                self._qr_png(_text(data["loginUrl"]), qr_path)
            except Exception as exc:
                raise BridgeError("QR_ERROR", f"生成登录二维码图片失败：{_safe_error(exc)}")
            expires_at = time.time() + QR_TTL_SECONDS
            record: dict[str, Any] = {
                "api": login_api,
                "qr_path": str(qr_path.resolve()),
                "qr_url": data.get("qr"),
                "expires_at": expires_at,
                "result_state": None,
                "error": None,
            }
            self._login = record
            self._state = "pending"
            self._login_required = False
            self._last_error = None
            worker = threading.Thread(target=self._login_worker, args=(record, data, generation), name="mijia-qr-login", daemon=True)
            self._login_thread = worker
            worker.start()
            return self._pending_result()

    def op_login_cancel(self, params: dict[str, Any]) -> dict[str, Any]:
        """Stop a pending QR flow without discarding an existing login."""
        with self._lock:
            self._generation += 1
            self._login = None
            self._login_thread = None
            self._login_done.clear()
            self._clear_qr()
            if self._api is None:
                self._state = "not_configured"
            elif self._state in ("pending", "needs_login", "unchecked", "unreachable"):
                # Keep an already saved account usable; otherwise report that
                # scanning is still needed. No network call is made here.
                self._state = "unchecked"
            self._login_required = self._state in ("not_configured", "needs_login")
            return self._status_payload()

    def _login_worker(self, record: dict[str, Any], data: dict[str, Any], generation: int) -> None:
        try:
            # Keep lp only in this local variable; never return or log it.
            login_data = {"lp": data["lp"]}
            login_api = record["api"]
            auth = login_api._complete_qr_login(login_data)
            if not isinstance(auth, dict):
                raise RuntimeError("登录服务未返回凭据")
            with self._lock:
                if generation != self._generation or self._login is not record:
                    return
                if not self._valid_auth(auth):
                    raise RuntimeError("登录返回的凭据格式不完整")
                login_api._dsh_dirty = False
                self._api = login_api
                self._state = "connected"
                self._login_required = False
                self._connected_confirmed = True
                self._last_error = None
                self._dirty = True
                record["result_state"] = "connected"
                self.emit({"event": "auth_changed"})
        except LoginError as exc:
            with self._lock:
                if generation == self._generation and self._login is record:
                    record["result_state"] = "expired" if getattr(exc, "args", [None])[0] == -1 else "error"
                    record["error"] = _safe_error(exc)
        except Exception as exc:
            with self._lock:
                if generation == self._generation and self._login is record:
                    record["result_state"] = "error"
                    record["error"] = _safe_error(exc)
        finally:
            self._login_done.set()

    def op_export_auth(self, params: dict[str, Any]) -> dict[str, Any]:
        return self.export_auth(clear=True)

    def export_auth(self, clear: bool) -> dict[str, Any]:
        with self._lock:
            if self._api is None:
                raise BridgeError("NOT_CONFIGURED", "当前没有可保存的米家登录。")
            auth = copy.deepcopy(getattr(self._api, "auth_data", None))
            if not isinstance(auth, dict) or not auth:
                raise BridgeError("NOT_CONFIGURED", "当前没有可保存的米家登录。")
            if clear:
                self._dirty = False
            return {"auth": auth}

    def op_logout(self, params: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self._generation += 1
            self._login = None
            self._login_thread = None
            self._login_done.clear()
            self._api = None
            self._state = "not_configured"
            self._login_required = True
            self._connected_confirmed = False
            self._dirty = False
            self._last_error = None
            self._clear_qr()
            return {"state": "not_configured", "authenticated": False, "login_required": True, "message": "已退出米家登录，并清除了本机保存的米家凭据。"}

    def close(self) -> None:
        self._stopped = True
        with self._lock:
            self._generation += 1
        if self._owns_cache_dir:
            shutil.rmtree(self._cache_dir, ignore_errors=True)

    # ---------- inventory and resolution ----------
    def _require_api(self) -> Any:
        if self._api is None:
            if self._state in ("not_configured", "needs_login"):
                raise BridgeError("NOT_CONFIGURED", "米家账号尚未登录，请先调用 mijia_login（action=start）并完成扫码。")
            raise BridgeError("NOT_CONFIGURED", "米家账号尚未登录。")
        return self._api

    @staticmethod
    def _normalize_homes(homes: Any) -> list[dict[str, Any]]:
        output: list[dict[str, Any]] = []
        if not isinstance(homes, list):
            raise BridgeError("BAD_RESPONSE", "米家服务返回了无法识别的家庭列表。")
        for raw in homes:
            if not isinstance(raw, dict) or raw.get("id") is None:
                continue
            rooms: list[dict[str, Any]] = []
            all_dids: set[str] = set()
            for room in raw.get("roomlist") or []:
                if not isinstance(room, dict):
                    continue
                dids = [ _text(x) for x in (room.get("dids") or []) if _text(x) ]
                all_dids.update(dids)
                rooms.append({
                    "id": _text(room.get("id")),
                    "name": _text(room.get("name")) or "未命名房间",
                    "device_count": len(dids),
                })
            output.append({
                "id": _text(raw.get("id")),
                "name": _text(raw.get("name")) or "未命名家庭",
                "room_count": len(rooms),
                "device_count": len(all_dids),
                "rooms": rooms,
            })
        return output

    def _inventory(self, api: Any | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Fetch homes and all owned/shared devices, returning normalized data."""
        api = api or self._require_api()
        raw_homes = api.get_homes_list()
        homes = self._normalize_homes(raw_homes)
        raw_devices: list[dict[str, Any]] = []
        room_for_did: dict[str, str] = {}
        for raw_home in raw_homes if isinstance(raw_homes, list) else []:
            if not isinstance(raw_home, dict):
                continue
            for room in raw_home.get("roomlist") or []:
                if not isinstance(room, dict):
                    continue
                for did in room.get("dids") or []:
                    room_for_did.setdefault(_text(did), _text(room.get("name")) or "未命名房间")
        for home in homes:
            hid = home["id"]
            listed = api.get_devices_list(hid)
            raw_devices.extend(item for item in (listed or []) if isinstance(item, dict))
        shared_raw = api.get_shared_devices_list()
        for item in (shared_raw or []):
            if isinstance(item, dict):
                item = dict(item)
                item["home_id"] = "shared"
                raw_devices.append(item)
        home_by_id = {home["id"]: home for home in homes}
        devices: list[dict[str, Any]] = []
        seen: set[str] = set()
        for raw in raw_devices:
            did = _text(raw.get("did")).strip()
            if not did or did in seen:
                continue
            seen.add(did)
            hid = _text(raw.get("home_id"))
            shared = hid == "shared"
            raw_online = raw.get("isOnline", raw.get("online"))
            online = None if raw_online is None else bool(raw_online)
            devices.append({
                "did": did,
                "name": _text(raw.get("name")) or "未命名设备",
                "model": _text(raw.get("model")) or None,
                "spec_type": _text(raw.get("spec_type")) or _text(raw.get("urn")) or None,
                "home_id": hid,
                "home_name": "共享设备" if shared else home_by_id.get(hid, {}).get("name", "未知家庭"),
                "room_name": None if shared else room_for_did.get(did),
                "online": online,
                "shared": shared,
            })
        return homes, devices

    def _load_inventory(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        return self._inventory(self._require_api())

    @staticmethod
    def _resolve_home(ref: Any, homes: list[dict[str, Any]], allow_shared: bool = False) -> str:
        key = _key(ref)
        if key in ("shared", "共享设备") and allow_shared and not any(_key(h["id"]) == key or _key(h["name"]) == key for h in homes):
            return "shared"
        by_id = [h for h in homes if _key(h["id"]) == key]
        if len(by_id) == 1:
            return by_id[0]["id"]
        by_name = [h for h in homes if _key(h["name"]) == key]
        if len(by_name) == 1:
            return by_name[0]["id"]
        if len(by_name) > 1:
            raise BridgeError("AMBIGUOUS_HOME", f"找到多个名为「{_text(ref)}」的家庭，请使用家庭 ID。", candidates=[{"id": h["id"], "name": h["name"]} for h in by_name])
        raise BridgeError("HOME_NOT_FOUND", f"未找到家庭「{_text(ref)}」，请用 mijia_list_homes 查看可用家庭。")

    def _resolve_device(self, ref: Any, home: Any, devices: list[dict[str, Any]], homes: list[dict[str, Any]]) -> dict[str, Any]:
        if not isinstance(ref, str) or not ref.strip():
            raise BridgeError("INVALID_ARGUMENT", "device 必须是非空字符串，可传设备名称或设备 ID（did）。")
        ref = ref.strip()
        home_id: str | None = None
        if home is not None and _text(home).strip() != "":
            home_id = self._resolve_home(home, homes, allow_shared=True)
        pool = [d for d in devices if home_id is None or d["home_id"] == home_id]
        by_did = [d for d in pool if d["did"] == ref]
        if len(by_did) == 1:
            return by_did[0]
        key = _key(ref)
        by_name = [d for d in pool if _key(d["name"]) == key]
        if len(by_name) == 1:
            return by_name[0]
        if len(by_name) > 1:
            where = f"（家庭：{_text(home)}）" if home_id else ""
            raise BridgeError(
                "AMBIGUOUS_DEVICE",
                f"找到 {len(by_name)} 个名为「{ref}」的设备{where}，请用 home 参数或设备 ID（did）指定唯一设备。",
                candidates=[{"did": d["did"], "name": d["name"], "home_id": d["home_id"], "home_name": d["home_name"], "room_name": d["room_name"]} for d in by_name],
            )
        if home_id is not None:
            raise BridgeError("DEVICE_NOT_FOUND", f"在指定家庭中未找到设备「{ref}」，请检查家庭范围或用 mijia_list_devices 查看设备。")
        raise BridgeError("DEVICE_NOT_FOUND", f"未找到设备「{ref}」，请用 mijia_list_devices 查看可用设备。")

    @staticmethod
    def _device_public(device: dict[str, Any]) -> dict[str, Any]:
        return {
            "did": device["did"],
            "name": device["name"],
            "model": device["model"],
            "home_id": device["home_id"],
            "home_name": device["home_name"],
            "room_name": device["room_name"],
            "online": device["online"],
        }

    def op_list_homes(self, params: dict[str, Any]) -> dict[str, Any]:
        api = self._require_api()
        homes = self._normalize_homes(api.get_homes_list())
        return {"homes": homes, "total": len(homes)}

    def op_list_devices(self, params: dict[str, Any]) -> dict[str, Any]:
        homes, devices = self._load_inventory()
        home_id: str | None = None
        home_ref = params.get("home")
        if home_ref is not None and _text(home_ref).strip() != "":
            home_id = self._resolve_home(home_ref, homes, allow_shared=True)
        room_ref = params.get("room")
        room_name: str | None = None
        if room_ref is not None and _text(room_ref).strip() != "":
            rkey = _key(room_ref)
            rooms = [r for h in homes if home_id is None or h["id"] == home_id for r in h["rooms"]]
            by_id = [r for r in rooms if _key(r["id"]) == rkey]
            selected = by_id if by_id else [r for r in rooms if _key(r["name"]) == rkey]
            if not selected:
                raise BridgeError("ROOM_NOT_FOUND", f"未找到房间「{_text(room_ref)}」，请用 mijia_list_homes 查看房间。")
            # IDs are unique per home in practice; identical names may exist.
            names = {r["name"] for r in selected}
            if len(selected) > 1 and len(names) > 1:
                # Still unambiguous enough to match any of these room names.
                pass
            room_name = selected[0]["name"]
            candidate_dids = {d["did"] for d in devices if d["room_name"] in names}
            devices = [d for d in devices if d["did"] in candidate_dids]
        total = len(devices)
        query = _key(params.get("query"))
        online_only = params.get("online_only", False)
        if home_id is not None:
            devices = [d for d in devices if d["home_id"] == home_id]
        if online_only:
            devices = [d for d in devices if d["online"] is True]
        if query:
            devices = [d for d in devices if query in _key(" ".join(str(d.get(k) or "") for k in ("name", "model", "did", "spec_type", "home_name", "room_name")))]
        total = len(devices)
        limit = params.get("limit", 100)
        try:
            limit = max(1, min(300, int(limit)))
        except (TypeError, ValueError):
            limit = 100
        returned = devices[:limit]
        result = {"devices": returned, "total": total, "returned": len(returned), "truncated": total > len(returned)}
        if result["truncated"]:
            result["hint"] = f"只显示前 {len(returned)} 个（共 {total} 个），请用 home、room 或 query 缩小范围。"
        return result

    # ---------- device spec/properties/actions ----------
    def _spec(self, device: dict[str, Any]) -> dict[str, Any]:
        spec_type = device.get("spec_type")
        if not spec_type:
            raise BridgeError("SPEC_TYPE_MISSING", f"设备「{device['name']}」没有可用的设备规格（spec_type），无法查询属性或动作。")
        try:
            return get_device_info(spec_type, cache_path=self._cache_dir)
        except GetDeviceInfoError:
            raise BridgeError("SPEC_UNAVAILABLE", f"暂时无法获取「{device['name']}」的设备规格，请稍后重试。")
        except Exception as exc:
            raise BridgeError("SPEC_UNAVAILABLE", f"获取设备规格失败：{_safe_error(exc)}")

    @staticmethod
    def _normalize_spec(raw: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        props: list[dict[str, Any]] = []
        for p in raw.get("properties") or []:
            if not isinstance(p, dict):
                continue
            method = p.get("method") or {}
            item: dict[str, Any] = {
                "name": p.get("name"),
                "description": p.get("description") or "",
                "type": p.get("type"),
                "access": p.get("rw") or "",
                "siid": method.get("siid"),
                "piid": method.get("piid"),
            }
            if p.get("range"):
                item["range"] = p.get("range")
            if p.get("value-list"):
                item["values"] = [{"value": v.get("value"), "description": v.get("description") or v.get("desc_zh_cn") or ""} for v in p["value-list"] if isinstance(v, dict)]
            props.append(item)
        actions: list[dict[str, Any]] = []
        for a in raw.get("actions") or []:
            if not isinstance(a, dict):
                continue
            method = a.get("method") or {}
            actions.append({
                "name": a.get("name"),
                "description": a.get("description") or "",
                "siid": method.get("siid"),
                "aiid": method.get("aiid"),
            })
        return props, actions

    @staticmethod
    def _property(raw: dict[str, Any], ref: Any, need: str) -> tuple[dict[str, Any], str]:
        if not isinstance(ref, str) or not ref.strip():
            raise BridgeError("INVALID_ARGUMENT", "property 必须是非空字符串。")
        query = ref.strip()
        props = [p for p in raw.get("properties") or [] if isinstance(p, dict)]
        matches = [p for p in props if p.get("name") == query]
        if not matches:
            q_key = query.replace("_", "-").casefold()
            matches = [p for p in props if _key(p.get("name")) == q_key]
        if not matches:
            raise BridgeError("PROPERTY_NOT_FOUND", f"设备没有名为「{query}」的属性。", available=[p.get("name") for p in props if p.get("name")])
        prop = matches[0]
        access = _text(prop.get("rw"))
        name = _text(prop.get("name"))
        if need == "r" and "r" not in access:
            raise BridgeError("PROPERTY_NOT_READABLE", f"属性「{name}」是只写的，不能读取。")
        if need == "w" and "w" not in access:
            raise BridgeError("PROPERTY_NOT_WRITABLE", f"属性「{name}」是只读的（当前值不可设置）。")
        return prop, name

    @staticmethod
    def _action(raw: dict[str, Any], ref: Any) -> tuple[dict[str, Any], str]:
        if not isinstance(ref, str) or not ref.strip():
            raise BridgeError("INVALID_ARGUMENT", "action 必须是非空字符串。")
        query = ref.strip()
        acts = [a for a in raw.get("actions") or [] if isinstance(a, dict)]
        matches = [a for a in acts if a.get("name") == query] or [a for a in acts if _key(a.get("name")) == _key(query)]
        if not matches:
            raise BridgeError("ACTION_NOT_FOUND", f"设备没有名为「{query}」的动作。", available=[a.get("name") for a in acts if a.get("name")])
        act = matches[0]
        return act, _text(act.get("name"))

    def _resolve_and_spec(self, params: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        homes, devices = self._load_inventory()
        device = self._resolve_device(params.get("device"), params.get("home"), devices, homes)
        return device, self._spec(device)

    def op_get_device_spec(self, params: dict[str, Any]) -> dict[str, Any]:
        device, raw = self._resolve_and_spec(params)
        props, actions = self._normalize_spec(raw)
        return {"device": self._device_public(device), "spec_name": raw.get("name"), "spec_type": device.get("spec_type"), "properties": props, "actions": actions}

    def op_get_device_state(self, params: dict[str, Any]) -> dict[str, Any]:
        api = self._require_api()
        device, raw = self._resolve_and_spec(params)
        requested = params.get("properties")
        if requested is None:
            props = [p for p in raw.get("properties") or [] if isinstance(p, dict) and "r" in _text(p.get("rw"))]
        elif isinstance(requested, list) and requested:
            props = []
            seen: set[str] = set()
            for ref in requested:
                prop, name = self._property(raw, ref, "r")
                if name not in seen:
                    seen.add(name)
                    props.append(prop)
        else:
            raise BridgeError("INVALID_ARGUMENT", "properties 必须是非空的属性名数组；省略时读取所有可读属性。")
        results: list[dict[str, Any]] = []
        for prop in props:
            name = _text(prop.get("name"))
            method = prop.get("method") or {}
            try:
                response = api.get_devices_prop({"did": device["did"], "siid": method.get("siid"), "piid": method.get("piid")})
            except LoginError as exc:
                self._mark_dirty()
                with self._lock:
                    self._state = "needs_login"
                    self._login_required = True
                    self._last_error = _safe_error(exc)
                raise BridgeError("AUTH_EXPIRED", "米家登录已失效，请重新调用 mijia_login（action=start）扫码登录。")
            except Exception as exc:
                self._refresh_dirty()
                results.append({"property": name, "ok": False, "message": _safe_error(exc)})
                continue
            self._refresh_dirty()
            code = response.get("code") if isinstance(response, dict) else None
            if code == 0 and isinstance(response, dict):
                results.append({"property": name, "ok": True, "value": response.get("value")})
            else:
                results.append({"property": name, "ok": False, "code": code, "message": _text(response.get("message") if isinstance(response, dict) else "") or "设备未返回成功状态"})
        return {"device": self._device_public(device), "results": results, "count": len(results)}

    def _coerce(self, prop: dict[str, Any], value: Any) -> Any:
        name = _text(prop.get("name"))
        kind = _text(prop.get("type"))
        if kind == "bool":
            if isinstance(value, bool):
                coerced = value
            elif isinstance(value, int) and value in (0, 1):
                coerced = bool(value)
            elif isinstance(value, str) and value.strip().lower() in ("true", "false", "0", "1"):
                assigned = value.strip().lower()
                coerced = assigned in ("true", "1")
            else:
                raise BridgeError("INVALID_VALUE", f"属性「{name}」需要布尔值（true/false 或 0/1）。")
        elif kind in ("int", "uint"):
            if isinstance(value, bool) or not isinstance(value, int):
                raise BridgeError("INVALID_VALUE", f"属性「{name}」需要整数，收到的值类型不匹配。")
            if kind == "uint" and value < 0:
                raise BridgeError("INVALID_VALUE", f"属性「{name}」需要非负整数。")
            coerced = value
        elif kind == "float":
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
                raise BridgeError("INVALID_VALUE", f"属性「{name}」需要有限的数值，收到的值类型不匹配。")
            coerced = float(value)
        elif kind == "string":
            if not isinstance(value, str):
                raise BridgeError("INVALID_VALUE", f"属性「{name}」需要字符串，收到的值类型不匹配。")
            coerced = value
        else:
            raise BridgeError("UNSUPPORTED_VALUE_TYPE", f"属性「{name}」的值类型「{kind}」暂不受支持。")
        value_range = prop.get("range")
        if isinstance(value_range, (list, tuple)) and len(value_range) >= 2:
            lo, hi = value_range[0], value_range[1]
            step = value_range[2] if len(value_range) >= 3 else 1
            if isinstance(lo, (int, float)) and isinstance(hi, (int, float)):
                if coerced < lo or coerced > hi:
                    raise BridgeError("VALUE_OUT_OF_RANGE", f"属性「{name}」的值超出允许范围 [{lo}, {hi}]。", range=list(value_range[:2]))
                if isinstance(step, (int, float)) and step > 0 and isinstance(coerced, (int, float)):
                    remainder = (coerced - lo) % step
                    if isinstance(coerced, float) or isinstance(step, float):
                        if remainder > 1e-9 and abs(remainder - step) > 1e-9:
                            raise BridgeError("VALUE_OUT_OF_RANGE", f"属性「{name}」的值不符合步长 {step}（范围从 {lo} 开始）。")
                    elif remainder != 0:
                        raise BridgeError("VALUE_OUT_OF_RANGE", f"属性「{name}」的值不符合步长 {step}（范围从 {lo} 开始）。")
        value_list = prop.get("value-list")
        if isinstance(value_list, list) and value_list:
            allowed = [v.get("value") for v in value_list if isinstance(v, dict)]
            if not any(type(coerced) is type(a) and coerced == a for a in allowed):
                choices = "、".join(f"{v.get('value')}={v.get('description', '')}" for v in value_list if isinstance(v, dict))
                raise BridgeError("VALUE_NOT_ALLOWED", f"属性「{name}」不支持该值。可选值：{choices}", allowed=allowed)
        return coerced

    @staticmethod
    def _result_code(response: Any) -> int | None:
        if isinstance(response, dict):
            code = response.get("code")
            return code if isinstance(code, int) else None
        return None

    def _handle_control_error(self, exc: Exception) -> BridgeError:
        if isinstance(exc, LoginError):
            self._mark_dirty()
            with self._lock:
                self._state = "needs_login"
                self._login_required = True
                self._last_error = _safe_error(exc)
            return BridgeError("AUTH_EXPIRED", "米家登录已失效，请重新调用 mijia_login（action=start）扫码登录。")
        self._refresh_dirty()
        return BridgeError("API_ERROR", f"米家服务请求失败：{_safe_error(exc)}")

    def op_set_device_state(self, params: dict[str, Any]) -> dict[str, Any]:
        api = self._require_api()
        device, raw = self._resolve_and_spec(params)
        prop, name = self._property(raw, params.get("property"), "w")
        if "value" not in params:
            raise BridgeError("INVALID_ARGUMENT", "缺少 value 参数。")
        value = self._coerce(prop, params.get("value"))
        method = dict(prop.get("method") or {})
        method.update({"did": device["did"], "value": value})
        try:
            response = api.set_devices_prop(method)
        except Exception as exc:
            raise self._handle_control_error(exc)
        self._refresh_dirty()
        code = self._result_code(response)
        if code not in (0, 1):
            message = _text(response.get("message") if isinstance(response, dict) else "")[:200]
            raise BridgeError("DEVICE_REJECTED", f"设备拒绝了设置请求（code={code}）" + (f"：{message}" if message else "。"), upstream_code=code)
        warning = "网关已接收指令，但无法确认设备实际已生效；请稍后读取属性确认。" if code == 1 else None
        result: dict[str, Any] = {"device": self._device_public(device), "property": name, "value": value, "code": code, "confirmed": code == 0}
        if warning:
            result["warning"] = warning
        return result

    def op_run_action(self, params: dict[str, Any]) -> dict[str, Any]:
        api = self._require_api()
        device, raw = self._resolve_and_spec(params)
        act, name = self._action(raw, params.get("action"))
        args = params.get("args")
        if args is not None and not isinstance(args, list):
            raise BridgeError("INVALID_ARGUMENT", "args 必须是参数数组（按设备规格规定的顺序）。")
        method = dict(act.get("method") or {})
        method["did"] = device["did"]
        if args is not None:
            method["value"] = args
        try:
            response = api.run_action(method)
        except Exception as exc:
            raise self._handle_control_error(exc)
        self._refresh_dirty()
        code = self._result_code(response)
        if code not in (0, 1):
            message = _text(response.get("message") if isinstance(response, dict) else "")[:200]
            raise BridgeError("ACTION_REJECTED", f"设备拒绝了动作请求（code={code}）" + (f"：{message}" if message else "。"), upstream_code=code)
        warning = "网关已接收指令，但无法确认设备实际已执行；请稍后检查设备状态。" if code == 1 else None
        result: dict[str, Any] = {"device": self._device_public(device), "action": name, "code": code, "confirmed": code == 0}
        if args is not None:
            result["args"] = args
        if warning:
            result["warning"] = warning
        return result

    # ---------- scenes ----------
    def _scenes(self, api: Any, homes: list[dict[str, Any]], home_ref: Any = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        home_id = None
        if home_ref is not None and _text(home_ref).strip() != "":
            home_id = self._resolve_home(home_ref, homes, allow_shared=False)
        scenes: list[dict[str, Any]] = []
        errors: list[dict[str, Any]] = []
        for home in homes:
            if home_id is not None and home["id"] != home_id:
                continue
            try:
                raw = api.get_scenes_list(home["id"])
            except Exception as exc:
                errors.append({"home_id": home["id"], "home_name": home["name"], "message": _safe_error(exc)})
                continue
            for s in raw or []:
                if not isinstance(s, dict) or s.get("scene_id") is None:
                    continue
                item = {
                    "scene_id": _text(s.get("scene_id")),
                    "name": _text(s.get("name")) or "未命名场景",
                    "home_id": home["id"],
                    "home_name": home["name"],
                }
                enabled = s.get("enabled", s.get("enable"))
                if enabled is not None:
                    item["enabled"] = bool(enabled)
                scenes.append(item)
        return scenes, errors

    def op_list_scenes(self, params: dict[str, Any]) -> dict[str, Any]:
        api = self._require_api()
        homes = self._normalize_homes(api.get_homes_list())
        scenes, errors = self._scenes(api, homes, params.get("home"))
        result: dict[str, Any] = {"scenes": scenes, "total": len(scenes)}
        if errors:
            result["warnings"] = errors
        if not scenes and errors and len(errors) == len(homes):
            raise BridgeError("SCENES_UNAVAILABLE", "无法读取手动场景列表：" + errors[0]["message"])
        if errors:
            result["hint"] = "部分家庭的场景未能读取，详见 warnings。"
        return result

    def op_run_scene(self, params: dict[str, Any]) -> dict[str, Any]:
        api = self._require_api()
        homes = self._normalize_homes(api.get_homes_list())
        ref = params.get("scene")
        if not isinstance(ref, str) or not ref.strip():
            raise BridgeError("INVALID_ARGUMENT", "scene 必须是非空字符串（场景名称或 scene_id）。")
        ref = ref.strip()
        scenes, errors = self._scenes(api, homes, params.get("home"))
        by_id = [s for s in scenes if s["scene_id"] == ref]
        matches = by_id if by_id else [s for s in scenes if _key(s["name"]) == _key(ref)]
        if not matches:
            if errors and len(errors) == len(homes):
                raise BridgeError("SCENES_UNAVAILABLE", "无法读取手动场景列表：" + errors[0]["message"])
            raise BridgeError("SCENE_NOT_FOUND", f"未找到手动场景「{ref}」，请用 mijia_list_scenes 查看可用场景。")
        if len(matches) > 1:
            raise BridgeError("AMBIGUOUS_SCENE", f"找到多个名为「{ref}」的手动场景，请用 scene_id 或 home 参数指定。", candidates=matches)
        scene = matches[0]
        try:
            ok = api.run_scene(scene["scene_id"], scene["home_id"])
        except Exception as exc:
            raise self._handle_control_error(exc)
        self._refresh_dirty()
        if ok is not True:
            raise BridgeError("SCENE_FAILED", f"米家未能执行场景「{scene['name']}」，请检查场景是否已启用。")
        return {"scene": scene, "executed": True, "confirmed": True}

    # ---------- dispatcher ----------
    def dispatch(self, frame: dict[str, Any]) -> dict[str, Any]:
        op = frame.get("op")
        params = frame.get("params") or {}
        handlers = {
            "init": self.op_init,
            "status": self.op_status,
            "login_start": self.op_login_start,
            "login_cancel": self.op_login_cancel,
            "export_auth": self.op_export_auth,
            "logout": self.op_logout,
            "list_homes": self.op_list_homes,
            "list_devices": self.op_list_devices,
            "get_device_spec": self.op_get_device_spec,
            "get_device_state": self.op_get_device_state,
            "set_device_state": self.op_set_device_state,
            "run_action": self.op_run_action,
            "list_scenes": self.op_list_scenes,
            "run_scene": self.op_run_scene,
        }
        handler = handlers.get(op)
        if handler is None:
            return {"ok": False, "error": {"code": "UNKNOWN_OP", "message": f"未知的桥接操作：{op}"}}
        try:
            result = handler(params if isinstance(params, dict) else {})
            frame_out: dict[str, Any] = {"ok": True, "result": result}
            if op not in ("init", "logout", "export_auth"):
                self._refresh_dirty()
            if self._dirty and op != "export_auth":
                frame_out["auth_changed"] = True
            return frame_out
        except BridgeError as exc:
            error = {"code": exc.code, "message": exc.message}
            error.update(exc.extra)
            out: dict[str, Any] = {"ok": False, "error": error}
            if self._dirty and op != "export_auth":
                out["auth_changed"] = True
            return out
        except LoginError as exc:
            with self._lock:
                self._state = "needs_login"
                self._login_required = True
                self._last_error = _safe_error(exc)
            out = {"ok": False, "error": {"code": "AUTH_EXPIRED", "message": "米家登录已失效，请重新调用 mijia_login（action=start）扫码登录。"}}
            if self._dirty and op != "export_auth":
                out["auth_changed"] = True
            return out
        except APIError as exc:
            return {"ok": False, "error": {"code": "API_ERROR", "message": f"米家服务请求失败：{_safe_error(exc)}"}}
        except Exception as exc:
            logger.debug("unhandled bridge error", exc_info=True)
            return {"ok": False, "error": {"code": "INTERNAL_ERROR", "message": _safe_error(exc)}}

    def serve(self) -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            request_id: Any = None
            try:
                frame = json.loads(line)
                if not isinstance(frame, dict):
                    raise ValueError("frame is not an object")
                request_id = frame.get("id")
                op = frame.get("op")
                if op == "shutdown":
                    self.close()
                    self.emit({"id": request_id, "ok": True, "result": {"stopped": True}})
                    return
                response = self.dispatch(frame)
            except Exception as exc:
                response = {"ok": False, "error": {"code": "BAD_FRAME", "message": _safe_error(exc)}}
            self.emit({"id": request_id, **response})


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("mijiaAPI").setLevel(logging.WARNING)
    bridge = MijiaBridge()
    bridge.emit({"event": "ready", "version": VERSION, "bridge_version": BRIDGE_VERSION})
    try:
        bridge.serve()
    except KeyboardInterrupt:
        pass
    finally:
        bridge.close()


if __name__ == "__main__":
    main()
