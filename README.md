# qianniu-auto-listing-skill

一套开箱即用、已全量脱敏的**千牛（天猫）商品自动上架试填引擎与 Agent Skill**（基于 `ListingSpec v4` 协议）。支持多类目通用填报、聚水潭 ERP 单件/组合装双入口实时取数、本地图包智能解析与切图、Windows 凭据加密自动登录、断点续跑及红黄绿三灯审计。

> **安全原则**：默认只完成空白发布页试填与最终核对截图，引擎强制校验 `savedProduct: false`、`warehouse: false`、`published: false`，**绝不自动保存、放入仓库或发布上架**。

---

## 核心特性

1. **12 个天猫内衣/家居服类目内置 Schema**：覆盖文胸、女三角裤、男平角内裤、平角裤、吊带/背心/T恤/打底/肌底衣、塑身美体裤、睡衣/家居服套装、保暖背心、保暖套装、保暖上装、文胸套装、连裤袜/打底袜（`config/category-schemas/*.json`），自动适配 `saleProp-legacy`、`saleProp-common` 与 `sku-drawer` 布局。
2. **聚水潭 ERP 单件 / 组合装双入口（严格防串规）**：
   - `packMode: "single"`：直连聚水潭「商品库存（分仓）」。
   - `packMode: "combo"`：优先读取「组合装商品及库存」（`combinesku.aspx`，取 **本仓可组装数**，负数自动归 `0`），无组合装行时自动回退「商品库存（分仓）」筛选多件装；支持 `packCount`（如 2 套、6 条）精确过滤，并自动识别常见组合装款号别名（如搜索 `S1001` 自动匹配 `SS1001`、`ZHS1001`、`S1001-2` 等），同时严防跨款/数字延续串款。
   - **绝不自动降级换规格**：请求单件或组合装但 ERP 无对应规格行时直接拦截报错 `ENGINE_ERP_PACK_MODE_MISMATCH`。
3. **本地图包智能解析与严格红线**：
   - 自动扫描 `主图/改`、`主图1/800`、`主图/750`、`3.4`、`790`、`颜色图`、`SKU`、`详情页` 等常见目录，过滤相机原片/截图噪声，超长详情图自动切分。
   - 严禁跨款借图或用多件图顶替单件颜色图；缺图留红灯空白，若千牛抽屉强制要求颜色图则快速失败 `ENGINE_SKU_DRAWER_COLOR_IMAGE_REQUIRED`。
4. **飞书多维表格 / 本地 CSV 双数据源**：支持从飞书多维表格读取资料，也支持 `feishu: null` 纯本地 CSV 表格转参（`sheet-to-params.mjs`）。
5. **Windows 凭据管理器加密 + 人工接管**：账号密码仅写入当前 Windows 用户的 Credential Manager，绝不落盘到 JSON/日志；遇到滑块、短信验证码、扫码立即交还人工。
6. **断点续跑 + 红黄绿审计**：基于 `runId` 持久化 `checkpoint.json` 与已上传素材映射，随时可 `-ResumeRunId` 接着跑；结束后生成 `confidence-report.md` 与预览截图。

---

## 一、环境准备

| 依赖项 | 最低要求 | 说明 |
| :--- | :--- | :--- |
| **操作系统** | Windows 10 / 11 | 长详情图自动切分与 Windows 凭据管理器需要 Windows 环境 |
| **Node.js** | `>= 20.x` | 原生运行 ESM 脚本与 `node:test` 离线单测 |
| **PowerShell** | `5.1` 或 `7+ (pwsh)` | 统一入口 `scripts/run-listing.ps1` 已同时兼容两个版本 |
| **ego-browser** | 已安装并可在终端调用 | 用于接管隔离任务空间（TaskSpace），需提前在浏览器登录千牛卖家工作台与聚水潭 ERP |
| **lark-cli（可选）** | 已授权登录 | 仅在使用飞书多维表格自动拉数时需要；走本地 CSV 可跳过 |

---

## 二、首次配置流程（5 步跑通）

### 第 1 步：复制模板配置文件

在仓库根目录执行（已配置 `.gitignore`，本地真实配置不会被 Git 跟踪）：

