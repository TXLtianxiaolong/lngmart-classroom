# add-buyer-h5-trading 买家 H5 浏览器验收记录

- 日期：2026-12-26
- 角色：买家（Bearer classroom-buyer，采购同学 / 课堂买家 A）；造数使用卖家、运营 API
- 浏览器：Microsoft Edge（Playwright channel=msedge，headless）
- 视口：桌面 1280×900 与移动 390×844（每张截图两个视口各一张，fullPage）
- 服务：scripts/ui-verify.js withServer 同源临时服务（内存库，全新初始化）
- 复跑：`node scripts/verify-buyer-h5.mjs`（NODE_PATH 指向含 playwright 的 node_modules）
- 结果：**53 项断言全部通过**；截图 28 组 × 2 视口 = 56 张，存于本目录

## 课堂基准数值

| 场景         | 期望                                                       | 结果                                                |
| ------------ | ---------------------------------------------------------- | --------------------------------------------------- |
| 报价三行价格 | 3,800 + 200 = 4,000 元/吨（启海→太仓）                     | 通过（quotes-*.png）                                |
| 下单 20 吨   | 预计货款/冻结 80,000 元，可用 80,000 → 0                   | 通过（order-confirm / order-pending）               |
| 口径对照示例 | 装 20 吨 80,000 / 卸 19.9 吨 79,600，差 400 元             | 通过（order-confirm / order-confirm-receipt）       |
| 按装结算     | DEDUCT 80,000 元，冻结全额释放                             | 通过（API 读回总余额 16,400、冻结仅剩买断单 4,000） |
| 三值一致     | 买家资料页与运营 bootstrap 账户逐值相等（84,000/84,000/0） | 通过（profile-frozen）                              |

## 用例与结果（按 tasks 编号）

### 1.1 选站与报价卡（quotes / quotes-select / quotes-station2）

- 未选站提示先选站；选站后按到站价升序展示 7 张报价卡，首卡启海 4,000 元/吨可下单。
- 三行价格（出厂价/运费/到站价 元/吨）、合同口径（按装结算 · 允差 0.3%）、途损归属（途损由买家承担）、deliverBy 时效、自提锚点（配送运费 200 元/吨对比）齐备。
- 五类灰显原因逐类核对：报价已作废 / 货源地已停用 / 暂无可用线路 / 已过有效期 / 剩余可供量不足；灰显卡无下单链接（不可点）。
- 换站（太仓→锡山）重新核价：锡山 3,900+120=4,020；启海到锡山无线路灰显。

### 1.2 下单确认页与提交（order-confirm-gap / order-insufficient / order-confirm / order-confirm-selfpickup / order-pending）

- 预计货款 80,000（U3 与后端一致）、可用余额、400 元口径对照示例、冻结与撤单说明齐备。
- 余额不足（可用 76,000）：提交前展示缺口 4,000；提交后服务端 INSUFFICIENT_BALANCE 附可用/缺口/补款指引，未生成订单。
- 运营补款 4,000 后刷新读回，缺口消失；同一 tick 连点两次提交只生成一单（防重复）。
- 提交成功跳订单详情（待接单、冻结 80,000），刷新读回同一订单。
- 自提选择后显著明示「自提单强制按装结算，装后损耗自担」，订单口径快照 LOADED_WEIGHT。

### 1.3 待接单撤单（order-cancel-dialog / order-cancelled / order-accepted）

- 撤单二次确认弹窗；撤单后状态已撤单、可用恢复 80,000（API 读回核对）。
- 卖家接单后撤单入口消失。

### 2.1 时间线与履约登记（selfpickup-vehicle / selfpickup-confirm / order-unload-form / order-unloaded）

- 时间线：接单→报备→装货→卸货→待确认（自提无卸货步）。
- 自提派车报备表单提交后读回 v1；配送卸货与验封登记（卸前 35 / 卸后 15.1 吨、磅单号+照片引用、卸货时间、卸货封号、验封 OK）提交生成 v3。
- 净重 19.9 吨、封号比对「一致」只读展示；卖家 API 读回 fulfillmentVersion=3（新版本可见）；刷新读回同一版本。

### 2.2 确认收货（order-confirm-receipt / order-second-confirm / order-pending-seller / order-topup / order-topup-authorized）

- 口径对照 80,000 / 79,600 / 差 400；装卸差异 0.1 吨 · 0.5%（允差 0.3%）超差只读标记。
- 超差单点击确认收货弹出二次确认弹窗，确认后状态待卖家确认。
- 补差单（结算 1.003 吨 > 冻结 1 吨）：待补款标记 + 缺口 12 元 + 补款指引 + 「确认即授权从可用余额补扣」文案；确认后展示补差授权额 12.00 元。

### 2.3 一次异议与争议（dispute-form / dispute-resolved）

- 封签异常单（ABNORMAL + 封号不一致）强提示不阻断；异议表单理由+证据必填（category=WEIGHT）。
- 提交后争议中；卖家补证、运营 ADJUST 995 kg 裁决后：双方证据互见、裁决理由类别（磅单差错）与说明可见、异议入口不再可用、确认页按复核量重算（0.995 吨 → 3,980.00 元）。

### 3.1 账户与合同摘要（profile-frozen）

- 账户三值（元）与运营端 bootstrap 逐值一致；在途冻结明细逐单可核对（2 单合计 84,000 与冻结金额一致）；合同摘要只读（按装结算 / 0.3% / 途损由买家承担 / 到期日）。

### 3.2 标记与整体验收（orders-empty / orders-error / orders-list / order-overdue / role-switch-seller）

- 四类标记文字+颜色齐备：超差（红）、封签异常（红）、待补款（橙）、到站超时（橙，完成单复盘）。
- 空态说明下一步；断网错误保留重试入口，重试恢复；刷新读回；角色切换到卖家后台后买家数据撤下。
- 390px 单列布局、底部导航不遮挡操作（scroll-margin），Tab 可达（原生表单控件与链接）。

## 偏差与说明

1. GET /api/orders/:id 的 fulfillments 不含服务端 sealNoMatch 字段（仅写接口响应携带）。页面优先使用服务端 sealNoMatch；详情读回时按服务端记录的两个封号做只读相等呈现，不做业务派生。净重、超差、四类标记仍全部取服务端结果。
2. 确认页提交前的预计货款/口径对照为前端按 U3 同式整数预览；提交后金额一律以服务端返回（flags.settlementAmountFen / topUpPendingFen）为准。
3. 验封异常照片为「引用」文本（课堂形式校验），不含真实文件上传。
4. fullPage 截图中底部导航出现在页面中部为 sticky 定位在全页截图下的成像位置，实际浏览时固定在视口底部。
5. 未跑全量 pnpm check（协调者波次边界统一跑）；本模块已跑 tests/buyer.test.js（12 通过）、eslint / prettier（改动文件）、openspec validate --strict。
