# Generated stack acceptance

These checks use temporary project and workspace folders. The acceptance script creates each project through the normal HTTP entry point, installs dependencies, makes a local first commit, and verifies build and test commands. It starts the project through the manager on free loopback ports, checks its ready API and any generated documentation endpoint, and stops the project.

## Reclaiming test build artifacts

Run `npm run clean:work` for a fast read-only list of recognized test runs and historical fixtures under `work/` with removable dependency and build directories (`node_modules`, `dist`, `.venv`, `target`, `bin`, `obj`). Pass `--measure` to compute file counts and logical sizes, `--apply "run"` to clean one listed run, or `--apply-all` to remove all listed artifact directories. Shut down any active run before applying cleanup. Source files, reports, database files, and unrelated paths stay intact. For worktrees with linked folders, the cleaner checks directory identities and skips links.

## FastAPI

- `fastapi-api` creates a backend-only project with no database. It validates the uv lockfile, Python tests, API health, Swagger, and the absence of the database endpoint.
- `fastapi-postgres` creates React, FastAPI, and PostgreSQL. The health and database queries travel through the frontend proxy to the generated API.
- `fastapi-mysql` exercises the same flow with Vue and MySQL 8.4.
- `fastapi-sqlite` creates a Vue app with a file database. It cancels an active npm lifecycle script, verifies that missing Vite and Uvicorn entry files prevent startup, and checks that retrying repairs both before starting the project. It also inspects the SQLite schema and verifies archive restoration. Docker is unnecessary.
- `fastapi-sqlserver` creates a Vue app with the Microsoft Python driver and a live SQL Server query. Linux runners install the driver's dynamic loading and Kerberos libraries.

Run `node scripts/integration/create-stacks.mjs fastapi-api` for the API-only case. Docker-backed cases require a Linux Docker container engine. The GitHub CI matrix runs the API-only case on Windows and the database cases on Linux. Generated projects require uv 0.10.8 or newer. The installer uses an isolated Python 3.12 environment and creates a lockfile that remains in the project after generation.

## ASP.NET Core

- `aspnet-api` creates an API-only .NET 10 project. It checks both NuGet lockfiles, solution build, HTTP tests, the live OpenAPI document and managed start and stop.
- `aspnet-sqlserver` creates React, ASP.NET Core, and SQL Server 2022 Developer. It starts the dedicated container, initializes the app catalog, and runs the database query through the frontend proxy. It also checks the SQL Server service status and starts it again after stopping it through Projects.
- `aspnet-postgres` creates React with PostgreSQL and queries the initialized app database using Npgsql.
- `aspnet-mysql` creates an API-only project with MySQL, using MySqlConnector to query the initialized app database.
- `aspnet-sqlite` creates a Vue project with a SQLite file on Windows. It checks the static .NET connection settings, isolated test database, file inspection, archive creation and restore.

## Spring Boot and Node.js

- `spring-sqlserver` creates React with Spring Boot and the Microsoft JDBC driver. Maven runs the Java tests with an in-memory test database and the running application queries SQL Server through the frontend proxy.
- `express-sqlserver` creates an API-only Express project with `node-mssql` and verifies the TypeScript build and live query.
- `nestjs-sqlserver` creates Vue with NestJS and `node-mssql`. It verifies the Nest service build and live query through the frontend proxy.

## SQLite for all generated backends

- `spring-sqlite` creates React with Spring Boot and the SQLite JDBC driver. Maven tests use a temporary file, and the live query uses the database discovered from `application.properties`.
- `express-sqlite` creates an API-only Express project on Windows with Node.js 22.12.0 and recovers a schema large enough to exercise multiple pages of inventory.
- `nestjs-sqlite` creates Vue with NestJS and runs on Linux with Node.js 22.12.0, including its development watcher and the frontend API proxy.

All SQLite cases verify that build and tests leave the development file absent, the first start creates `backend/data/app.sqlite`, and the database discovery entry remains usable after the original file is moved aside. Each case restores a backup and reads back an inserted row. The generated database file stays outside Git, and none of these tests require Docker.

## SQL Server

SQL Server generation requires explicit acceptance of the [Developer license terms](https://www.microsoft.com/content/dam/microsoft/usetm/documents/sql-server/sql-server-2022-developer-express-evaluation/retail-packaged/SQLServer2022_SQLServer2022DeveloperExpressEvaluation_English.pdf). Acceptance is specific to the creation task, so reusable templates require a fresh choice. Each SQL Server case checks independent database stop, restart and log access. The verified SQL Server archive workflows for dedicated development instances and native or remote servers are available through their corresponding providers.

`compose-sqlserver-archive` backs up a row from one generated SQL Server database and restores it into an initialized, empty catalog in a second generated project. Recovery binds the review to the Docker daemon, official image, container, project volume, and catalog identity. The test rejects a replaced catalog and a volume attached to another container. The archive workflows support up to 64 MiB, subject to the existing single-data-file and single-log-file checks. Stop the project application before restoring and leave its database running. For a fresh restore target, start and stop the application once to initialize the catalog.

## Clone preparation

`prepare-clone` takes a real Git checkout of a generated Express and PostgreSQL project. It checks that the checkout lacks `.env`, a held port is reported, an edited launcher invalidates the preview, and approval creates independent credentials and verifies the live database. It stops the application, reruns preparation, and verifies that the existing `.env` stays byte-for-byte identical. The browser case also checks the mobile view, language switching, and confirmation for a new SQL Server configuration.

## Task-list starter

`task-list` creates a Vue, Express, and SQLite project using the opt-in starter. The generated API tests check valid and invalid requests on a separate SQLite file. The browser test adds, renames, completes, and deletes a task through the frontend and verifies that the task survives an application restart before deletion.
