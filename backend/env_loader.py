# backend/env_loader.py
"""Carga el archivo .env en local. En Vercel las variables ya están en el entorno."""
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv


def load_backend_env() -> Optional[str]:
    backend_dir = Path(__file__).resolve().parent
    resolved = None
    for env_path in (backend_dir.parent / ".env", backend_dir / ".env"):
        if env_path.exists():
            load_dotenv(env_path, override=False)
            resolved = str(env_path)
    return resolved
