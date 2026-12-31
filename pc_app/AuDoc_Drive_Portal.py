"""
오독포탈 (AuDoc Portal) v6.0 — 하이브리드 Windows PC 전용 앱
- 웹 UI는 Netlify 정식 주소(https://mellifluous-melba-091db0.netlify.app)를 실시간 로드
- 13.1.Patch_AuDocPortal 구글 드라이브 폴더 연동 자동 버전 비교 및 원클릭 .exe 자가 패치
- Windows 탐색기 폴더 네이티브 복사(CF_HDROP 클립보드 Ctrl+V) + 탐색기 폴더 직접 저장 + 탐색기 드래그 창 브리지
"""

import base64
import ctypes
from ctypes import wintypes
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from concurrent.futures import ThreadPoolExecutor

PC_APP_VERSION = "6.2"
PORTAL_URL = os.environ.get("AUDOC_PORTAL_URL", "https://hoon8337.github.io/AudocPortal/")
GAS_API_URL = os.environ.get(
    "AUDOC_GAS_API_URL",
    "https://script.google.com/macros/s/AKfycbzl--brHEnxL5C4ibuTxVSHm1rf-Zsln83iZSwB9cSi--uVRp-YRIwD-1VwxEGdhkZ6/exec",
)
WINDOW_TITLE = f"오독포탈 · AuDoc Portal (PC v{PC_APP_VERSION})"

STAGING_ROOT = os.path.join(tempfile.gettempdir(), "AuDoc_Portal_DragCache")


# ==============================================================================
# 1. GAS API 호출 헬퍼 (표준 라이브러리 urllib 사용 — 외부 의존성 최소화)
# ==============================================================================
def call_gas_api(action: str, payload: dict, timeout: int = 90) -> dict:
    body = {"action": action}
    body.update(payload or {})
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        GAS_API_URL,
        data=data,
        headers={"Content-Type": "text/plain;charset=utf-8"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    parsed = json.loads(raw)
    if not parsed.get("ok"):
        raise RuntimeError(parsed.get("error") or "서버 요청 실패")
    return parsed.get("data") or {}


# ==============================================================================
# 2. Windows 네이티브 CF_HDROP 클립보드 복사 (탐색기에서 Ctrl+V로 폴더 통째 붙여넣기)
# ==============================================================================
def copy_paths_to_windows_clipboard(paths: list) -> bool:
    """로컬 파일/폴더 경로 목록을 Windows 탐색기 호환 CF_HDROP 형식으로 클립보드에 복사."""
    if os.name != "nt" or not paths:
        return False

    CF_HDROP = 15
    GMEM_MOVEABLE = 0x0002
    GMEM_ZEROINIT = 0x0040

    # DROPFILES 구조체 (20바이트): pFiles=20, pt=(0,0), fNC=0, fWide=1 (UTF-16LE)
    header = struct.pack("<IiiII", 20, 0, 0, 0, 1)
    joined = "\0".join(os.path.abspath(p) for p in paths) + "\0\0"
    payload = header + joined.encode("utf-16le")

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user32.SetClipboardData.restype = wintypes.HANDLE

    h_global = kernel32.GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, len(payload))
    if not h_global:
        return False
    ptr = kernel32.GlobalLock(h_global)
    if not ptr:
        return False
    ctypes.memmove(ptr, payload, len(payload))
    kernel32.GlobalUnlock(h_global)

    for _ in range(5):
        if user32.OpenClipboard(None):
            try:
                user32.EmptyClipboard()
                res = user32.SetClipboardData(CF_HDROP, h_global)
                return bool(res)
            finally:
                user32.CloseClipboard()
        time.sleep(0.05)
    return False


