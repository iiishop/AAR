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

## 插件目录与 SDK

构建方案后，将 `backend/samples/Writer/bin/Debug/net10.0` 和 `backend/samples/Reader/bin/Debug/net10.0` 各自的**内容**复制到两个独立目录，例如 `plugins/local/examples/writer/`、`plugins/official/reader/`。请从仓库根目录执行以下 Bash 示例，再启动宿主。

```bash
export AAR_PLUGINS_DIR="$PWD/backend/src/Aar.Daemon/bin/Debug/net10.0/plugins"
for name in Writer Reader; do
  mkdir -p "$AAR_PLUGINS_DIR/local/examples/$name"
  cp -R "backend/samples/$name/bin/Debug/net10.0/." "$AAR_PLUGINS_DIR/local/examples/$name/"
done
```

启动、目录变化及 `POST /api/host/rescan` 都会递归查找 `aar-plugin.json`。遇到包根即停止下钻。稳定身份是 `pluginId`，移动整个文件夹只改变路径。重复 ID 全部隔离。扫描只读取清单和文件字节，按相对路径排序，对每个文件拼接 UTF-8 路径、零字节和文件 SHA-256 后计算整个包的 SHA-256。修改资源也会使信任失效。清单中的 `source` 是作者声明，管理员需独立确认来源。

- [Writer 清单](backend/samples/Writer/aar-plugin.json) 展示设置页和可选部件。[Reader 清单](backend/samples/Reader/aar-plugin.json) 按事件契约接收更新。清单使用精确大小写，`files` 可列出必需的非空资源相对路径。标识符以 ASCII 字母或数字开头，后续可用字母、数字、点、下划线和短横线。
- `declarative` 包可沿用上述设置页和管理端口，删除 `assembly`、DLL 和事件部件，改用自己的 ID。授权并接通后立即生效。页面字段支持 `text`、`integer`、`boolean`，默认必填，文本默认最多 256 个字符。
- `dotnet-assembly` 包提供单个入口 DLL，引用 [Aar.PluginSdk](backend/src/Aar.PluginSdk/Plugin.cs)，导出一个带无参构造函数的 `IPlugin`。通过 `Create(partId)` 返回查询、保存或事件处理器。可选部件不可用时其余健康部件仍可服务。仅在启动时校验受信摘要并从同一份字节加载。每个包使用独立 AssemblyLoadContext，共享宿主 SDK 和契约。只支持受信任的进程内代码，加载上下文不提供安全沙箱。变更、停用或移除会收回路由，代码驻留到进程退出。
- 处理器同步执行。只在调用内使用宿主提供的私有状态和事件接口。保存和订阅者写入使用同一个 SQLite 事务，异常订阅者的写入和派生事件会丢弃。每次保存最多产生 256 个事件，根事件深度为 0，最多派生到 8 层。事件在请求内分发，不提供异步重投。

## 管理台装配接口

沿用管理会话、回环 Origin 和写入 CSRF 校验。装配图、显式断开、回执和私有数据保存在 `host.db`，按主体隔离。图修订独立于宿主配置与画布布局。安全模式、只读或损坏时插件接口返回 503。以下路径均相对于 `/api`。

