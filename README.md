# 省流管家（dsh-cost-steward）

DSH 的 Host-only 插件：在花大钱之前先确认需求，根据任务选择推理档位，并把档位选择记录在本地。

## 行为

- 只有用户只给图片或附件、没有说明要什么，或含糊地说“做整份答案/写一份文档”时，才要求模型先用 `ask_user_question` 给选项：只要答案 / 答案 + 简要解析 / 完整解答 + 详细解析（文字）/ 完整解答 + 详细解析 + Word 文档。普通文字问题直接回答，不再先停一轮询问。
- 用户已说明输出形式或跳过选项时：在聊天里给“答案 + 简要解析”，不生成 Word，不渲染页面。
- 自动档位：`low` 为默认；明确的证明、推导、复杂度、调试、根因、设计、重构等用 `high`；用户说“还是不对/重做”时升到 `high`。`max` 只能手动选；不再自动使用 `off`。
- 不禁用工具、不删除上下文、不设金额上限。

## 为什么不再自动选 off

DSH 的模型选择菜单对 DeepSeek Account / DeepSeek API 刻意隐藏 `off`（除非 `off` 是模型默认档位）；文档给出的理由是关闭思考时效果较差。`off` 仍能被代码设置，但用户在界面里无法再选回它，因此 v0.2 起自动选档最低到 `low`。

## 手动档位 = 锁定

你在 DSH 的推理强度按钮里手动选任意一档后，下一条用户消息会把该会话锁定为手动档位，插件不会再覆盖它。

- 解锁自动选档：发送 `恢复自动选档` 或 `解锁推理强度`
- 把当前档位显式锁定：发送 `锁定推理档位`
- 新会话默认仍由插件自动选档。

状态按会话保存在 `~/.dsh/cost-steward/state.json`，每次决策写入 `~/.dsh/cost-steward/audit.jsonl`，方便核对插件到底做了什么。

## 安装

在 DSH 的插件管理器中添加 `github:ymkdr/dsh-cost-steward`；或者使用 `plugin_manager` 的 `install_bundle`。

本机当前以本地目录链接方式从 `D:\dsh-plugins\dsh-cost-steward` 安装。

## 配置（cordis.patch.yml）

```yaml
config:
  enabled: true
  autoReasoning: true
  provider: deepseek-account
  model: deepseek-flash
  defaultEffort: low
```

可选：`stateDir` 指定状态目录。`autoReasoning: false` 只保留提示规则，不改推理档位。

## 版本与更新

- 源码在 `D:\dsh-plugins\dsh-cost-steward`，远端是 GitHub `ymkdr/dsh-cost-steward`。
- 每次发布：修改 `package.json` 的 `version` 与 `CHANGELOG.md`，提交；执行 `git tag vX.Y.Z` 后 `git push origin main --tags`，`release.yml` 会创建 GitHub Release。
- DSH 不会因为 `git push` 自动重拉插件；更新后需在插件管理器中重新安装/更新 `github:ymkdr/dsh-cost-steward`。
- `.github/workflows/test.yml` 在每次 push 时运行 `node test.mjs`；本地也可直接运行。

## 注意

- 分类是保守的关键词规则，不是语义模型；误判时会增加或减少推理量，请按对照结果调整。
- 第一版只做软规则和档位选择，不拦截工具调用、不设预算上限。