# ==============================================================================
# 3. 초고속 멀티스레드 폴더 다운로드 엔진 (Python 4스레드 × 6파일 배치 = 24개 동시 수신)
# ==============================================================================
def build_batches(files: list, max_count: int = 6, max_bytes: int = 8 * 1024 * 1024) -> list:
    batches = []
    cur = []
    cur_bytes = 0
    for f in files:
        sz = int(f.get("size") or 0)
        if cur and (len(cur) >= max_count or cur_bytes + sz > max_bytes):
            batches.append(cur)
            cur = []
            cur_bytes = 0
        cur.append(f)
        cur_bytes += sz
    if cur:
        batches.append(cur)
    return batches


def safe_join_under(base_dir: str, rel_path: str) -> str:
    parts = [p for p in str(rel_path or "").replace("\\", "/").split("/") if p and p not in (".", "..")]
    return os.path.join(base_dir, *parts) if parts else base_dir


def download_items_to_local_dir(session_token: str, items: list, dest_dir: str, progress_cb=None) -> dict:
    os.makedirs(dest_dir, exist_ok=True)
    if progress_cb:
        progress_cb(3, "폴더 구조 스캔 중...", "")

    manifest = call_gas_api("listItemsForDownload", {"sessionToken": session_token, "items": items})
    files = manifest.get("files") or []
    empty_folders = manifest.get("emptyFolders") or []

    for ef in empty_folders:
        os.makedirs(safe_join_under(dest_dir, ef), exist_ok=True)

    total = len(files)
    if total == 0:
        return {"okCount": 0, "total": 0, "destDir": dest_dir, "topPaths": _collect_top_paths(dest_dir, items)}

    batches = build_batches(files)
    lock = threading.Lock()
    state = {"done": 0, "ok": 0, "failed": 0, "large": []}

    def process_batch(batch):
        file_map = {f["id"]: f for f in batch}
        req_files = [{"id": f["id"], "name": f["name"]} for f in batch]
        try:
            resp = call_gas_api(
                "getFilesBatchForZip",
                {"sessionToken": session_token, "files": req_files},
                timeout=120,
            )
            res_list = resp.get("results") or []
            for r in res_list:
                meta = file_map.get(r.get("id"))
                if not meta:
                    continue
                target_path = safe_join_under(dest_dir, meta["path"])
                os.makedirs(os.path.dirname(target_path), exist_ok=True)
                if r.get("mode") == "base64" and r.get("base64") is not None:
                    with open(target_path, "wb") as fp:
                        fp.write(base64.b64decode(r["base64"]))
                    with lock:
                        state["ok"] += 1
                elif r.get("mode") == "url" and r.get("downloadUrl"):
                    with lock:
                        state["large"].append({"name": meta["name"], "url": r["downloadUrl"]})
                else:
                    with lock:
                        state["failed"] += 1
                with lock:
                    state["done"] += 1
                    pct = 5 + int((state["done"] / max(1, total)) * 95)
                    if progress_cb:
                        progress_cb(pct, f"⚡ 초고속 저장 중 ({state['done']} / {total})", meta["path"])
        except Exception:
            for f in batch:
                try:
                    r = call_gas_api("getFileBlobForZip", {"sessionToken": session_token, "fileId": f["id"]}, timeout=120)
                    target_path = safe_join_under(dest_dir, f["path"])
                    os.makedirs(os.path.dirname(target_path), exist_ok=True)
                    if r.get("mode") == "base64" and r.get("base64") is not None:
                        with open(target_path, "wb") as fp:
                            fp.write(base64.b64decode(r["base64"]))
                        with lock:
                            state["ok"] += 1
                    else:
                        with lock:
                            state["failed"] += 1
                except Exception:
                    with lock:
                        state["failed"] += 1
                with lock:
                    state["done"] += 1
                    pct = 5 + int((state["done"] / max(1, total)) * 95)
                    if progress_cb:
                        progress_cb(pct, f"⚡ 저장 중 ({state['done']} / {total})", f["path"])

    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(process_batch, batches))

    return {
        "okCount": state["ok"],
        "failedCount": state["failed"],
        "largeFiles": state["large"],
        "total": total,
        "destDir": dest_dir,
        "topPaths": _collect_top_paths(dest_dir, items),
    }


