# CI 执行

CI 在 `main` 推送和 pull request 上运行全部质量门禁，并且每次都构建、冒烟测试全部发行包。版本递增和显式的版本重试另外发布这些已测试的包。不使用路径过滤，也不用缓存的测试结果替代任何必需门禁。版本规则、发布产物和重试步骤见[版本发布](releases.md)。

## 流程与 job 名称

LitRadar 与 Yousage、Exta、Roomark 使用同一套工作流文件、job ID、job 名称和阶段顺序：

```text
CI (ci.yaml)
  Release rules
    -> Backend (backend.yaml) ‖ Frontend (frontend.yaml) ‖ Package (package.yaml)
    -> Release (release.yaml，仅版本递增或重试)
```

| 工作流     | job ID                                      | job 名称                                                                                               |
| ---------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `CI`       | `release-rules`                             | `Release rules`                                                                                        |
| `Backend`  | `linux`                                     | `Go Linux (regular)`、`Go Linux (race)`                                                                |
| `Backend`  | `windows`                                   | `Go Windows (regular)`、`Go Windows (race)`                                                            |
| `Frontend` | `frontend`                                  | `Frontend checks`                                                                                      |
| `Package`  | `client`                                    | `Client web (linux/amd64)`、`Client windows (windows/amd64)`、`Client android (android/arm64)`         |
| `Package`  | `server-windows`、`server-linux`            | `Server Windows x64 archive and smoke`、`Server Linux amd64 image, archive and smoke`                  |
| `Release`  | `context`、`publish`、`promote`、`complete` | `Validate version and source`、`Publish release`、`Update latest pointers`、`Confirm complete release` |

分支保护的必需检查名称由调用方 job 名称加上表中的名称组成，例如 `Backend / Go Linux (regular)`。

## 共享工作流约定

全部工作流 YAML 使用两空格结构缩进和同一套 summary 阶段词汇：`detect-changes` -> `quality` -> `build-acceptance` -> `publish`。工作流名称、job ID 和 job 名称是必需检查的身份，修改时四个仓库一起改，并由 `tests/ci.test.mjs` 断言。变更检测按整个推送判断版本变化，不过滤路径，也不跳过必需的质量检查。Package 在普通运行中以质量模式构建（`quality` 阶段，Android 使用开发签名，不保存镜像 tar）；发布运行以发布版本构建（`build-acceptance` 阶段，Android release 签名，保存镜像 tar）。

每个传输的产物都带源码 SHA、目标平台和文件 SHA-256 证据。通用 `ci-manifest.json` schema 记录 `sourceSha`、`platforms`、`stage`、`status`、检查结果/耗时、缺失路径和相对于产物的文件 hash。与平台无关的导出标为 `independent`；合并的发布证据列出两个目标平台。大型镜像 tar 以流方式计算 hash。清单保存在现有产物根目录内，位于正式 Release 的 `assets/` 之外，因此不改变下载布局和版本化的服务端/客户端公开资产。客户端证据还绑定其镜像 tar 和可选的已签名 Android 包。

成功的构建传输在上传前必须有实际负载，只有清单不能满足约定。诊断报告可以在更早的失败后记录缺失文件。最终 summary 在上传之后运行并报告当前 job 状态，因此上传失败不会显示为成功。所有阶段使用相同的标题、源码/平台字段和检查/状态/耗时表；前端的耗时与 flaky 测试策略保持可见。

## 质量 job

