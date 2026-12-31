"""
오독포탈 하이브리드 PC 앱 v6.0 원클릭 빌드 및 13.1.Patch_AuDocPortal 배포 스크립트
"""
import os
import shutil
import subprocess
import sys

APP_VER = "6.0"
EXE_STEM = f"AuDoc_Drive_Portal_v{APP_VER}"
EXE_NAME = f"{EXE_STEM}.exe"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def run_cmd(cmd):
    print(">", " ".join(cmd))
    res = subprocess.run(cmd, cwd=BASE_DIR)
    if res.returncode != 0:
        raise RuntimeError(f"명령 실행 실패 (코드 {res.returncode})")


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

    manifest_src = os.path.join(BASE_DIR, "patch_manifest.json")
    manifest_dst = os.path.join(dist_dir, "patch_manifest.json")
    if os.path.exists(manifest_src):
        shutil.copy2(manifest_src, manifest_dst)

    print()
    print(f"[완료] {built_exe} 생성 성공!")

    # 3) 구글 드라이브 동기화 폴더(13.1.Patch_AuDocPortal)가 있으면 자동 복사
    patch_dir = find_gdrive_patch_folder()
    if patch_dir:
        shutil.copy2(built_exe, os.path.join(patch_dir, EXE_NAME))
        if os.path.exists(manifest_dst):
            shutil.copy2(manifest_dst, os.path.join(patch_dir, "patch_manifest.json"))
        print(f"[자동 업로드 완료] {patch_dir} 폴더에 최신 패치가 복사되었습니다!")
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
