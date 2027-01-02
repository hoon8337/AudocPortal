"""
오독포탈 (AuDoc Portal) v6.7.3 — 하이브리드 Windows PC 전용 앱
- 웹 UI는 Netlify 정식 주소(https://hoon8337.github.io/AudocPortal/)를 실시간 로드
- 13.1.Patch_AuDocPortal 구글 드라이브 폴더 연동 자동 버전 비교 및 원클릭 .exe 자가 패치
- Windows 탐색기 폴더 네이티브 복사(CF_HDROP 클립보드 Ctrl+V) + 탐색기 폴더 직접 저장 + 탐색기 드래그 창 브리지
"""

import base64
import ctypes
from ctypes import wintypes
import json
import os
import re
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

PC_APP_VERSION = "6.7.3"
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
def build_batches(files: list, max_count: int = 8, max_bytes: int = 10 * 1024 * 1024) -> list:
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


def download_chunked_file_parallel(
    session_token: str,
    file_id: str,
    total_sz: int,
    ch_sz: int,
    target_path: str,
    progress_cb=None,
    max_workers: int = 4,
) -> int:
    """15MB 초과 대용량 파일을 4중 병렬 청크로 수신하여 순서대로 디스크에 저장."""
    if total_sz <= 0:
        with open(target_path, "wb"):
            pass
        return 0

    ch_sz = max(1024 * 1024, min(10 * 1024 * 1024, int(ch_sz or (8 * 1024 * 1024))))
    ranges = []
    off = 0
    idx = 0
    while off < total_sz:
        ranges.append((idx, off, min(ch_sz, total_sz - off)))
        off += ch_sz
        idx += 1

    parts = [None] * len(ranges)
    lock = threading.Lock()
    loaded = {"bytes": 0}

    def fetch_one(job):
        j_idx, j_off, j_len = job
        ch = call_gas_api(
            "getDownloadChunk",
            {
                "sessionToken": session_token,
                "fileId": file_id,
                "offset": j_off,
                "length": j_len,
            },
            timeout=120,
        )
        if not ch or not ch.get("ok"):
            raise RuntimeError("청크 다운로드 실패")
        b = base64.b64decode(ch.get("base64") or "")
        parts[j_idx] = b
        with lock:
            loaded["bytes"] += len(b)
            if progress_cb:
                pct = 10 + int((loaded["bytes"] / max(1, total_sz)) * 85)
                progress_cb(min(96, pct), f"병렬 다운로드 중... ({min(96, pct)}%)")

    workers = min(max_workers, max(1, len(ranges)))
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(fetch_one, job) for job in ranges]
        for fut in futs:
            fut.result()

    written = 0
    with open(target_path, "wb") as fp_out:
        for part in parts:
            if part:
                fp_out.write(part)
                written += len(part)
    return written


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
                elif r.get("mode") == "chunked" and r.get("fileId"):
                    download_chunked_file_parallel(
                        session_token,
                        r["fileId"],
                        int(r.get("size") or 0),
                        int(r.get("chunkSize") or (8 * 1024 * 1024)),
                        target_path,
                    )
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

    with ThreadPoolExecutor(max_workers=6) as ex:
        list(ex.map(process_batch, batches))

    return {
        "okCount": state["ok"],
        "failedCount": state["failed"],
        "largeFiles": state["large"],
        "total": total,
        "destDir": dest_dir,
        "topPaths": _collect_top_paths(dest_dir, items),
    }



def get_windows_downloads_dir() -> str:
    """Windows 레지스트리의 실제 다운로드 폴더 경로를 우선 조회하고, 실패 시 ~/Downloads 반환."""
    if os.name == "nt":
        try:
            import winreg  # type: ignore
            subkey = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, subkey) as key:
                val, _ = winreg.QueryValueEx(key, "{374DE290-123F-4565-9164-39C4925E467B}")
                expanded = os.path.expandvars(str(val or "").strip())
                if expanded and os.path.isdir(expanded):
                    return expanded
        except Exception:
            pass
    d = os.path.join(os.path.expanduser("~"), "Downloads")
    os.makedirs(d, exist_ok=True)
    return d


