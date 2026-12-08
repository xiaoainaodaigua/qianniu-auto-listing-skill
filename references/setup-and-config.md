# 首次配置与脱敏清单

## 1. 运行环境依赖

- **Node.js**：建议 `>= 20.x`（支持原生 `node:test` 与 ESM）。
- **操作系统与 PowerShell**：支持 Windows（PowerShell 7 `pwsh` 或 Windows PowerShell 5.1；长详情图自动切分 `height > width * 2` 依赖 Windows `powershell.exe` + `System.Drawing`）。
- **ego-browser**：需要已安装并可调用 `ego-browser nodejs -e ...`，且你已在浏览器中登录好：
  - 千牛卖家工作台 / 发布页（`sell.publish.tmall.com`）与素材中心（`qn.taobao.com`）
  - 聚水潭 ERP（`ww.erp321.com`）
- **飞书 CLI（可选）**：`v3-listing-cli.mjs` 本身只读取 `listing-params.json` 中的 `feishuRecord`；若由 Agent 自动从飞书拉取资料写入 `listing-params.json`，需先配好 `lark-cli`。
- **内置适配范围**：开箱即用适配**12 个天猫内衣/家居服末级类目**（`config/category-schemas/*.json`）以及 **`packMode: "single"`（单件）** 与 **`packMode: "combo"`（组合装，支持「组合装商品及库存」优先 + 「商品库存（分仓）」自动回退）**。

## 2. 复制并填写配置文件

所有真实店铺信息都放在 `config/` 下未跟踪的本地 JSON 中（已被 `.gitignore` 忽略）：

1. **店铺档案**（`config/store-profile.json`，复制自 `config/store-profile.example.json`）：
   - `store`：千牛店铺完整名称。
   - `brand` & `storeDefaults.brand`：品牌下拉选项名称。
   - `category`：默认类目名与叶子类目 `id`（默认文胸 `50008881`，实际运行会按品名自动匹配 12 类目 Schema）。
   - `erp.warehouse` & `erp.warehouseSuffix`：聚水潭分仓页面中的仓储主体名及后缀（如 `（本仓）`）；在「组合装商品及库存」页会自动核验对应本仓 ID。
   - `feishu`：仅当使用飞书自动拉取时填写 `profile`、`base`、`table`、`archiveTable`、`view` 和各字段 `fld*` ID；**无飞书权限或改用本地表格时直接设为 `null`**（`validate-config.mjs` 与引擎均原生支持 `feishu: null`）。
   - `imageRoots`：本地图包根目录数组。
   - `storeDefaults.requiredBraDefaults`：必填 `*` 属性在无法从数据源匹配时的兜底默认值。
   - `storeDefaults.certificate`：店铺图片空间里的默认合格证/吊牌文件 `name`、`id`、`key`（CDN 路径 `img.alicdn.com/imgextra/...`）。

2. **规则与单款覆盖**（`config/rules.json`，复制自 `config/rules.example.json`）：
   - `overrides`：按款号精确覆盖标题、价格、季节、颜色图映射等（运行期会与 `listing-params.json` 中的 `overrides` 合并，后者优先级更高）。

3. **单次试填参数**（`config/listing-params.json`，复制自 `config/listing-params.example.json`）：
   - `qianniuStyle`：千牛商家编码/款号。
   - `erpQueryStyle`：ERP 查询款号（通常同 `qianniuStyle`；组合装搜索原款号时会自动兼容 `SS1001` / `ZHS1001` / `S1001-2` 等常见组合装别名）。
   - `packMode`：`"single"`（单件）或 `"combo"`（组合装）。
   - `packCount`（可选，组合装专用）：指定组合套件数（如 `2` 表示只保留 2 套/2 条组合装 SKU，过滤其他套件数）。
   - `primaryPackDir` & `parentStyleDir`：本款图包目录与同款上级目录（`parentStyleDir` 严禁指向品类大目录）。
   - `feishuRecord`：款号结构化信息对象（支持飞书主表嵌套 `extracted`/`AI上架资料提取.输出结果`，或归档表中文键如 `款号`、`×产品名`、`×材质`、`×尺码`、`卖点`、`零售价`）。
   - `imagePackSizeData`：若飞书无尺码明细，填入从图包尺码图提取的 `rows`（字段为 `size`、`cup`、`underbustCm` 或 `heightRange` / `weightRange` / `waistRange` / `bustRange`）。

