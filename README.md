# 省流管家（dsh-cost-steward）

DSH 的 Host-only 插件：在花大钱之前先确认需求，根据任务选择推理档位，并把档位选择记录在本地。

## 行为

- 只有用户只给图片或附件、没有说明要什么，或含糊地说“做整份答案/写一份文档”时，才要求模型先用 `ask_user_question` 给选项：只要答案 / 答案 + 简要解析 / 完整解答 + 详细解析（文字）/ 完整解答 + 详细解析 + Word 文档。普通文字问题直接回答，不再先停一轮询问。
- 用户已说明输出形式或跳过选项时：在聊天里给“答案 + 简要解析”，不生成 Word，不渲染页面。用户只粘贴整份试卷/题集时直接按“答案 + 简要解析”回答，不先停一轮询问，也不要为了找原题、标准答案或出处搜索网页。
- v0.5.2 按 `ctx.llm.resolveModelInfo` 返回的 `reasoning.efforts` 选档，同一路由的模型能力查询缓存 5 分钟。适用于提供 `low / medium / high / xhigh` 中任意档位的内置模型和中转模型。无需添加模型名，不调用模型来分类。
- 简单对话默认 `low`，整理文档/修改代码倾向 `medium`，证明/调试/重试用 `high`，架构设计/疑难故障倾向 `xhigh`。缺档时优先回退到较低的可用档，否则用最低可用档。不会自动选择 `off`；**默认自动最高只到 `high`**，`xhigh` 需要显式把 `maxAutoEffort` 设为 `xhigh`；`max` 始终只能手动选。
- 没有这四档或查询失败时不改模型。插件按 DSH 声明选档，不能保证上游接受或执行参数。
- 正常情况下不禁用工具、不删除上下文；搜索达到每回合上限后才会拦截 `web_search` / `web_fetch`。不设金额上限。

## 为什么不再自动选 off

DSH 的模型选择菜单对 DeepSeek Account / DeepSeek API 刻意隐藏 `off`（除非 `off` 是模型默认档位）；文档给出的理由是关闭思考时效果较差。`off` 仍能被代码设置，但用户在界面里无法再选回它，因此 v0.2 起自动选档最低到 `low`。

## 自动选档按钮与手动锁定

打开模型选择菜单，在「模型」「推理强度」两行下面会多一行 **自动选档**（由省流管家提供）。点击后把选择设为 DSH 的 Auto（省略 `reasoningEffort`），下一条用户消息由插件按任务重新选档。

自动选档是模型菜单中独立的一行，不是某个固定强度。点击自动后顶部仍可能显示模型默认档（high）；那只是 DSH 对省略档位的显示方式，不代表自动已关闭。

**界面反馈**：自动已启用时，这一行显示 `✓ 自动选档 · 已启用`；手动档时显示 `自动选档 · 未启用`。**再次点击已启用的按钮会取消自动选档**：对号消失，功能关闭，并把推理强度恢复为默认档（配置的 `defaultEffort`，当前是 `low`）。点击后菜单保持打开并立即更新状态，不会静默关闭。开关通过本地 Host 命令 `/cost-steward on|off` 完成，不产生用户消息，也不多走一轮模型。界面状态由客户端监听菜单选择维护，并存入 localStorage；用文字命令解锁/锁定后，指示要等下一次在菜单里手动选择才会重新同步。

在推理强度菜单里手动选 `low / high / max` 后，如果它和插件上次自动选的值不同，下一条用户消息会把该会话锁定为手动档位，插件不会再覆盖它。

- 重新启用自动选档：点菜单里的 **自动选档**，或发送 `恢复自动选档` / `解锁推理强度`
- 把当前档位显式锁定：发送 `锁定推理档位`
- 如果手动选的档位恰好等于插件上次自动设的值，DSH 可能因“相同选择”不提交事件，插件无法感知；先选另一个档再选回来，或发送 `锁定推理档位`
- 新会话默认仍由插件自动选档。

状态按会话保存在 `~/.dsh/cost-steward/state.json`，每次决策写入 `~/.dsh/cost-steward/audit.jsonl`，方便核对插件到底做了什么。

> `0.5.4` 适配 DSH `0.4.0-rc.1`：模型菜单中的“自动选档”继续可用；DSH 0.3 用户继续使用 `0.5.3`。

## 通过个人插件索引安装和更新（推荐）

1. 在 DSH 的 **Plugins** 中启用 **Custom plugin indexes**。
2. 打开 **Discover → Add index source**，填入 `https://ymkdr.github.io/dsh-plugin-index/index.json`。
3. 在 Discover 中安装本插件。以后发布新版本时，Discover 会出现 **Update available / Update**；点击并确认即可。DSH 不会在后台静默升级。

