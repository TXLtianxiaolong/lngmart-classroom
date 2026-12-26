# add-ops-console-trading 浏览器验收记录

## 环境

- 角色：运营（课堂运营 / classroom-ops）为主；造数与跨角色核对使用卖家（classroom-seller）与买家（classroom-buyer）。
- 浏览器：Microsoft Edge（Playwright channel=msedge，headless）。
- 视口：桌面 1280×900 与移动 390×844，每个用例两张全页截图（`*-desktop.png` / `*-mobile390.png`）。
- 服务：`scripts/ui-verify.js` withServer 同源启动（临时文件库，每次运行全新数据）；页面同源请求。
- 复跑：`node scripts/verify-ops-console.mjs`（NODE_PATH 指向含 playwright 的 node_modules）。
- 结果：**104 项断言全部通过，84 张截图**（42 个用例 × 2 视口），另存 2 份 CSV 导出证据。运行日期 2026-12-26。

## 课堂基准核对

| 场景                                              | 期望                                                           | 结果 |
| ------------------------------------------------- | -------------------------------------------------------------- | ---- |
| 到账 80,000 元（PAY-V-001）                       | total=8,000,000 分、可用同额；运营/到账结果/买家三端一致       | 通过 |
| 下单 20 吨 × 4,000 元/吨（出厂 3,800 + 运费 200） | 冻结 8,000,000 分、total 不变、可用 0                          | 通过 |
| 按装结算完成（O1，账户停用期间存量完结）          | DEDUCT 8,000,000 分；total=0、reserved=0、可用 0               | 通过 |
| 全程对账（三值全 0 时点）                         | I1/I2/I3 全部通过；流水重放 = 账户三值                         | 通过 |
| 裁决复核量结算（O2，ADJUST 19,950 kg）            | DEDUCT 7,980,000 分；差额 200 元回可用                         | 通过 |
| 自提结算（O3，10 吨 × 3,800 元/吨，无运费）       | DEDUCT 3,800,000 分                                            | 通过 |
| 全程收口对账                                      | total=200 元（O2 复核差额）、reserved=0、可用 200 元；对账通过 | 通过 |

## 用例与结果（全部通过）

### 1. 到账与冲正页（tasks 1.1–1.2）

| 用例                                                               | 截图                                                             | 结果 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- | ---- |
| 空态：暂无到账登记提示下一步                                       | ops-deposits-empty                                               | 通过 |
| 表单校验：未选企业 / 金额 0 → 字段级错误                           | ops-deposits-validation                                          | 通过 |
| Tab 键可达表单操作项（企业→付款单号焦点）                          | —                                                                | 通过 |
| 登记 80,000 元（元→分传输）；三端一致；刷新读回；买家资料页同额    | ops-deposits-registered / buyer-profile-consistency              | 通过 |
| 同单号同金额重提 → 幂等重放提示，只一条 DEPOSIT 流水               | ops-deposits-replay                                              | 通过 |
| 同单号改金额 → 409「该单号已登记为 80000 元」原金额提示            | ops-deposits-conflict                                            | 通过 |
| 疑似重复警示弹窗（同企业同金额 10 分钟内）；取消不写入（404 核对） | ops-deposits-duplicate-dialog / ops-deposits-duplicate-cancelled | 通过 |
| 确认后 confirmDuplicate 放行入账（16,000,000 分）                  | ops-deposits-duplicate-confirmed                                 | 通过 |
| 按付款单号查回 + 该单流水（DEPOSIT/REVERSAL）                      | ops-deposits-lookup                                              | 通过 |
| 冲正弹窗：展示原单金额与可用余额；理由必填拦截                     | ops-deposits-reverse-dialog / ops-deposits-reverse-reason        | 通过 |
| 冲正后余额复原 8,000,000 分；原 DEPOSIT 保留、REVERSAL 成对可查    | ops-deposits-reversed                                            | 通过 |
| 可用不足（冻结后可用 0）：弹窗预警 + 409「不足冲正」错误文案       | ops-deposits-reverse-insufficient                                | 通过 |

### 2. 账户与对账页（tasks 2.1–2.2）

| 用例                                                                             | 截图                                                | 结果 |
| -------------------------------------------------------------------------------- | --------------------------------------------------- | ---- |
| 三值表格（总余额/冻结/可用，元）+ 审核/合同/结算方式/状态                        | ops-accounts-list                                   | 通过 |
| 停用弹窗：口径明示 + 空理由拦截 + 理由留痕；审计事件表                           | ops-accounts-disable-dialog / ops-accounts-disabled | 通过 |
| 停用后新到账被拒（页面联测 409 ACCOUNT_DISABLED 文案）                           | ops-accounts-disabled-deposit-rejected              | 通过 |
| 停用后新下单被拒（API 409 ACCOUNT_DISABLED）                                     | —                                                   | 通过 |
| 停用期间存量订单 O1 走完全流程完结（DEDUCT 8,000,000 分）                        | —                                                   | 通过 |
| 恢复弹窗理由留痕 → 状态「正常」                                                  | ops-accounts-enabled                                | 通过 |
| 对账面板：三值全 0、I1/I2/I3 期望/实际/差额、流水重放通过                        | ops-accounts-reconciliation                         | 通过 |
| 构造差额（外部连接临时 +100 元）→ I1 差额 100 元标红、重放不一致；复原后恢复通过 | ops-accounts-reconciliation-mismatch                | 通过 |
| CSV 导出与 API/页面一致（行数、类型、金额、余额快照逐行比对）                    | ledger-export-buyer-01.csv                          | 通过 |
| 全程收口对账通过（200 元复核差额、冻结 0）                                       | ops-accounts-reconciliation-final                   | 通过 |

