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

## 插件画布与宿主恢复

构建会把 [插件画布](backend/plugins/official/manager/canvas/aar-plugin.json) 和 [宿主状态](backend/plugins/official/manager/status/aar-plugin.json) 复制到输出目录的 `plugins/official/manager/`。新主体首次启动只为无冲突且整包摘要与内嵌版本匹配的预装包建立默认信任、启用与连接。自定义空目录可以启动空宿主。已有主体不会因重启重新授权，升级后可从右上角「宿主恢复」核对磁盘包并授权启用。

- 拖动画布空白处平移，滚轮缩放，拖动节点标题区调整位置。目录可按名称、ID、路径搜索，选中后点「查看详情」检查版本、部件与授权。端口的契约名、方向、版本与占用数可在悬停或聚焦时查看。实心表示有绑定，是否生效还取决于部件和必需连接。
- 从任一端拉线，靠近兼容端口吸附，移开即释放，或用 Tab 聚焦端口后按 Enter 或空格选两端。箭头指向输入。预检后虚线表示拟新增，带断链标记的实线表示拟断开，相关节点和将移除的入口会点亮。左栏可查详情与风险。Esc 取消预览。确认连接并回读到绑定后，沿线点亮一次。减少动效时用静态标记。选线或打开详情可以断开或改接。改接在同一批中断旧线并接新线。暂不可用的手动连接可在「保留的选择」释放。
- 编辑设置时可按 Ctrl+S 或 ⌘S 保存。点「保存布局」只保存节点和视口。遇到其他窗口修改时，默认采用宿主的坐标，可以勾选本地更改合并后再保存。装配冲突则须按最新图重新预检和确认。无关面板修订冲突或临时读取失败时，笔记和布局草稿仍留在当前窗口。点「刷新状态」后重新打开对应页面，核对变化再保存。断线后先重新连接核对，结果不明时请先查看宿主状态和磁盘目录。
- 顶栏功能页来自 `GET /api/ports/console` 中有效的 `Manager.UI.Panel`。顶栏始终保留一个「设置」入口。每个有效的 `Manager.UI.SettingsPage` 在设置页左侧列为一项，右侧直接编辑。同一插件可以同时提供两种贡献。切换子菜单保留各自草稿，旧链接可直达对应项，点「查看连接」在画布定位。画布、独立宿主状态插件、声明式面板和表单继续可用。独立界面还须授权运行界面脚本。画布停用或断开后从「宿主恢复」恢复插件画布。撤权或摘要变化时先核对来源和权限。若有必需缺口，还需在画布补齐连接。

### 试用两份声明式样例

1. 把 [RelayPanel](backend/samples/RelayPanel) 整个目录复制到实际扫描位置的 `local/examples/` 下。自动发现后从目录定位「变更中继」，直接点「核对安装与授权」。在「安装详情」核对来源、摘要及目标位置。点「安装并启用」，核对管理面板和接收事件的组合权限，点「同意并启用」。无权限需求时直接提交。此时面板已绑定，缺少必需的 `Sample.Changed` 输入。
2. 将 [NoteSettings](backend/samples/NoteSettings) 文件夹拖入画布，也可以点「选择文件夹」。不支持文件夹读取的浏览器可用「手动放入目录」查看目标位置，复制后重新扫描。「仅安装」不会启用插件。磁盘包回到旧版本时可能保留原有信任与授权，管理台在同一批操作中停用它。拖入包若预检会自动启用则阻止提交，可改用手动放入目录。取消会请求清理，重复 ID 或目标目录冲突不能覆盖原包。多项权限分别勾选，技术名称在详情中。换包需重新同意。其他窗口已完成安装时，重新预检后只能管理当前包，停用请走详情中的显式操作。核对后授权启用，事件和查询、保存通路自动连接，「变更中继」出现。
3. 把笔记节点的「设置页」输出连到管理台的同名输入（`Manager.UI.SettingsPage`），确认后从「设置」打开「笔记设置」。第一次还没有数据。填写内容、数量和启用状态并保存，重启同一宿主重新登录可回读。断开页面线会撤下入口并清除页面草稿，其他连接仍保留。重新接通可读取之前保存的值。
4. 两个窗口改动不同字段时，一次保存即可合并。例如甲把内容改为「先到达」，乙只把数量改为 8，乙保存后得到「先到达 / 8」。同一字段改成相同值无需重复写入。字段名旁的琥珀点表示本地改动。同一字段改成不同值时，点击或用键盘激活警示标记，查看另一窗口的值。按 Esc 收起，或选择「采用另一值」「保留我的值」，再保存剩余修改。保存期间继续输入的内容保留为新草稿。未保存内容仅在页面内存中，退出、会话失效或刷新会丢失。

