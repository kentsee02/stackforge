# Native Windows SQL Server recovery

## Supported configuration

- Windows SQL Server 2022 with a direct loopback TCP address, a user catalog and `sqlcmd` on `PATH`. Windows integrated and SQL logins are supported. StackForge matches the SQL PID and TCP listener to a running Windows SQL Server service.
- An existing directory on a fixed NTFS drive. Disable inherited access on the directory. Grant access to the Windows user running StackForge and the instance's service SID (`NT SERVICE\MSSQLSERVER` or `NT SERVICE\MSSQL$INSTANCE`). `SYSTEM` and local administrators may retain access. The SQL service needs Modify access to the folder and files. The StackForge user needs to create, read and remove its temporary files. Keep the directory and its parents protected against replacement.
- A SQL login with `BACKUP DATABASE` and `VIEW DEFINITION` on the source for exports. Restore requires permission to create and administer a fresh database and requires cross-database ownership chaining to be disabled. The source login must still be able to identify the selected source catalog. StackForge leaves permissions and the project's connection as configured.
- Local Linux-mode Docker with the official `mcr.microsoft.com/mssql/server:2022-latest` image at a compatible SQL Server 2022 build. Download and preview restore the archive in an isolated network-disabled container and check its structure. The operator accepts the Developer license for that verifier.
- A trusted `.sfdb` archive up to 64 MiB, with one data file and one log file up to 1 GiB combined. Transparent database encryption and additional filegroups that require extra files are outside this path. Live restore uses the instance's default data and log folders. A failed write can leave a new restricted catalog for manual inspection.

## GitHub Actions acceptance

Run **Native SQL Server recovery acceptance** with `accept-developer-terms` enabled. The temporary Windows runner installs two SQL Server 2022 Developer instances on separate loopback listeners. One hosts the source and fresh recovery catalog. The other verifies the fixture in a separate instance for the Windows API test. The Ubuntu job uses the production, network-disabled Docker verifier on the exact archive downloaded from the Windows API. Only generated test data and its expected object inventory cross jobs.

- **Windows service and app identity.** Resolve the native Windows listener and check both integrated and SQL logins. Reject an inherited backup folder and an NTFS junction. Use a separate protected folder that StackForge can write and SQL Server cannot, and verify the service access diagnostic.
- **SQL permission separation.** The backup operator with `VIEW DEFINITION` can download an archive but cannot preview a live restore. The test checks that the integration never puts its password in `sqlcmd` arguments or API responses.
- **Approval.** Deny export without license acceptance. Reject a changed archive, the source catalog name, an incorrect typed name, and reuse of an approval.
- **Destination identity.** A replacement backup directory at the same path invalidates approval. If the target name becomes occupied after preview, the live restore fails and the table in that database survives. A subsequent preview and approval can create a fresh target.
- **Recovery data.** Recover a table, a row and a stored procedure. The source has quantity 84 after its backup, and executing the stored procedure in the recovered database returns the archived quantity of 42. Verify the isolated recovery inventory and remove temporary backup files.
- **Cross-platform verification.** Restore the Windows archive with the production Docker verifier and compare its object inventory with the independent Windows verification. The test does not provision a native Linux SQL Server service.

[v0.72.0 acceptance evidence](https://github.com/kentsee02/stackforge/actions/runs/47347635650)
