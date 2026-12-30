from contextlib import closing
import sqlite3
from typing import Literal
from urllib.parse import urlsplit

import httpx
import win32crypt
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, SecretStr

Kind = Literal["text", "image", "video"]


class Config(BaseModel):
    base: str
    model: str
    key: SecretStr = SecretStr("")
    clear: bool = False


def routes(path):
    api = APIRouter(prefix="/api/models")
    with closing(sqlite3.connect(path)) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS models
            (kind TEXT PRIMARY KEY, base TEXT, model TEXT, secret BLOB)""")

    @api.get("")
    def configs():
        with closing(sqlite3.connect(path)) as db:
            return {k: dict(base=b, model=m, saved=bool(s))
                    for k,b,m,s in db.execute("SELECT kind,base,model,length(secret) FROM models")}

    @api.put("/{kind}")
    def save(kind: Kind, config: Config):
        base = config.base.strip().rstrip("/")
        model = config.model.strip()
        try:
            u = urlsplit(base)
            valid = u.hostname and not (u.username or u.password or u.query or u.fragment)
            valid = valid and (u.scheme == "https" or
                (u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1", "::1")))
            httpx.URL(base)
        except (ValueError, httpx.InvalidURL):
            valid = False
        if not valid or not model or any(c.isspace() or c in "@\\" for c in base):
            raise HTTPException(400, "请填写有效的 HTTPS 接口根地址和模型 ID，本机可用 HTTP")
        key = config.key.get_secret_value().strip()
        if key and (not key.isascii() or not key.isprintable()):
            raise HTTPException(400, "密钥格式错误")
        with closing(sqlite3.connect(path)) as db, db:
            row = db.execute("SELECT base,secret FROM models WHERE kind=?", (kind,)).fetchone()
            secret = row[1] if row else None
            if config.clear:
                secret = None
            elif key:
                secret = win32crypt.CryptProtectData(key.encode(), "DDW", None,None,None,1)
            elif secret and row[0] != base:
                raise HTTPException(400, "地址已改变，请重新输入密钥或选择清除密钥")
            db.execute("INSERT OR REPLACE INTO models VALUES(?,?,?,?)", (kind,base,model,secret))
        return dict(base=base, model=model, saved=bool(secret))

    @api.post("/{kind}/test")
    def test(kind: Kind):
        with closing(sqlite3.connect(path)) as db:
            row = db.execute("SELECT base,model,secret FROM models WHERE kind=?", (kind,)).fetchone()
        if not row:
            raise HTTPException(400, "请先保存配置")
        base, model, secret = row
        try:
            headers = {}
            if secret:
                key = win32crypt.CryptUnprotectData(secret,None,None,None,1)[1].decode()
                headers["Authorization"] = "Bearer " + key
            r = httpx.get(base+"/models",headers=headers,timeout=8,follow_redirects=False)
            if r.status_code != 200:
                raise HTTPException(400,f"模型列表返回 HTTP {r.status_code}，请检查地址、权限及接口兼容性")
            ids = [item["id"] for item in r.json()["data"]]
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(400,"读取模型列表失败，请检查网络、密钥和接口格式")
        return {"message":"已在模型列表中找到该 ID" if model in ids else "接口可达，列表中未找到该 ID"}
    return api
