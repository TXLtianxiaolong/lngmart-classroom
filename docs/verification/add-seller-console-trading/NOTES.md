# add-seller-console-trading 浏览器验收记录

## 环境

- 角色：卖家（课堂卖家 A / classroom-seller）为主；造数与跨角色核对使用运营（classroom-ops）与买家（classroom-buyer）。
- 浏览器：Microsoft Edge（Playwright channel=msedge，headless）。
- 视口：桌面 1280×900 与移动 390×844，每个用例两张全页截图（`*-desktop.png` / `*-mobile390.png`）。
- 服务：`scripts/ui-verify.js` withServer 同源启动（内存库，每次运行全新数据）；页面同源请求。
- 复跑：`node scripts/verify-seller-console.mjs`（NODE_PATH 指向含 playwright 的 node_modules）。
- 结果：**83 项断言全部通过，94 张截图**（47 个用例 × 2 视口）。运行日期 2026-12-26（UX 重做后复跑）。

## UX 重做落地（对齐获批预览 ui-previews/live-a2.html 卖家 view）

- **待办聚焦横幅**：订单列表顶部统计需卖家处理的订单（待接单 / 待装货含待派车 / 待提交结算量 / 待最终确认；FULFILLING 读详情区分，等买家卸货的不算卖家待办）。warn 脉搏点 + 数字 countUp 后停住 + 「立即处理 →」直达首个待办详情；全部待办清空时换绿色安心态。仅待接单时文案「N 单待你接单」，混合待办「N 单待你处理」并列出分布。
- **详情平衡布局**：顶部摘要带（状态脉搏徽标 / 采购量 / 到站价 / 冻结 / 要求到站 / 停留，金额与吨位 countUp 后停住）+ 左列分组订单信息（基本 / 价格与口径，紧凑 kv）+ 右列吸顶操作面板（按状态露出接单 / 报备 / 提交结算量 / 争议补证 / 最终确认）+ 时间线（完成态绿点 + 当前状态脉搏点）。装货 / 卸货大幅表单与双方证据放下方整行，消除左密右疏；≤940px 单列、摘要带 3 列，≤560px 2 列。
- **接单一键化**：「✓ 接单并承诺时效」单按钮（withLoading 防重复 + ripple），chips 明示收货站 / 采购量 / 提货 / 报价时效；拒单保留二次确认与释放明示。
- **真实上传**：装货磅单 / 封签照片改为 attachDropzone 拖拽 / 点击上传（FileReader.readAsDataURL → POST /api/uploads → ref 存入 loadTicketPhotoRef / sealPhotoRef 随表单提交），缩略图 + 可移除重传 + toast；未上传本地拦截「请上传磅单照片。」，非 JPG/PNG/WebP 即时拒绝。装货 / 卸货 / 证据的 /uploads/ 引用只读展示缩略图链接。实装量仍服务端核算只读。
- **车牌 / 手机号校验**：报备输入框带格式提示（车牌「省份简称 + 字母 + 5~6 位，如 苏E12345」、手机 11 位），输入即时红字提示（不拦截提交，服务端权威）；提交后服务端 422 文案展示在表单错误位。
- **生命感**：livingStyles()/ambient() 淡背景、entrance 级联、只读卡片 lv-lift 悬浮、toast 成功反馈、状态脉搏点克制使用（详情摘要 / 待办横幅 / 生效中报价；列表行保持静态）；prefers-reduced-motion 全部降级。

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

| 用例                                                                        | 截图                                                                    | 结果 |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---- |
| 空态：暂无报价提示下一步                                                    | seller-quotes-empty                                                     | 通过 |
| 表单校验：未选货源地 / 出厂价 -5 → 字段级错误提示                           | seller-quotes-validation                                                | 通过 |
| 发布 3,900 元/吨、140 吨、BOTH、deliverBy；买家端可查可选；刷新读回         | seller-quotes-list / buyer-quotes-active                                | 通过 |
| 作废并重发：二次确认、预填 3900.00、改 3,800 发布、related 关联、买家端灰显 | seller-quotes-void-dialog / seller-quotes-reissue / buyer-quotes-voided | 通过 |
| Tab 键可达表单操作项；生效中报价绿脉搏点                                    | seller-quotes-list                                                      | 通过 |

### 2. 待办横幅与接单履约页（tasks 2.1–2.3）

