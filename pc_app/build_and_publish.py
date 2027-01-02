"""
오독포탈 하이브리드 PC 앱 원클릭 빌드 및 13.1.Patch_AuDocPortal 배포 스크립트
- AuDoc_Drive_Portal.py의 PC_APP_VERSION을 자동 읽어 실행파일명과 patch_manifest.json을 항상 동기화한다.
"""
import datetime
import json
import os
import re
import shutil
import subprocess
import sys

BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def read_app_version() -> str:
    src_path = os.path.join(BASE_DIR, "AuDoc_Drive_Portal.py")
    with open(src_path, "r", encoding="utf-8") as fp:
        m = re.search(r'^PC_APP_VERSION\s*=\s*["\']([^"\']+)["\']', fp.read(), flags=re.MULTILINE)
    if not m:
        raise RuntimeError("AuDoc_Drive_Portal.py에서 PC_APP_VERSION을 찾을 수 없습니다.")
    return m.group(1).strip()


APP_VER = read_app_version()
EXE_STEM = f"AuDoc_Drive_Portal_v{APP_VER}"
EXE_NAME = f"{EXE_STEM}.exe"


def run_cmd(cmd):
    print(">", " ".join(cmd))
    res = subprocess.run(cmd, cwd=BASE_DIR)
    if res.returncode != 0:
        raise RuntimeError(f"명령 실행 실패 (코드 {res.returncode})")


def sync_patch_manifest(version: str, exe_name: str) -> str:
    manifest_path = os.path.join(BASE_DIR, "patch_manifest.json")
    data = {}
    if os.path.exists(manifest_path):
        try:
            with open(manifest_path, "r", encoding="utf-8") as fp:
                data = json.load(fp)
        except Exception:
            data = {}
    data["version"] = version
    data["exeFileName"] = exe_name
    data["updatedAt"] = datetime.date.today().isoformat()
    data.setdefault("forceUpdate", False)
    data.setdefault("notes", f"v{version} 최신 PC 실행기 패치")
    with open(manifest_path, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
    return manifest_path


def find_gdrive_patch_folder():
    for drive in ("G", "H", "I", "D", "E", "F"):
        for sub in (
            r"내 드라이브\13.1.Patch_AuDocPortal",
            r"My Drive\13.1.Patch_AuDocPortal",
        ):
            cand = f"{drive}:\\{sub}"
            if os.path.isdir(cand):
                return cand
    return ""


def main():
    print("============================================================")
    print(f"  오독포탈 (AuDoc Portal) 하이브리드 PC 앱 v{APP_VER} 빌드")
    print("============================================================")
    print()

    # 1) 필수 패키지 설치 (pywebview, pyinstaller)
    run_cmd([sys.executable, "-m", "pip", "install", "-r", "requirements.txt"])

    # 2) PyInstaller 단일 .exe 빌드
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--onefile",
        "--windowed",
        "--name", EXE_STEM,
    ]
    ico_path = os.path.join(BASE_DIR, "audoc_icon.ico")
    if os.path.exists(ico_path):
        cmd.extend(["--icon", ico_path])
    cmd.append("AuDoc_Drive_Portal.py")
    run_cmd(cmd)

    dist_dir = os.path.join(BASE_DIR, "dist")
    built_exe = os.path.join(dist_dir, EXE_NAME)
    if not os.path.exists(built_exe):
        raise RuntimeError(f"빌드된 실행파일을 찾을 수 없습니다: {built_exe}")

    manifest_src = sync_patch_manifest(APP_VER, EXE_NAME)
    manifest_dst = os.path.join(dist_dir, "patch_manifest.json")
    shutil.copy2(manifest_src, manifest_dst)

    print()
    print(f"[완료] {built_exe} 생성 성공!")

    # 3) 구글 드라이브 동기화 폴더(10.Program\12,AuDocPortal 및 13.1.Patch_AuDocPortal) 자동 복사
    patch_dir = find_gdrive_patch_folder()
    if patch_dir:
        shutil.copy2(built_exe, os.path.join(patch_dir, EXE_NAME))
        shutil.copy2(manifest_dst, os.path.join(patch_dir, "patch_manifest.json"))
        print(f"[자동 업로드 완료] {patch_dir} 폴더에 최신 패치가 복사되었습니다!")
        drive_root = os.path.dirname(patch_dir)
        prog_dir = os.path.join(drive_root, "10.Program", "12,AuDocPortal")
        if os.path.isdir(prog_dir):
            shutil.copy2(built_exe, os.path.join(prog_dir, EXE_NAME))
            print(f"[자동 업로드 완료] {prog_dir} 폴더에도 실행파일이 복사되었습니다!")
    else:
        print()
        print("[안내] 아래 2개 파일을 구글 드라이브 '13.1.Patch_AuDocPortal' 폴더에 업로드해 주세요:")
        print(f"  1) {built_exe}")
        print(f"  2) {manifest_dst}")


if __name__ == "__main__":
    try:
        main()
    except Exception as err:
        print()
        print(f"[오류] {err}")
        sys.exit(1)
