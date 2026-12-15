# 发版缓存与失败恢复

实现入口：[desktop-release.yml](../../.github/workflows/desktop-release.yml)、
[desktop-cache.yml](../../.github/workflows/desktop-cache.yml)。

## 本地发版入口

发布分为候选准备和标签发布两个阶段。旧的 `bun run release:desktop:patch/minor` 已停用：调用会给出迁移指引并退出，不改文件、不提交、不推送。

1. 核对当前正式 Release 与标签，再用 `node scripts/release/release-version.mjs --start-next patch`（或 `minor`）准备 Desktop、Android、锁文件和新版本说明。若版本已在开发中，沿用它；改版本使用 `--retarget x.y.z`。先检查现有说明，避免覆盖开发条目；已发布正文不改写。
2. 完成该版本的说明、检查与回归，逐路径审查后正常提交，**先单独推送 `origin main` 候选**，记录完整 SHA。
3. 等待这个 SHA 的 `quality`、`desktop-packaged` 全部成功；涉及手机时同时检查 `mobile`。修复产生新提交后，重新等待新 SHA，不能借用旧结果。
4. 执行官方准入：

   ```bash
   node scripts/release/release-preflight.mjs
   ```

   它核对本地/远端 main、干净工作树、双端版本、说明、新标签不存在及同 SHA CI。查询失败也不能继续。
5. 准入通过后为该 SHA 创建 **annotated 新标签**，并单独推送这个标签。不得将未经准入的标签和首次候选一起推送，不移动已有标签。
6. 跟进 `desktop-release` 至完成，核对公开 Release 的正文、资产、更新源和可取得的 APK 签名。只有发布完成才能宣布新版本可用。

只提交源码时执行前两步，不创建标签。完整流程见[发布技能](../../.agents/skills/agent567-release/SKILL.md)。

## 开发阶段的跨平台验证

跨桌面、CLI 和手机的改动适合按可独立验收的功能分批进入 PR。PR 的 `quality` 会在 Windows、macOS 和 Linux 跑受影响的工作区，`desktop-packaged` 会检查打包合同及相关冒烟测试。Android 和 IM Gateway 源码变更各自触发平台检查。对涉及多个子系统的批次，也可在集成分支手动运行完整的候选检查，提前发现只有平台 runner 才能复现的故障。

布局组件或夹具变化时，优先跑 `bun run --cwd apps/desktop test:workspace-layout`。打包脚本或清单变化时，跑 `bun run test:desktop:packaging`。宿主进程、文件锁或工具发现的回归应使用可控的状态、明确的完成信号和平台原生路径。通用的静态检查无法覆盖这些行为。

