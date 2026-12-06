# StackForge

[English](README.md) | 华文

一个本地运行的全栈项目生成器。选择前端、后端和数据库，一键创建可以继续开发的项目。

可选择 **Vue 或 React**，搭配 **Spring Boot、Express、NestJS、FastAPI 或 ASP.NET Core**，也可以只创建前端或 API。数据库选项随所选后端调整。英文 / 华文界面（默认英文）、真实目录预览、依赖自动安装、执行日志和 Git 初始化。

在项目管理页可以启停本地项目、管理数据库、运行构建和测试，以及查看 Git 状态。

默认英文，支持华文切换并记住偏好；切换不刷新页面，也不会中断任务。生成项目的 README 和初始提示使用英文。保留取消、恢复、Windows 双击启动、环境检测、个人模板和 GitHub 发布。

## 快速开始

1. 安装 [Node.js 22.12 或更高版本](https://nodejs.org/en/download)，包含 npm。
2. 打开 [最新发布](https://github.com/kentsee02/stackforge/releases/latest)，在 **Assets** 下载 **Source code (zip)** 并解压。
3. Windows 用户双击解压文件夹内的 **Start StackForge.cmd**。macOS 或 Linux 用户在该文件夹打开终端，运行 `npm run launch`。

启动器会在浏览器打开仪表盘，默认使用 4310 端口。使用时请保持终端打开。StackForge 本身无需运行 `npm install`。如需克隆仓库或使用 Git 功能，请安装 Git。

从仪表盘打开「集成」，可检查 Git 提交身份、GitHub CLI、本机 Docker Engine 和 Compose，以及文件夹选择器、终端和 VS Code 等桌面功能。点击验证账号后才会连接 GitHub。

打开「设置」可以切换语言和主题、管理新项目的保存位置，或开启站内任务通知。主题支持浅色、深色和跟随系统。任务通知默认关闭。

如需试用最新开发版，可通过 Git 克隆仓库后启动。

```sh
git clone https://github.com/kentsee02/stackforge.git
cd stackforge
npm run launch
```

也可以运行 `npm start`，然后打开 [http://127.0.0.1:4310](http://127.0.0.1:4310)。可通过 `PORT` 指定端口，例如在 PowerShell 运行 `$env:PORT=4311; npm start`。

在同一台电脑上升级前，先停止托管服务并关闭 StackForge。解压到新文件夹时，可复制旧安装目录下的 `.stackforge/` 来保留项目记录和设置，同时保留已注册项目的原路径。如果使用 StackForge 创建了**原生项目专属数据库**，请保留原安装路径与数据库存储目录。详见[升级与回滚指南](docs/WORKSPACE-UPGRADE.md#升级与回滚)。

### 创建项目

1. 填写项目名称，点击「选择文件夹…」选择保存父目录，也可以在「保存到」中填写绝对路径。
2. 选择前端、后端、数据库，或使用快速预设。
3. 查看「创建前检查」结果，按需选择安装依赖和 Git 操作，然后点击「检查并创建项目」。
4. 创建完成后，可以从结果区用 VS Code 打开项目、打开文件夹，或打开已进入项目目录的终端。也可以从任务历史重新打开已完成的项目。

默认保存父目录是**用户主目录下的 Projects**：Windows 例如 `C:\Users\你的用户名\Projects`，macOS 为 `/Users/你的用户名/Projects`，Linux 为 `/home/你的用户名/Projects`。项目 `my-app` 会保存在其下的 `my-app` 子目录中，独立于 StackForge 安装位置。只有实际创建项目时才会创建目录，仍会检查写入权限与目标目录冲突。

「记住这个位置」会在下次打开时恢复上次的保存目录，并提供最多五个最近目录。设置保存在本机。取消勾选可清除记录，点击「使用默认位置」可回到默认目录。如需更换默认值，请在启动前将 `STACKFORGE_PROJECTS_DIR` 设为绝对路径。

桌面操作使用本机安装的应用。Windows 的「打开终端」会在项目目录启动 PowerShell。Linux 的「选择文件夹…」需要 `zenity` 或 `kdialog`。你也可以直接从结果区复制项目路径。

端口冲突时可用环境变量 `PORT` 修改监听端口。

Windows PowerShell：`$env:PORT=4311; npm start`。

## 管理本地项目

打开「项目管理」，可以查看当前这份 StackForge 创建过的项目，包括早期版本生成的项目。选中项目后点击「启动项目」，工具会运行它已有的 `scripts/dev.mjs`，并实时显示进程状态和输出。如果创建时跳过了依赖安装，请先安装该项目的依赖。

依赖安装或启动失败时，点击「预览诊断报告」，查看相关工具版本、检查结果和识别到的错误，再下载适合提交 GitHub Issue 的英文 Markdown 文件。详见[诊断报告的内容与验收](docs/DIAGNOSTIC-REPORT.md)。

对本地导入或克隆的项目，可先点击「运行启动前检查」，查看项目目录、各服务的工作目录和启动命令、已知工具、端口及检测到的数据库配置。每项显示「通过」「需要处理」或「未验证」，并可跳转到相关配置。Prisma 的 PostgreSQL URL 缺失或仍是占位值时，可打开 PostgreSQL 向导。启动、安装依赖和写入数据库配置仍由用户发起。

在「项目管理 → 构建、测试与代码检查」选中一条检查，点击「预约运行」。选择本地日期与时间，预览项目、目录和命令后确认。在「任务中心 → 预约任务」可以查看和取消预约。预约在重启后仍保留，到期后会等 StackForge 打开且项目空闲再运行。执行前会重新核验已确认的检查定义和项目目录。检查变更或中断后，可重新预览并预约。

在「数据库发现与初始化」中展开「预览 Drizzle 迁移」，可比对 PostgreSQL、MySQL 和 SQLite 支持的旧版日志及 v1 迁移目录。页面按文件校验值和时间或迁移名称显示已应用、待应用或有冲突。通过审阅后，可对受支持的目标确认执行。SQLite 写入需要 Node.js 24.10 或更高版本。

Turso 项目需在静态 Drizzle 配置指定的变量中保存 URL 和数据库令牌。先核对页面显示的主机与令牌变量，再点击「检查托管迁移历史」。StackForge 会通过 HTTPS 读取已核对目标的历史，支持带 AWS 区域的 Turso 域名。托管数据库的迁移和恢复使用 Turso 工具。恢复到新目标后，可重新比对迁移历史。该流程已用 Peerly 在 Turso Cloud 免费版完成实机验收。 [Turso Cloud 测试用例](docs/MIGRATION-TEST-CASES.md#managed-turso-cloud-acceptance)

CockroachDB、SingleStore 和 SQL Server 的 Drizzle v1 项目可检查受支持的回环目标。已验证的项目专属 SQL Server 2022 实例还可以审阅并执行迁移，把结构和历史记录写入同一个事务。可使用现有 SQL Server 归档流程恢复。CockroachDB 和 SingleStore 使用各自的引擎工具执行迁移或恢复到新库，再在 StackForge 检查恢复后的历史。

「预览 Alembic 迁移」支持项目根目录和子服务中的标准 `alembic.ini`，显示本地迁移顺序和分支末端版本。选定项目专属 PostgreSQL 或已保存的本机 PostgreSQL 直连 URL，点击「检查数据库迁移历史」，即可只读比对 `public.alembic_version` 的记录和本地版本。自定义布局、实际表结构检查和执行迁移请使用项目的 Alembic 环境。

「预览 EF Core 迁移」按 `.csproj` 和 `DbContext` 列出本地迁移 ID 与源文件。支持常见的 `partial` 类拆分、单文件声明和仓库内明确的编译文件引用。预览只读文件，数据库状态显示为未验证。自定义构建、数据库历史核验和执行迁移请使用项目的 EF Core 工具。

支持的迁移批次可以在项目停止后执行。检查列出的 SQL 文件，再输入显示的数据库名称确认。可执行的形式包括创建表、schema、索引和枚举，以及新增列和约束。StackForge 会重新核对预览，在同一 PostgreSQL 事务内写入变更和迁移历史，并检查结果。其他 SQL 形式可以在预览中查看文件条目。

「项目开发数据库」会按服务识别引擎，引导复用连接或 Compose 服务，也可为已验证的导入或克隆创建一个独立实例。使用 Docker Engine 28 或更新版本及 Linux 容器模式时，可选择 PostgreSQL 17、MySQL 8.4、SQL Server 2022 Developer、MongoDB 8.0 或 Redis 8.0。预览会显示引擎、服务、回环端口、存储位置和识别到的连接设置。输入数据库或实例名称确认创建后，可保存符合条件的连接设置。

在 Windows 或 Linux 上，PostgreSQL 和 MySQL 可以在「运行位置」选择「本机安装」。StackForge 会在标准安装目录和 `PATH` 检测已安装且版本匹配的 PostgreSQL 16–18 或 Oracle MySQL 8.0/8.4 服务端和客户端。请选择可写的本机工作区。Linux 还需要 `secret-tool` 及已解锁的 Secret Service 密钥环。StackForge 在自身状态目录下建立专属数据目录，让实例只监听 `127.0.0.1`，并用操作系统凭据存储保护密码。已有系统数据库服务各自管理。

停止本机实例会保留数据。删除时先停止项目及数据库，再输入完整数据目录名称。StackForge 会检查项目和数据目录的身份，以及其他已登记项目是否正在使用该实例。本机数据库独立于 StackForge 窗口运行，可在「项目开发数据库」停止。

「云数据库 · Neon」可为导入或克隆项目中识别到的 PostgreSQL 服务预览一个专属 PostgreSQL 17 项目。连接 Neon 组织后，选择受支持的 AWS 区域，核对服务与计费套餐，输入数据库名称并确认用量。管理密钥由 Windows DPAPI 或 Linux Secret Service 保存。符合条件的连接设置可写入 Git 忽略的环境文件。StackForge 支持启动和暂停已登记的计算实例。删除须审阅资源并输入 Neon 项目的完整名称。已使用 Next.js SaaS Starter 在 AWS 新加坡区域的 Neon Free 组织完成实机验收。详见[云数据库测试用例](docs/CLOUD-DATABASE-TEST-CASES.md)。

在「数据库发现与初始化」的备份与恢复区，「检查本机连接」会验证保存的连接及其备份和恢复权限。连接匹配专属数据库的登记时，检查和传输使用已验证的容器工具或版本匹配的本机工具。归档权限与隔离验证要求仍适用。PostgreSQL 恢复要求目标库为空，并使用拥有目标 schema 创建权限和 `pg_control_system()` 读取权限的非超级用户账号。

停止 PostgreSQL 会保留数据卷。删除时先停止应用和数据库，再输入完整的数据卷名。StackForge 会检查容器和数据卷的归属，以及其他已登记项目是否使用这个实例。移除项目登记或回收项目文件前，请先完成数据库清理。若应用使用了已删除的实例，请更新它的连接 URL。

- 前端检查通过后可「打开网页」，后端 `/api/health` 检查通过后可「打开 API」。
- 「开发端口」按项目保存前端、后端和数据库端口，下次启动时生效。前端代理会跟随后端端口。使用旧版固定端口启动脚本的项目继续沿用原来的端口。
- 「导入项目」可选择任意已有的本地项目文件夹。框架标签、依赖安装、启动建议和项目检查共用一次目录扫描规则，覆盖根目录、`services/*` 等常见服务目录、声明的 JavaScript 工作区、Maven 模块和已保存的服务目录。框架识别依据依赖、构建插件和常见入口。同一个 Monorepo 可以显示多个框架。未识别到框架时显示为「外部项目」。含有效 StackForge 配置和启动脚本的项目可使用托管启停、依赖安装、端口和数据库管理。普通导入项目可以从列表移除登记。
- 「从 GitHub 克隆」接受仓库 HTTPS 地址和保存父目录，通过本机 Git 和已配置的凭据访问私有仓库。在仓库移入目标目录前，可以点击「取消克隆」停止 Git 并清理临时目录。克隆失败时会提示可识别的原因，包括缺少 Git、访问权限、网络和保存目录问题。克隆和本地导入使用同一套框架检测。删除时输入完整项目名，StackForge 会核对克隆标记与记录的文件系统身份，再将整个文件夹移到系统回收站。缺少目录身份记录的旧版克隆支持从列表移除。
- 克隆由 StackForge 生成的项目后，在「启动前检查」点击「查看克隆准备计划」。核对运行环境和端口后，点击「准备并启动」。Compose 项目缺少 `.env` 时会生成新的本机数据库密码，写入由 Git 忽略的文件。已有配置会直接沿用。准备流程会安装依赖，并验证应用和数据库的响应。首次为 SQL Server 生成 `.env` 时需要接受 Developer 许可。
- 「从项目列表移除」只清除导入或克隆的登记，保留文件和数据库。如果原目录被替换，可先移除旧记录，再导入当前文件夹。
- 「启动配置」适用于没有 StackForge 启动器的本地导入和 GitHub 克隆项目，最多可同时启动六个服务。为每个服务填写名称、相对工作目录和可信的前台命令，例如 `npm run dev`，用 `.` 表示项目根目录。可选的 HTTP 端口会在启动前检查冲突，并通过 `PORT` 传给进程。需要命令行参数的框架，请在命令中明确指定端口。点击「启动项目」会运行已保存的命令，并显示带服务名称的日志和已就绪的访问链接。点击「停止项目」会停止整组服务。命令保存在本机项目设置中，凭据请放在项目的环境文件里。
- 「检测启动配置」会预览启动命令及其工作目录。支持 JavaScript 和 TypeScript 项目声明的脚本，Spring Boot、Quarkus、Micronaut 和 Ktor（Gradle）的构建插件，以及 Django、FastAPI、Flask、ASP.NET Core、Go HTTP 服务、Rust Web 应用、Laravel 和 Rails 的常见入口。任意框架都可以通过 `Procfile.dev` 或 `Procfile` 中唯一的 `web:` 命令提供启动建议。检测范围包括常见服务目录、声明的 JavaScript 工作区、Maven 模块和已保存的服务目录。加入草稿后请核对运行环境、端口和访问路径，再保存。自定义命令仍可随时填写。
  FastAPI 还支持 `[tool.fastapi]` 声明的入口，以及服务包内可静态识别的命名应用对象。动态入口或多个候选可在自定义启动配置中确认。
- 启动建议可从 Vite 服务端口和基础路径、ASP.NET Core 启动配置、Spring Boot Swagger 配置，以及明确的命令参数或路由中提取 HTTP 端口和访问路径。已有相同启动命令时，可点「补齐链接设置」把检测结果填进草稿的空白字段。配置是动态的、有歧义或缺失时，可以手填。链接使用本机 HTTP。「打开网页」默认使用 `/`，「打开 API」需要访问路径。填了路径时，会先探测该路径，再显示链接。
- 安装与启动失败时会在日志之外提示可识别的原因，例如缺少 Prisma 的 `DATABASE_URL`、无法连接数据库、JDK 或 .NET SDK 版本不兼容、锁文件不一致、缺少命令或 Python 模块。
- 启动时遇到常见的端口、依赖、Java 或 Docker 问题，页面会在日志旁显示处理提示。

「安装依赖」会为 StackForge 生成的项目运行 npm 或 Maven Wrapper。外部项目可在「启动配置」里填写可信的「安装命令」。工作区根目录或类库可以只填安装命令。自定义命令会按配置顺序在各自目录执行，留空的服务会跳过。点击「启动项目」时只执行启动命令。安装日志会显示进度和错误，安装也可以取消后重试。

导入和克隆的项目会在「依赖安装」面板预览检测到的命令及其工作目录。支持 npm、pnpm、Yarn 和 Bun 的声明或锁文件、Maven Wrapper、带 `uv.lock` 的 uv 项目，以及已有本地 `.venv` 的 `requirements.txt`。识别到 JavaScript 工作区时，从工作区根目录安装。核对后点击「安装检测到的依赖」。有歧义的项目会显示原因并跳过，也可以点击「执行自定义安装」运行「启动配置」里保存的命令。

pnpm 要求审核构建脚本时，依赖安装区会显示被拦截的依赖，并提供打开失败目录终端的入口。在终端运行页面显示的审核命令，完成选择后回到 StackForge 重试。

安装预览还支持可识别 JVM 项目的 Gradle Wrapper `classes`、目标明确的 .NET 项目或解决方案的 `dotnet restore`、`go mod download`、`cargo fetch`、Composer 和 Bundler。Gradle 准备依赖时会编译主源码，可能生成构建产物。执行命令需要本机已有对应的 SDK 或包管理器。

「数据库管理」会显示 Docker Compose 数据库的状态和最近 100 行容器日志，并遮盖已知的环境变量凭据、支持的 `*_FILE` 文件凭据和常见数据库连接串。容器启动后，配置的数据库须能响应 SQL 查询，页面才会显示「运行中」。面板使用项目已保存的数据库端口，可以单独启动和停止数据库。停止数据库会保留数据卷。本机的 `.stackforge/database-operations.jsonl` 会记录操作 ID、项目 ID、动作、时间和结果。

「数据库发现与初始化」会扫描本地导入和克隆项目的数据库需求与目标，将不含凭据的信息写入 `.stackforge/databases.json`，并标记共享目标、模板、缺失和不明确的配置。项目在同一文件系统内搬迁后，重新导入原目录可保留登记和绑定。Prisma 的 PostgreSQL 或 MySQL 连接变量缺失时，可点「配置数据库连接」，粘贴地址，再点「保存并重新扫描」。StackForge 会写入项目的 `.env`。如果项目在 Git 仓库内，该文件必须被忽略且未受跟踪。保存后可预览本机建库，或为远程目标配置连接。

Prisma PostgreSQL 向导可以替换单一可核验环境文件里的占位 URL。配置来源冲突时，向导会列出要检查的来源。项目迁移完成后，若数据库绑定刷新失败，可在「数据库发现」中按「刷新」重试。新克隆替换旧登记时，StackForge 会清理旧登记的保存凭据。凭据存储不可用时，StackForge 会在重启后重试。

检测到回环地址上的 PostgreSQL 或 MySQL 后，可以检查本机服务和客户端，也可以填写凭据预览初始化。密码只用于请求，项目设置和操作记录中均省略密码。写入前须核验服务器、账户权限并输入完整库名。可预览 `database/migrations/*.sql` 中支持的 `CREATE TABLE` 语句，执行后会核验已创建的表。MySQL 后续语句失败时，已创建的表可能保留。

导入和克隆项目也可使用此面板。项目根目录须有一个 Compose 文件，且其中恰好有一个使用官方镜像的 MySQL 或 PostgreSQL 服务，并使用独立的本地命名数据卷。StackForge 会核对已记录的项目目录、Compose 标签、实际挂载和数据卷的使用者。外部卷、共享卷或有歧义的配置会被拒绝。没有记录目录身份的旧项目，可以先移除登记再重新导入。启动数据库时，其他 Compose 服务可独立管理。

StackForge 启动已验证的容器，并允许标准数据库命令和健康检查。使用自定义入口、命令、健康检查、生命周期钩子或特权设置的服务，请核对配置后通过 Docker Compose 启动。自动启动所用的文件型 Compose Secret 须引用项目内的普通文件，并以只读方式挂载到 `/run/secrets`。

「数据库发现」支持保存远程 PostgreSQL 或 MySQL 连接。StackForge 使用指定的 CA 证书验证 TLS 主机名，并测试账号权限。运行 StackForge 的电脑需要安装对应的数据库客户端。密码由 Windows DPAPI 或 Linux Secret Service 保护，Linux 需要 `secret-tool` 和已解锁的密钥环。远程服务的启停、建库及删除由供应商工具管理。PostgreSQL 恢复需要空的可写目标库、拥有 schema `CREATE` 权限的非超级用户，以及用于核对服务器身份的 `pg_control_system()` 执行权限。MySQL 恢复账号的授权范围须限制在目标库。

MySQL 完整备份需要全局 `SELECT` 权限才能导出存储例程，还需要目标库的 `SHOW VIEW`、`TRIGGER` 和 `EVENT` 权限。恢复时请使用单独的、授权范围仅限目标库的账号。

检测到项目内的 SQLite 路径后，可用「检查 SQLite 文件」查看结构。如果数据库文件尚不存在，且父目录已存在，可以显式创建。备份使用 SQLite 快照，包含 WAL 中已提交的数据。恢复在核验完整性后创建新文件。如目标旁存在活动或残留的 SQLite 日志文件，StackForge 会阻止创建和恢复。

「下载备份」生成 `.sfdb` 文件，记录引擎、源版本和 SHA-256 校验值，数据库内容上限为 64 MiB。「恢复备份」会检查引擎、版本兼容性和校验值，在隔离环境中验证内容，再显示目标和对象数量。输入准确目标名称后，可写入空的 SQL 数据库或尚不存在的 SQLite 文件。旧版可信的 StackForge `.dump` 和 `.sql` 文件也可以预览，校验值根据本次提供的文件计算。PostgreSQL 和 MySQL 隔离验证需要在 Docker 中事先准备目标版本的官方镜像，例如 `docker pull postgres:17` 或 `docker pull mysql:8.4`。Compose 备份和恢复还会校验数据卷，并使用容器内的 Unix 套接字连接。MySQL 备份包含存储例程、触发器和计划事件。恢复结果受目标服务器配置影响，失败时可能留下部分对象。请按数据库原数据的安全要求保管下载的备份。

项目专属 SQL Server 2022 可在「项目开发数据库」下载及恢复完整备份。恢复前请停止项目，选择可信的 `.sfdb` 文件，核对隔离预览并输入目标库名。目标须为空、无活动连接、版本不低于来源。首版支持 64 MiB 内的归档，包含一个数据文件和一个日志文件，恢复后的文件分配量上限为 1 GiB。

对于 **Windows 上已有的 SQL Server 2022 服务**，配置直连回环 TCP 的连接并安装 `sqlcmd`。在「数据库发现」选择该连接，填写专用 NTFS 备份目录，再检查本机连接。运行 StackForge 的 Windows 用户和 SQL Server 服务 SID 都需要目录权限。使用 Linux 容器模式的本机 Docker 拉取 `mcr.microsoft.com/mssql/server:2022-latest`，并接受隔离验证所用的 Developer 许可条款。归档大小和文件限制与项目专属实例相同。恢复会使用实例默认的数据和日志目录创建新库，保留原库。具体权限和流程见 [Windows 实机验收用例](docs/SQL-SERVER-RECOVERY-TEST-CASES.md)。

对于**自托管的远程 SQL Server 2022**，在「数据库发现」选择使用 DNS 主机名的连接，保存 SQL 登录以及 StackForge 专用的存储凭据。存储使用私有、已开启版本控制且兼容 S3 的存储桶。SQL Server 的存储凭据由管理员事先配置。恢复经过隔离预览和确认后创建新库。 [远程恢复配置与测试用例](docs/REMOTE-SQL-SERVER-RECOVERY-TEST-CASES.md)

项目专属 MongoDB 8.0 可在同一面板按识别到的服务创建独立实例。检测到缺失或使用占位值的连接变量后，可把项目账号的连接写入 Git 忽略的环境文件。备份与恢复支持普通集合、BSON 文档和索引。备份有关联的多个集合时，请先暂停源数据库的写入。恢复时先停止目标项目，预览隔离恢复结果，再输入空目标数据库的名称确认。每份 `.sfdb` 归档最多 64 MiB，支持最多 64 个集合和 256 MiB 的文档。[MongoDB 测试用例及支持范围](docs/MONGODB-TEST-CASES.md)

项目专属 Redis 8.0 使用数据库编号 `0`。创建后可将符合条件的 Redis URL 写入 Git 忽略的环境文件，并将 RDB 快照下载为 `.sfdb`。恢复时先停止目标项目，让它的 Redis 实例保持运行且为空，再预览隔离验证结果并输入实例名称。恢复保留原过期时间，已经过期的键会跳过。[Redis 测试用例及恢复限制](docs/REDIS-TEST-CASES.md)

「构建、测试与代码检查」会使用对应的 JavaScript 包管理器，无法识别时沿用 npm。含 Maven Wrapper 的 Maven 项目可以执行 `package` 和 `test`，包括导入的 Spring Boot。也支持 Gradle、.NET、Go、Rust 的构建和测试、Composer 脚本，以及具备对应配置的 Laravel 和 Rails 测试与代码检查。任意项目都可以在「自定义检查命令」中按目录保存可信的构建、测试或 Lint 命令，保存后在同一面板选择并运行。运行检查前请停止项目。面板会显示实时日志和最近一次结果，运行中可以取消。凭据请放在项目的环境文件里。

「Git 状态」显示当前分支、未提交的改动，以及与跟踪的上游分支相比领先或落后的提交数。刷新时会读取本地仓库，并以上次 fetch 或 pull 留下的上游记录为准。

「停止项目」会停止从这个页面启动的开发进程。正常关闭 StackForge 时，也会停止这些进程。开发日志和安装日志保存在内存中，重启 StackForge 后会清空。

「删除项目」会显示完整路径，并要求输入完全一致的项目名。请先在 StackForge 停止项目。StackForge 核对项目目录后，会将文件移到系统回收站。文件可以恢复到原位，数据库及其数据卷会保留。Linux 上将文件移到系统回收站需要 `gio`，所在磁盘也须支持系统回收站。

托管项目可在「数据库管理」中单独选择「删除数据卷」。先停止项目和数据库，再输入经核对的数据卷名称。StackForge 会再次校验 Docker 实际挂载和数据卷归属，再永久删除。旧版数据卷需要对应容器才能验证。如果同时要清除数据卷和项目文件，请在项目仍可从列表访问时操作数据卷。

## 生成内容

- Vue 3 或 React，搭配 Vite 与 TypeScript。前端 `/api` 会代理到后端，默认端口为 8080。
- Spring Boot：从官方 Spring Initializr 下载稳定版本，包含 Java 21、Maven Wrapper、健康检查 API 和可选 JDBC 驱动。
- Express：TypeScript、健康检查 API，可选 mysql2 / pg 连接池和数据库检查接口。
- NestJS 提供 TypeScript 模块、健康检查控制器、开发热重载和可选的 MySQL 或 PostgreSQL 连接。NestJS 全栈预设搭配 React 和 PostgreSQL。
- FastAPI 提供 Python 3.12、uv 依赖管理、健康检查测试和 Swagger API 文档。API 就绪后可在项目管理页打开文档。[创建技术栈测试用例](docs/CREATED-STACK-TESTS.md)
- ASP.NET Core Web API 使用 .NET 10，包含 OpenAPI 和 HTTP 测试。
- 五种后端都支持 PostgreSQL、MySQL、SQL Server、SQLite 或无数据库。生成 SQL Server 需要接受 Developer 许可条款，并使用 Linux x64 容器引擎。生成项目的 SQL Server 可在 Compose 数据库面板下载已验证的备份，并恢复到空的项目数据库。FastAPI 搭配 SQL Server 时，Linux 和 macOS 还需要安装[驱动所需的系统库](https://learn.microsoft.com/en-us/sql/connect/python/mssql-python/installation#platform-specific-notes)。
- SQLite 首次启动会初始化 `backend/data/app.sqlite`，无需 Docker。可在「数据库发现」检查和备份此文件。Express 和 NestJS 使用 Node.js 自带的 SQLite，Spring Boot 通过 Maven Wrapper 安装 SQLite JDBC 驱动。
- 在「示例模板」勾选「加入待办清单示例」，即可生成 Vue、Express 和 SQLite 项目。启动后可添加、编辑、完成和删除待办，也可通过 `/api/tasks` 使用 JSON API。
- MySQL 8.4 或 PostgreSQL 17：Compose、持久化数据卷、健康检查，以及随机生成的本地密码。
- npm workspaces 管理前端与 Node 后端；统一开发脚本在需要时自动启动数据库。
- 根目录的 `npm test` 会运行 Vue 和 React 的渲染测试，以及 Express 和 NestJS 的 HTTP 健康检查测试，无需连接数据库。Spring Boot 使用 Maven 测试入口。
- README、.gitignore、stackforge.json、可选 Git main 分支。
- npm 包在创建时解析当前版本并写入精确版本号；安装后由 lockfile 锁定。

数据库密码放在被 Git 忽略的 `.env` 中，`.env.example` 可安全分享。首次提交和远程发布都是可选操作，默认关闭。

## 创建前环境检测

按当前选择检查 Node.js、npm、JDK、Git、提交身份、下载源连接、保存目录及开发端口；使用数据库时检查 Compose 与 Docker 引擎。勾选 GitHub 发布后才检查 GitHub CLI 的认证账号和仓库名称。

标红的问题会阻止创建，并附处理方法。JDK / npm 只有在勾选自动安装依赖时才必须立即可用；Docker 引擎未启动、开发端口占用等显示为启动提示，仍可先生成文件。每次实际创建都会重新检查，页面上的检测结果只代表检测时刻。

## 自定义模板

在「我的模板」中填写名称并保存当前技术栈。选择模板即可恢复配置；同名保存会更新该模板。支持导出 JSON 备份和导入，导入时跳过同名模板，最多保存 20 个。

模板保存在当前浏览器、当前地址的本地存储中。更换浏览器或端口时可通过导出 / 导入迁移，清除浏览器数据会删除本地模板。模板只包含技术栈、Group ID、依赖安装、本地 Git 和首次提交选项；不保存项目路径、提交者身份、凭据或 GitHub 发布授权。应用模板始终关闭远程发布。

## Git 与 GitHub

- **初始化本地 Git 仓库**：需要 Git 2.28+，不需要账号或登录。
- **创建首次提交**：需要 Git 姓名和邮箱，可以使用已有配置，或在界面中填写。界面填写的身份只写入新项目，不修改全局设置。
- **创建 GitHub 仓库并推送**：需要安装 [GitHub CLI](https://cli.github.com/)，先在终端执行 `gh auth login --hostname github.com`。工具使用该 CLI 当前账号创建新仓库，并推送 main 分支。此选项自动包含本地初始化和首次提交，默认创建私有仓库；可以明确选择公开。

工具不收集账号密码或令牌，也不会更改全局 Git 凭据配置。仅支持当前 GitHub 账号下的新仓库；同名仓库已存在时不会复用或覆盖。

远程发布在本地项目创建完成后执行。发布失败时，本地代码、提交和依赖会保留，可点击「重试 GitHub 发布」；重启服务后也可从任务记录中找回。已创建并记录的远程仓库在重试前会校验账号、仓库 ID 和可见性，不会重复创建。网络中断导致创建结果未记录时，请先检查 GitHub 仓库，工具不会擅自复用同名仓库。

## 取消与恢复

创建时点击「取消任务」，工具会中止下载和安装进程，并等待子进程停止。未完成的项目保存在所选父目录下的 `.stackforge-*` 临时目录；取消不会删除已有文件。

失败或取消后点击「继续未完成的步骤」，会沿用原任务配置，跳过完成的步骤，从未完成的步骤重试。已完成步骤生成的文件、已有 `.env` 密码和安装缓存会保留；正在生成但尚未完成的步骤可能重新写入其文件。若要更换技术栈、名称或保存位置，请新建任务。

任务记录保存在工具目录下被 Git 忽略的 `.stackforge/jobs/` 中，包含路径、配置、日志和进度，不复制 `.env` 密码或 GitHub 令牌。重启工具后，可在「任务记录」中选择并继续。恢复会验证临时目录归属；目录被移动、删除或标记不符时停止操作。不要将 `.stackforge/` 提交或分享，其中可能包含本机路径与提交身份。

## 环境与网络

- 工具本身：Node.js 22.12+；推荐 Node.js 24 LTS。
- Spring Boot：Java 21+，无需全局安装 Maven。自动安装选项会通过 Wrapper 预下载 Java 依赖。
- 数据库：Docker Desktop 或 Docker Engine + Compose v2。创建时生成配置，首次 `npm run dev` 时拉取镜像并启动。
- Git 初始化：本机需要 Git 2.28+；首次提交额外需要姓名和邮箱，GitHub 发布额外需要已认证的 GitHub CLI。
- 生成时需要访问 npm registry；选择 Spring Boot 时还需访问 start.spring.io。Maven 和 Docker 在首次下载时也需要网络。

工具只监听 `127.0.0.1`，不要将它作为公网服务部署。写入 API 校验 Host、Origin 和每次启动随机生成的请求令牌。执行固定命令，不接受自定义 shell 命令。

创建过程使用临时目录，成功后才放到目标路径；遇到已存在的项目目录会拒绝覆盖。工具不会自动清理取消任务的临时目录或测试数据库的数据卷。

## 本地 AI 助手

本机 Ollama 启动并安装模型后，可用 AI 解释已预览的诊断报告、根据项目描述推荐技术栈，或从已检测的启动选项生成配置草稿。选择组合或保存草稿前，可以在页面核对。见[本地 AI 设置与验收](docs/LOCAL-AI.md)。

## 开发

```sh
npm ci
npm test
npm run check
npm start
```

入口、功能目录和对应测试见[代码结构指南](docs/CODE-MAP.md)。产品边界和模块职责见[架构规范](ARCHITECTURE.md)。测试使用 Node.js 自带运行器，覆盖技术栈、环境诊断、模板过滤、真实本地提交、子进程取消、重启恢复、目录归属、启动器和 API 写入保护。`npm test` 中的 GitHub 发布测试使用模拟 API，不创建远程仓库。

[创建技术栈测试用例](docs/CREATED-STACK-TESTS.md)覆盖 FastAPI、ASP.NET Core 和各后端的 SQL Server 组合。[迁移适配器测试用例](docs/MIGRATION-TEST-CASES.md)列出了五个适配器的固定公开仓库、真实数据库场景和待补覆盖。

真实联调可执行 `npm run test:integration`。需要 Node.js、Git、可用的 Docker 引擎及网络，并保持 5173 / 8080 端口空闲。Spring Boot 联调还需要 Java 21。脚本会在 `work/integration/` 生成 Vue + Express + PostgreSQL、React + Spring Boot + MySQL 和 React + NestJS + PostgreSQL，安装依赖并构建，启动开发服务，通过前端代理执行真实数据库查询，并保存 `report.json`。结束后会停止测试服务和容器，保留生成项目与数据库数据卷以便检查。

可选参数 `--only=node`、`--only=java` 或 `--only=nest` 可只验证一组。显式执行 `npm run test:integration -- --only=node --github --repo-name=你的测试仓库名` 会使用当前已认证的 GitHub 账号创建并推送**新的私有仓库**，校验远程提交；仓库会保留，不归档或删除。默认联调不操作 GitHub。

欢迎通过 Issue 或 PR 添加框架和模板。说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 当前范围

创建项目时，JavaScript 使用 npm，Spring Boot 使用 Maven Wrapper，FastAPI 使用 uv，ASP.NET Core 使用 .NET 10 SDK。数据库组合和运行要求见[创建技术栈测试用例](docs/CREATED-STACK-TESTS.md)。生成的开发骨架可按需要加入业务功能、身份验证和生产部署配置。

## 致谢与许可

使用 [Vite](https://vite.dev/guide/)、[Spring Initializr](https://docs.spring.io/initializr/docs/current/reference/html/) 的官方接口与配置约定。界面的 IBM Plex Sans 字体来自 [IBM Plex](https://github.com/IBM/plex)，遵循 SIL Open Font License，见 [public/fonts/OFL.txt](public/fonts/OFL.txt)。本项目按 [MIT](LICENSE) 开源。