def _collect_top_paths(dest_dir: str, items: list) -> list:
    top_paths = []
    for entry in os.listdir(dest_dir):
        full = os.path.join(dest_dir, entry)
        top_paths.append(full)
    return top_paths


# ==============================================================================
# 4. 13.1.Patch_AuDocPortal 기반 .exe 자가 패치 업데이터
# ==============================================================================
def download_exe_from_patch_folder(patch_info: dict, progress_cb=None) -> str:
    file_id = patch_info.get("fileId")
    total_size = int(patch_info.get("size") or 0)
    tmp_exe = os.path.join(tempfile.gettempdir(), f"AuDoc_Portal_patch_{int(time.time())}.exe")

    # 1차 시도: 직접 다운로드 URL (공개 파일일 경우 초고속)
    dl_url = patch_info.get("downloadUrl")
    if dl_url:
        try:
            if progress_cb:
                progress_cb(10, "최신 패치 파일 다운로드 시도 중...")
            req = urllib.request.Request(dl_url, headers={"User-Agent": "AuDocPortalUpdater/6.0"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                first_chunk = resp.read(65536)
                # Windows PE(.exe) 시그니처 'MZ' 확인 (비공개 파일이면 Google 로그인 HTML이 반환됨)
                if first_chunk[:2] == b"MZ":
                    written = len(first_chunk)
                    with open(tmp_exe, "wb") as fp:
                        fp.write(first_chunk)
                        while True:
                            chunk = resp.read(262144)
                            if not chunk:
                                break
                            fp.write(chunk)
                            written += len(chunk)
                            if progress_cb and total_size > 0:
                                pct = min(98, int((written / total_size) * 100))
                                progress_cb(pct, f"패치 다운로드 중 ({written // 1024 // 1024}MB / {max(1, total_size // 1024 // 1024)}MB)")
                    return tmp_exe
        except Exception:
            pass

    # 2차 시도: 비공개 13.1.Patch_AuDocPortal 폴더용 GAS 4MB 청크 안전 다운로드
    offset = 0
    chunk_size = 4 * 1024 * 1024
    with open(tmp_exe, "wb") as fp:
        while True:
            res = call_gas_api(
                "downloadPatchChunk",
                {"fileId": file_id, "offset": offset, "length": chunk_size},
                timeout=120,
            )
            b64 = res.get("base64") or ""
            raw = base64.b64decode(b64) if b64 else b""
            if offset == 0 and raw[:2] != b"MZ":
                raise RuntimeError("유효한 Windows 실행파일(.exe)이 아닙니다.")
            if raw:
                fp.write(raw)
                offset += len(raw)
            tot = int(res.get("totalSize") or total_size or offset)
            if progress_cb and tot > 0:
                pct = min(99, int((offset / tot) * 100))
                progress_cb(pct, f"13.1 패치 수신 중 ({offset // 1024 // 1024}MB / {max(1, tot // 1024 // 1024)}MB)")
            if res.get("eof") or not raw:
                break
    return tmp_exe


def apply_exe_self_patch(new_exe_path: str) -> None:
    """현재 실행 중인 .exe를 새 .exe로 교체하고 자동 재실행하는 Windows 배치 실행."""
    if not getattr(sys, "frozen", False):
        # 개발(python .py 실행) 모드에서는 안내만 반환
        raise RuntimeError(f"개발 모드(.py)에서는 자동 교체를 건너뜁니다. 다운로드 위치: {new_exe_path}")

    current_exe = os.path.abspath(sys.executable)
    bat_path = os.path.join(tempfile.gettempdir(), "audoc_portal_self_patch.bat")
    pid = os.getpid()
    bat_lines = [
        "@echo off",
        ":waitloop",
        f'tasklist /FI "PID eq {pid}" 2>NUL | find /I "{pid}" >NUL',
        'if "%ERRORLEVEL%"=="0" (',
        "  timeout /t 1 /nobreak >nul",
        "  goto waitloop",
        ")",
        f'move /Y "{new_exe_path}" "{current_exe}" >nul',
        f'start "" "{current_exe}"',
        'del "%~f0"',
    ]
    with open(bat_path, "w", encoding="cp949", errors="replace", newline="\r\n") as fp:
        fp.write("\n".join(bat_lines) + "\n")

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    subprocess.Popen(["cmd.exe", "/c", bat_path], creationflags=creation_flags)
    os._exit(0)



# ==============================================================================
# 4.5. Windows 마우스 드롭 대상(바탕화면 / 열린 탐색기 폴더) 자동 감지
# ==============================================================================
def _get_windows_desktop_dir() -> str:
    if os.name == "nt":
        try:
            buf = ctypes.create_unicode_buffer(260)
            # CSIDL_DESKTOPDIRECTORY = 0x0010
            if ctypes.windll.shell32.SHGetFolderPathW(None, 0x0010, None, 0, buf) == 0 and buf.value:
                if os.path.isdir(buf.value):
                    return buf.value
        except Exception:
            pass
    fallback = os.path.join(os.path.expanduser("~"), "Desktop")
    return fallback if os.path.isdir(fallback) else ""


def _resolve_explorer_folder_by_hwnd(root_hwnd: int, window_title: str = "") -> str:
    """Shell.Application COM으로 특정 탐색기 창(Windows 11 탭 포함)의 현재 폴더 경로 조회."""
    if os.name != "nt" or not root_hwnd:
        return ""
    ps_script = (
        "$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$shell = New-Object -ComObject Shell.Application; "
        f"$target = {int(root_hwnd)}; "
        "$wins = @($shell.Windows() | Where-Object { $_.HWND -eq $target }); "
        "$res = @(); "
        "foreach ($w in $wins) { "
        "  try { "
        "    $p = $w.Document.Folder.Self.Path; "
        "    $t = $w.Document.Folder.Title; "
        "    if ($p) { $res += [PSCustomObject]@{ path = $p; title = $t } } "
        "  } catch {} "
        "} "
        "$res | ConvertTo-Json -Compress"
    )
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script],
            stderr=subprocess.DEVNULL,
            timeout=5,
            creationflags=creationflags,
        ).decode("utf-8", errors="ignore").strip()
        if not out:
            return ""
        data = json.loads(out)
        items = data if isinstance(data, list) else [data]
        valid = [it for it in items if isinstance(it, dict) and it.get("path") and os.path.isdir(it["path"])]
        if not valid:
            return ""
        if len(valid) > 1 and window_title:
            wt = window_title.strip().lower()
            for it in valid:
                t = str(it.get("title") or "").strip().lower()
                b = os.path.basename(it["path"].rstrip("\\/")).lower()
                if (t and (wt.startswith(t) or t in wt)) or (b and (wt.startswith(b) or b in wt)):
                    return it["path"]
        return valid[0]["path"]
    except Exception:
        return ""


