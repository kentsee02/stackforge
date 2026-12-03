# Project-owned MongoDB test cases

Run `npm run test:development-mongodb` with Git and local Docker Engine 28 or newer in Linux container mode. The suite uses the official `mongo:8.0` image with its real MongoDB Database Tools, two disposable project-owned containers, and temporary imported repositories. CI also runs `npm test` and `npm run test:browser`.

- **MDB-01** detects Mongoose and the connection variable in a nested service. It verifies the engine, loopback port, reserved-name and confirmation checks, and saves missing and placeholder connections to an ignored environment file. It checks that the application password stays out of API results and the database registry.
- **MDB-02** stops and restarts a populated instance, verifies persistence, rejects the wrong volume confirmation, and checks exact-volume cleanup.
- **MDB-03** downloads a checksummed archive and restores it to a different empty project database after an isolated preview. It checks the empty-archive case, an empty collection, `ObjectId`, a 64-bit integer, binary data, and a named compound index with preserved key order.
- **MDB-04** rejects damaged and raw uploads, nonempty targets, shared use identified through a placeholder connection, incorrect target confirmation, changed archive bytes, and replayed approvals. A recreated marker with the original contents fails the recorded collection UUID check.
- **MDB-05** checks the MongoDB creation dialog, restore dialog, `.sfdb` file filter and engine-specific limit in English and Simplified Chinese using the browser suite.

The first version supports one standalone project-owned MongoDB 8.0 instance and up to 64 regular collections, 256 MiB of documents and a 64 MiB archive. Replica sets, sharded deployments, views, time-series collections, capped collections, encrypted collections, clustered collections, and native or remote MongoDB transfers are outside this workflow. Restores publish collections individually. If a restore fails after it starts, inspect the target for staged or published collections before using an empty database to retry.