之前直接按 GitHub 地址安装的副本不会被识别为可更新，请先在 **Plugins → Installed** 里 Remove，再从 Discover 安装一次。下面的 GitHub 直接安装方式仍然可用，但以后仍要手动卸载重装。

## 安装

在 DSH 的插件管理器中添加 `github:ymkdr/dsh-cost-steward`；或者使用 `plugin_manager` 的 `install_bundle`。

本机当前以本地目录链接方式从 `D:\dsh-plugins\dsh-cost-steward` 安装。

## 运行时自动升档

不再只看用户这句话的关键词：同一用户回合内还有两个本地信号会在自动模式下把 `low` 升到 `high`：

- **工具失败**：同一回合有两个不同的 `rootCallId` 的 `tools/result.isError=true` → 升 `high`；累计四次尝试会请求 `xhigh`，但只在 `maxAutoEffort: xhigh` 时生效（默认仍封顶 `high`）；同一根调用的嵌套/外层失败只算一次。`ask_user_question` 超时、`web_search` / `web_fetch` 失败属于交互/网络问题，不再计入（v0.5.2 修正）；
- **长回合**：`agent/pre-step` 的 `step >= 16` → 升 `high`。

只在未锁定的自动状态下生效，且只影响当前回合；下一条用户消息会重置信号并重新按任务分类。阈值可在 config 里设置：`failureThreshold: 2`、`stepThreshold: 16`；设成 `0` 可关闭该信号。升级/失败计数仍写入 `audit.jsonl`（`tool-failure`、`auto-escalate`）。没有新增模型生成调用或额外上下文；只增加每路由 5 分钟缓存一次的 `resolveModelInfo` 元数据查询（插件启动时预热配置路由）。缓存命中时选档是同步的，避免 DSH 在当前 step 已经捕获旧档位后才改档。

## 网页搜索上限（v0.5.2）

同一用户回合内，对 `web_search` + `web_fetch` 的 **不同 root 调用** 去重计数；达到 `searchCallLimit`（默认 8）时：

- 注入一次“停止搜索，立即根据已有信息给出答案和简要解析”的提醒；
- `tools.guard` 拒绝本回合后续的 `web_search` / `web_fetch`，直到下一条用户消息重置；
- 写入 `search-limit-warn` 审计事件。

设为 `0` 可关闭搜索上限（也同时关闭 guard）。搜索失败不再触发推理升档：搜索多而失败不是“题目难”的信号。

这些阈值是保守的启发式，不保证升 `high` 能减少总费用，也不替代质量对照。

## 配置（cordis.patch.yml）

```yaml
config:
  enabled: true
  autoReasoning: true
  provider: deepseek-account
  model: deepseek-flash
  defaultEffort: low
  maxAutoEffort: high
  searchCallLimit: 8
```

`provider` / `model` 只标识兼容旧状态的原始路由，不再限制自动选档范围。切换路由后不继承旧路由的自动档；新路由已明确选择档位时按手动处理，可点自动选档或执行 `/cost-steward on`。

`maxAutoEffort` 是自动分类/失败升级的最高档，默认 `high`；设为 `xhigh` 才允许自动选 xhigh，设为 `low` 则自动最多到 low。`defaultEffort` 会按模型实际能力归一化（支持 `low / medium / high / xhigh`）；`max` 请手动选。

可选：`stateDir` 指定状态目录。`autoReasoning: false` 只保留提示规则，不改推理档位。`searchCallLimit: 0` 关闭每回合搜索上限。

## 版本与更新

- 源码在 `D:\dsh-plugins\dsh-cost-steward`，远端是 GitHub `ymkdr/dsh-cost-steward`。
- 每次发布：修改 `package.json` 的 `version` 与 `CHANGELOG.md`，提交；执行 `git tag vX.Y.Z` 后 `git push origin main --tags`，`release.yml` 会创建 GitHub Release。
- 推送 `v*` tag 后，[个人插件索引](https://ymkdr.github.io/dsh-plugin-index/index.json) 的定时工作流会把新版本收入索引；通过 Discover 安装的用户随后会看到 Update。
- DSH 不会因为一次 `git push` 就自动重拉插件；直装副本仍需手动卸载重装，索引安装副本则点 Update。
- `.github/workflows/test.yml` 在每次 push 时运行 `node test.mjs`；本地也可直接运行。

## 注意

- 分类是保守的关键词规则，不是语义模型；误判时会增加或减少推理量，请按对照结果调整。
- 平时是软规则和档位选择；只有搜索次数达上限时才拦截网页搜索/抓取，不设金额上限。