def detect_cursor_drop_target() -> dict:
    """
    현재 OS 마우스 커서 위치의 창을 분석해 드롭 대상을 판별:
    - insideSelf=True: 오독포탈 앱 창 내부에서 드래그 취소됨
    - targetDir=<경로>: 바탕화면 또는 열린 Windows 탐색기 폴더로 직접 드롭
    - targetDir='': 그 외 영역 (클립보드 복사 + 탐색기 열기 폴백)
    """
    if os.name != "nt":
        return {"insideSelf": False, "targetDir": "", "targetKind": "other"}
    try:
        user32 = ctypes.windll.user32

        class POINT(ctypes.Structure):
            _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]

        pt = POINT()
        if not user32.GetCursorPos(ctypes.byref(pt)):
            return {"insideSelf": False, "targetDir": "", "targetKind": "other"}

        user32.WindowFromPoint.argtypes = [POINT]
        user32.WindowFromPoint.restype = wintypes.HWND
        user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
        user32.GetAncestor.restype = wintypes.HWND

        hwnd = user32.WindowFromPoint(pt)
        if not hwnd:
            return {"insideSelf": False, "targetDir": "", "targetKind": "other"}

        # GA_ROOT = 2
        root_hwnd = user32.GetAncestor(hwnd, 2) or hwnd

        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(root_hwnd, ctypes.byref(pid))
        if pid.value == os.getpid():
            return {"insideSelf": True, "targetDir": "", "targetKind": "self"}

        cls_buf = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(root_hwnd, cls_buf, 256)
        cls_name = cls_buf.value

        title_buf = ctypes.create_unicode_buffer(512)
        user32.GetWindowTextW(root_hwnd, title_buf, 512)
        win_title = title_buf.value

        if cls_name in ("Progman", "WorkerW"):
            desktop_dir = _get_windows_desktop_dir()
            if desktop_dir:
                return {"insideSelf": False, "targetDir": desktop_dir, "targetKind": "desktop"}

        if cls_name in ("CabinetWClass", "ExploreWClass"):
            exp_dir = _resolve_explorer_folder_by_hwnd(root_hwnd, win_title)
            if exp_dir:
                return {"insideSelf": False, "targetDir": exp_dir, "targetKind": "explorer"}

        return {"insideSelf": False, "targetDir": "", "targetKind": "other"}
    except Exception:
        return {"insideSelf": False, "targetDir": "", "targetKind": "other"}