- `Release rules` 先运行工作流与发布契约测试并对推送分类；Backend、Frontend 和 Package 随后并行运行，契约测试失败时也照常执行。
- Backend 的 `linux` 和 `windows` job 各有 `regular` 与 `race` 两个通道。`regular` 通道负责格式、模块/依赖校验、显式 vet、完整根模块测试和替换模块的常规测试；`race` 通道运行完整的根模块与替换模块 race 测试。打过补丁的 go-sdk 每个通道只经根模块的 `replace` 测试一次（产品链接的正是这份代码），`verify-go-dependency.mjs` 仍校验补丁完整性。`regular` 通道以 `CGO_ENABLED=0` 构建，不需要 C 编译器；`race` 通道使用 `CGO_ENABLED=1`（Go race detector 需要 cgo）并记录编译器身份。两者都记录诊断。集成/SQLite/进程测试都在完整 Go 套件中，两个通道都不使用 `-short`。
- 写入 100,001 行的 Crossref workset 规模测试与平台无关，只在 `Go Linux (regular)` 以完整规模运行；Windows 和 `-race` 下跳过（race 状态来自 `race_enabled_test.go`/`race_disabled_test.go` 中按构建标签定义的常量）。
- 两个系统的 `regular` 通道都使用根 `.golangci.yml`（决定启用的 linter）运行 `golangci-lint run . ./apps/server/...`，因为 lint 结果随 GOOS 变化。生成物一致性检查与平台无关，只在 `Go Linux (regular)` 运行：用 `go run ./apps/server/cmd/sqlc-schema -check -output apps/server/internal/storage/sqlc/schema` 检查由迁移派生的 sqlc schema 快照，并运行 `sqlc diff -f apps/server/sqlc.yaml`。每项都在 `test-results/go/` 下写日志。`race` 通道不安装这些工具。
- Backend 的每个矩阵 job 都是发布前置条件；失败、取消或跳过都会阻止 Release。
- 前端契约生成检查、`pnpm check`（Vite+ `vp check`：Oxfmt 格式、Oxlint 和 TypeScript 7 类型检查）、Knip、jsdom、浏览器组件、fixture 流程和生产全栈流程都在 `Frontend checks` 中，且都是必需的。fixture 流程只在设置 `LITRADAR_CAPTURE_UI=1` 时把界面截图写入 `output/ui/`，CI 不写这些截图。
- Package 的 `client` job 构建 Web linux/amd64、Windows x64 和 Android arm64 客户端，并独占 Web host 检查；它安装同一固定版本的 golangci-lint，在前端 dist 构建后执行 lint。Web 使用 `server,production` 构建标签；Windows 同时检查 `production` 和 `production,smoke`；Android 使用 `android,production`、构建所用 NDK 编译器、arm64 目标和 cgo。报告随客户端证据上传。有意省略的 Android 发布包同时省略其目标 lint，与包的构建门禁一致。
- Package 的 `server-windows` 构建并冒烟服务端 Windows ZIP；`server-linux` 校验 Compose、构建服务端镜像、运行容器冒烟，再从镜像导出并冒烟 Linux 归档。打包工具版本、Android SDK/NDK 和签名要求见[版本发布](releases.md#客户端打包)。
- 只有 pull request 共享并发组（`ci-pr-<编号>`），新推送取消同一 PR 的旧运行；`main` 推送和手动重试的组包含 run ID，总是运行到结束，之后的推送不能取消某个版本的前置检查。发布保留版本/`latest` 的串行化。

`node apps/server/scripts/check-go.mjs` 在本地运行全部 Go 检查；传入 `regular` 或 `race` 可复现单个 CI 通道。不要在同一工作目录中并发运行两个通道，它们共享诊断路径；托管矩阵 job 使用各自的 checkout。

## 缓存与产物归属

- Go 模块缓存显式包含根模块和 go-sdk 本地替换模块的 `go.mod`/`go.sum`。
- 编译缓存按 OS、架构、精确 Go 工具链、通道以及 `race` 通道的编译器身份分区；最终 key 包含源码提交。兼容前缀恢复可以加速新提交，新提交随后保存自己的完整缓存，而不是在依赖 key 不变时冻结首次构建。Go 仍在内部校验源码输入。
- `regular` 通道缓存 golangci-lint（Linux 另有 sqlc）二进制，key 由 OS、架构、Go 工具链和固定工具版本（`backend.yaml` 中的 `GOLANGCI_LINT_VERSION` 和 `SQLC_VERSION`）组成。
- Package 的客户端 job 同样缓存 Task 和 golangci-lint 二进制，Windows 另缓存 Wails CLI（`wails3`，版本与 `apps/client/Taskfile.yml` 中的固定版本一致），未命中时才 `go install`。
- Windows job 的 `setup-go` 关闭内置缓存，只用 `actions/cache` 缓存按 `go.sum` 计算 key 的 GOMODCACHE；Linux 打包 job 保留 `setup-go` 缓存。
- pnpm 缓存以根 lockfile 为 key；Vite 和 pnpm 缓存与测试/构建产物分开。Playwright 浏览器缓存 `~/.cache/ms-playwright`，key 为已安装的 Playwright 版本；`playwright install --with-deps chromium` 仍每次运行，命中缓存时很快。
- BuildKit 使用 `litradar-linux-amd64` cache scope，并通过自身缓存图对 Dockerfile、构建上下文、参数和固定基础镜像做 hash。

测试保留 `-count=1`。只有根模块常规测试在相同配置的显式 `go vet` 成功后禁用隐式 vet；race 选中的文件和依赖模块图保留各自的 vet 行为。缓存字节永远不能替代测试、绑定源码的前端验证或平台冒烟验收。

Package 的每个 job 把产物上传为 `package-*` artifact（`package-client-web`、`package-client-windows`、`package-client-android`、`package-server-windows`、`package-server-linux`）。Release 的 `publish` 只用 `pattern: package-*` 下载同一运行的这些 artifact，校验源码与 SHA-256 清单后加载服务端和客户端镜像，比对冒烟证据，并运行隔离的三服务网关冒烟测试；它从不重新构建这些字节。失败诊断使用 `server-windows-diagnostics`、`server-linux-diagnostics` 等不带 `package-` 前缀的名称。

## 参考

- [GitHub 并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)说明运行中的取消和待运行替换。发布需要独立的并发组；只在共享分支组中关闭取消，无法防止之后的普通运行影响发布。
- [固定版本的 setup-go 缓存行为](https://github.com/actions/setup-go/blob/b7ad1dad31e06c5925ef5d2fc7ad053ef454303e/src/cache-save.ts)在精确命中时跳过保存。显式的、感知源码的构建 key 使编译缓存可以刷新，且不会混用 `regular` 和 `race` 的写入方。
- [Go 测试与缓存](https://pkg.go.dev/cmd/go#hdr-Test_packages)说明隐式 vet；[Go 构建缓存](https://pkg.go.dev/cmd/go#hdr-Build_and_test_caching)说明 cgo 外部库失效的局限。因此这里仍需不使用缓存的测试执行。