1. `GET /plugins/graph` 读取 `subjectId`、`revision`、`console`、`packages`、`absent`、`bindings`、`retainedBindings`、`compatibility`、`gaps`、`detached`、`diagnostics`。包内有清单、路径、摘要、安装与加载版本、授权、部件、冲突和故障。连线端点采用 `pluginId/partId/portId`。输出声明精确 SemVer，输入接受 npm 风格范围。方向、语义、交互方式和作用域必须匹配，两端须各自获权。最少连接数默认 0，最多默认不限，有限容量端存在多个候选时需手选。手动连接的对端暂时不可用时，宿主为它保留自动连接名额（兼容性理由为 `reserved`）。管理员仍可显式断开或选择新对端。已满额的端口会清除未恢复的旧选择。有余量时旧连接可恢复，多个旧连接同时争用不足的空位时需手选。可通过 `autoConnect: false` 禁用自动连接。`startupDependency: true` 表示本端启动依赖对端。

   **启动环与撤权**　管理员显式连接或启用环内部件导致新增启动环时，预检和提交均返回 409 `startup_cycle` 及闭合的 `cycle` 路径，整批变更不生效，修订不变。单独撤权、停用、卸载或断开时，即使剩下的唯一候选会成环，收回操作也会生效。宿主保留仍合法的既有连接，整组拒绝会成环的新自动连接和手动连接回填。重扫和重启沿用同一规则。受影响的部件不生效，旧版已存的启动环也会隔离，管理员可逐条断开修复。

   画布可从 `compatibility` 和未满足最小连接数的 `gaps` 读取 `startup_cycle`。被拒的候选不进入 `bindings`。若原来的手动选择因启动环无法恢复，`retainedBindings` 会标明 `reason: "startup_cycle"` 和 `effective: false`。
   画布从 `retainedBindings` 读取暂未连通的手动选择。例如移走 C 并重启后，图中可能出现 `{"from":"c/main/x","to":"a/main/x","reason":"port_missing","effective":false}`。这条记录不计入 `bindings` 或可用路由。`reason` 说明端口缺失、权限不足或候选竞争等原因。`compatibility` 中的 `reserved` 仅说明其他候选不能自动占位。要释放选择，将该记录的 `from` 和 `to` 原样填入 `{"kind":"disconnect","from":"c/main/x","to":"a/main/x"}`，按第 3 步预检并提交。释放后重读图，核对替代候选是否已接通。

2. 拖入时 `POST /plugins/stage` 使用 multipart，每个文件的 filename 为去掉顶层文件夹后的相对路径，分隔符为 `/`。单包最多 16 MiB、256 个文件和目录项、32 层，清单最多 128 KiB。禁止链接、绝对路径、越界和重复路径。返回 `stageId`、`manifest`、`digest`、`target`、`conflict`。取消用 `DELETE /plugins/stage/{stageId}`。暂存目录为数据目录下的 `staging`，须位于插件目录之外，提交使用同文件系统目录移动。不会覆盖现有目录。进程在移动后、事务完成前退出时，先重扫核对，再按磁盘包流程安装。
3. `POST /plugins/preflight` 和 `POST /plugins/commit` 使用相同 JSON，分别预览和提交。用图中真实值替换下列示意值。暂存安装仅支持一个 `install` 或 `activate` 动作，并额外传入 `stageId`。磁盘包可批量操作。

```json
{
  "expectedSubjectId": "<subjectId>",
  "expectedRevision": 1,
  "changeId": "<new UUID>",
  "actions": [
    { "kind": "activate", "pluginId": "sample.writer", "digest": "<writer digest>", "grants": ["use"] },
    { "kind": "activate", "pluginId": "sample.reader", "digest": "<reader digest>", "grants": ["use"] }
  ]
}
```

`activate` 合并了 `install`（附 digest）、`trust`（附 digest 和 grants）、`enable`。还可 `disable`、`revoke`、`uninstall`，保留私有数据和磁盘包。启停可附可选部件 `part`。连线动作如 `{"kind":"disconnect","from":"sample.writer/main/changed","to":"sample.reader/main/updates"}`，改用 `connect` 可显式恢复。每次新提交使用新 UUID，响应丢失时以相同请求重试。主体、修订或回执冲突返回 409，请重读图再决定。预检和失败提交不发布新装配。

4. 两个程序集显示 `pendingRestart` 时重启并重新登录。通过 `GET /ports/console` 获取当前有效贡献。向 `POST /ports/query` 发送 `{"target":"sample.reader/main/view","operation":"get"}`，首次连接返回 `status: no_data`。向 `POST /ports/command` 发送 `{"target":"sample.writer/main/edit","operation":"save","payload":{"text":"hello"}}`，再查 Reader 可读到 hello。断开事件连线后再保存，Reader 保留旧值。设置保存可同时附上上述三个并发字段以启用幂等回执，校验当前装配修订，保存本身不推进装配修订。非法字段返回 400，无权返回 403，未绑定返回 404，处理故障返回 503。

## 测试与构建

从仓库根目录执行以下命令。前端生产构建输出到 `frontend/dist`，静态文件不包含开发代理。

```bash
dotnet build backend/AAR.slnx
dotnet test backend/AAR.slnx --no-build

cd frontend
npm ci
npm run typecheck
npm test
npm run build
```
