from pathlib import Path
from contextlib import closing
import sqlite3
import os

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("DDW_DATABASE", ROOT / "stories.sqlite3"))
app = FastAPI(title="叙影工作台")

with closing(sqlite3.connect(DB)) as db:
    db.execute("""CREATE TABLE IF NOT EXISTS stories (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1, updated TEXT DEFAULT CURRENT_TIMESTAMP
    )""")


class Story(BaseModel):
    title: str
    body: str
    id: int | None = None
    revision: int = 0


METADATA = "id,title,revision,updated"


@app.get("/api/stories")
def stories(summary: bool = False):
    """The sidebar needs only metadata. Keep the original full export for older clients."""
    fields = METADATA if summary else "*"
    with closing(sqlite3.connect(DB)) as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute(
            f"SELECT {fields} FROM stories ORDER BY updated DESC,id DESC")]


@app.get("/api/stories/{story_id}")
def read_story(story_id: int):
    with closing(sqlite3.connect(DB)) as db:
        db.row_factory = sqlite3.Row
        row = db.execute("SELECT * FROM stories WHERE id=?", (story_id,)).fetchone()
        if not row:
            raise HTTPException(404, "未找到小说，请刷新小说库")
        return dict(row)


@app.post("/api/stories")
def save(story: Story, summary: bool = False):
    title = story.title.strip()
    if not title or not story.body.strip():
        raise HTTPException(422, "请填写标题和正文")
    with closing(sqlite3.connect(DB)) as db, db:
        db.row_factory = sqlite3.Row
        if story.id is None:
            key = db.execute("INSERT INTO stories(title,body) VALUES(?,?)",
                             (title, story.body)).lastrowid
        else:
            key = story.id
            # An unchanged save must not detach the analysis for this revision.
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("""SELECT title=? AND body=? FROM stories
                                    WHERE id=? AND revision=?""",
                                 (title, story.body, key, story.revision)).fetchone()
            if current is None:
                raise HTTPException(409, "版本已变化，请导出备份后刷新")
            if not current[0]:
                db.execute("""UPDATE stories SET title=?,body=?,revision=revision+1,
                             updated=CURRENT_TIMESTAMP WHERE id=?""", (title, story.body, key))
        fields = METADATA if summary else "*"
        return dict(db.execute(f"SELECT {fields} FROM stories WHERE id=?", (key,)).fetchone())


from models import routes
app.include_router(routes(DB))
from novel_analysis import routes as analysis_routes
app.include_router(analysis_routes(DB))
from production import routes as production_routes
app.include_router(production_routes(DB))
from causal_reference import routes as reference_routes
app.include_router(reference_routes(DB))
from episodes import routes as episode_routes
app.include_router(episode_routes(DB))
from characters import routes as character_routes
app.include_router(character_routes(DB))
from video_workbench import routes as video_routes
app.include_router(video_routes(DB))
from video_experiment import routes as experiment_routes
app.include_router(experiment_routes(DB))
app.mount("/", StaticFiles(directory=ROOT / "frontend/dist", html=True, check_dir=False))


