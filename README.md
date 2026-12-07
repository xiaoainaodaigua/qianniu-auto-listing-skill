# qianniu-auto-listing-skill

可跨机器分享的**千牛商品自动上架试填独立 Skill 包**（已全量脱敏，不包含任何店铺名、仓储名、飞书表 ID、本地盘符或款号数据）。

## 目录结构

```text
qianniu-auto-listing-skill/
├── SKILL.md                          # Agent 入口说明与工作流规则
├── README.md                         # 包概览与运行验证说明
├── .gitignore                        # 忽略本地敏感配置与 runtime/ 运行产物
├── config/
│   ├── store-profile.example.json    # 店铺/仓储/飞书/图包根目录配置模板
│   ├── rules.example.json            # 类目入口与单款覆盖模板
│   └── listing-params.example.json   # 单次试填参数模板
├── references/
│   ├── setup-and-config.md           # 首次安装与配置指南
│   ├── listing-spec-v4.md            # ListingSpec v4 与断点阶段说明
│   └── qianniu-ui-pitfalls.md        # 千牛发布表单高频 UI 避坑清单
└── scripts/
    ├── run-listing.ps1               # 统一 PowerShell 启动/续跑/校验入口
    ├── validate-config.mjs           # 配置与占位符预检脚本
    ├── wincred.cs / credentials.ps1  # Windows 凭据管理器加密读写（零落盘）
    ├── login.mjs / password-login.mjs / login.ps1          # 千牛自动登录与接管
    ├── erp321-login.mjs / erp321-login.ps1                 # 聚水潭 ERP 自动登录与 304 确认
    ├── v3-listing-cli.mjs            # CLI 编排层（ERP + 素材 + Spec + 引擎）
    ├── v3-listing-engine.mjs         # ListingSpec v4 核心执行引擎（支持断点续跑）
    ├── v3-spec-builder.mjs           # 飞书/ERP/素材 -> ListingSpec v4 转换器
    ├── v3-asset-resolver.mjs         # 图包目录解析、长图切分与父目录兜底
    ├── v3-size-chart-universal.mjs   # 尺码表抽屉填表与单格漏填自动重试
    ├── v3-erp-stock-unified.mjs      # ERP 单件/组合装双入口库存读取
    ├── v3-erp-single-stock.mjs       # 聚水潭分仓单件库存只读采集
    ├── v3-erp-combo-stock.mjs        # 聚水潭组合装库存校验
    ├── v3-media-picker-helpers.mjs   # 素材选择器、ERP弹窗关闭与合格证快照绑定
    ├── v3-ego-*.mjs / v3-common-*.mjs# 浏览器守卫、表单/素材/SKU/详情页 DOM 工具
    └── tests/                        # 纯离线单元测试（无需浏览器）
```

## 离线单元测试

在任意安装了 Node.js（>= 20）的机器上可直接运行全部离线单测：

```powershell
node --test scripts/tests/*.test.mjs
```
