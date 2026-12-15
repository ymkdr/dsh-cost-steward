# 省流管家（dsh-cost-steward）

一个 DSH 的 Host-only 插件：在花大钱之前先确认需求，并根据任务选择推理档位。

## 行为

- 如果用户只给图片/附件、没有说明输出形式和详细程度：规则要求模型先用 `ask_user_question` 给出「只要答案 / 答案+简要解析 / 完整详解 / 完整详解+Word」四个选项。
- 用户已明确要求则照做；用户跳过选项时，回退到聊天里的「答案 + 简要解析」。
- 纯翻译、润色、排版等任务自动用 `off`；明确的证明、调试、架构、根因分析等用 `high`；其余用 `low`（配置的默认值）。用户说「还是不对 / 重做」时升到 `high`。
- 不禁用任何工具，不删除上下文，不设金额上限，不会自动切到 `max`。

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

`autoReasoning: false` 只保留提示规则，不改推理档位。关闭自动推理后，可在会话的模型选择里手动设档位。

## 版本与更新

- 源码在 `D:\dsh-plugins\dsh-cost-steward`，远端是 GitHub `ymkdr/dsh-cost-steward`。
- 每次发布：修改 `package.json` 的 `version` 与 `CHANGELOG.md`，提交；执行 `git tag vX.Y.Z` 后 `git push origin main --tags`，`release.yml` 会创建 GitHub Release。
- DSH 不会因为 `git push` 自动重拉插件；更新后需在插件管理器中重新安装/更新 `github:ymkdr/dsh-cost-steward`。
- `.github/workflows/test.yml` 在每次 push 时运行 `node test.mjs`；本地也可直接运行。

## 注意

- 自动选档位会覆盖该会话原来的推理档位。要让手动选择生效，请先设 `autoReasoning: false` 或禁用本插件。
- 分类是保守的关键词规则，不是语义模型；误判时会直接增加或减少推理量，请按对照结果调整。
- `max` 永不自动选择，请手动使用。
- 第一版只做软规则和档位选择，不拦截工具调用、不设预算上限。
