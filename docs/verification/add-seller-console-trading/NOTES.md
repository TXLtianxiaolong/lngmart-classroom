# add-seller-console-trading 浏览器验收记录

## 环境

- 角色：卖家（课堂卖家 A / classroom-seller）为主；造数与跨角色核对使用运营（classroom-ops）与买家（classroom-buyer）。
- 浏览器：Microsoft Edge（Playwright channel=msedge，headless）。
- 视口：桌面 1280×900 与移动 390×844，每个用例两张全页截图（`*-desktop.png` / `*-mobile390.png`）。
- 服务：`scripts/ui-verify.js` withServer 同源启动（内存库，每次运行全新数据）；页面同源请求。
- 复跑：`node scripts/verify-seller-console.mjs`（NODE_PATH 指向含 playwright 的 node_modules）。
- 结果：**78 项断言全部通过，82 张截图**（41 个用例 × 2 视口）。运行日期 2026-12-26。

## 课堂基准核对

| 场景                                              | 期望                                                                                   | 结果 |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- | ---- |
| 到账 80,000 元（PAY-V-001）                       | total=8,000,000 分、可用同额                                                           | 通过 |
| 下单 20 吨 × 4,000 元/吨（出厂 3,800 + 运费 200） | 冻结 8,000,000 分、可用 0                                                              | 通过 |
| O1 按装结算完成                                   | DEDUCT 8,000,000 分；total=80,000 元（含第二笔到账）、reserved=0                       | 通过 |
| 课堂对照                                          | O1 实装 20 吨 / 实收 19.9 吨；按装 80,000 vs 按卸 79,600 差 400 元（详情只读展示两量） | 通过 |
| 装货上限                                          | 实装 20.5 吨 > 20 吨×(1+0.3%) → 422「超过装货上限」文案                                | 通过 |
| 恰好上限                                          | 实装 20.06 吨 = 上限，放行；结算 80,240 元 > 冻结 80,000 元 → 补差 240 元              | 通过 |

## 用例与结果（全部通过）

### 1. 报价管理页（tasks 1.1–1.2）

| 用例                                                                             | 截图                                              | 结果 |
| -------------------------------------------------------------------------------- | ------------------------------------------------- | ---- |
| 空态：暂无报价提示下一步                                                         | seller-quotes-empty                               | 通过 |
| 表单校验：未选货源地 / 出厂价 -5 → 字段级错误提示                                | seller-quotes-validation                          | 通过 |
| 发布 3,900 元/吨、140 吨、BOTH、有效期+48h、deliverBy+24h；元/吨→分、吨→kg 传输  | seller-quotes-list                                | 通过 |
| 发布后买家端可查可选（API + /buyer/?page=quotes 截图）；刷新读回                 | buyer-quotes-active                               | 通过 |
| 作废并重发：二次确认弹窗 → 预填原参数 → 改价 3,800 发布                          | seller-quotes-void-dialog / seller-quotes-reissue | 通过 |
| 新旧关联展示（重发自 / 已重发为）；买家端旧报价灰显 QUOTE_VOIDED、新到站价 4,000 | buyer-quotes-voided                               | 通过 |
| Tab 键可达表单操作项（货源地→提货方式焦点）                                      | —                                                 | 通过 |

### 2. 接单与履约页（tasks 2.1–2.3）

| 用例                                                                                  | 截图                                                                       | 结果 |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---- |
| 订单空态                                                                              | seller-orders-empty                                                        | 通过 |
| 列表：订单号/买家/收货站/数量/冻结/状态/标记/停留时长                                 | seller-orders-list                                                         | 通过 |
| 待接单详情：收货站/数量/提货方式/要求到站时间/报价时效 +「接单即承诺」                | seller-order-pending-accept                                                | 通过 |
| 拒单二次确认 → 冻结 80,000 元释放、买家可用恢复（API 核对 + 买家端列表）              | seller-order-reject-dialog / seller-order-rejected / buyer-orders-rejected | 通过 |
| 接单 → 已接单；报备 → 修改报备（PUT，苏A20002 生效留痕）                              | seller-order-accepted / seller-order-vehicle                               | 通过 |
| 开始配送 → 履约中（装货表单 + 卸货等待 + 结算量区）                                   | seller-order-fulfilling                                                    | 通过 |
| 装货超上限 20.5 吨 → 422 错误文案；改 20 吨成功、实装量服务端算差只读                 | seller-order-load-cap-error / seller-order-loaded                          | 通过 |
| 配送缺买家卸货提交结算量 → 409「须先由买家登记卸货与验封」                            | seller-order-unload-required                                               | 通过 |
| 买家卸货 19.9 吨后只读展示（磅单/封号比对/验封）；建议结算量 20 吨只读                | seller-order-unloaded                                                      | 通过 |
| 提交结算量 → 待买家确认；撤回重提一次后入口消失                                       | seller-order-pending-buyer / seller-order-resubmitted                      | 通过 |
| 自提单：买家报备、卖家只读核对（苏B50005）；开始提货→仅装货凭证走完确认扣款 38,000 元 | seller-order-self-pickup / seller-order-self-pickup-done                   | 通过 |