### 独立前端样例

从画布选择 [CustomUi](backend/samples/CustomUi) 文件夹，点「安装并启用」，确认来源和摘要后勾选端口权限及「运行界面脚本」，点「同意并启用」。打开「色带实验室」切换配色。在「设置 → 色带密度」拖动滑块并保存，再打开功能页或重启同一数据目录登录，色块数量应与保存值一致。样例是可直接分发的 ES 模块，无需编译管理台。

- 复制[清单](backend/samples/CustomUi/aar-plugin.json)，换用唯一的 `pluginId`。功能页的 `Manager.UI.Panel` 使用 `panel.renderer: "plugin-ui"` 和 `panel.ui`。设置页的 `Manager.UI.SettingsPage` 使用 `page.ui`，仍须声明 `fields` 和同部件读写端口。省略 UI 包可继续使用原有声明式方式。
- 两处 `ui` 都可填 `{"root":"ui","entry":"main.mjs","styles":["style.css"]}`。建议只把公开静态产物放在专用目录。省略 `root` 时从包根提供资源。入口、样式和引用文件大小写需精确，样式可省略，最多 16 项。框架组件连同依赖独立打包为浏览器 ESM，导出 `mount`，使用相对资源路径。不要依赖开发服务器、CDN 或宿主的 React。
- 按[前端契约](frontend/src/pluginUi/contract.ts)和[入口示例](backend/samples/CustomUi/ui/main.mjs)实现 `mount(root, host)`，可异步返回清理函数。只操作框内 DOM。用 `host.context.kind` 区分入口，`host.subscribe` 监听上下文、设置状态和卸载并返回退订函数。样式可直接使用 `--accent`、`--cloud`、`--ink` 等主题变量。
- 设置控件以 `host.settings.state.values` 初始化，用 `setField(key, value)` 或 `setValues(patch)` 修改草稿，监听 `settings-state` 同步控件。遵守 `writable`，不要在渲染时写回。宿主提供保存、快捷键、重新读取和冲突选择。也可调用 `save()`、`reload()`、`resetDraft()`、`resolveConflict(key, 'mine' | 'remote')`。保存请求结束后按状态中的冲突、草稿和回读消息判断结果。
- 面板通过 `host.ports.query({operation:'get', targetPort: host.context.pluginId + '/main/edit'})` 读取本插件绑定的设置页。直接调用 `ports.command` 保存需传 `operation: 'save'`、目标、字段值 `payload`、上下文对应的 `expectedSubjectId` 和 `expectedRevision`、读取到的 `expectedSettingsRevision` 以及唯一 `changeId`。失败先核对当前值，勿盲目重发。定制设置页优先使用宿主草稿接口。
- 仅授权可信代码。脚本可看到本页输入并调用本插件获权端口。宿主通过 `/api/ports/ui-launch` 签发短期资源地址，隔离框通过 MessageChannel 请求宿主代调 `/api/ports/ui-call`。插件无需管理凭据。反向代理须保留浏览器看到的回环 Host 和端口，避免资源被 CSP 拦截。变更包内任一文件后重新核对整包并授权。纯前端使用 `declarative` 即可，含 DLL 的包仍需重启。

