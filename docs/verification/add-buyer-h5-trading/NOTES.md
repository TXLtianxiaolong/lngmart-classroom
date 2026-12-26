# add-buyer-h5-trading 买家 H5 浏览器验收记录（UX 重做版）

- 日期：2026-12-26（UX 重做：对齐获批预览 ui-previews/live-a2.html 买家视图）
- 角色：买家（Bearer classroom-buyer，采购同学 / 课堂买家 A）；造数使用卖家、运营 API
- 浏览器：Microsoft Edge（Playwright channel=msedge，headless）
- 视口：桌面 1280×900 与移动 390×844（每张截图两个视口各一张，fullPage）
- 服务：scripts/ui-verify.js withServer 同源临时服务（内存库，全新初始化）
- 复跑：node scripts/verify-buyer-h5.mjs（NODE_PATH 指向含 playwright 的 node_modules）
- 结果：**70 项断言全部通过**；截图 30 组 × 2 视口 = 60 张，存于本目录

## 设计落地（活服务于「看清、记住、放心」）

- **静态行情速览条**：今日最低到站价 / 可选报价数 / 可供总量 / 我的可用余额四卡，
  countUp（约 0.9s）后停住，绝不走马灯；首卡绿色脉搏点克制提示「实时」。
- **「今日优选」推荐 hero**：取 selectable 中最低到站价者，大号稳定到站价（countUp 后停住）
  +「比次低省 150.00 元/吨」（课堂造数：4,000 vs 4,150）+ 可供/有效期/口径 chips + 去下单 CTA。
- **报价卡**：最优卡 accent 描边稳定高亮 +「推荐」标记 + 可下单绿色脉搏点；
  三行价格（出厂/运费/到站，虚线分隔，到站价 20px 强调）；五类灰显原因红字、价格置灰、无下单链接。
- **生命感**：ambient 呼吸背景（淡）、entrance 级联入场、lv-lift 悬浮、toast 反馈、
  空态吉祥物 🛢️ lv-bob + 友好文案与下一步 CTA；全部尊重 prefers-reduced-motion（living.js）。
- **下单确认**：预计货款行大号强调；装 20 收 19.9 差 400 示例、自提强制按装、冻结撤单说明、
  余额不足缺口与补款指引齐备；withLoading（spinner+ripple）防重复，同一 tick 连点两次只生成一单。
- **订单详情**：时间线每步附事件时间、当前步脉搏点；撤单/报备/卸货/确认/异议全部 withLoading + 成功 toast；
  超差二次确认弹窗、一次异议、待补款授权文案保持原契约。
- **智能默认**：未带参进报价页自动落到首个可用收货站（URL 同步可分享）；采购量默认课堂计划量（20 吨）；
  到站时间默认报价最晚送达；确认页单表单一次提交（无多余分步确认）。

## 真实上传（本轮新增）

- 卸货磅单照片 / 验封照片改为真实上传：attachDropzone 点击/拖拽 → FileReader.readAsDataURL →
  POST /api/uploads {name,type,dataBase64} → 201 {ref,url}；ref 存入 unloadTicketPhotoRef /
  sealCheckPhotoRef 提交；缩略图从同源 GET /uploads/<file> 读回，可点开原图、可移除重传。
- 前端即时校验类型（JPG/PNG/WebP）与体积（≤5MB），服务端 422 错误原样展示；
  缺磅单照片 / 异常缺验封照片+说明均在提交前拦截并给出明确指引。
- 验收断言：卖家 API 读回 unloadTicketPhotoRef / sealCheckPhotoRef 均为 /uploads/ 引用；
  GET 该引用返回 200 + image/png；履约记录展示上传缩略图（order-unload-abnormal-*.png）。
- 车牌 / 手机号即时校验与服务端同式（省份简称+字母+5~6 位；11 位手机号），错误红框+文字，
  改正后消失；服务端 VALIDATION_FAILED 仍原样展示。

## 课堂基准数值