### 3. 争议与最终确认页（tasks 3.1–3.3）

| 用例                                                                           | 截图                                                   | 结果 |
| ------------------------------------------------------------------------------ | ------------------------------------------------------ | ---- |
| DISPUTED：补证入口 + 买家证据展示；卖家补证后双方证据并列                      | seller-order-disputed / seller-order-evidence          | 通过 |
| 运营裁决 KEEP 后裁决理由/复核量/引用版本买卖双方可见                           | seller-order-resolved                                  | 通过 |
| 结算 ≤ 冻结：直接确认说明 → 完成详情含结算量/单价/金额/扣款流水号              | seller-order-final-confirm / seller-order-completed    | 通过 |
| R5.4a 授权+余额足：自动补差说明 → 实扣 80,240 元（含补差 240）                 | seller-order-auto-topup / seller-order-auto-topup-done | 通过 |
| R5.4b 余额不足：422 后露出封顶（明示放弃 240 元）/等待补款（缺口 180 元+指引） | seller-order-topup-options                             | 通过 |
| 封顶二次确认 → waived 240 元留痕、实扣 80,000 元                               | seller-order-cap-dialog / seller-order-capped          | 通过 |
| 等待补款：缺口展示 → 运营补款 200 元 → 重试确认成功                            | seller-order-wait-topup / seller-order-wait-retry-done | 通过 |
| 运营代确认无授权：直接露出封顶/等待补款（不能自动补差）                        | seller-order-proxy-options                             | 通过 |
| 标记文字+颜色：超差 / 验封异常 / 待补款 / 到站超时（arrival_overdue 完成单）   | seller-order-flags / seller-order-arrival-overdue      | 通过 |
| 停滞时长：列表与详情「已停留 X 分」                                            | seller-orders-list 等                                  | 通过 |
| 详情 404 错误保留重试入口，可返回列表                                          | seller-order-error-retry                               | 通过 |
| 角色切换到运营后台：旧卖家订单数据撤下                                         | role-switch-ops                                        | 通过 |
| 防重复点击：提交中按钮禁用+文案（runAction/sellerForm），最终确认成功即重渲染  | 各动作截图                                             | 通过 |

## 说明与偏差

1. 按协调者要求**未跑全量 `pnpm check`**（波次边界统一跑）；本模块已跑 `openspec validate add-seller-console-trading --strict`、改动 web 文件的 eslint 与 prettier --check，均通过。
2. 卖家页补充样式（标记色、提示条、证据并列、时间线等）经 `web/features/seller-shared.js` 注入 `<style>`，复用 tokens.css 变量；未改共享 CSS 与 server/index.js（features/*.js 静态白名单自动放行）。
3. `web/app.js` 除替换 seller-quotes/seller-orders 两项与 import 外，把两页加入右上角「刷新」按钮可见列表（刷新读回点验需要）；未触碰 ops-* 项。
4. 订单详情接口（orderDetail）的历史履约版本不含服务端 sealNoMatch 派生值：页面优先展示服务端派生值（履约动作响应携带），历史版本按两个落库封号原文做只读比对展示，不做任何业务计算；净重/建议结算量/超差百分比一律服务端派生只读。
5. arrival_overdue 用例以「要求到站时间 ≈ 当前+5 秒、6 秒后登记卸货」构造，完成单派生标记正确（仅复盘展示）。
6. 造数中同企业同金额 10 分钟内多笔到账触发 R2.5 疑似重复警示，脚本按提示携带 confirmDuplicate=true 放行（不同单号是不同笔），与运营页交互口径一致。
