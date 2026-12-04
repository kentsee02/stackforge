# Self-managed remote SQL Server recovery

## Setup

- Use SQL Server 2022 Standard or Enterprise-capability editions, including Developer for non-production use. Configure the target with a DNS hostname matching its trusted TLS certificate. Install `sqlcmd` and trust the SQL Server issuer in the client operating system.
- Use a dedicated private S3-compatible bucket with versioning and the S3 ACL, bucket-policy, and object-version APIs. Configure a TLS certificate for the S3 endpoint. The object-store CA path in StackForge applies to S3. Trust the S3 issuer separately on the SQL Server host.
- Choose an exclusive recovery prefix. Have the SQL Server administrator create a native S3 credential scoped to the endpoint, bucket and prefix as supported by the server. Give it read access within the prefix and multipart upload rights on `backup/`. Keep `restore/` read-only for the server identity.
- Give the StackForge storage identity read-only bucket metadata access for versioning, ACL and bucket policy. Use the provider's documented permissions for each read API. Grant object reads and version-specific deletion in `backup/` and `restore/`, and creation in `restore/`. Some providers also check `s3:DeleteObject` on requests that name an exact version. Scope any such grant to the two dedicated directories. Limit writes in `restore/` to the StackForge identity and restrict other principals from overwriting or removing staged files. Configure the storage lifecycle to expire the dedicated temporary prefix and abandoned multipart uploads.
- The SQL login needs `BACKUP DATABASE` and `VIEW DEFINITION` on the source for exports. Restore requires permission to create and administer a fresh catalog and instance-wide cross-database ownership chaining disabled. Provision the SQL Server storage credential and any required connector permissions outside the StackForge application.
- Use the official SQL Server 2022 Docker image locally for isolated verification. Accept the Developer terms for the verifier. Use a trusted StackForge archive up to 64 MiB with one data file and one log file, up to 1 GiB combined. A failed restore can leave a new restricted catalog for investigation.

## Acceptance cases

The manual **Remote SQL Server recovery acceptance** workflow uses disposable containers, a generated CA, scoped storage principals, and generated test data. The workflow builds the pinned community storage fixture from source. The application communicates with the S3 endpoint over HTTPS and uses the actual SQL Server native S3 commands.

- Reject a SQL Server TLS hostname mismatch, an anonymously readable bucket, and storage credentials that cannot verify a private versioned bucket. Keep SQL and storage secrets out of the HTTP response and command arguments.
- Download a copy-only, checksummed native backup through the application's separate, version-aware S3 connection. Validate the archive in the production, network-isolated Docker verifier.
- Reject archive corruption, a source-name destination, missing confirmation and a target that becomes occupied after approval. Reject reuse of a successful approval.
- Restore to a fresh remote catalog. Verify the restored row retains quantity `42` after the source is updated to `84`. Verify cleanup of completed object versions from the private prefix.
- Check English and Simplified Chinese profile controls in the browser suite, including clearing credentials after save and requiring license acceptance before archive operations.

[v0.73.0 acceptance evidence](https://github.com/kentsee02/stackforge/actions/runs/47357321646)