```powershell
Copy-Item config/store-profile.example.json config/store-profile.json
Copy-Item config/rules.example.json config/rules.json
Copy-Item config/listing-params.example.json config/listing-params.json
```

### 第 2 步：填写店铺档案 `config/store-profile.json`

按你的实际店铺修改占位符（详细字段表见 [首次配置与脱敏清单](references/setup-and-config.md)）：
- `store`：千牛店铺全称（如 `示例旗舰店`）
- `brand` / `storeDefaults.brand`：品牌下拉选项名称
- `erp.warehouse` / `erp.warehouseSuffix`：聚水潭分仓主体名称与后缀（如 `（本仓）`）
- `imageRoots`：本地图包根目录数组（如 `["D:\\ProductImages"]`）
- `feishu`：有飞书多维表格填对应 `base`、`table`、`view` 和字段映射；**不用飞书直接设为 `"feishu": null`**
- `storeDefaults.certificate`：店铺图片空间里的默认合格证/吊牌 CDN 参数

### 第 3 步：运行配置预检

```powershell
powershell -NoProfile -File scripts/run-listing.ps1 -ValidateOnly
```

当所有 `REPLACE_WITH_` 占位符都替换完毕且必填字段齐全时，会输出 `{"ok": true, "errors": [], "warnings": []}`。

### 第 4 步：录入千牛 / 聚水潭本机凭据（推荐）

账号密码加密保存在当前 Windows 用户的凭据管理器中，不写入任何明文文件：

```powershell
# 凭据库自检
powershell -NoProfile -File scripts/credentials.ps1 -Action SelfTest

# 分别录入千牛与聚水潭登录账号密码
powershell -NoProfile -File scripts/credentials.ps1 -Action Setup -Service qianniu
powershell -NoProfile -File scripts/credentials.ps1 -Action Setup -Service erp321
```

### 第 5 步：探测款号图包（可选但强烈建议）

```powershell
node scripts/probe-pack.mjs --dir "D:\ProductImages\ST001"
```

如果返回 `multiVersionWarning: true` 或颜色图是纯数字命名（如 `1.jpg`、`2.jpg`），请在 `config/listing-params.json` 中显式指定 `primaryPackDir` 子目录和 `overrides.colorFiles` 映射。

---

## 三、日常使用教程（两种方式）

### 方式一：AI 对话框一句指令接单（推荐）

安装本 Skill 后，直接在支持本 Skill 的 AI 对话框发送：

- **单件上架**：`上架 ST001 单件 79`
- **组合装上架**：`上架 S1001 组合装 59` 或 `上架 S1001 组合装2套 99`

Agent 会按 [SKILL.md](SKILL.md) 流程自动查资料、定位本地图包、读取聚水潭本仓对应规格库存、只读试填千牛空白发布页，最后回传**预览截图 + 红黄绿审计项 + 保留的 Space 编号**供你人工核对后决定是否发布。

### 方式二：命令行 + 本地 CSV 表格跑单

1. **生成本地 CSV 模板并转为参数 JSON**（无飞书时）：
   ```powershell
   node scripts/sheet-to-params.mjs --init-template config/local-sheet.csv
   # 用 Excel 填好款号、品名、材质、卖点、尺码、价格后导出参数文件：
   node scripts/sheet-to-params.mjs --input config/local-sheet.csv --style ST001 --out config/listing-params.json
   ```
2. **校验单款参数**：
   ```powershell
   node scripts/validate-config.mjs --params config/listing-params.json
   ```
3. **运行试填（默认使用 `config/store-profile.json`）**：
   ```powershell
   powershell -NoProfile -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json
   ```
4. **分段暂停 / 断点续跑**：
   ```powershell
   # 在属性填完后暂停，方便分步检查
   powershell -NoProfile -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json -StopAfterStage attributes_filled

   # 中断或手动接管风控后，按原 runId 断点续跑（自动复用已拉库存与已传图片）
   powershell -NoProfile -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json -ResumeRunId <12位runId>
   ```

---

## 四、常见报错与排障速查

