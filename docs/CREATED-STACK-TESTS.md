# Generated stack acceptance

These checks use temporary project and workspace folders. The acceptance script creates each project through the normal HTTP entry point, installs dependencies, makes a local first commit, and verifies build and test commands. It then starts the project through the manager on free loopback ports, opens its ready API and documentation links, and stops the project.

## FastAPI

- `fastapi-api` creates a backend-only project with no database. It validates the uv lockfile, Python tests, API health, Swagger, and the absence of the database endpoint.
- `fastapi-postgres` creates React, FastAPI, and PostgreSQL. The health and database queries travel through the frontend proxy to the generated API.
- `fastapi-mysql` exercises the same flow with Vue and MySQL 8.4.
- `fastapi-sqlite` creates a Vue app with a file database. It inspects the real SQLite schema, downloads an archive, previews restoration to the missing original file, and checks the restored schema. Docker is unnecessary.

Run `node scripts/integration/create-stacks.mjs fastapi-api` for the API-only case. Docker-backed cases require a Linux Docker container engine. The GitHub CI matrix runs the API-only case on Windows and the database cases on Linux. Generated projects require uv 0.10.8 or newer. The installer uses an isolated Python 3.12 environment and creates a lockfile that remains in the project after generation.

## ASP.NET Core

- `aspnet-api` creates an API-only .NET 10 project. It checks both NuGet lockfiles, solution build, HTTP tests, the live OpenAPI document and managed start and stop.
- `aspnet-sqlserver` creates React, ASP.NET Core, and SQL Server 2022 Developer. It starts the dedicated container, initializes the app catalog, and runs the database query through the frontend proxy. It also checks the SQL Server service status and starts it again after stopping it through Projects.

SQL Server generation requires explicit acceptance of the [Developer license terms](https://www.microsoft.com/content/dam/microsoft/usetm/documents/sql-server/sql-server-2022-developer-express-evaluation/retail-packaged/SQLServer2022_SQLServer2022DeveloperExpressEvaluation_English.pdf). Acceptance is specific to the creation task, so reusable templates require a fresh choice. The generated Compose SQL Server supports start, stop and logs. The verified SQL Server archive workflows for dedicated development instances and native or remote servers remain available through their corresponding providers.