def make_unique_filepath(dest_dir: str, filename: str) -> str:
    """동일 파일명이 이미 존재하면 크롬처럼 '이름 (1).확장자' 형태로 고유 경로 생성."""
    safe_name = os.path.basename(str(filename or "download").replace("/", "_").replace("\\", "_")).strip() or "download"
    base, ext = os.path.splitext(safe_name)
    candidate = os.path.join(dest_dir, safe_name)
    idx = 1
    while os.path.exists(candidate):
        candidate = os.path.join(dest_dir, f"{base} ({idx}){ext}")
        idx += 1
    return candidate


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


def resolve_patched_exe_path(current_exe: str, target_version: str = "", remote_filename: str = "") -> str:
    """
    기존 실행파일명에 옛 버전 정보(예: _v6.6.6, _6.6.6)가 포함되어 있으면
    새 버전 번호로 실행파일명을 자동 갱신하고, 버전 없는 고정 파일명(AuDoc_Drive_Portal.exe 등)은 그대로 유지한다.
    """
    current_exe = os.path.abspath(current_exe)
    parent_dir = os.path.dirname(current_exe)
    base_name = os.path.basename(current_exe)

    ver = str(target_version or "").strip().lstrip("vV")
    if not ver and remote_filename:
        m_rem = re.search(r"v?(\d+\.\d+(?:\.\d+)?)", str(remote_filename), flags=re.IGNORECASE)
        if m_rem:
            ver = m_rem.group(1)

    if not ver:
        return current_exe

    # 1) v6.6.6 형태 치환 (대소문자 무관, 기존 접두사·한글명 유지)
    if re.search(r"v\d+\.\d+(?:\.\d+)?", base_name, flags=re.IGNORECASE):
        new_base = re.sub(r"v\d+\.\d+(?:\.\d+)?", f"v{ver}", base_name, count=1, flags=re.IGNORECASE)
        return os.path.join(parent_dir, new_base)

    # 2) 구분자 뒤 숫자 버전(_6.6.6.exe, -6.6.6.exe 등) 치환
    if re.search(r"(?<=[_\-\s])\d+\.\d+(?:\.\d+)?(?=\.exe$|[_\-\s])", base_name, flags=re.IGNORECASE):
        new_base = re.sub(
            r"(?<=[_\-\s])\d+\.\d+(?:\.\d+)?(?=\.exe$|[_\-\s])",
            ver,
            base_name,
            count=1,
            flags=re.IGNORECASE,
        )
        return os.path.join(parent_dir, new_base)

    # 3) 버전 표기가 없는 고정 파일명(예: AuDoc_Drive_Portal.exe)은 그대로 덮어쓰기 유지
    return current_exe


