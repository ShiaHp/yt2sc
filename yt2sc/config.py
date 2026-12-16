"""Đường dẫn và file cấu hình. Mọi thứ nằm trong ~/.yt2sc (đổi bằng biến YT2SC_HOME)."""
import json
import os
from pathlib import Path

HOME = Path(os.environ.get("YT2SC_HOME", Path.home() / ".yt2sc"))
CONFIG_PATH = HOME / "config.json"  # chứa oauth_token SoundCloud -> quyền 600
YT_AUTH_PATH = HOME / "browser.json"  # header đăng nhập YouTube Music -> quyền 600
DB_PATH = HOME / "state.db"


def ensure_home() -> None:
    HOME.mkdir(parents=True, exist_ok=True)
    os.chmod(HOME, 0o700)


def load_config() -> dict:
    if not CONFIG_PATH.exists():
        return {}
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def save_config(cfg: dict) -> None:
    ensure_home()
    fd = os.open(CONFIG_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    os.chmod(CONFIG_PATH, 0o600)
