# OpenCode Brain 权限：取值与依据

本文件是 `.opencode/agents/brain.md` frontmatter 里 `permission:` 的**唯一依据来源**。frontmatter 只写配置，理由留在这里，避免每次会话都为解释付费。

## 取值

| 项 | 值 | 依据 |
| --- | --- | --- |
| 命令 | 全允许（`"*": allow`） | 与 pi 侧 Brain 对齐：pi 没有命令白名单，`defaultTools: ["+codemode"]`，按目录 trust |
| 凭据读取 | 拒绝（`.env*`、`secrets/`、`.ssh/`） | 见下「凭据 deny」 |
| 原生 subagent | 拒绝（`task: {"*": deny}`） | 与 pi 对齐（`subagents.json` 是 `disableDefaultAgents: true`），同时落实 STATIC-02 |

## 为什么全允许

pi 侧的 Brain 没有命令白名单 —— 它能跑 `npm`、`tsc`、`node --test`、`git` 与一次性脚本。OpenCode 侧若保留白名单，Brain 在第二 host 上就做不了独立复核（构建、跑测试、核字节），而这正是 CV 之外的复核来源。两侧能力一致，route 决策才不需要按 host 分叉。

## 为什么凭据读取仍拒绝

v2 的规则求值是 **last-match-wins**（`findLast`）。`"*": allow` 排在默认规则之后，会把默认的三条保护一并覆盖：

- `.env` / `.env.*` 的默认 `ask` ⇒ 变成零确认直读；
- `external_directory` 的默认 `ask` ⇒ 越界读写的确认消失；
- `doom_loop` 的默认 `ask` ⇒ 死循环熔断消失。

因此凭据 deny 必须写在 `"*": allow` **之后**才有意义。它只挡凭据与私钥，不限制任何工作命令：目的是阻止"把密钥打进上下文"，不是收紧 Brain 的能力。

**环境相关的私有路径不进本文件。** 个人目录（例如某个工具自己的配置目录）应写在用户级 `~/.config/opencode/` 下由使用者自己维护；仓库内的 host adapter 只表达通用规则（`.env*`、`secrets/`、`.ssh/`）。

## 为什么保留 task deny

`task: {"*": deny}` 在 v2 编译为 `{action:"subagent", resource:"*", effect:"deny"}`，与 pi 的 `disableDefaultAgents: true` 同向：派发只走 Herdr-created role instance，`.`opencode/` 不注册 role Agent（STATIC-02）。`tests/architecture-invariants.test.mjs` 有具名腿钉住这一条，删除会让 root static 变红。

## 验证改动是否生效

```bash
opencode reload
opencode debug agents | jq '.[] | select(.name=="brain") | .permissions'
```

输出是**编译后的规则序列**，顺序即优先级（最后匹配者胜）。期望末三条是 `read deny`（凭据）、`subagent deny`、`browser deny`（插件硬编码，静态配置不改）。

## 变更约束

- 改 `permission:` 前后都跑 `node --test tests/`（root static 76 条），其中 `active host entries carry machine-readable task permission policy` 直接读 frontmatter 的 `task:` 块。
- v2 语义细节（键名配对、`shell` vs `bash`、frontmatter 形态不匹配会被静默丢弃）见 `.proofloop/forensics/opencode-v2-permission-audit/README.md`。
