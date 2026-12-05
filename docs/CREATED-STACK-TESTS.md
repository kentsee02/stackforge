# Generated stack acceptance

These checks use temporary project and workspace folders. The acceptance script creates each project through the normal HTTP entry point, installs dependencies, makes a local first commit, and verifies build and test commands. It then starts the project through the manager on free loopback ports, opens its ready API and documentation links, and stops the project.

## FastAPI

- `fastapi-api` creates a backend-only project with no database. It validates the uv lockfile, Python tests, API health, Swagger, and the absence of the database endpoint.
- `fastapi-postgres` creates React, FastAPI, and PostgreSQL. The health and database queries travel through the frontend proxy to the generated API.
- `fastapi-mysql` exercises the same flow with Vue and MySQL 8.4.
- `fastapi-sqlite` creates a Vue app with a file database. It inspects the real SQLite schema, downloads an archive, previews restoration to the missing original file, and checks the restored schema. Docker is unnecessary.

Run `node scripts/integration/create-stacks.mjs fastapi-api` for the API-only case. Docker-backed cases require a Linux Docker container engine. The GitHub CI matrix runs the API-only case on Windows and the database cases on Linux. Generated projects require uv 0.10.8 or newer. The installer uses an isolated Python 3.12 environment and creates a lockfile that remains in the project after generation.