# ==============================================================================
# 5. pywebview JS ↔ Python 네이티브 브리지 API
# ==============================================================================
class PortalNativeApi:
    def __init__(self):
        self._window = None

    def _emit_progress(self, pct: int, status: str, detail: str = ""):
        if not self._window:
            return
        try:
            js = (
                "if(window.onNativeTransferProgress)"
                f"window.onNativeTransferProgress({int(pct)}, {json.dumps(status, ensure_ascii=False)}, {json.dumps(detail, ensure_ascii=False)});"
            )
            self._window.evaluate_js(js)
        except Exception:
            pass

    def get_app_info(self) -> dict:
        return {
            "isHybridPc": True,
            "pcVersion": PC_APP_VERSION,
            "isFrozenExe": bool(getattr(sys, "frozen", False)),
            "platform": sys.platform,
        }

    def check_pc_update(self) -> dict:
        try:
            info = call_gas_api("checkPcAppUpdate", {"currentVersion": PC_APP_VERSION}, timeout=30)
            info["ok"] = True
            return info
        except Exception as err:
            return {"ok": False, "hasUpdate": False, "error": str(err)}

    def run_pc_update(self, patch_info: dict) -> dict:
        try:
            new_exe = download_exe_from_patch_folder(
                patch_info,
                progress_cb=lambda pct, msg: self._emit_progress(pct, msg, patch_info.get("fileName", "")),
            )
            self._emit_progress(100, "패치 적용 및 재실행 중...", "")
            apply_exe_self_patch(new_exe)
            return {"ok": True}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def save_items_to_pc_folder(self, session_token: str, items: list) -> dict:
        """Windows 네이티브 폴더 선택창 → 초고속 멀티스레드로 원본 폴더 그대로 직접 저장."""
        if not self._window:
            return {"ok": False, "error": "앱 창이 준비되지 않았습니다."}
        import webview  # type: ignore

        folder_dlg = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
        selected = self._window.create_file_dialog(folder_dlg)
        if not selected:
            return {"ok": False, "cancelled": True}
        dest_dir = selected[0] if isinstance(selected, (list, tuple)) else str(selected)
        try:
            res = download_items_to_local_dir(
                session_token,
                items,
                dest_dir,
                progress_cb=self._emit_progress,
            )
            return {"ok": True, **res}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def copy_items_for_explorer_paste(self, session_token: str, items: list, open_explorer: bool = False) -> dict:
        """
        폴더/파일을 로컬 스테이징에 초고속 수신한 뒤 Windows 탐색기 클립보드(CF_HDROP)에 등록.
        사용자는 원하는 윈도우 탐색기 폴더에서 Ctrl+V로 즉시 폴더 통째 붙여넣기 가능.
        open_explorer=True면 해당 스테이징 폴더를 탐색기 창으로 바로 열어 드래그도 가능.
        """
        stage_dir = os.path.join(STAGING_ROOT, f"job_{int(time.time())}")
        try:
            # 오래된 캐시 폴더 정리 (최근 3개만 유지)
            if os.path.exists(STAGING_ROOT):
                old_jobs = sorted(
                    [os.path.join(STAGING_ROOT, d) for d in os.listdir(STAGING_ROOT)],
                    key=os.path.getmtime,
                    reverse=True,
                )
                for old in old_jobs[3:]:
                    shutil.rmtree(old, ignore_errors=True)

            res = download_items_to_local_dir(
                session_token,
                items,
                stage_dir,
                progress_cb=self._emit_progress,
            )
            top_paths = res.get("topPaths") or []
            copied = copy_paths_to_windows_clipboard(top_paths)
            if open_explorer and os.name == "nt":
                if len(top_paths) == 1:
                    subprocess.Popen(["explorer", "/select,", top_paths[0]])
                else:
                    subprocess.Popen(["explorer", stage_dir])
            return {"ok": True, "clipboardCopied": copied, **res}
        except Exception as err:
            return {"ok": False, "error": str(err)}


    def drop_items_to_cursor_target(self, session_token: str, items: list) -> dict:
        """
        창 밖으로 드래그해 놓은 순간의 마우스 커서 위치를 감지해:
        - 바탕화면 또는 열린 Windows 탐색기 창 위면 해당 폴더에 즉시 직접 복사
        - 그 외 영역이면 클립보드(CF_HDROP) 복사 + 탐색기 열기
        - 앱 창 내부면 insideSelf=True 반환 (아무 동작 안 함)
        """
        target = detect_cursor_drop_target()
        if target.get("insideSelf"):
            return {"ok": False, "insideSelf": True}

        target_dir = target.get("targetDir") or ""
        if target_dir and os.path.isdir(target_dir):
            try:
                res = download_items_to_local_dir(
                    session_token,
                    items,
                    target_dir,
                    progress_cb=self._emit_progress,
                )
                top_paths = res.get("topPaths") or []
                if top_paths:
                    copy_paths_to_windows_clipboard(top_paths)
                label = "바탕화면" if target.get("targetKind") == "desktop" else (os.path.basename(target_dir.rstrip("\\/")) or target_dir)
                return {
                    "ok": True,
                    "mode": "direct_drop",
                    "targetDir": target_dir,
                    "targetName": label,
                    **res,
                }
            except Exception as err:
                return {"ok": False, "error": str(err)}

        res = self.copy_items_for_explorer_paste(session_token, items, True)
        if res.get("ok"):
            res["mode"] = "clipboard"
        return res


