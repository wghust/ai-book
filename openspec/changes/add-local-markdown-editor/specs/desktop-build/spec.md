## ADDED Requirements

### Requirement: 本地开发与构建入口
工程 SHALL 使用 Tauri 2、Rust、React 和 TypeScript，提供可重复的本机开发、编译和 macOS 应用打包入口。

#### Scenario: 从干净检出启动开发窗口
- **WHEN** 在具备约定工具链的 Mac 上执行 `npm ci` 和 `npm run dev`
- **THEN** 打开可编辑文稿的原生主窗口，前端由本地 Vite 提供，保存操作经过 Rust

#### Scenario: 生成可独立启动的应用
- **WHEN** 执行 `npm run build` 和 `npm run package:mac`，停止开发服务器，从 Finder 启动生成的 `.app`
- **THEN** 应用加载随包前端，在本机断网环境下可新建、保存并重新打开文稿

### Requirement: 排除应用更新机制
首版 MUST 仅产出本地使用的应用包，构建与运行均无需更新服务、更新签名密钥或更新清单。

#### Scenario: 检查交付产物和运行行为
- **WHEN** 检查本地构建配置、产物并启动应用
- **THEN** 没有 updater 插件、更新端点、更新包及检查更新入口，也不发送版本探测请求