| 报错 / 现象 | 原因 | 处理方式 |
| :--- | :--- | :--- |
| `ENGINE_ERP_NO_ROWS` | 聚水潭本仓搜不到该款号 | 核对 `erpQueryStyle` 是否正确、该款号是否已建档 |
| `ENGINE_ERP_PACK_MODE_MISMATCH` | 请求单件但 ERP 只有组合装，或请求组合装/指定套件数但 ERP 只有单件 | 确认到底要上单件还是组合装，或在聚水潭补齐对应组合装行 |
| `ERP_WAREHOUSE_UNVERIFIED` | 当前浏览器选择的 ERP 仓库与 `store-profile.json` 不一致 | 检查聚水潭分仓/组合装页面当前勾选的本仓主体 |
| `ENGINE_SKU_DRAWER_COLOR_IMAGE_REQUIRED` | 选了多色且千牛抽屉强制要求每色上传颜色图，但图包缺图 | 在图包补齐对应 `<颜色名>.jpg` 或在 `overrides.colorFiles` 显式映射 |
| `ASSET_STYLE_DIR_MISMATCH` | `primaryPackDir` 目录名与 `qianniuStyle` / 别名不匹配 | 核对是否选错了款号图包；确认无误可加 `allowStyleDirMismatch: true` |
| `VERIFICATION_REQUIRED` | 千牛或聚水潭触发滑块/短信/扫码风控 | 在保留的 Space 窗口中手动完成验证后，用 `-ResumeRunId` 续跑 |

---

## 五、目录结构与离线测试

```text
qianniu-auto-listing-skill/
├── SKILL.md                          # Agent Skill 入口规范与业务红线
├── README.md                         # 项目教程、配置流程与排障指南
├── .gitignore                        # 忽略本地真实配置与 runtime/ 运行产物
├── config/
│   ├── category-schemas/             # 12 个天猫内衣/家居服类目结构与下拉选项 Schema
│   ├── store-profile.example.json    # 店铺/仓储/飞书/图包根目录模板
│   ├── rules.example.json            # 全局规则与单款覆盖模板
│   └── listing-params.example.json   # 单次试填参数模板
├── docs/
│   └── category-layout-and-attributes-report.md  # 多类目发布页结构与映射参考
├── references/
│   ├── setup-and-config.md           # 首次配置字段详解与图包规范
│   ├── listing-spec-v4.md            # ListingSpec v4 协议与断点阶段说明
│   └── qianniu-ui-pitfalls.md        # 千牛发布表单高频 UI 避坑清单
└── scripts/
    ├── run-listing.ps1               # 统一 PowerShell 启动/续跑/校验入口
    ├── validate-config.mjs           # 配置与占位符预检脚本
    ├── probe-pack.mjs                # 图包多版本/噪声/纯数字颜色图只读探测
    ├── sheet-to-params.mjs           # 本地 CSV 模板生成与参数转换
    ├── wincred.cs / credentials.ps1  # Windows 凭据管理器加密读写（零落盘）
    ├── login.mjs / password-login.mjs / login.ps1          # 千牛自动登录与接管
    ├── erp321-login.mjs / erp321-login.ps1                 # 聚水潭 ERP 自动登录与 304 确认
    ├── v3-listing-cli.mjs            # CLI 编排层（ERP + 素材 + Spec + 引擎）
    ├── v3-listing-engine.mjs         # ListingSpec v4 核心执行引擎（支持断点续跑）
    ├── v3-spec-builder.mjs           # 数据源/ERP/素材 -> ListingSpec v4 转换器
    ├── v3-category-schema.mjs        # 类目识别与 Schema 加载
    ├── v3-attribute-matcher.mjs      # 四级属性匹配与同义词/红线控制
    ├── v3-asset-resolver.mjs         # 图包目录解析、长图切分与同款兜底
    ├── v3-size-chart-universal.mjs   # 尺码表抽屉填表与单格漏填自动重试
    ├── v3-erp-stock-unified.mjs      # ERP 单件/组合装双入口与款号别名匹配
    ├── v3-erp-combo-reader.mjs       # 聚水潭「组合装商品及库存」只读采集
    ├── v3-erp-single-stock.mjs       # 聚水潭「商品库存（分仓）」只读采集
    └── tests/                        # 纯离线单元测试（无需浏览器）
```

在任意安装了 Node.js（>= 20）的机器上运行全量离线单元测试：

```powershell
node --test scripts/tests/*.test.mjs
```
