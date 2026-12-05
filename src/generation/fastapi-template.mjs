function databaseSource(database) {
  const postgres = database === 'postgres';
  return `import os

import ${postgres ? 'psycopg' : 'pymysql'}


def check_database():
    connection = ${postgres ? 'psycopg' : 'pymysql'}.connect(
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("DB_PORT", "${postgres ? 5432 : 3306}")),
        database=os.getenv("DB_NAME", "app"),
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
  const driver = { postgres: 'psycopg[binary]==3.3.9', mysql: 'PyMySQL[rsa]==1.2.4' }[database];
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
    'backend/app/main.py': `from fastapi import FastAPI, HTTPException${database !== 'none' ? '\n\nfrom app.database import check_database' : ''}

app = FastAPI(title="${name} API")


@app.get("/api/health")
def health():
    return {"status": "ok", "message": "Hello, ${name}! The frontend and backend are connected."}
${database === 'none' ? '' : `

@app.get("/api/db")
def database_health():
    try:
        if check_database():
            return {"status": "ok", "database": "${database}"}
    except Exception:
        pass
    raise HTTPException(status_code=503, detail="Database unavailable")
`}`,
    ...(driver && { 'backend/app/database.py': databaseSource(database) }),
    'backend/tests/test_health.py': `from unittest import TestCase

from fastapi.testclient import TestClient

from app.main import app


class HealthTests(TestCase):
    def test_health(self):
        with TestClient(app) as client:
            response = client.get("/api/health")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["status"], "ok")
            self.assertIn("${name}", response.json()["message"])
            schema = client.get("/openapi.json").json()
            self.assertIn("/api/health", schema["paths"])
`
  };
}