若主动断开面板自身的宿主输入，打开「宿主恢复 → 面板恢复」，在对应面板选择「重新连接」并核对能力与端口，点「确认重连」。每次只恢复所选连接。已撤回的权限需要另行核对安装与授权。空宿主可在「未发现面板」下直接选择文件夹。

## 独立构建与替换连接面板

从仓库根目录执行以下命令。只改插件时无需编译管理台。

```bash
cd plugins/canvas
npm ci
npm run typecheck
npm test
npm run build
cd ../..
dotnet test backend/AAR.slnx --filter FullyQualifiedName~OfficialDistributionMatchesEveryFile
```

[独立工程](plugins/canvas) 将 React、节点与连线、目录及布局编辑器打包为 [发行目录](backend/plugins/official/manager/canvas) 下的 `ui/main.mjs` 和 `ui/style.css`。部署插件时复制含清单的整个发行目录。维护官方预装时，核对上述测试报告的实际整包摘要，更新发行配置后重新构建并复测。已有主体升级时先替换旧包，在「宿主恢复」重新扫描，核对新摘要、安装和授权。旧的 `plugin-canvas` 渲染器已移除，原插件身份、布局和链接保留。

### 用另一份实现验证替换

1. 复制画布清单到插件目录外的新文件夹。设置唯一的 `pluginId`、名称和面板标题，保留同部件的查询与可选命令端口。将 `panel.layout` 改成 `page`，删除 `panel.ui.styles`，新建以下 `ui/main.mjs`。省略布局也使用普通页面，`workspace` 则占满导航下方空间并自行显示标题。
2. 通过「宿主恢复 → 选择文件夹」安装并启用。授权 `use`、`ui.execute` 和 `host.plugins.read` 可查看插件路径、授权、装配与布局。只读时不授予 `host.plugins.manage`。验证扫描按钮时需另授管理权限，该权限还允许改接、启停、撤权、卸载、暂存和保存布局。
3. 在已连接的设置页点「查看连接」。同部件绑定了有效 `Host.Plugins.Query` 的多个活动脚本面板按导航顺序供选择，单个直接打开，缺少提供方时可以返回继续编辑。移走原包并重新扫描，在新面板扫描后核对结果。移回原包再扫描即可恢复，摘要变化需重新授权。故障时可直接打开 `#recovery`。

```js
export async function mount(root, host) {
  const label = document.createElement('p')
  const button = document.createElement('button')
  root.append(label, button)
  async function read() {
    const { graph } = await host.ports.query({ contract: 'Host.Plugins.Query', operation: 'snapshot' })
    const id = host.context.focus?.pluginId
    const links = graph.bindings.filter(link =>
      !id || [link.from, link.to].some(key => key.startsWith(id + '/')))
    label.textContent = (id ?? '全部') + ' · ' + links.length + ' 条绑定'
    button.disabled = !host.context.hostInputs.includes(host.context.pluginId + '/main/pluginsCommand')
    button.textContent = button.disabled ? '只读' : '重新扫描'
  }
  button.onclick = async () => {
    button.disabled = true
    try {
      await host.ports.command({ contract: 'Host.Plugins.Command', operation: 'rescan' })
      await read()
    } catch {
      label.textContent = '扫描结果待核对，请返回宿主恢复。'
    }
  }
  await read()
}
```