### 3. 流水、裁决与停滞页（tasks 3.1–3.3）

| 用例                                                                                    | 截图                                                                           | 结果 |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---- |
| 初始态：查询引导 + 争议/停滞空态                                                        | ops-ledger-initial                                                             | 通过 |
| 按订单过滤：一 FREEZE 一 DEDUCT 及余额快照、五类型徽标（文字+颜色）                     | ops-ledger-order                                                               | 通过 |
| 按付款单号过滤：DEPOSIT + REVERSAL 成对、冲正关联展示                                   | ops-ledger-payment-ref                                                         | 通过 |
| 按企业过滤：条数与 API 一致；CSV 导出与页面行数一致                                     | ops-ledger-buyer / ledger-page-export.csv                                      | 通过 |
| 裁决工作台：双方证据并列互见、默认口径量 20 吨只读、口径/允差/实装/实收展示             | ops-ledger-workbench                                                           | 通过 |
| ADJUST 区间提示 [19.9, 20] 吨；越界 19.8 → 区间错误                                     | ops-ledger-adjust-hint / ops-ledger-adjust-range                               | 通过 |
| 偏离默认 19.95 未选类别 → 必选类别拦截                                                  | ops-ledger-adjust-category                                                     | 通过 |
| 类别 TICKET_ERROR + 凭证引用 + 履约版本 → 裁决成功；回待买家确认、ADJUDICATED 19,950 kg | ops-ledger-resolved                                                            | 通过 |
| 裁决理由/复核量对买家与卖家均可见（双方 API 核对）；按复核量 DEDUCT 7,980,000 分        | —                                                                              | 通过 |
| 自提单仅 KEEP 选项 + 明示文案；KEEP 裁决后正常完结                                      | ops-ledger-self-pickup-keep / ops-ledger-self-pickup-resolved                  | 通过 |
| 停滞列表：订单号/状态/进入时间/停滞时长（服务端派生）/标记；代确认与强制结算按状态露出  | ops-ledger-stalled                                                             | 通过 |
| 代确认二次确认 → PROXY_CONFIRM 事件留痕、无补差授权、状态推进                           | ops-ledger-proxy-dialog / ops-ledger-proxy-done                                | 通过 |
| 强制结算（补差 240 元无授权）：常规被拒 422 指引 → 勾选封顶重试成功；waived 240 元留痕  | ops-ledger-force-dialog / ops-ledger-force-blocked / ops-ledger-force-cap-done | 通过 |
| 事件留痕回查（详情入口：时间线 + 本单流水）                                             | ops-ledger-trace                                                               | 通过 |
| 常规强制结算与最终确认账务一致（只扣一次、FORCE_SETTLE 留痕）                           | ops-ledger-force-normal-done                                                   | 通过 |
| 角色切换到卖家后台：旧运营数据撤下                                                      | role-switch-seller                                                             | 通过 |
| 防重复点击：提交中按钮禁用+文案（sellerForm/runAction/confirmAsync），成功后重读数据    | 各动作截图                                                                     | 通过 |

## 说明与偏差

1. 按协调者要求**未跑全量 `pnpm check`**（波次边界统一跑）；本模块已跑 `openspec validate add-ops-console-trading --strict`、改动 web 文件与验证脚本的 eslint 与 prettier --check，均通过。
2. 运营页补充样式经 `web/features/ops-shared.js` 注入 `<style>`（复用 tokens.css 变量与卖家页已注入的徽标/弹窗/证据样式），未改共享 CSS 与 server/index.js（features/*.js 静态白名单自动放行）。
3. `web/app.js` 仅替换 ops-deposits/ops-ledger 两项 pending、更新 ops-accounts 摘要，并把三个运营页加入右上角「刷新」按钮可见列表；未触碰 seller-* 与基础资料项。复用 seller-shared.js 的请求/防重复/弹窗组件（import 只读，未修改该文件）。
4. **最近登记列表数据来源**：后端未提供到账列表端点（GET /api/deposits 仅按单号查一笔），列表从各企业 `GET /api/ledger?buyerId=` 的 DEPOSIT/REVERSAL 流水同源读回（含冲正关联），刷新后仍以 SQLite 为准；冲正所需 deposit id 在点击时按单号查回获取。
5. **对账差额标红用例**：流水追加式只增不改，无法经 API 构造账实差额；验证脚本以外部 SQLite 连接临时给账户 total_fen +100 元构造 I1 差额（截图标红）后立即复原，仅用于验证造数，不改任何业务代码与服务端数据规则。
6. 裁决默认口径量、ADJUST 合法区间、停滞时长、对账差额全部服务端派生只读展示；页面本地仅做同式预校验（区间/类别必填），最终以服务端 422/409 文案为准。
7. 造数中同企业同金额 10 分钟内多笔到账触发 R2.5 疑似重复警示，API 造数按提示携带 confirmDuplicate=true 放行，与页面交互口径一致。
8. tasks.md 3.3 中「运行 pnpm check」按协调者指令由波次边界统一执行，本模块以浏览器验收 + 定向 lint/format/openspec 校验代替。