| 场景         | 期望                                                       | 结果                                                |
| ------------ | ---------------------------------------------------------- | --------------------------------------------------- |
| 报价三行价格 | 3,800 + 200 = 4,000 元/吨（启海→太仓）                     | 通过（quotes-*.png）                                |
| 行情速览     | 最低 4,000 / 可选 2 条 / 可供 160 吨 / 余额 76,000（静态） | 通过（quotes-*.png）                                |
| 今日优选     | 最低到站价 4,000 + 比次低省 150.00 元/吨 + 去下单          | 通过（quotes-*.png）                                |
| 下单 20 吨   | 预计货款/冻结 80,000 元，可用 80,000 → 0                   | 通过（order-confirm / order-pending）               |
| 口径对照示例 | 装 20 吨 80,000 / 卸 19.9 吨 79,600，差 400 元             | 通过（order-confirm / order-confirm-receipt）       |
| 按装结算     | DEDUCT 80,000 元，冻结全额释放                             | 通过（API 读回总余额 16,400、冻结仅剩买断单 4,000） |
| 三值一致     | 买家资料页与运营 bootstrap 账户逐值相等（84,000/84,000/0） | 通过（profile-frozen，countUp 停住后核对）          |

## 用例与结果（按 tasks 编号）

### 1.1 选站与报价卡（quotes-select / quotes / quotes-station2）

- 智能默认收货站：未带 addressId 自动落到 address-01（URL 同步）；空报价友好提示 + 速览条在场。
- 选站后按到站价升序展示 8 张报价卡（新增次低可选报价 4,150 造数），首卡启海 4,000 元/吨可下单。
- 三行价格、合同口径（按装结算 · 允差 0.3%）、途损归属、deliverBy 时效、自提锚点齐备。
- 五类灰显原因逐类核对：报价已作废 / 货源地已停用 / 暂无可用线路 / 已过有效期 / 剩余可供量不足；
  灰显卡无下单链接（不可点），价格置灰。
- 换站（太仓→锡山）重新核价：锡山 3,900+120=4,020；启海到锡山无线路灰显。

### 1.2 下单确认页与提交（order-confirm-gap / order-insufficient / order-confirm / order-confirm-selfpickup / order-pending）

- 预计货款 80,000（U3 与后端一致）、可用余额、400 元口径对照示例、冻结与撤单说明齐备。
- 余额不足（可用 76,000）：提交前展示缺口 4,000；提交后服务端 INSUFFICIENT_BALANCE 附可用/缺口/补款指引，未生成订单。
- 运营补款 4,000 后刷新读回，缺口消失；同一 tick 连点两次提交只生成一单（withLoading 防重复）。
- 提交成功跳订单详情（待接单、冻结 80,000），刷新读回同一订单。
- 自提选择后显著明示「自提单强制按装结算，装后损耗自担」，订单口径快照 LOADED_WEIGHT。

### 1.3 待接单撤单（order-cancel-dialog / order-cancelled / order-accepted）

- 撤单二次确认弹窗；撤单后状态已撤单、可用恢复 80,000（API 读回核对）+ toast。
- 卖家接单后撤单入口消失。

### 2.1 时间线与履约登记（selfpickup-vehicle / selfpickup-confirm / order-unload-form / order-unloaded / order-unload-abnormal-form / order-unload-abnormal）

- 时间线：接单→报备→装货→卸货→待确认（自提无卸货步），每步附事件时间、当前步脉搏点。
- 自提派车报备：车牌/手机号即时校验（错误提示→改正消失），提交后读回 v1 + toast。
- 配送卸货与验封登记：磅单照片真实上传（缩略图预览）+ 卸前 35 / 卸后 15.1 吨 + 磅单号 + 封号 + 验封 OK，
  提交生成 v3；unloadTicketPhotoRef 为 /uploads/ 引用，GET 读回 200 + image/png。
