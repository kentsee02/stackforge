# Migration adapter test cases

This matrix covers Drizzle, Alembic, EF Core, Flyway, and Liquibase. Each upstream revision is fixed. Source checks exercise both StackForge import and clone. The clone tests use Git's local transport after fetching the exact public commit, so replay does not follow a moving branch.

## Run the suites

```sh
npm ci
npm run check
npm test
npm run test:public-migrations
npm run test:database-integration
npm run test:development-postgres
npm run test:development-mysql
npm run test:migration-sql-server
npm run test:native-migrations
npm run test:browser
```

Use Node.js 22.12+ and Git. The public-repository suite needs GitHub access. Live database suites need Docker with Linux containers. The browser suite needs `npm ci` and `npx playwright install chromium`. The native suite may download pinned image and runtime packages on its first run.

The public live suite exercises original upstream migrations on disposable project PostgreSQL and MySQL instances. The EF Core option additionally runs the pinned example's design-time build in an SDK container. It copies the public checkout into the container and uses the EF CLI to generate the scripts. The selected Docker databases and local test checkouts are temporary.

```sh
npm run test:public-migrations -- --postgres --ef-cli
npm run test:public-migrations -- --postgres --case=PUB-05 --case=PUB-09
npm run test:public-migrations -- --postgres --case=PUB-07
npm run test:public-migrations -- --postgres --case=PUB-06
npm run test:native-migrations -- --structured-only
npm run test:native-migrations -- --mysql-only
npm run test:native-migrations -- --tags-only
npm run test:native-migrations -- --alembic-only
npm run test:public-migrations -- --mysql --case=PUB-10 --case=PUB-11
npm run test:public-migrations -- --mysql --case=PUB-12 --case=PUB-13
npm run test:public-migrations -- --case=PUB-14 --case=PUB-15
npm run test:public-migrations -- --postgres --case=PUB-02 --case=PUB-16
npm run test:public-migrations -- --postgres --case=PUB-17
npm run test:public-migrations -- --postgres --case=PUB-18
npm run test:public-migrations -- --postgres --case=PUB-19
npm run test:public-migrations -- --postgres --case=PUB-20
npm run test:public-migrations -- --case=PUB-21 --case=PUB-22
```

## Public repositories and expected results

