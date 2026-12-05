# Upgrade and roll back StackForge

## Upgrade on the same machine

1. Stop running projects and any project-owned native databases in StackForge. Wait for installation, database and scheduled check operations to finish or cancel them. Close the existing StackForge launcher.
2. Keep the old installation and its `.stackforge/` data as the rollback point. Keep registered project directories at their original paths.
3. For a new ZIP installation folder, copy the old `.stackforge/` directory into the new folder before launching. Keep the source copy intact. Launch from the new folder and check **Dashboard**, **Projects**, **Settings**, and your database connection.
4. Keep the rollback copy until the new version has started your usual projects successfully. Browser preferences such as language and theme are tied to the browser origin. Use the same browser, host and port to keep those preferences.

### Native project databases

Locally provisioned PostgreSQL and MySQL data directories under `.stackforge/native-databases/` are bound to their original path and filesystem identity. A folder copy produces different identities. Upgrade from the same installation path and preserve the original directories in place. For a Git checkout, fetch the release tag, then switch to that tested version in the same checkout with StackForge stopped. For ZIP installations, save a copy of the original program files before updating the program files in place.

To change the installation path for a native database, use the database's verified backup and restore workflow. Treat Docker volumes and externally managed databases as separate resources. Copying workspace state preserves registrations and references. It does not copy external database contents or migrate credentials to a different user or machine. Windows DPAPI credentials require the original Windows user. Linux credentials remain in the user's Secret Service keyring.

## Roll back

1. Stop projects and database operations in the new version, then close it.
2. For a side-by-side upgrade, launch the old installation with its original workspace state. For an in-place upgrade, restore the original program version at the same path and use the pre-upgrade settings and records. Preserve native database directories in place.
3. Verify a registered project, the startup command, and the database binding before starting normal work. Back up any new project or configuration changes you need from the newer installation separately.

Rolling back the application and workspace records leaves project files and database contents at their current state. Use the relevant database backup if a migration or other write also needs to be reversed.

## Reproduce the acceptance test

Extract a clean source ZIP of `v0.73.0` or `v0.73.1` as a sibling folder. From the candidate checkout, run:

```sh
node --experimental-sqlite scripts/integration/workspace-upgrade.mjs ../stackforge-0.73.0
```

The test uses temporary workspace folders and an actual SQLite file. The baseline saves a workspace preference, registers a project, saves a startup command and records a completed check. The candidate loads a copy of the workspace, checks the same SQLite binding, then starts and stops the saved service. It changes a setting in the candidate to confirm isolation and restarts the baseline from its original workspace. The test checks that the original records survived the upgrade and the database file bytes stayed the same. It does not require Docker or a cloud service.

## 升级与回滚

升级前先停止所有托管服务和项目专属数据库，等待操作完成，并关闭 StackForge。使用新解压目录时，把旧安装的 `.stackforge/` 复制过去并保留原件，已注册项目的目录保持不动。首次启动后检查项目列表、保存位置、启动配置和数据库连接。界面语言和主题由浏览器保存，使用相同浏览器、主机名和端口即可沿用。

如果使用 StackForge 创建的**原生 PostgreSQL 或 MySQL 项目专属数据库**，请在原安装路径升级程序并保留原来的数据目录。原生数据库会核对路径和文件夹身份，复制到新目录会改变身份。如果需要迁移数据库，使用经过验证的备份与恢复流程。

需要回滚时，先关闭新版本，再启动保留的旧安装与原状态。若在原路径升级，则在该路径恢复旧程序版本和升级前的设置记录，保留原生数据库数据目录。项目文件和数据库数据需要通过各自的备份恢复。