- 净重 19.9 吨、封号比对「一致」只读展示；卖家 API 读回 fulfillmentVersion=3；刷新读回同一版本。
- 验封异常 UI 全流程：ABNORMAL 强提示不阻断；缺磅单照片拦截→上传→缺验封照片拦截→上传+说明→提交 v3；
  sealCheckPhotoRef 为 /uploads/ 引用；「验封异常已留证」+ 封号「不一致」只读展示。

### 2.2 确认收货（order-confirm-receipt / order-second-confirm / order-pending-seller / order-topup / order-topup-authorized）

- 口径对照 80,000 / 79,600 / 差 400；装卸差异 0.1 吨 · 0.5%（允差 0.3%）超差只读标记。
- 超差单点击确认收货弹出二次确认弹窗，确认后状态待卖家确认 + toast。
- 补差单（结算 1.003 吨 > 冻结 1 吨）：待补款标记 + 缺口 12 元 + 补款指引 + 「确认即授权从可用余额补扣」文案；确认后展示补差授权额 12.00 元。

### 2.3 一次异议与争议（dispute-form / dispute-resolved）

- 封签异常单（ABNORMAL + 封号不一致）强提示不阻断；异议表单理由+证据必填（category=WEIGHT）。
- 提交后争议中；卖家补证、运营 ADJUST 995 kg 裁决后：双方证据互见、裁决理由类别（磅单差错）与说明可见、异议入口不再可用、确认页按复核量重算（0.995 吨 → 3,980.00 元）。

### 3.1 账户与合同摘要（profile-frozen）

- 账户三值（元）countUp 停住后与运营端 bootstrap 逐值一致；在途冻结明细逐单可核对（2 单合计 84,000 与冻结金额一致）；合同摘要只读（按装结算 / 0.3% / 途损由买家承担 / 到期日）。

### 3.2 标记与整体验收（orders-empty / orders-error / orders-list / order-overdue / role-switch-seller）

- 四类标记文字+颜色齐备：超差（红）、封签异常（红）、待补款（橙）、到站超时（橙，完成单复盘）。
- 空态吉祥物 + 下一步 CTA；断网错误保留重试入口（+toast），重试恢复；刷新读回；角色切换到卖家后台后买家数据撤下。
- 390px：速览条 2 列、hero 纵排价格左对齐、单列布局、底部导航不遮挡操作，Tab 可达（拖放区 role=button 可键盘触发）。

## 偏差与说明

1. GET /api/orders/:id 的 fulfillments 不含服务端 sealNoMatch 字段（仅写接口响应携带）。页面优先使用服务端 sealNoMatch；详情读回时按服务端记录的两个封号做只读相等呈现，不做业务派生。净重、超差、四类标记仍全部取服务端结果。
2. 确认页提交前的预计货款/口径对照为前端按 U3 同式整数预览；提交后金额一律以服务端返回（flags.settlementAmountFen / topUpPendingFen）为准。
3. 真实上传落在卸货磅单照片与验封照片（unloadTicketPhotoRef / sealCheckPhotoRef）；异议证据与补充证据仍为「引用」文本输入（可填 /uploads/ 引用），与获批预览范围一致。装货侧照片由卖家端登记，买家只读展示（/uploads/ 引用渲染缩略图，旧 PHOTO-* 引用保持文本）。
4. fullPage 截图中底部导航出现在页面中部为 sticky 定位在全页截图下的成像位置，实际浏览时固定在视口底部。
5. 行情速览/hero/账户三值的 countUp 约 0.9–1s 后停住；验收脚本在断言与截图前等待动画完成（waitForTimeout 1200–1600ms）。prefers-reduced-motion 下直接呈现终值。
6. 智能默认收货站使用 history.replaceState 同步 URL（无整页跳转），换站仍整页导航重新核价。
7. 上传文件落在 data/uploads/（.gitignore 已忽略 data/），验收使用 1×1 PNG 内存 buffer，不污染仓库。
8. 未跑全量 pnpm check（协调者波次边界统一跑）；本模块已跑 tests/buyer.test.js（12 通过）、eslint / prettier --check（改动文件）、openspec validate add-buyer-h5-trading --strict。