- 定位请求由 `host.context.focus` 携带 `pluginId` 和每次变化的 `nonce`。用 `host.panel.setImpacted(ids)` 标记预览将移除的贡献，取消或结束时传空数组。工作区用 `host.panel.setDirty(true, draft)` 提交的字符串可在同会话内跨页面恢复，停用面板或权限、绑定、包、主体变化时失效。宿主恢复页在停用有本窗草稿的面板前提供取消和返回编辑。跨窗停用时旧面板失去访问权，宿主清除对应草稿并提示编辑者。若 `host.context.draftDiscarded` 为 true，工作区应按最新快照标明实际恢复版本，不得重放旧草稿。
- `snapshot` 返回 `graph`、`layout`、`layoutError`、`pluginsPath`、`panelOverrides` 和 `contributions`。布局不可用时仍能读图。插件管理命令 `rescan` 仅返回 `subjectId`、`ready` 和 `pluginsDirectoryExists`，扫描后用 `snapshot` 核对插件变化。查询操作 `preflight` 和命令操作 `commit` 共用顶层 `expectedSubjectId`、图的 `expectedRevision`、唯一 `changeId` 和 `payload.actions`。仅接受 connect、disconnect、enable、disable、revoke、uninstall。保存布局用 `save-layout`、布局自己的修订和 `payload: { viewport, nodes }`。冲突时从 `error.details.current` 核对布局并由用户决定如何合并。
- `host.plugins.stageReview([{path, file}], targetPort?)` 传包内相对路径、File 和可选的完整命令端口键。`host.navigation.reviewPlugin(pluginId)` 复核磁盘包。宿主验证实时权限后打开受信弹窗，用户确认后才执行安装和授权。两者返回 `outcome`（committed、cancelled 或 locate）及可选的 `pluginId`、`contributionId`。提交后重新读取快照。

## 升级与替换宿主状态

- 升级时完整替换 [状态包](backend/plugins/official/manager/status)，包括清单和整个 `ui/`。旧的 `host-status` 渲染器已移除。原身份和链接 `#/official.manager.status%2Fmain%2Fpanel` 保留。已有主体从「宿主恢复」重新扫描，核对来源和整包摘要后重新安装、授权并启用。原有主体不会因发行配置更新而重新获信。不要删除数据目录来触发预装。
- 通过画布安装不同 ID 的同契约面板，或在没有画布时从「宿主恢复」导入。替代包声明 `plugin-ui` 和 `use`、`ui.execute`，绑定 `Host.Status.Query` 输入并授权 `host.status.read` 即可只读。需要写入时另接 `Host.Status.Command` 并授予 `host.status.manage`。这些权限可暴露本地路径、凭据引用和配置，管理权限还可停用面板、恢复配置和切换安全模式。核对新页面后可停用或移走旧包并重新扫描，无需重编管理台或 Daemon。插件失败时直达 `#recovery`，数据库重建仅在宿主恢复中可用。
- `host.ports.query({contract:'Host.Status.Query',operation:'snapshot'})` 返回 `status`、`panels`、`ports`、`gaps`、`conflicts`。使用 `host.ports.command` 指定 `contract:'Host.Status.Command'`。除 `rescan` 外，传入顶层 `expectedSubjectId`、`expectedRevision`（取 `status.config.revision`）、唯一 `changeId` 及对应 `payload`。支持 `toggle-panel`（panelId、enabled）、`save-credentials`（credentials 整表）、`set-safe-mode`（enabled）、`restore-last-good`（confirm 为 true）。冲突时核对 `error.details.current` 或 `cycle`，禁止自动重放。面板可用 `host.panel.setDirty(true, draft)` 标记草稿，第二个参数可选，限 2,097,152 个 UTF-16 码元。当前页面在断线或读取修订不一致时仅在内存保留该字符串。恢复后从 `host.panel.draft` 取回，先核对最新状态和修订，再由用户决定是否提交。保存或放弃后调用 `host.panel.setDirty(false)`。普通页面离开后不恢复。刷新浏览器、退出或确认身份、包、权限、绑定变化后不恢复。`host.navigation` 可调用 `openContribution(id)`、`openRecovery()`、`reviewPlugin(pluginId)`。授权提交留在宿主弹窗。
- [发行配置](backend/plugins/official/distribution.json) 默认嵌入 Daemon。管理员可设置 `AAR_DISTRIBUTION_CONFIG` 指向插件目录外、无链接的受信 JSON 文件并重启。无效覆盖会报告 `distribution_invalid` 并跳过自动信任。仅首次引导应用 `preinstalled` 和 `defaultBindings`。修改官方包后核对全部文件，用 `dotnet test backend/AAR.slnx --filter FullyQualifiedName~OfficialDistributionMatchesEveryFile` 校验摘要。导航的 `panelOrder` 优先，余项按面板 `order`（−1000 至 1000，默认 100）和完整 ID 排序。空链接按 `defaultPanel`、首个有效功能页、宿主恢复依次选择。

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

