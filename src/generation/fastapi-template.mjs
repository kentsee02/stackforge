function databaseSource(database) {
  if (database === 'sqlserver')
    return `from contextlib import closing
import os

import mssql_python


def check_database():
    password = os.environ["DB_PASSWORD"].replace("}", "}}")
    port = int(os.getenv("DB_PORT", "1433"))
    settings = (
        f"Server=127.0.0.1,{port};Database=app;UID=sa;PWD={{{password}}};"
        "Encrypt=yes;TrustServerCertificate=yes"
    )
    with closing(mssql_python.connect(settings, timeout=4)) as connection:
        with closing(connection.cursor()) as cursor:
            cursor.execute("SELECT 1")
            return cursor.fetchone()[0] == 1
`;
  const postgres = database === 'postgres';
  return `import os

import ${postgres ? 'psycopg' : 'pymysql'}


def check_database():
    connection = ${postgres ? 'psycopg' : 'pymysql'}.connect(
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("DB_PORT", "${postgres ? 5432 : 3306}")),
        ${postgres ? 'dbname' : 'database'}=os.getenv("DB_NAME", "app"),
        user=os.getenv("DB_USER", "app"),
        password=os.getenv("DB_PASSWORD"),
        connect_timeout=3,
${postgres ? '        options="-c statement_timeout=3000",\n' : '        read_timeout=3,\n'}    )
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            return cursor.fetchone() == (1,)
    finally:
        connection.close()
`;
}

export function fastapiFiles({ name, database }) {
  const driver = {
    postgres: 'psycopg[binary]==3.3.9',
    mysql: 'PyMySQL[rsa]==1.2.4',
    sqlserver: 'mssql-python==1.19.0'
  }[database];
  const sqlite = database === 'sqlite';
  return {
    'backend/.python-version': '3.12\n',
    'backend/pyproject.toml': `[project]
name = "${name}-api"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = [
    "fastapi==0.165.1",
    "uvicorn==0.55.0",${driver ? `\n    "${driver}",` : ''}
]

[dependency-groups]
dev = ["httpx==0.29.0"]

[tool.fastapi]
entrypoint = "app.main:app"
`,
    'backend/app/__init__.py': '',
    'backend/app/main.py': `${sqlite ? 'from contextlib import asynccontextmanager\n\n' : ''}from fastapi import FastAPI${database !== 'none' ? ', HTTPException\n\nfrom app.database import check_database' : ''}${sqlite ? ', initialize_database' : ''}

${
  sqlite
    ? `@asynccontextmanager
async def lifespan(_app):
    initialize_database()
    yield


`
    : ''
}app = FastAPI(title="${name} API"${sqlite ? ', lifespan=lifespan' : ''})


@app.get("/api/health")
def health():
    return {"status": "ok", "message": "Hello, ${name}! The frontend and backend are connected."}
${
  database === 'none'
    ? ''
    : `

@app.get("/api/db")
def database_health():
    try:
        if check_database():
            return {"status": "ok", "database": "${database}"}
    except Exception as error:
        print(f"Database health check failed: {type(error).__name__}")
    raise HTTPException(status_code=503, detail="Database unavailable")
`
}`,
    ...(driver && { 'backend/app/database.py': databaseSource(database) }),
    ...(sqlite && {
      'backend/app/database.py': `from contextlib import closing
from pathlib import Path
import sqlite3

DATABASE_URL = "sqlite:///data/app.sqlite"
DATABASE_PATH = Path(__file__).resolve().parents[1] / DATABASE_URL.removeprefix("sqlite:///")


def initialize_database():
    DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DATABASE_PATH, timeout=3)) as connection:
        with connection:
            connection.execute("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)")


def check_database():
    with closing(sqlite3.connect(DATABASE_PATH.as_uri() + "?mode=ro", uri=True, timeout=3)) as connection:
        return connection.execute("SELECT COUNT(*) FROM notes").fetchone() is not None
`
    }),
    'backend/tests/test_health.py': `${sqlite ? 'from pathlib import Path\nfrom tempfile import TemporaryDirectory\n' : ''}from unittest import TestCase${sqlite ? '\nfrom unittest.mock import patch' : ''}

from fastapi.testclient import TestClient

from app.main import app


class HealthTests(TestCase):
${
  sqlite
    ? `    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch("app.database.DATABASE_PATH", Path(directory) / "test.sqlite"))

`
    : ''
}    def test_health(self):
        with TestClient(app) as client:
            response = client.get("/api/health")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["status"], "ok")
            self.assertIn("${name}", response.json()["message"])
            schema = client.get("/openapi.json").json()
            self.assertIn("/api/health", schema["paths"])
${
  sqlite
    ? `
    def test_database(self):
        with TestClient(app) as client:
            response = client.get("/api/db")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {"status": "ok", "database": "sqlite"})
`
    : ''
}
`
  };
}