| Case | Upstream revision | Source checks through import and clone | Additional live checks |
| --- | --- | --- | --- |
| PUB-01 Drizzle | [nextjs/saas-starter](https://github.com/nextjs/saas-starter/tree/6e33e58b1e553a41fe22e6b941a7229a002de361) | Discover `drizzle.config.ts` and one PostgreSQL journal entry with no saved URL. | Save the temporary connection, apply the original journal, then verify it is current. |
| PUB-02 Alembic | [fastapi/full-stack-fastapi-template](https://github.com/fastapi/full-stack-fastapi-template/tree/77e550a73bb49dd2967622c5ed11bf7a49603c93) | Find all five revisions under the nested backend's `alembic.ini`. | Upgrade to the first revision, verify the head, downgrade to `base`, apply the full chain and verify current history. |
| PUB-03 EF Core | [dotnet/eShop](https://github.com/dotnet/eShop/tree/ab10e4c68fd26369578ebfb3fd1ccf3b867d0444) | Find nine migrations across four .NET projects, including a separate infrastructure project. | Source coverage. |
| PUB-04 EF Core | [ModularMonolithSharedDbContextSample](https://github.com/I-RzR-I/ModularMonolithSharedDbContextSample/tree/aa79eeffb5a4a02785e24c500d2524a3095d3adb) | Find ten assemblies with separate Identity and Document contexts across five layouts. | Export the real v1 Document migration and its reverse SQL with `dotnet ef`. Apply and roll back on PostgreSQL using the custom `doc` history schema. |
| PUB-05 Flyway | [Java Spring Boot samples](https://github.com/nanotaboada/java.samples.spring.boot/tree/2cbc59f0d968951a5f80b6624ec1fd27c93363ed) | Find three SQL migrations from Spring Boot's classpath location. | Add a test-only PostgreSQL declaration. Keep the native Spring configuration and SQL intact. The full run must fail as a group because the seed migrations insert SQLite-style integer values into PostgreSQL Boolean columns. Apply to V1 and verify its checksum and that V2 and V3 remain pending. |
| PUB-06 Flyway | [Maven profile example](https://github.com/BootcampToProd/flyway-with-spring-boot-maven/tree/046d4ae118e99f9197bea434daf870873c789b2e) | Keep the dev, stage and prod configurations separate and retain the disabled runtime source. | Apply the original stage and common SQL on project PostgreSQL. Verify history checksums for the selected profile. |
| PUB-07 Liquibase | [Spring Boot Liquibase example](https://github.com/h3yzack/springboot3-liquibase-example/tree/baa98678824b59476bf09805ac516e4aa8729916) | Find four changesets through both the Maven and Spring declarations. | Apply all four unchanged changesets through the original Spring Boot YAML changelog and its classpath `includeAll`. Verify all four recorded identities. |
| PUB-08 Liquibase | [JHipster sample app](https://github.com/jhipster/jhipster-sample-app/tree/6b000b5d23a36c45e01472471b84a44fa2464044) | Resolve the nested XML changelog and its 12 changesets. | Source coverage. |
| PUB-09 Liquibase | [Liquibase PostgreSQL formatted SQL fixture](https://github.com/liquibase/liquibase/blob/75773ed9b45b0a5adf3c42872d2e5494da669427/liquibase-integration-tests/src/test/resources/changelogs/pgsql/complete/basic.formatted.sql) | Import the upstream SQL file with a test-only properties file that points to it. | Apply the original changeset and check its recorded history. The native suite separately tests rollback. |
| PUB-10 Flyway | [Spring Boot Flyway demo](https://github.com/talenteddeveloper/spring-boot-flyway-demo/tree/77403a2a10af102452b6f026bf6473021decbf99) | Detect the two versioned migrations in Spring Boot's default classpath location. | Apply the original table and seed migrations on MySQL 8.4 and verify both checksums. |
| PUB-11 Liquibase | [Liquibase MySQL table and view fixture](https://github.com/liquibase/liquibase/blob/75773ed9b45b0a5adf3c42872d2e5494da669427/liquibase-integration-tests/src/test/resources/changelogs/mysql/complete/createtable.and.view.changelog.xml) | Import the original XML with a test-only properties file that points to it. | Create the table and view on MySQL 8.4, verify their history, then preview and roll them back in reverse order. |
| PUB-12 Drizzle | [Official MySQL v5 journal fixture](https://github.com/drizzle-team/drizzle-orm/tree/a086f59fba7f46f3a077893ba912c99e91eaa760/integration-tests/drizzle2/mysql) | Import the upstream journal and SQL through a minimal test project. | Review and apply the original SQL on MySQL 8.4, then verify the checksum and timestamp. |
| PUB-13 Drizzle | [Official MySQL v1 folder fixture](https://github.com/drizzle-team/drizzle-orm/tree/5d71fc408add08bd207f4753f4554578ec9e0640/integration-tests/drizzle2/mysql) | Import the upstream folder SQL through a minimal test project. | Review and apply the original SQL on MySQL 8.4, then verify the checksum and folder name. |
| PUB-14 Drizzle | [electron-db](https://github.com/arjunemirchandani/electron-db/tree/43be51f7a44f23e05f481b3745f44cfe6fdea38c) | Import and clone the same unmodified public project. Detect its SQLite config and eight journaled migrations without assuming an Electron profile path. | Apply the original SQL to a fresh project file. Verify the FTS5 table and all eight recorded migrations. |
| PUB-15 Drizzle | [Official SQLite v1 fixture](https://github.com/drizzle-team/drizzle-orm/tree/5d71fc408add08bd207f4753f4554578ec9e0640/integration-tests/drizzle2/sqlite) | Import the upstream folder SQL with a local test configuration. | Apply using a literal SQLite file URL and verify the folder name and SQL hash in history. |
| PUB-16 Alembic | [Invenio DB](https://github.com/inveniosoftware/invenio-db/tree/fac3e569a8cada66e924965578814484e77724f5/invenio_db/alembic) and [Invenio Records](https://github.com/inveniosoftware/invenio-records/tree/ed89fd8997e5a398c88dd869da926a0fadb2e879/invenio_records/alembic) | Import three unchanged revisions from the two packages with a test-only configuration. | Apply their dependency chain and verify that only the effective head is recorded. Check the transaction table and sequence, then downgrade and verify both objects are removed. |
| PUB-17 Alembic | [Invenio Records table migration](https://github.com/inveniosoftware/invenio-records/blob/ed89fd8997e5a398c88dd869da926a0fadb2e879/invenio_records/alembic/862037093962_create_records_tables.py) | Import the unchanged revision and upstream prerequisites with a test lock for SQLAlchemy-Utils 0.42.1. | Reject stale bytes, a bad hash, and a lock with missing transitive packages before database writes. Apply and downgrade the original tables and verify Docker resources are cleaned up. |
| PUB-18 Alembic | [Concurrent PostgreSQL index example](https://github.com/ionsome/alembic-asyncpg-concurrently-poc/tree/09486481681447199fea0a60cb9ce7a3c505e5be) | Import the unchanged upstream revision with a test PostgreSQL project configuration. | Require backup confirmation, apply the original autocommit block, verify the valid index and row, and confirm the downgrade removes the table. |
| PUB-19 Liquibase | [Official contexts and labels fixture](https://github.com/liquibase/liquibase/blob/75773ed9b45b0a5adf3c42872d2e5494da669427/liquibase-integration-tests/src/test/resources/changelogs/h2/complete/simple.changelog.labels.context.xml) | Import the original XML with a test-only PostgreSQL configuration. | Select the second context and label, verify the exact history with gaps, and review and apply its rollback. |
| PUB-20 Flyway | [alist-tvbox Java migration](https://github.com/power721/alist-tvbox/blob/9485146ef42ca18a336e21416cd51a27f79133ae/src/main/java/db/migration/current/V19__LiveFollow.java) | Compile the original revision at Java 21 and test class output layouts for Maven and Gradle. | Reject a changed class after approval, then run the original JDBC migration and test-only SQL and Java callbacks. Verify PostgreSQL objects and SQL/JDBC history rows. |
| PUB-21 Drizzle | [elizaos.github.io SQLite table rebuild](https://github.com/elizaOS/elizaos.github.io/blob/838529c24739284153d6c399467a9dc9cc067e9b/drizzle/0003_rapid_kree.sql) | Import the original config and four SQL files. Seed the first three revisions and their hashes in a disposable SQLite file. | Require Node.js 24.10+. Run the original fourth migration. An orphan foreign key must roll back the whole batch. After correcting it, verify the copied row, referencing child, indexes and four recorded migrations. |
| PUB-22 Drizzle | [peerly Turso journal](https://github.com/aryanbatras/peerly/tree/a08eacfcdcb76c4c1e3f90a1e9c0417162a66255/drizzle) | Import and clone the unmodified project. Detect Turso and list its eleven original migration files with unverified history. | Set placeholder test credentials in the temporary clone, verify that neither value is returned, and reject write approval and local file overrides. |

## Adapter-specific cases

| Case | Scenario | Expected result | Automated suite |
| --- | --- | --- | --- |
| DRZ-01 | PostgreSQL v7 journal with missing or conflicting configuration | Files can appear as unverified. Connection and writes stay blocked. | `test`, `test:public-migrations` |
| DRZ-02 | Pending, applied, altered or mismatched journal history | Timestamps and file hashes determine states. Unmatched history blocks the plan. | `test:development-postgres` |
| DRZ-03 | Supported additive SQL and failing SQL in the same batch | Changes and history commit together. An error rolls back the entire batch. | `test:development-postgres` |
| DRZ-04 | Unsupported SQL or an altered approval | Block execution. A fresh supported plan requires exact database-name confirmation. | `test`, `test:development-postgres` |
| DRZ-05 | Project PostgreSQL migration renames and drops columns and inserts data | Display the full pending SQL and verify resulting columns, rows and Drizzle history. If SQL alters approved history, roll back the entire batch. | `test:development-postgres` |
| DRZ-06 | Reviewed explicit rollback SQL to an earlier journal revision | Reject escaped paths and stale scripts. Preserve tables and history when the script fails or is cancelled. End the cancelled PostgreSQL session. On success remove only the selected revision suffix and verify migrations can be reapplied. | `test:development-postgres`, `test:browser` |
| DRZ-07 | Drizzle v1 folders and out-of-order application | Match history by folder name and hash. Apply an older missing migration and roll it back using recorded application order. Verify the v1 history columns. | `test:development-postgres` |
| DRZ-08 | Drizzle MySQL legacy journals, custom history and exact approval | Verify a version 7 journal with version 5 entries and the official version 5 journal. Confirm writes require a matching database name and unchanged SQL and database. Compare the resulting records and actual row data. | `test:development-mysql`, PUB-12 |
| DRZ-09 | Drizzle MySQL v1 folders, upgrade boundary and older pending migrations | Report when the v1 source needs an upstream history upgrade. Apply an older missing folder and verify both checksum and folder name in history. | `test:development-mysql`, PUB-13 |
| DRZ-10 | Unsafe MySQL SQL or a failure after committed DDL | Refuse unexpected client commands, executable comments, and edits to the history ledger. Detect a partially applied table, leave the failed migration out of history, and block a retry. | `test:development-mysql` |
| DRZ-11 | Cancel a live Drizzle MySQL session | Terminate the tagged session, keep the recovery marker, and verify that later SQL did not run. | `test:development-mysql` |
| DRZ-12 | SQLite legacy and v1 files | Recognize configured and user-selected targets. Create a missing file after the approved batch succeeds. Verify migration history and actual schema. | PUB-14, PUB-15 |
| DRZ-13 | SQLite file identity, unsafe SQL and recovery | Reject stale SQL, a same-path replacement, hard links, a locked file and a target shared with another registered project. Roll back DDL and history on denied or invalid SQL. Preserve WAL data and recognize restored history. | `test`, Node.js 24.10+ |
| DRZ-14 | SQLite migration panel in English and Chinese | Show the target input only when needed. Require an exact filename and clear approval when the selected file changes. | `test:browser` |
| DRZ-15 | SQLite preview on Windows with Node.js 22.12 | Read both real repository layouts when Windows pathname stats omit the volume identifier. Report pending migrations without offering a write approval. | PUB-14 and PUB-15 on Windows with Node.js 22.12 |
| DRZ-16 | SQLite table rebuild | Review the generated copy, drop and rename sequence. Reject mismatched columns, unrelated database commands and missing or misplaced foreign key controls. Preserve data and history when validation fails. | `test`, PUB-21, `test:browser` |
| DRZ-17 | Turso source-only preview | Identify the declared dialect, list local files, hide local file selection and write controls, and localize the hosted preview status. | PUB-22, `test:browser` |
| DRZ-18 | Peerly history on authenticated libSQL and after recovery | Require explicit review before querying. Verify a scoped Ed25519 read token, reject a different namespace and a stale plan, detect a changed checksum, and verify the history after restoring the complete stopped store. | `drizzle-turso-integration`, `test:browser` |
| DRZ-19 | CockroachDB and SingleStore v1 history and recovery | Generate and apply with pinned upstream Drizzle tooling. Connect as a scoped reader and compare migration names and hashes. Verify history and a table row after native CockroachDB restore or SingleStore logical recovery to a separate catalog. | `drizzle-compatible-dialects` |
| DRZ-20 | Project-owned SQL Server 2022 Drizzle v1 | Reject a changed SQL file after approval and roll back a failed batch. Apply valid DDL and capture its history in a full native backup. Verify history and table data after isolated archive preview and restore. | `test:migration-sql-server` |

### Managed Turso Cloud acceptance

The `Turso Cloud acceptance` workflow runs manually on `main` with the `turso-acceptance` environment. Set `STACKFORGE_TEST_TURSO_ORG`, `STACKFORGE_TEST_TURSO_GROUP`, `STACKFORGE_TEST_TURSO_DATABASE`, and `STACKFORGE_TEST_TURSO_REGION` as environment variables. Set `STACKFORGE_TEST_TURSO_TOKEN` as an environment secret. Use a group-scoped Platform API token with `read`, `db:create`, `db:mint-token`, and `db:delete`. [Turso Platform API token scopes](https://docs.turso.tech/api-reference/authentication#group-scoped-tokens)

The default run verifies the designated database and group through read-only Turso API requests. The approved disposable run uses the designated database as a read-only identity check. It creates a fresh libSQL source, seeds the pinned Peerly baseline and a test row, checks hosted migration history and read-only SQL permissions, then recovers a separate database at the selected time. It verifies the restored row, migration history, and token isolation. Cleanup rechecks the database ID and group before removing each database created by that run. [Turso point-in-time recovery](https://docs.turso.tech/features/point-in-time-recovery)

**Verified on 2026-12-04.** The Turso Cloud Free run in AWS Singapore checked the pinned Peerly history through StackForge before and after recovery. The source held the newer test value while the recovered database held the earlier value. The source read-only token was refused for writes and for access to the recovered database. API v1 verified the original group UUID and the database UUIDs returned by each creation before deleting the two generated databases. Lookups by name confirmed removal. [Live acceptance run](https://github.com/kentsee02/stackforge/actions/runs/47301004319)
| ALE-01 | Linear, branching, merging, incomplete and dynamic Python revisions | Verify literal DAGs and flag unresolved, duplicate or linked sources. | `test` |
| ALE-02 | Default or customized PostgreSQL version table | Compare the selected table. Report missing, restricted, conflicting or replaced targets. | `test:development-postgres`, `test:database-integration` |
| ALE-03 | Upgrade a public sequence to a known revision; downgrade and replay | After each operation, recorded heads match the selected target. | `test:public-migrations -- --postgres` |
| ALE-04 | Multiple branch heads and rollback | Apply all heads. Require an explicit branched rollback target and verify the empty head set after downgrading to `base`. | `test:native-migrations` |
| ALE-05 | Connection-aware project environment with a local Python module | Bind the environment and helper bytes to approval. Refuse escaped paths and a premature SQLAlchemy commit. Apply and downgrade on the verified supplied connection. | `test:native-migrations` |
| ALE-06 | Literal cross-branch `depends_on` and effective history | Preview without importing project Python. Reject stale files, verify prerequisite order and effective heads, and downgrade the dependency chain. | `test:native-migrations -- --alembic-only`, PUB-16, `test:browser` |
| ALE-07 | Reviewed external Python wheels | Bind lock bytes to approval. Reject escaped paths, symbolic links, duplicate or unpinned packages, and pip directives. Confirm the package list in both languages. | `test`, PUB-17, `test:browser` |
| ALE-08 | Nontransactional commit and recovery | Show backup confirmation, keep a durable marker after committed work fails, block a retry, and verify archive recovery on a fresh target. | `test:native-migrations -- --alembic-only`, PUB-18, `test:browser` |
| EF-01 | Split partial classes, custom directories, BOM and multiple contexts | Keep each migration in its own project and `DbContext`. Flag duplicate or unresolved declarations. | `test`, `test:public-migrations` |
| EF-02 | Default and custom history tables on PostgreSQL and SQL Server | Report missing, pending, applied or conflicting history. Keep credentials out of API results. | `test:development-postgres`, `test:migration-sql-server` |
| EF-03 | Reviewed PostgreSQL apply and rollback SQL | Verify the selected context and migration range, then check the exact history in the same transaction before commit. | `test:native-migrations`, PUB-04 |
| EF-04 | Wrong history, stale SQL, escaped path, client meta-command or malformed SQL | Roll back the whole write on history mismatch. Reject altered and unsafe input. | `test`, `test:native-migrations` |
| EF-05 | Project SQL Server 2022, reviewed EF-format apply and downgrade | Require license confirmation for provisioning. Verify a catalog GUID, refuse replacement or stale SQL, roll back a mismatched history write, and check SQL Server's retained objects and history. | `test:migration-sql-server`, `test:browser` |
| EF-06 | Project SQL Server 2022 recovery on a disposable owned database | Verify a native full backup in an isolated SQL Server. Reject populated or shared targets, modified archives, wrong confirmation, and reused approval. Recover a table row, a stored procedure, and EF Core history through the normal archive API. | `test:migration-sql-server` |
| FLY-01 | CLI, Spring Boot, Maven profiles and Gradle paths | Discover local SQL in numeric version order. Report duplicates, unavailable files and unsupported settings. | `test`, `test:public-migrations` |
| FLY-02 | PostgreSQL and MySQL history, versioned checksums and repeatables | Report applied, changed, outdated and unverifiable records with custom table support. | `test:development-postgres`, `test:development-mysql` |
| FLY-03 | Native grouped apply, repeatable replay, error or cancellation | Confirm valid history after writes. Roll back a failing group and clear the cancelled session. | `test:native-migrations`, PUB-05 |
| FLY-04 | Native MySQL version target and a later failing migration | Verify the first version. Report failure when DDL committed before a later statement failed, and retain the failed Flyway history row for diagnosis. | `test:native-migrations -- --mysql-only`, PUB-10 |
| FLY-05 | Maven profile and literal Gradle SQL locations | Preserve the selected locations. Run the original public Maven stage SQL and a Gradle-declared test fixture. Verify post-write history and checksums. | `test:native-migrations`, PUB-06 |
| LIQ-01 | Structured and formatted changelogs, includes and logical paths | Inspect supported declarations and flag repeated identities, cycles and unreadable files. | `test`, `test:public-migrations` |
| LIQ-02 | PostgreSQL and MySQL history with executed and marked-ran entries | Match changeset identity and distinguish marked-ran records. Reject incompatible history tables. | `test:development-postgres`, `test:development-mysql` |
| LIQ-03 | Native apply, rollback of one or several changesets, and replay | Preview rollback statements in reverse apply order. Reject an invalid or altered count. Verify history after each operation. | `test:native-migrations`, PUB-09 |
| LIQ-04 | A JSON root includes YAML and XML changelogs | Preserve declaration order and file identities. Reject approval after an included resource changes. Verify that rollback preview leaves the tables and history intact, then confirm that native rollback removes both the tables and their history rows. | `test:native-migrations -- --structured-only` |
| LIQ-05 | Unsafe includes and resource paths, duplicate JSON keys, custom runtime changes and encoded property expressions | Refuse to stage execution. Keep supported read-only discovery evidence. | `test` |
| LIQ-06 | Native MySQL structured rollback and cancellation | Keep the database unchanged during SQL preview. Verify rolled-back tables and history. Cancel a running worker and check that its MySQL session and remaining changes are gone. | `test:native-migrations -- --mysql-only`, PUB-11 |
| LIQ-07 | Rollback using a recorded tag on PostgreSQL and MySQL | Suggest unique recorded tags. Refuse missing tags, duplicate tags, and requests that combine a tag with a count. Verify that native rollback retains a manually tagged row and honors the changelog's tag retention setting. | `test:native-migrations -- --tags-only`, `test:browser` |
| LIQ-08 | YAML changeset references UTF-8 SQL and CSV, with explicit SQL rollback | List each staged resource and invalidate approval when its bytes change. Verify the imported row and preview and execute the reviewed rollback. XML and JSON reference collection have unit coverage. | `test:native-migrations -- --structured-only`, `test` |
| FLOW-01 | Mismatched confirmation, altered files, shared or replaced target | Refuse the write. Use a fresh approval after changes. | `test:native-migrations`, `test:development-postgres` |
| FLOW-02 | Verified backup recovery to a fresh PostgreSQL database | Refuse a populated restore target. On an eligible empty target, restore the archive and verify migration history. | `test:native-migrations` |
| FLOW-03 | Imported and cloned Projects views in English and Chinese | Render file previews, statuses and confirmation controls. Exact database-name matching gates execution. | `test:browser` |
| FLOW-04 | MySQL database is recreated with the same name, or shared by another project | Reject the old plan after recreation. Reject execution against a shared endpoint. | `test:native-migrations -- --mysql-only` |

## Remaining coverage

- Drizzle writes cover supported legacy and v1 PostgreSQL, MySQL and local SQLite layouts, plus reviewed v1 SQL Server batches in a project-owned instance. SQLite requires Node.js 24.10+ for writes. The generated table rebuild is eligible when it is the single pending file. Turso hosted history uses a reviewed connection. Turso, CockroachDB and SingleStore writes use their own tools. The Turso CI job uses a disposable authenticated libSQL server and pinned Peerly repository. The manually approved Turso Cloud workflow verifies hosted permissions and time-point recovery in a designated group. Legacy-to-v1 history upgrades run upstream.
- Alembic writes cover literal `depends_on` revision IDs, listed local modules, hash-pinned PyPI wheels, and reviewed `autocommit_block` revisions on project PostgreSQL. Custom connection management and other dependency sources require the project runtime.
- EF Core executes reviewed PostgreSQL and SQL Server exports on project-owned targets. Direct project-tool invocation and unsupported SQL constructs remain open.
- Flyway writes cover supported SQL locations, migration SQL callbacks and selected classpath packages containing compiled versioned Java migrations or Java callbacks. PUB-20 requires Java 21 for compiling the original test revision. Live licensed Undo remains open.
- Liquibase writes cover supported formatted and declarative changelogs, local SQL/CSV resources, context and label filters, and rollback by count or tag. Reviewed XML supports catalog preconditions with HALT behavior and literal values in eligible attributes. Arbitrary preconditions and runtime property sources require the project tool.
- A history match verifies recorded migrations. Schema drift and data correctness need separate checks.