def apply_exe_self_patch(new_exe_path: str, target_version: str = "", remote_filename: str = "") -> None:
    """현재 실행 중인 .exe를 새 .exe로 교체(옛 버전 파일명 자동 갱신 + 바로가기 동기화) 후 자동 재실행."""
    if not getattr(sys, "frozen", False):
        # 개발(python .py 실행) 모드에서는 안내만 반환
        raise RuntimeError(f"개발 모드(.py)에서는 자동 교체를 건너뜁니다. 다운로드 위치: {new_exe_path}")

    current_exe = os.path.abspath(sys.executable)
    target_exe = resolve_patched_exe_path(current_exe, target_version=target_version, remote_filename=remote_filename)
    bat_path = os.path.join(tempfile.gettempdir(), "audoc_portal_self_patch.bat")
    pid = os.getpid()

    renamed = os.path.normcase(target_exe) != os.path.normcase(current_exe)
    bat_lines = [
        "@echo off",
        ":waitloop",
        f'tasklist /FI "PID eq {pid}" 2>NUL | find /I "{pid}" >NUL',
        'if "%ERRORLEVEL%"=="0" (',
        "  timeout /t 1 /nobreak >nul",
        "  goto waitloop",
        ")",
    ]
    if renamed:
        ps_old = current_exe.replace("'", "''")
        ps_new = target_exe.replace("'", "''")
        ps_update_lnk = (
            "$ws = New-Object -ComObject WScript.Shell; "
            "$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')); "
            "foreach ($d in $dirs) { if (Test-Path $d) { "
            "Get-ChildItem -Path $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object { "
            "try { $s = $ws.CreateShortcut($_.FullName); "
            f"if ($s.TargetPath -ieq '{ps_old}') {{ $s.TargetPath = '{ps_new}'; $s.Save(); }} "
            "} catch {} } } }"
        )
        bat_lines.extend([
            f'move /Y "{new_exe_path}" "{target_exe}" >nul',
            f'if exist "{target_exe}" (',
            f'  del /F /Q "{current_exe}" >nul 2>&1',
            f'  powershell -NoProfile -ExecutionPolicy Bypass -Command "{ps_update_lnk}" >nul 2>&1',
            f'  start "" "{target_exe}"',
            ") else (",
            f'  move /Y "{new_exe_path}" "{current_exe}" >nul',
            f'  start "" "{current_exe}"',
            ")",
        ])
    else:
        bat_lines.extend([
            f'move /Y "{new_exe_path}" "{current_exe}" >nul',
            f'start "" "{current_exe}"',
        ])
    bat_lines.append('del "%~f0"')

    with open(bat_path, "w", encoding="cp949", errors="replace", newline="\r\n") as fp:
        fp.write("\n".join(bat_lines) + "\n")

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    subprocess.Popen(["cmd.exe", "/c", bat_path], creationflags=creation_flags)
    os._exit(0)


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
            "exeName": os.path.basename(sys.executable) if getattr(sys, "frozen", False) else "",
            "platform": sys.platform,
        }

    def set_window_title(self, title: str) -> dict:
        """웹 UI 최신 버전과 Windows 상단 타이틀바 텍스트를 실시간 동기화."""
        if not self._window:
            return {"ok": False, "error": "앱 창이 준비되지 않았습니다."}
        try:
            clean = str(title or "").strip()
            if clean:
                self._window.set_title(clean)
            return {"ok": True, "title": clean}
        except Exception as err:
            return {"ok": False, "error": str(err)}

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
            apply_exe_self_patch(
                new_exe,
                target_version=str(patch_info.get("latestVersion") or ""),
                remote_filename=str(patch_info.get("fileName") or ""),
            )
            return {"ok": True}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def save_items_to_pc_folder(self, session_token: str, items: list) -> dict:
        """Windows 네이티브 폴더 선택창 → 초고속 멀티스레드로 원본 폴더 그대로 직접 저장."""
        if not self._window:
            return {"ok": False, "error": "앱 창이 준비되지 않았습니다."}
        import webview  # type: ignore

        selected = self._window.create_file_dialog(webview.FOLDER_DIALOG)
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

    def _emit_download_progress(self, dl_id: str, pct: int, status: str, detail: str = ""):
        if not self._window:
            return
        try:
            js = (
                "if(window.onNativeDownloadItemProgress)"
                f"window.onNativeDownloadItemProgress({json.dumps(str(dl_id), ensure_ascii=False)}, {int(pct)}, {json.dumps(status, ensure_ascii=False)}, {json.dumps(detail, ensure_ascii=False)});"
            )
            self._window.evaluate_js(js)
        except Exception:
            pass

    def get_downloads_dir(self) -> dict:
        try:
            return {"ok": True, "path": get_windows_downloads_dir()}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def reveal_in_explorer(self, target_path: str = "") -> dict:
        """Windows 탐색기를 열어 해당 파일을 선택한 상태(또는 폴더)로 즉시 이동."""
        try:
            path = str(target_path or "").strip()
            if not path or not os.path.exists(path):
                path = get_windows_downloads_dir()
            norm = os.path.normpath(path)
            if os.name == "nt":
                if os.path.isfile(norm):
                    subprocess.Popen(["explorer", "/select,", norm])
                else:
                    subprocess.Popen(["explorer", norm])
            else:
                webbrowser.open("file://" + norm)
            return {"ok": True, "openedPath": norm}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def open_file_native(self, target_path: str) -> dict:
        """다운로드된 파일을 Windows 기본 연결 프로그램으로 바로 실행."""
        try:
            norm = os.path.normpath(str(target_path or "").strip())
            if not norm or not os.path.exists(norm):
                return {"ok": False, "error": "파일을 찾을 수 없습니다."}
            if os.name == "nt":
                os.startfile(norm)
            else:
                webbrowser.open("file://" + norm)
            return {"ok": True, "openedPath": norm}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def download_file_to_downloads(self, session_token: str, file_id: str, file_name: str, dl_id: str = "") -> dict:
        """단일 파일을 Windows 기본 다운로드 폴더에 직접 저장(대용량 4중 병렬 청크 지원)."""
        downloads_dir = get_windows_downloads_dir()
        os.makedirs(downloads_dir, exist_ok=True)
        try:
            self._emit_download_progress(dl_id, 5, "다운로드 준비 중...", downloads_dir)
            r = call_gas_api("getDownloadData", {"sessionToken": session_token, "fileId": file_id}, timeout=120)
            actual_name = r.get("fileName") or file_name or "download"
            target_path = make_unique_filepath(downloads_dir, actual_name)

            if r.get("mode") == "base64" and r.get("base64") is not None:
                self._emit_download_progress(dl_id, 65, "파일 저장 중...", target_path)
                data = base64.b64decode(r["base64"])
                with open(target_path, "wb") as fp:
                    fp.write(data)
                self._emit_download_progress(dl_id, 100, "저장 완료", target_path)
                return {
                    "ok": True,
                    "savedPath": target_path,
                    "folderPath": downloads_dir,
                    "fileName": os.path.basename(target_path),
                    "size": len(data),
                }

            if r.get("mode") == "chunked" and r.get("fileId"):
                written = download_chunked_file_parallel(
                    session_token,
                    r["fileId"],
                    int(r.get("size") or 0),
                    int(r.get("chunkSize") or (8 * 1024 * 1024)),
                    target_path,
                    progress_cb=lambda p, msg: self._emit_download_progress(dl_id, p, msg, os.path.basename(target_path)),
                )
                self._emit_download_progress(dl_id, 100, "저장 완료", target_path)
                return {
                    "ok": True,
                    "savedPath": target_path,
                    "folderPath": downloads_dir,
                    "fileName": os.path.basename(target_path),
                    "size": written,
                }

            if r.get("mode") == "url" and r.get("downloadUrl"):
                self._emit_download_progress(dl_id, 30, "대용량 파일 다운로드 중...", os.path.basename(target_path))
                req = urllib.request.Request(r["downloadUrl"], headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=180) as resp_u, open(target_path, "wb") as fp_u:
                    written = 0
                    while True:
                        chunk = resp_u.read(1024 * 256)
                        if not chunk:
                            break
                        fp_u.write(chunk)
                        written += len(chunk)
                self._emit_download_progress(dl_id, 100, "저장 완료", target_path)
                return {
                    "ok": True,
                    "savedPath": target_path,
                    "folderPath": downloads_dir,
                    "fileName": os.path.basename(target_path),
                    "size": written,
                }

            return {"ok": False, "error": "서버에서 지원하지 않는 다운로드 형식입니다."}
        except Exception as err:
            return {"ok": False, "error": str(err)}

    def download_files_to_downloads(self, session_token: str, items: list, dl_id: str = "") -> dict:
        """여러 선택 파일을 Windows 기본 다운로드 폴더에 한 번에 병렬 저장."""
        downloads_dir = get_windows_downloads_dir()
        os.makedirs(downloads_dir, exist_ok=True)
        if not items:
            return {"ok": False, "error": "다운로드할 파일이 없습니다."}

        total = len(items)
        self._emit_download_progress(dl_id, 5, f"⚡ {total}개 파일 병렬 수신 시작...", downloads_dir)

        small_items = [it for it in items if int(it.get("size") or 0) <= 15 * 1024 * 1024]
        large_items = [it for it in items if int(it.get("size") or 0) > 15 * 1024 * 1024]
        batches = build_batches(small_items, max_count=8, max_bytes=10 * 1024 * 1024) if small_items else []

        lock = threading.Lock()
        state = {"done": 0, "ok": 0, "failed": 0, "bytes": 0, "paths": []}

        def reserve_path(fname: str) -> str:
            with lock:
                p = make_unique_filepath(downloads_dir, fname or "download")
                # 예약 생성으로 동시 스레드 파일명 충돌 방지
                with open(p, "wb"):
                    pass
                return p

        def mark_done(ok: bool, path: str = "", sz: int = 0, label: str = ""):
            with lock:
                state["done"] += 1
                if ok:
                    state["ok"] += 1
                    state["bytes"] += int(sz or 0)
                    if path:
                        state["paths"].append(path)
                else:
                    state["failed"] += 1
                pct = 5 + int((state["done"] / max(1, total)) * 93)
                self._emit_download_progress(
                    dl_id,
                    min(98, pct),
                    f"⚡ 병렬 저장 중 ({state['done']} / {total})",
                    label or os.path.basename(path) if path else downloads_dir,
                )

        def run_small_batch(batch):
            file_map = {f["id"]: f for f in batch}
            req_files = [{"id": f["id"], "name": f["name"]} for f in batch]
            try:
                resp = call_gas_api(
                    "getFilesBatchForZip",
                    {"sessionToken": session_token, "files": req_files},
                    timeout=120,
                )
                res_list = resp.get("results") or []
                seen = set()
                for r in res_list:
                    fid = r.get("id")
                    meta = file_map.get(fid)
                    if not meta:
                        continue
                    seen.add(fid)
                    fname = r.get("fileName") or meta.get("name") or "download"
                    if r.get("mode") == "base64" and r.get("base64") is not None:
                        target_path = reserve_path(fname)
                        data = base64.b64decode(r["base64"])
                        with open(target_path, "wb") as fp:
                            fp.write(data)
                        mark_done(True, target_path, len(data), os.path.basename(target_path))
                    elif r.get("mode") == "chunked" and r.get("fileId"):
                        target_path = reserve_path(fname)
                        written = download_chunked_file_parallel(
                            session_token,
                            r["fileId"],
                            int(r.get("size") or 0),
                            int(r.get("chunkSize") or (8 * 1024 * 1024)),
                            target_path,
                        )
                        mark_done(True, target_path, written, os.path.basename(target_path))
                    else:
                        mark_done(False, "", 0, fname)
                for f in batch:
                    if f["id"] not in seen:
                        mark_done(False, "", 0, f.get("name", ""))
            except Exception:
                for f in batch:
                    run_single_item(f)

        def run_single_item(it):
            fname = it.get("name") or "download"
            try:
                r = call_gas_api("getDownloadData", {"sessionToken": session_token, "fileId": it["id"]}, timeout=120)
                actual_name = r.get("fileName") or fname
                target_path = reserve_path(actual_name)
                if r.get("mode") == "base64" and r.get("base64") is not None:
                    data = base64.b64decode(r["base64"])
                    with open(target_path, "wb") as fp:
                        fp.write(data)
                    mark_done(True, target_path, len(data), os.path.basename(target_path))
                elif r.get("mode") == "chunked" and r.get("fileId"):
                    written = download_chunked_file_parallel(
                        session_token,
                        r["fileId"],
                        int(r.get("size") or 0),
                        int(r.get("chunkSize") or (8 * 1024 * 1024)),
                        target_path,
                    )
                    mark_done(True, target_path, written, os.path.basename(target_path))
                elif r.get("mode") == "url" and r.get("downloadUrl"):
                    req = urllib.request.Request(r["downloadUrl"], headers={"User-Agent": "Mozilla/5.0"})
                    written = 0
                    with urllib.request.urlopen(req, timeout=180) as resp_u, open(target_path, "wb") as fp_u:
                        while True:
                            chunk = resp_u.read(1024 * 256)
                            if not chunk:
                                break
                            fp_u.write(chunk)
                            written += len(chunk)
                    mark_done(True, target_path, written, os.path.basename(target_path))
                else:
                    mark_done(False, "", 0, actual_name)
            except Exception:
                mark_done(False, "", 0, fname)

        try:
            with ThreadPoolExecutor(max_workers=5) as ex:
                futs = [ex.submit(run_small_batch, b) for b in batches]
                futs += [ex.submit(run_single_item, lf) for lf in large_items]
                for fut in futs:
                    fut.result()

            first_path = state["paths"][0] if state["paths"] else ""
            self._emit_download_progress(dl_id, 100, f"{state['ok']}개 저장 완료", first_path or downloads_dir)
            return {
                "ok": state["ok"] > 0,
                "okCount": state["ok"],
                "failedCount": state["failed"],
                "totalBytes": state["bytes"],
                "savedPath": first_path,
                "folderPath": downloads_dir,
                "error": "" if state["ok"] > 0 else "다운로드에 실패했습니다.",
            }
        except Exception as err:
            return {"ok": False, "error": str(err)}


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
        storage_dir = os.path.join(
            os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
            "AuDocPortal",
            "webview_data",
        )
        os.makedirs(storage_dir, exist_ok=True)
        try:
            webview.start(debug=False, private_mode=False, storage_path=storage_dir)
        except TypeError:
            webview.start(debug=False, private_mode=False)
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