def find_browser_executable():
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    for cmd in ("msedge", "chrome", "google-chrome", "chromium"):
        found = shutil.which(cmd)
        if found:
            return found
    return None


def launch():
    if not PORTAL_URL.startswith("https://"):
        print("[설정 필요] PORTAL_URL에 배포된 HTTPS 주소를 입력해 주세요.")
        sys.exit(1)

    # 1순위: pywebview 하이브리드 네이티브 데스크톱 창 (13.1 자동패치 + 탐색기 브리지 활성화)
    try:
        import webview  # type: ignore

        api = PortalNativeApi()
        window = webview.create_window(
            WINDOW_TITLE,
            PORTAL_URL,
            js_api=api,
            width=1320,
            height=850,
            min_size=(520, 640),
        )
        api._window = window
        webview.start(debug=False)
        return
    except Exception as err:
        print(f"[안내] pywebview 실행 불가({err}) → Edge/Chrome 앱 모드로 실행합니다.")

    # 2순위 폴백: Edge/Chrome 독립 앱 창
    browser = find_browser_executable()
    if browser:
        subprocess.Popen([browser, f"--app={PORTAL_URL}", "--window-size=1320,850"])
        return

    webbrowser.open(PORTAL_URL)


if __name__ == "__main__":
    launch()