2. 拖入时 `POST /plugins/stage` 使用 multipart，每个文件的 filename 为去掉顶层文件夹后的相对路径，分隔符为 `/`。单包最多 16 MiB、256 个文件和目录项、32 层，清单最多 128 KiB。禁止链接、绝对路径、越界和重复路径。返回 `stageId`、`manifest`、`digest`、`target`、`targetPath`、`conflict`。取消用 `DELETE /plugins/stage/{stageId}`。暂存目录为数据目录下的 `staging`，须位于插件目录之外，提交使用同文件系统目录移动。不会覆盖现有目录。进程在移动后、事务完成前退出时，先重扫核对，再按磁盘包流程安装。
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

4. `GET /canvas/layout` 返回主体、独立修订、`nodes` 坐标字典与 `viewport`（x、y、zoom）。`POST /canvas/layout` 整份提交 nodes、viewport 和 expectedSubjectId、expectedRevision、changeId。修订冲突返回 409 与 current，不能直接覆盖。
5. 两个程序集显示 `pendingRestart` 时重启并重新登录。通过 `GET /ports/console` 获取当前有效贡献。向 `POST /ports/query` 发送 `{"target":"sample.reader/main/view","operation":"get"}`，首次连接返回 `status: no_data`、`values: null`、`settingsRevision: 0` 及页面定义 `page`。以同样方式读取 `sample.writer/main/edit`，使用 **Writer 自己的** 设置修订保存。再查 Reader 可读到 hello。断开事件连线后再保存，Reader 保留旧值。

### 设置保存与并发

向 `POST /ports/command` 发送以下请求。示例中的主体和装配修订取自当前装配图，设置修订取自所编辑插件的最近一次读取，每次新提交生成新的 UUID。

```json
{
  "target": "sample.writer/main/edit",
  "operation": "save",
  "payload": { "text": "hello" },
  "expectedSubjectId": "<subjectId>",
  "expectedRevision": 5,
  "expectedSettingsRevision": 0,
  "changeId": "20b1b05e-b845-45b2-a071-212c892f6550"
}
```

- 宿主在提交时先校验装配修订，再校验设置修订。成功返回 `status: saved`、`events` 和新的 `settingsRevision`。每次保存及事件实际改变订阅者数据时，分别递增相应插件的设置修订，重启后保留。装配修订不变。
- 装配过期返回 `409 revision_conflict`，须重新核对装配。设置过期返回 `409 settings_conflict`，不写入。响应的 `current` 含 `page`、`status`、`values`、`settingsRevision` 和装配修订 `revision`。管理台只在这两种明确拒绝后重新核验会话、主体、插件摘要、页面定义和有效连线。按原值、草稿与宿主值逐字段合并，无冲突且仍需写入时使用最新两项修订和新 `changeId`，每次保存最多自动重试两次。遇到持续竞争保留草稿。
- 管理台遇到未知回执先重新读取，不自动重放命令。接口支持相同请求原样重试，同一 `changeId` 改参复用返回 `409 change_id_reused`。管理台每次保存都传非负的 `expectedSettingsRevision` 和其余三个并发字段。旧调用方省略设置修订时不校验设置版本。字段非法返回 400，无权返回 403，未绑定返回 404，处理故障返回 503。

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