| 用例                                                                             | 截图                                                                       | 结果 |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---- |
| 列表空态友好提示                                                                 | seller-orders-empty                                                        | 通过 |
| 待办横幅「1 单待你接单」+ 立即处理直达详情                                       | seller-orders-list / seller-orders-todo-detail                             | 通过 |
| 混合待办口径「单待你处理」（o1 已接单待装货）                                    | seller-orders-todo-mixed                                                   | 通过 |
| 待接单详情：摘要带 + 分组 kv + 吸顶接单面板 + 时间线                             | seller-order-pending-accept                                                | 通过 |
| 拒单二次确认 → 冻结 80,000 元释放，买家可用恢复                                  | seller-order-reject-dialog / seller-order-rejected / buyer-orders-rejected | 通过 |
| 「✓ 接单并承诺时效」一键接单（withLoading 防重复）                               | seller-order-accepted                                                      | 通过 |
| 车牌 苏E·1234 即时红字提示 + 提交后服务端 422 文案；手机 10 位即时提示           | seller-order-plate-invalid                                                 | 通过 |
| 报备可改（苏A10001→苏A20002 留痕）、开始配送                                     | seller-order-vehicle / seller-order-fulfilling                             | 通过 |
| 装货未传照片本地拦截「请上传磅单照片。」                                         | seller-order-load-photo-required                                           | 通过 |
| 上传 text/plain 拒绝「仅支持 JPG / PNG / WebP 图片。」                           | seller-order-upload-type-error                                             | 通过 |
| 磅单 / 封签真实上传（POST /api/uploads）缩略图 ×2                                | seller-order-load-uploaded                                                 | 通过 |
| 超上限 422「超过装货上限」文案（上传 ref 保留可直接重提）                        | seller-order-load-cap-error                                                | 通过 |
| 装货成功：实装量 20 吨服务端算差只读；/uploads/ ref 落库 + 只读缩略图            | seller-order-loaded                                                        | 通过 |
| 配送缺卸货提交被拒提示；买家卸货后实收 19.9 吨只读                               | seller-order-unload-required / seller-order-unloaded                       | 通过 |
| 提交结算量 → 待买家确认；撤回重提一次后入口消失                                  | seller-order-pending-buyer / seller-order-resubmitted                      | 通过 |
| 自提单：买家报备卖家只读、开始提货、真实上传装货、装货即交货、确认结算 38,000 元 | seller-order-self-pickup / seller-order-self-pickup-done                   | 通过 |

### 3. 争议与最终确认页（tasks 3.1–3.3）

| 用例                                                                            | 截图                                                                                            | 结果 |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---- |
| 争议中：右列状态与补证、下方双方证据并列；补证后双方可见                        | seller-order-disputed / seller-order-evidence                                                   | 通过 |
| 运营裁决 KEEP：裁决结果（买卖双方可见）维持合同口径量                           | seller-order-resolved                                                                           | 通过 |
| 结算 ≤ 冻结直接确认；完成详情含扣款流水号 80,000.00                             | seller-order-final-confirm / seller-order-completed                                             | 通过 |
| R5.4a 自动补差（授权 + 余额足）：实扣 80,240 元                                 | seller-order-auto-topup / seller-order-auto-topup-done                                          | 通过 |
| R5.4b 余额不足：超差 / 验封异常 / 待补款标记；封顶（放弃 240 元）/ 等待补款露出 | seller-order-flags / seller-order-topup-options / seller-order-cap-dialog / seller-order-capped | 通过 |
| R5.4b 等待补款：缺口 180 元与指引；补款后重试成功（自动补差 240 元）            | seller-order-wait-topup / seller-order-wait-retry-done                                          | 通过 |
| 代确认无授权：不能自动补差，封顶 / 等待补款二选一；arrival_overdue 复盘标记     | seller-order-proxy-options / seller-order-arrival-overdue                                       | 通过 |
| 详情 404 错误保留重试入口，可返回列表                                           | seller-order-error-retry                                                                        | 通过 |
| 角色切换到运营后台：旧卖家订单数据撤下                                          | role-switch-ops                                                                                 | 通过 |
| 防重复点击：提交中按钮禁用+文案（withLoading/runAction/sellerForm）             | 各动作截图                                                                                      | 通过 |

## 说明与偏差

1. 按协调者要求**未跑全量 `pnpm check`**（波次边界统一跑）；本模块已跑 `openspec validate add-seller-console-trading --strict`、改动文件（seller-shared / seller-orders / seller-quotes / verify-seller-console.mjs）的 eslint 与 prettier --check，均通过。
2. 卖家页补充样式经 `web/features/seller-shared.js` 注入 `<style>`（沿用 sellerStyles 模式），复用 tokens.css 变量；living.js 只 import 不改；未改 web/app.js、buyer/、ops-*、server/ 与共享 CSS。ops-shared 复用 seller-shared 的导出全部保持向后兼容（orderBadge 新增可选 live 参数、timelineList 新增可选当前状态参数）。
3. 车牌 / 手机号前端即时提示**不拦截提交**（服务端权威）：这样服务端 422 文案能真实展示在表单错误位，验收同时覆盖两层提示；若希望前端直接拦截可后续收紧。
4. 待办横幅对 FULFILLING 订单逐单读详情以区分「待装货」与「待提交结算量」（课堂数据量小，N+1 请求可接受）；等买家卸货的配送单不计入卖家待办。
5. 订单详情接口（orderDetail）的历史履约版本不含服务端 sealNoMatch 派生值：页面优先展示服务端派生值（履约动作响应携带），历史版本按两个落库封号原文做只读比对展示，不做任何业务计算；净重/建议结算量/超差百分比一律服务端派生只读。
6. arrival_overdue 用例以「要求到站时间 ≈ 当前+5 秒、6 秒后登记卸货」构造，完成单派生标记正确（仅复盘展示）。
7. 造数中同企业同金额 10 分钟内多笔到账触发 R2.5 疑似重复警示，脚本按提示携带 confirmDuplicate=true 放行（不同单号是不同笔），与运营页交互口径一致。
8. 截图前等待 1.1s 让 entrance 级联与 countUp 停住；全页截图中吸顶侧栏在长页中部重复出现为 Playwright fullPage 对 sticky 元素的已知渲染现象，实际浏览无此问题。