遇到重复失败时，用 Actions 日志中的首条失败断言定位根因，再核对对应作业是否在较早的 CI 边界执行过。历史上的 Windows 会话锁和布局夹具问题分别在不同版本重复出现。[Windows 会话锁](https://github.com/Chinachani/567-agent/actions/runs/46050180183/job/140679256382) · [布局夹具](https://github.com/Chinachani/567-agent/actions/runs/45317720462/job/138188557791)

## 候选检查的范围

`desktop-packaged` 的 contract job 和正式发布都运行 `bun run test:desktop:packaging`。另外，候选的原生布局检查和三平台打包 E2E 按变更路径触发；改动打包资源、图标目录、过滤器、打包后钩子或模型菜单相关文件时会触发。手动运行 `desktop-packaged` 会执行这些检查，即使最后一次提交只有文档变动。

设置页和打包检查共用可选图标目录表。候选先检查预览与各平台的源文件，`afterPack` 再检查已复制到应用资源目录的非默认图标（macOS 用 `-mac.png`）。隔离布局探针的脚本超时会在日志中给出当前页面、主题、宽度及最近的 renderer 错误。

[1.6.0 正式构建](https://github.com/Chinachani/567-agent/actions/runs/44087915155)发现图标过滤器与精确断言不同步。当时候选只运行四个辅助检查文件；1.6.1 统一了候选与正式的辅助检查入口并[完成发布](https://github.com/Chinachani/567-agent/actions/runs/44101241937)。跨平台失败时先检查对应 job 的首个断言、实际平台路径与夹具数据；已确定的合同不一致，需要修正来源后推新的候选。

## 哪一步失败，就重跑哪一步

候选与正式发布的 Vitest 报告直接写入仓库根目录的 `.test-reports/`。上传只读取该目录的 XML 和
`.turbo/runs/` 的 JSON，可在对应运行的 Artifacts 中下载。旧 Windows 候选曾耗时 26 分钟递归扫描报告，
随后实际上传约 3 秒。[旧版 Windows 运行](https://github.com/Chinachani/567-agent/actions/runs/46870366232/job/143422616933)

在原来的 Actions 运行页面选择 **Re-run jobs → Re-run failed jobs**，不要重新 Run workflow，
也不要为重试删除或重推 tag。GitHub 会保留成功任务的结果，执行失败任务及其需要继续的下游。
修复源码需要新提交和新的运行；重跑旧运行仍使用原来的提交和工作流定义。

| 失败位置 | 重跑时执行什么 |
| --- | --- |
| `quality` | 重新检查；通过后开始构建 |
| `build <platform>` | 重做失败平台的构建；已经成功的平台不重打 |
| `verify <platform>` | 下载该平台的构建检查点，重跑安装包检查和 packaged E2E；不编译、签名或公证 |
| `publish R2` / `publish GitHub Release` | 使用验收通过的制品继续发布，不重新构建 |
| `verify published r2/github feed` | 只读取线上更新源，不重新上传或构建 |

构建矩阵和验收矩阵均关闭 fail-fast，避免一个平台失败取消其他平台。
验收矩阵等待构建矩阵全部成功；发布等待所有平台验收通过。
单个平台内部的编译和各安装格式生成仍是一个构建任务，其中失败时会重跑该平台；尚不支持单个安装格式续做。安装包、hash/blockmap、
Linux 实际安装、Windows 补充格式、macOS 签名公证检查和 packaged E2E 均保留。

构建成功后立即上传 `release-build-<platform>` 检查点，里面是 `release/` 的 tar，
保留可执行权限、符号链接、Windows 验证清单及签名校验要求。
验收成功后才上传 `desktop-<platform>`，发布任务只消费后者。
检查点和发布制品保留 30 天（仍受仓库保留策略限制），只在同一次运行内恢复，
不跨提交、版本、租户或发布配置混用。制品过期或被删除后，需要重跑相应上游构建。
显式重跑全部任务会覆盖该运行同名制品；它仍然会全量构建。

线上校验失败可能是 CDN 缓存、网络或更新源配置问题，应先查看失败 URL 与状态。
已经发布的 GitHub Release 不允许覆盖；若仅其更新源校验失败，重跑独立校验任务即可。
R2 使用可变的 channel URL；如果下一版已覆盖当前 channel，旧版本校验会按版本不匹配失败。

## 下载缓存

- Bun 包下载由共享安装 action 恢复，始终执行 `bun install --frozen-lockfile`；不缓存 `node_modules`。
  首次安装失败先保留已下载内容重试，连续失败才清理缓存兜底。
- Electron 与 electron-builder 的工具下载按 OS、架构和锁文件隔离，允许恢复同平台的旧下载目录，
  由工具按版本选择。Electron 安装脚本与打包器使用相同的显式缓存根。
- 内置 Node/Python 原始归档、OCR 和 Windows 语音模型按平台、清单及下载脚本精确匹配，
  不恢复旧资源键。运行时归档在缓存命中和下载完成时检查可读性，语音模型保留 SHA-256 校验。
- Bun 安装、资源准备成功后立即保存；后面的构建或测试失败不会丢弃它们。
  工具下载在打包失败后也尝试保存。缓存被清理或未命中时仍可正常下载并构建。

GitHub 的缓存按分支/tag 限定作用域：新 tag 不能读取另一个 tag 的缓存，但能读取默认分支缓存。
因此 `desktop-cache` 在默认分支预热四种构建机器的 Bun、Electron、运行时和模型下载，
不编译应用、不签名、不发布，也不读取发布环境秘密。
electron-builder 的附加工具在真正打包时补齐；预热缓存与完整工具缓存使用不同键，
避免仅有 Electron 的预热条目阻止后续保存。

将改动合入默认分支后，可在 **Actions → desktop-cache → Run workflow** 中选择默认分支先跑一次，
等预热完成再发新版本。当前仓库默认分支是 `main`，依赖/资源变更时自动预热；
每周一、四还会维护缓存。fork 修改默认分支后应同步调整 push 的分支过滤，
定时与手动入口仍会校验实际默认分支。第一次预热和新依赖版本仍需下载；缓存可能因配额或闲置被驱逐。

这是下载复用与恢复粒度优化。正式 workspace 构建继续 `--force`，不启用 Turbo Remote Cache，
不跨版本复用签名产物。拆分增加一次检查点上传/下载和验收 runner 启动，
换取验收失败时省去整个平台的编译、打包与公证；实际耗时需用新工作流运行数据衡量。

GitHub 说明：[重跑工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)、
[缓存作用域](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)。
