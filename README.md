# AAR

Autonomous Agent Runtime 是本机自主角色运行时。当前提供可独立启动的空宿主、SQLite 配置存储和浏览器管理台。未安装插件也可以登录、查看诊断和恢复配置。

| 目录 | 内容 |
| --- | --- |
| `backend/src/Aar.Daemon` | ASP.NET Core 本地服务、会话和单主体存储 |
| `backend/src/Aar.Contracts` | 宿主状态、插件目录和管理端口契约 |
| `backend/tests/Aar.Daemon.Tests` | xUnit 接口、并发和故障恢复测试 |
| `frontend` | React、TypeScript 和 Vite 管理台 |

## 首次启动

安装 .NET 10 SDK 和 Node.js 24 LTS（含 npm）。在仓库根目录打开两个终端。

第一个终端启动宿主，默认仅监听 `127.0.0.1:5179`。

```bash
dotnet run --project backend/src/Aar.Daemon
```

第二个终端启动前端。

```bash
cd frontend
npm ci
npm run dev
```

打开 Vite 输出的本地地址（通常是 http://127.0.0.1:5173）。页面先通过同源代理检查 `GET /api/health`。若连接失败，确认宿主已启动、两个终端的 `AAR_PORT` 一致，再点击“重试”。端口取值 1–65535，例如 Bash 执行 `export AAR_PORT=5180`，PowerShell 执行 `$env:AAR_PORT = '5180'`。

从数据目录的 `admin.token` 读取本机管理令牌登录。默认调试构建的数据目录为 `backend/src/Aar.Daemon/bin/Debug/net10.0/data`。关闭网页后宿主继续运行。退出登录会使当前会话失效，其他同源标签页同步退出。会话最长 8 小时，重启宿主后需重新登录。

## 本机目录与访问

以下变量只在宿主终端设置。建议使用固定的绝对路径，避免切换构建目录后打开另一份数据。

- `AAR_DATA_DIR` 默认为宿主程序目录下的 `data`。首次启动创建 `host.db` 和唯一主体。沿用同一目录重启可恢复主体和已发布配置。
- `AAR_PLUGINS_DIR` 默认为宿主程序目录下的 `plugins`。管理台显示实际路径和目录状态。创建目录后点击“重新扫描”即可核对。
- `AAR_ADMIN_TOKEN` 可指定本机令牌。未设置时由宿主生成或读取 `admin.token`，Linux 文件权限为 0600。首次启动目录只读且没有令牌文件时，需设置该变量再重启才能登录。勿将令牌放入前端变量、URL、日志或版本库。

请仅在可信本机环境中运行。同一浏览器的回环地址 Cookie 跨端口共享，避免同时运行多个实例或不受信任的本地服务。管理接口使用 HttpOnly、SameSite=Strict 的会话 Cookie。写入需回环 Origin 及会话返回的 `X-Aar-Csrf`，登录时只校验来源和令牌。

## 配置与故障恢复

- **凭据引用**只填唯一键、提供方、引用 ID 和名称，切勿粘贴明文凭据。一次保存替换全部引用。草稿只在当前页面内存中，刷新网页或退出会丢弃草稿。保存、面板启停、安全模式和恢复配置均校验主体 ID 与修订号。主体变更时旧草稿会被清除，请刷新状态并核对主体 ID 后重新编辑。同一主体遇到修订冲突时，对照服务端列表，选择使用服务端版本，或手动合并后保留草稿、更新基准并再次保存。操作结果未知时先点“刷新状态”核对。
- **面板恢复**可直接停用、启用或重试加载，包括画布面板。以回读的加载状态和诊断为准。开启安全模式可暂停插件贡献，仍可使用恢复入口。
- **配置损坏**时确认“恢复上次可用配置”，将最新有效快照发布为新修订。没有有效快照时停机并从外部备份恢复。
- **存储只读**时按页面路径恢复数据库文件和父目录的写权限，再重启宿主。数据库损坏时优先停机并从外部备份恢复。仅在接受新主体和空配置时确认“备份并重建数据库”，记录页面返回的损坏库备份路径。

管理端口展示 `Manager.UI.Panel`、`Manager.UI.SettingsPage` 输入与 `Host.Management.Query`、`Host.Management.Command` 输出。当前默认 `IPluginCatalogProvider` 返回空目录内容，`IHostPortDispatcher` 对未绑定的查询和命令返回 404。插件装配器、画布和业务面板尚未接入。

## 测试与构建

从仓库根目录执行以下命令。前端生产构建输出到 `frontend/dist`，静态文件不包含开发代理。

```bash
dotnet build backend/AAR.slnx
dotnet test backend/tests/Aar.Daemon.Tests --no-build

cd frontend
npm ci
npm run typecheck
npm test
npm run build
```