## 2.5 图包目录与命名约定

先用只读探测脚本排查多版本目录、噪声图（相机原片/副本/微信图片/截图）和纯数字颜色图：
```powershell
node scripts/probe-pack.mjs --dir "D:\REPLACE_WITH_IMAGE_PACK_ROOT\ST001"
```

`v3-asset-resolver.mjs` 按以下顺序扫描 `primaryPackDir`（并支持向同款 `parentStyleDir` 同级子包兜底透明底/白底/洗水唛），也可通过 `overrides` 显式覆盖：
- **1:1 主图（最多 5 张）**：`主图/改`、`主图1/800`、`主图/800`、`800`、`主图1`、`主图`（文件名支持 `1..5` 或 `主图1..主图5`；可用 `overrides.main11Files` 显式指定）。
- **3:4 竖版主图（0–5 张）**：`主图1/3.4`、`主图/3.4`、`主图1/3-4`、`主图/3-4`、`3.4`、`主图/750`、`主图1/750`、`750`（按 3:4 宽高比校验）、`主图1`、`主图/改`、`主图`（可用 `overrides.main34Files` 显式指定）。
- **SKU 颜色图**：`颜色图/`、`sku/`、`SKU/` 下按 `<颜色名>.<ext>` 命名（无颜色命名时必须在 `overrides.colorFiles` 显式映射）。
- **详情页长图**：`改/images`、`images`、`详情页`、`详情`、`宝贝详情`、`790`、`750`（按末尾数字排序，超长图自动切分；可用 `overrides.detailFiles` 显式指定）。

## 2.6 本地表格转参（无飞书场景）

若不通过飞书拉取，可用内置零依赖脚本生成 CSV 模板并转换为 `listing-params.json`：
```powershell
# 生成带 BOM 的标准 CSV 模板
node scripts/sheet-to-params.mjs --init-template config/local-sheet.csv

# 按款号（或 --row 行号）导出 listing-params.json
node scripts/sheet-to-params.mjs --input config/local-sheet.csv --style ST001 --out config/listing-params.json
```

## 3. 运行配置校验

```powershell
# 仅校验店铺档案与规则
powershell -NoProfile -File scripts/run-listing.ps1 -ValidateOnly

# 连同单次试填参数一并校验（会检查图包目录是否存在）
node scripts/validate-config.mjs --params config/listing-params.json
```

只有当没有残留 `REPLACE_WITH_` / `YOUR_` 占位符且必填字段齐全时，校验才会返回 `"ok": true`。

## 4. 本机凭据录入与自动登录（可选）

如果希望在千牛或聚水潭掉登录时自动填表登录，可先在本机终端录入凭据（密码通过 Windows Credential Manager `CredWriteW` 加密保存，不落盘到任何文件）：

```powershell
# 1. 凭据库自检（使用临时测试键并自动清理）
powershell -NoProfile -File scripts/credentials.ps1 -Action SelfTest

# 2. 分别录入千牛与聚水潭账号密码（默认从 config/store-profile.json 读取 store / erp.warehouse）
powershell -NoProfile -File scripts/credentials.ps1 -Action Setup -Service qianniu
powershell -NoProfile -File scripts/credentials.ps1 -Action Setup -Service erp321

# 3. 查看录入状态（只输出 enrolled: true/false，不输出账号密码）
powershell -NoProfile -File scripts/credentials.ps1 -Action Status -Service qianniu
powershell -NoProfile -File scripts/credentials.ps1 -Action Status -Service erp321
```

独立触发登录 / 断点恢复：

```powershell
# 千牛登录（如遇到滑块/扫码/短信验证会自动交还人工，完成后用 -Action Resume）
powershell -NoProfile -File scripts/login.ps1 -Action Start
powershell -NoProfile -File scripts/login.ps1 -Action Resume

# 聚水潭 ERP 登录
powershell -NoProfile -File scripts/erp321-login.ps1 -Action Start
powershell -NoProfile -File scripts/erp321-login.ps1 -Action Resume
```
