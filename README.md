# AAR

Autonomous Agent Runtime 是本地运行的自主角色运行时。当前脚手架仅提供本机服务和用于检查连接的浏览器管理台。

| 目录 | 内容 |
| --- | --- |
| `backend/src/Aar.Daemon` | ASP.NET Core 本地服务 |
| `backend/tests/Aar.Daemon.Tests` | xUnit 端口配置与健康接口测试 |
| `frontend` | React、TypeScript 和 Vite 管理台 |

## 本地联调

安装 .NET 10 SDK 和 Node.js 24 LTS（含 npm）。在仓库根目录打开两个终端。

第一个终端启动后端，默认仅监听 `127.0.0.1:5179`。

```bash
dotnet run --project backend/src/Aar.Daemon
```

第二个终端安装依赖并启动前端。

```bash
cd frontend
npm ci
npm run dev
```

打开 Vite 输出的本地地址（通常是 http://127.0.0.1:5173）。页面加载时会请求 `GET /api/health`，由 Vite 开发服务器代理到后端。连接成功后显示服务名称、版本和 UTC 时间。如需验证恢复，停止后端并刷新页面，重新启动后端后点击“重试”。

如需更改后端端口，请在两个终端中启动服务前设置相同的 `AAR_PORT`（1–65535）。例如在 Bash 中执行 `export AAR_PORT=5180`，在 PowerShell 中执行 `$env:AAR_PORT = '5180'`。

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
