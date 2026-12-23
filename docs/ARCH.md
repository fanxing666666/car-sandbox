# 架构文档 ARCH

> 本文档是 car-sandbox 项目的**工程架构总览**，描述模块划分、接口契约、数据流。
> **第 3 节是跨板块的唯一契约。改字段名 / 语义 / 单位，先改这里，再改代码。**

## 1. 核心设计哲学

**三段式数据流：输入（纯数据）→ 计算（纯函数）→ 表达（模板 / LLM）**

```
滑块 / 配置卡片
      ↓
  参数集合（纯数据，~20 个字段）
      ↓
 ┌────┴────┐
 ▼         ▼
仿真引擎   约束规则
 ▼         ▼
性能/成本   合法性/互斥
 └────┬────┘
      ▼
   匹配引擎 ──→ Top3 真实车
      │
      ▼
   差异计算 ──→ 结构化差异（数组）
      │
      ├──→ 模板拼装 ──→ UI（默认路径，不调模型）
      └──→ LLM 润色  ──→ UI（可选路径，失败降级到模板）
```

**计算层是纯函数**——可以单元测试、可以离线跑、可以复现。这是整个设计的基石。

## 2. 模块划分

| 模块 | 目录 | 语言 | 职责 | 状态 |
|------|------|------|------|------|
| 应用入口 | `src/app.js` | JS | 装配与生命周期：事件 → 状态 → 引擎 → 渲染 → URL | ✅ 板块 4 |
| 仿真引擎 | `src/engine/` | JS | 参数 → 性能 / 成本（`simulate.js` / `config.js` / `constants.js`） | ✅ 板块 4，与 Python 版逐位对齐 |
| 约束规则 | `src/rules/` | JS | 把 requires / conflicts 翻译成"为什么不能选"（`constraints.js`） | ✅ P1：判定仍复用 `src/engine/config.js`，不新增规则 |
| 匹配引擎 | `src/match/` | JS | 加权欧氏距离 → Top3（`match.js`，`scripts/match.py` 的逐项翻译） | ✅ 板块 5，与 Python 版逐字段对齐 |
| 状态管理 | `src/state/` | JS | CarInput 默认值与钳位（`car_input.js`）+ URL 编解码（`url.js`） | ✅ 板块 4 |
| 渲染 | `src/render/` | JS | SVG 参数化车图：侧视 `car_svg.js`，正视 / 俯视 `car_views.js` | ✅ P1 三视图已交付 |
| 交互编排 | `src/ui/` | JS | 造车台步骤表（`steps.js`）：步数随动力类型变（电驱 11 页 / 燃油与 HEV 10 页，必选设置 4 组各占一页）+ 条件步骤 + 必选设置分组（`requiredGroups`，P1 16 项）；能源类型 5 张卡片文案（`ENERGY_CARDS`，纯展示不改数）；结果仪表、雷达图与匹配卡片（`result.js`，只吃 MatchResult 不改数）；AI 解读段（`explain.js`，防抖 / 缓存 / 静默降级）；懒人入口解析（`oneliner.js`，本地关键词、不联网） | ✅ 板块 4.5 / 5 / 6 + P1 |
| 解读服务 | `backend/` | Python | `main.py`（FastAPI `POST /api/explain` + 同源托管）、`prompt.py`（上下文压缩 + 系统约束）、`verify.py`（数字白名单 / 禁词 / 长度，可单跑） | ✅ 板块 6 |
| 预设数据 | `src/data/` | JS | 4 个起手预设（`presets.js`）；每个值必须是 `options.yaml` 里真实存在的 choice id | ✅ 板块 4.5 |
| 样式 | `src/styles.css` | CSS | 墨黑底 + 电光蓝仅作焦点，手机优先 | ✅ 板块 4 |
| Python 原型 | `scripts/` | Python | 引擎原型 + 标定（**参考实现**） | ✅ |
| 数据 | `data/` | YAML / CSV / JSON | 配置目录 + 车型库 + 前端读取的 `options.json` / `match_data.json` | ✅ |

> **参考实现 vs 交付实现**：物理公式以 `scripts/` 的 Python 版为准（它用 6 款真实车标定过）。
> 移植到 JS 时只允许"翻译"，不允许"顺手改参数"。两边必须产出第 3 节同一套 JSON 契约。
>
> 上表状态口径：✅ 已有代码且通过验收｜🟡 部分交付｜❌ 尚未创建，别照着 import。
> `src/` 已落地到板块 5；`src/rules/` 于 P1 建起来（只做解释层，判定仍走 `src/engine/config.js`）。
> `data/options.json` 与 `data/match_data.json` 都是
> 由 `scripts/export_options.py` / `scripts/export_match.py` 生成的只读副本，改源文件必须重跑。

## 3. 接口契约

### 3.1 总则

1. **语言中立**：跨模块传的是普通 JSON，不是某个语言的类型。Python 和 JS 必须产出完全相同的字段名与单位。
2. **数值就是数值**：`718`，不是 `"718"`，也不是 `"718 km"`。单位靠字段名后缀或表格标注。
3. **缺失 ≠ 不适用**：
   - **数据缺失** → `null`（例如某款车查不到风阻系数）。下游必须判空，不许当 0 用。
   - **本车不适用** → 引擎输出 `0`（例如燃油车的 `range_cltc_km`）。业务含义是"这个量不存在"，不是"测出来是 0"。
4. **未知字段可以多，已有字段不许改语义**。新增字段是兼容的；改名 / 改单位 / 改含义是破坏性变更，走第 4 节流程。
5. **禁止字符串化数字**，禁止千分位，禁止在字段里塞单位。

### 3.2 输入：CarInput

| 字段 | 类型 | 单位 | 范围 | 默认 | 状态 |
|---|---|---|---|---|---|
| `length_mm` | number | mm | 3800–5300 | 4700 | ✅ 已接入 |
| `width_mm` | number | mm | 1600–2100 | 1850 | ✅ 已接入 |
| `height_mm` | number | mm | 1300–1900 | 1440 | ✅ 已接入 |
| `wheelbase_mm` | number | mm | 2400–3300 | 2875 | ⏳ 已定义未接入 |
| `ground_clearance_mm` | number | mm | 100–250 | 150 | ⏳ 已定义未接入 |
| `coupe_angle_deg` | number | ° | 0–45 | 15 | ⏳ 已定义未接入 |
| `wheel_diameter_in` | number | in | 16–22 | 18 | ⏳ 已定义未接入 |
| `battery_kwh` | number | kWh | 0–130 | 75 | ✅ 已接入 |
| `motor_power_kw` | number | kW | 0–1200 | 200 | ✅ 已接入 |
| `engine_displacement_l` | number | L | 0–6.5 | 0 | ✅ 已接入（仅 `is_ev=false`：排量 → 整备质量 + 发动机 BOM） |
| `cd` | number | — | 0.20–0.45 | 0.22 | ✅ 已接入（引擎内部限幅 0.15–0.60） |
| `is_ev` | boolean | — | — | true | ✅ 已接入 |
| `config` | object | — | 见 3.4 | 缺省（物理上 ≡ `{}`，但不输出 config 块） | ✅ 已接入 |

**约定**
- ⏳ 的行引擎当前**直接忽略**。前端可以先渲染滑块，但不得假装它影响结果。
- `engine_displacement_l` 只走**质量**与**成本**两条通道：功率仍由 `motor_power_kw` 声明，
  不按升功率反推（否则与功率滑块重复计算）。排量 0 = 未声明，结果与接入前逐位一致，
  标定基线不受影响。
- `is_ev` 由配置项 `energy_type` 映射：`bev` / `erev` → `true`；`ice` / `hev` → `false`；
  `phev` 暂按 `true`（近似：起步按电驱，质量仍由电池滑块决定），待实测校准。
  2026-12-23：库内 `phev` / `erev` 的续航统一为纯电 CLTC，与此近似口径一致；"待实测校准"仍然成立。
- 超出范围的值：前端 clamp 到边界；引擎不负责纠正，只负责算。
- **`energy_type`（可选，新增 2026-12-16）**：`CarInput` 顶层可带一个 `energy_type`
  （取 `bev` / `phev` / `erev` / `hev` / `ice`），供匹配范围分组直接用（见 3.5.1）。
  优先级 `CarInput.energy_type` > `config.energy_type` > `is_ev` 映射；引擎不读它，只有 `match.py` / `match.js` 读。

### 3.3 输出：EngineResult

| 字段 | 类型 | 单位 | 说明 |
|---|---|---|---|
| `curb_weight_kg` | number | kg | 整备质量，四舍五入到整数 |
| `frontal_area_m2` | number | m² | 迎风面积，保留 2 位 |
| `acceleration_0_100s` | number | s | 破百时间，保留 2 位；`99.9` 是"30 秒内达不到"的哨兵值 |
| `consumption_kwh_per_100km` | number | kWh/100km | CLTC 能耗，保留 2 位；燃油车为 `0` |
| `range_cltc_km` | number | km | CLTC 续航，四舍五入到整数；燃油车为 `0` |
| `manufacturing_cost_cny` | number | 元 | BOM 估算成本，四舍五入到整数 |
| `manufacturing_cost_wan` | number | 万元 | 显示用，保留 1 位；`= cny / 10000` |
| `config` | object \| 缺省 | — | 只有调用方传了 `config` 才出现，见 3.4 |
| `seats` | number | 座 | ⏳ 待实现：由 `config.seat_layout` 映射 4/5/6/7，默认 5 |

> **名称口径（2026-12-23）**：`manufacturing_cost_wan` 始终是引擎的 BOM 估算成本，不是页面上的参考总价。
> 页面、AI 上下文和数字白名单统一把「参考总价」定义为
> `manufacturing_cost_wan + config.price_delta_cny / 10000`（BOM 成本 + 选装价差），它不是售价。
> 这是展示派生值，不改引擎原始字段，也不参与引擎 / 匹配计算。

**铁律**
- 这里**没有售价**。售价由品牌溢价决定，不由成本推导（见 HANDOFF 第三节）。
- 这里**没有 `legal` / `notes`**。合法性由 3.8 单独返回，解释文案由表达层拼装，不塞进引擎结果。
- 旧文档里的 `range_km` 已废弃，统一叫 `range_cltc_km`（口径是 CLTC，不是 WLTC/EPA）。

### 3.4 配置选择：config

格式：`{配置项 id: 选项 id}`，键值必须来自 `data/options.yaml`。

```json
{
  "motor_layout": "dual_awd",
  "drivetrain": "awd",
  "battery_chemistry": "ncm"
}
```

**语义**
- 只写想改的项，未写的用 options.yaml 的 `default` 补齐。
- 累加型 effects（`weight_delta` / `power_delta` / `cd_delta` / `price_per_kwh` / `price_delta`）
  按**相对默认配置**取增量；`range_multiplier` 取比值；`config_score` 等是绝对量。
  全默认（或空对象）= 零增量 = 标定基线。
- 传入 `config` 时，`EngineResult.config` 追加以下字段（均为增量 / 绝对量，含义见 `config_engine.py` 注释）：

| 字段 | 类型 | 单位 | 说明 |
|---|---|---|---|
| `weight_delta_kg` | number | kg | 相对默认的重量增量 |
| `power_delta_kw` | number | kW | 相对默认的功率增量 |
| `cd_delta` | number | — | 相对默认的风阻增量（**未限幅**；引擎实际用值会限幅到 0.15–0.60） |
| `range_multiplier` | number | — | 相对默认的续航比值 |
| `battery_price_delta_per_kwh` | number | 元/kWh | 相对默认的电池单价差 |
| `price_delta_cny` | number | 元 | 配置价差（选装价格），**不计入 BOM 成本** |
| `config_score` | number | 分 | 配置丰富度，仅展示 |

**校验**
- 违反 `requires` / `conflicts`、未知配置项或选项 → **直接报错，不静默修正**。
- Python 抛 `ValueError`，消息里带中文原因，多条用 `；` 连接。

### 3.5 匹配：MatchResult

输入：用户的 `EngineResult` + `CarInput`、车型库、三档权重。
输出：

```json
{
  "matches": [
    {
      "rank": 1,
      "car_id": "model3",
      "car_name": "特斯拉 Model 3 2027款 长续航后轮驱动版",
      "brand": "特斯拉",
      "similarity": 0.87,
      "diffs": [
        {"metric": "range_cltc_km", "user": 718, "car": 830,
         "delta": -112, "delta_pct": -13.5, "unit": "km",
         "weight": 0.3, "missing": false, "within_tolerance": true}
      ]
    }
  ],
  "weights_used": {"performance": 0.4, "space": 0.3, "economy": 0.3},
  "dimension_order": ["length_mm", "wheelbase_mm", "height_mm", "power_kw",
                      "battery_kwh", "range_cltc_km", "price_cny", "seats"]
}
```

**规则**
- `matches` 恰好 3 条；库不足 3 辆时返回实际数量，不补空位。
- `similarity` ∈ [0,1]，越大越像；前端只按它排序，不自己再算。
- `diffs` 按 `|delta_pct|` 从大到小排；`delta = user − car`。
- 真实车该字段为 `null` 时：`missing: true`，`delta` / `delta_pct` 必须为 `null`，
  且该维度**不参与**距离计算（按剩余维度重新归一化权重）。
- **`within_tolerance`（是否达标）**：每条 diff 必带。`|delta_pct| ≤ 15` → `true`，
  阈值 15% 与 `evaluate.py` 的误差线同一口径（改阈值只改 `match_weights.yaml` 的 `within_tolerance_pct`）；
  `missing: true` 时为 `null`（无可比性，不能当"达标"用）；售价维度按"带内即达标"判定，
  `delta = 0` → `true`。它只表达"差得算不算多"，不参与排序。
- **非纯电车型**：`is_ev=false` 或 `battery_kwh=0` 时，`battery_kwh` / `range_cltc_km`
  两个维度不参与匹配（等同 `missing`）。否则燃油车会拿 `0` 去和 800km 比，必然匹配到最便宜的油车。
- **售价口径（用户语言）**：匹配距离用 `price_cny`（真实车官方指导价），不用成本。
- **用户车的售价怎么来**：引擎不推导售价，所以用"合理售价带"表达不确定性：
  `band_low = manufacturing_cost_cny`，`band_high = 成本 × 1.55`。
  1.55 = 6 款标定车的实测最大溢价率 52%（区间 7%~52%，见 `evaluate.py` 第四节）向上留 3 个点余量，不是拍脑袋。
  真实车售价落在带内 → 价格差 = 0；落在带外 → 取到最近边界的距离。
  这样既不编造单点售价，也不会因为"真实车含品牌溢价"把用户车系统性拉向低价车。
- **降权**：售价是唯一"模型算不准 + 真实车混入品牌溢价"的维度，
  权重系数 `PRICE_DIM_WEIGHT_FACTOR = 0.5`（其他维度的一半），归一化后所有权重和仍为 1。
- **验证用成本（工程语言）**：`evaluate.py` 继续对比 `manufacturing_cost_cny`；
  成本**不参与**匹配距离，只用于模型精度评估。
- 售价维度的 `diffs` 项：`user` 为 `null`，另带 `band_low` / `band_high`（元）；
  `delta_pct` = 超出量 / 真实车售价 × 100，带内为 0。
- 匹配的 8 个维度：`length_mm` / `wheelbase_mm` / `height_mm` / `power_kw` /
  `battery_kwh` / `range_cltc_km` / `price_cny` / `seats`
- **`car_name` 含品牌前缀**（与 `cars_library.csv` 的 `name` 一致，如"特斯拉 Model 3 …"）。
  展示层负责去重，不改本字段：`src/ui/result.js` 的 `nameWithoutBrand()`（卡片，brand 单独渲染）
  与 `backend/prompt.py` 的 `_name_without_brand()`（给模型的上下文）。

**实现**：`scripts/match.py`（参考实现，CLI 可跑）与 `src/match/match.js`（前端交付实现，
逐项翻译，同一输入两边输出逐字段相同）。口径数字（权重、归一化区间、降权系数、价带倍率、
达标阈值）不写在代码里，统一来自 `scripts/export_match.py` 从 `match_weights.yaml` +
`cars_library.csv` 导出的 `data/match_data.json`；维度中文名、单位、三档中文名也在该文件里，
`src/ui/result.js` 只读它渲染，不写死映射表。

#### 3.5.1 匹配范围：能源类型分组（新增 2026-12-16）

**为什么加**：`energy_type` 不是 8 个维度之一，但它决定"电池 / 续航两维存不存在"。
按 3.5 的"缺维度跳过 + 权重再归一化"规则，燃油车这两列是空的，于是少受两项惩罚，
纯电用户的第一推荐会是一台 2.0L 燃油车（实测 similarity 0.9413）。
能源类型不是"差异多少"的问题，是"能不能比"的问题，所以用**范围筛选**解决，不加权重维度。

**新增输出字段**（3.5 的字段一律不变，只增）：

```json
{
  "match_scope": {
    "energy_type": "bev",
    "group": "electric",
    "level": "same_type",
    "candidates": 4,
    "degraded": false
  },
  "cross_energy_match": {
    "car_id": "lib_magotan",
    "car_name": "大众 迈腾 2026款 …",
    "brand": "大众",
    "energy_type": "ice",
    "similarity": 0.9988,
    "baseline_similarity": 0.9291,
    "similarity_gap": 0.0698,
    "comparable_metrics": ["length_mm", "wheelbase_mm", "height_mm",
                           "power_kw", "price_cny", "seats"],
    "diffs": ["…结构同 3.5 的 diffs…"]
  }
}
```

**规则**
- **用户车的能源类型**（`match_scope.energy_type`）：`CarInput.energy_type` >
  `CarInput.config.energy_type` > `is_ev` 映射（`true → bev` / `false → ice`）；未知取值静默回落，不报错。
- **三级候选集**：`same_type`（能源类型完全相同）→ `same_group`（同大类：
  `bev/phev/erev` 或 `ice/hev`）→ `all`（全库）。按顺序取第一级"候选数 ≥
  `energy.min_candidates`"（默认 1）的作为主推荐范围，`match_scope.level` 如实输出，降级时 `degraded: true`。
- **`matches` 仍恰好 3 条**（3.5 规则不变），只是从范围内的车里挑；范围内不足 3 辆时返回实际数量。
- **`cross_energy_match` 可为 `null`**：只在"能源类型 ≠ 用户车"的候选里挑，且必须同时满足
  ① 存在可比维度（用户与它都有值的维度）；② 在**同一可比子集**上算出的 similarity 减去
  同类型第 1 名在同一子集上的 similarity ≥ `energy.cross_min_similarity_gap`（0.03）。
  多个候选达标时取差值最大的一台，同差值按 `car_id` 兜底（可复现）。
- **`cross_energy_match.similarity` 与 `matches[].similarity` 不同源**（前者是可比子集口径、
  后者是全参与维度口径），**禁止互相比较，也禁止在前端显示这两个数字**；
  前端只展示"它在哪几项更接近"，不给分数。
- **`cross_energy_match` 不进雷达图**（雷达只吃 `matches.slice(0, 3)`）。
- 口径数字（分组、降级链、`min_candidates`、阈值）全部来自 `match_weights.yaml` 的 `energy` 段，
  经 `export_match.py` 导出为 `match_data.json.energy`；能源类型中文名在
  `match_data.json.energy_labels`，JS 里不写死。


### 3.6 URL 状态

刷新页面必须还原用户造的车。格式：query string，**只写与默认值不同的项**，键顺序固定。

```
?len=4720&wid=1848&hgt=1442&batt=78.4&kw=225&cd=0.22&ev=1&cfg=motor_layout:dual_awd,drivetrain:awd
```

| 短名 | 对应字段 | 短名 | 对应字段 |
|---|---|---|---|
| `len` | length_mm | `batt` | battery_kwh |
| `wid` | width_mm | `kw` | motor_power_kw |
| `hgt` | height_mm | `cd` | cd |
| `wb` | wheelbase_mm | `ev` | is_ev（1/0） |
| `gc` | ground_clearance_mm | `cfg` | config |
| `angle` | coupe_angle_deg | `disp` | engine_displacement_l |
| `wheel` | wheel_diameter_in | | |

**规则**
- 数字最多 2 位小数，不补零，不带单位。
- `cfg` 编码 `item_id:choice_id`，逗号分隔，顺序按 options.yaml 出现顺序。
- 解码：缺省项用默认值；越界值 clamp；未知 `item_id` / `choice_id` 忽略并 `console.warn`，
  **不得让页面崩掉**或静默改用户的其他参数。
- 编码后长度超过 2000 字符视为异常（当前不可能，留作防御）。
- **`built=1`（UI 状态，不是 CarInput 字段）**：整备完成（走完全部步骤）后由 `app.js` 追加到末尾，
  表示"这台车已整备，结果区可展开"。刷新/分享时读到它就跳过门禁直接显示匹配结果；
  它不参与 `decodeState`（`app.js` 解码前先把它摘掉），也不影响任何车辆参数，缺省即"未整备"。
- **`budget`（UI 状态，不是 CarInput 字段）**：预算（万元，5–40，默认 25）由底部悬浮条的滑块产生，
  只用于总价进度条与"超预算"提示，不参与引擎 / 匹配 / 解读的任何计算。缺省不写；`app.js`
  解码前同样先摘掉，和 `built` 一样不污染 `decodeState`。
- **`view`（UI 状态）不进 URL**：侧视 / 正视 / 俯视只是渲染函数切换，刷新回侧视，不影响参数。

### 3.7 两个数据文件，不许混用

#### 3.7.1 标定集 `data/cars.csv`（6 款，冻结）

含官方整备质量 / 破百 / 续航真值，是 `calibrate.py` 拟合常数的**唯一输入**，也是 `evaluate.py` 的误差基准。

列：`id, name, brand, year, length_mm, width_mm, height_mm, wheelbase_mm, curb_weight_kg, power_kw, accel_0_100_s, battery_kwh, range_cltc_km, price_cny, seats, cd, source_url, displacement_l, note`

**铁律**
- **只许补空值**（5 个 `cd`、6 个 `source_url`、`seats`），**不许新增行、不许改已有数值**。
- `displacement_l`（2026-12-21 新增）：燃油车填真实排量（3 台均为 2.0，note 列早已写明「汽油2.0T」），
  纯电留空。`evaluate.py` 必须把它传进引擎——不传等于按「未声明排量」评分，
  燃油车会少掉 70 kg 发动机质量，与页面口径不一致。
- 加行会让 `calibrate.py` 用新样本重拟合，**全局常数会变**，14/18 的基线随之失效。
- 改任何数值后必须重跑 `calibrate.py` + `evaluate.py`，并在 HANDOFF 记录新常数。
- 燃油车 `battery_kwh` / `range_cltc_km` 留空，不填 0。
- **例外（仅此一次）**：板块 6.5 的 P0 正确性批次按公开来源修正过 `a4l40` / `c200l` 的 `cd`
  （0.30→0.27、0.25→0.24），改前/改后误差对照记在 HANDOFF 6.5「P0 结果」；其余数值仍冻结。

#### 3.7.2 匹配库 `data/cars_library.csv`（127 款）

面向用户的候选车型，**只服务匹配，不参与标定**。15 列：

| 列 | 必填 | 单位 | 说明 |
|---|---|---|---|
| `id` | ✅ | — | 唯一，用 `lib_` 前缀，避免和标定集撞 id |
| `name` / `brand` / `year` | ✅ | — | 完整车型名 / 品牌 / 年款 |
| `energy_type` | ✅ | — | `bev` / `phev` / `erev` / `hev` / `ice` |
| `length_mm` / `width_mm` / `height_mm` / `wheelbase_mm` | ✅ | mm | 尺寸 |
| `power_kw` | ✅ | kW | 电驱（`bev` / `phev` / `erev`）填驱动电机总功率；`ice` / `hev` 填发动机最大功率 |
| `battery_kwh` | 电驱必填 | kWh | `bev` / `phev` / `erev` 必填；`ice` / `hev` 留空 |
| `range_cltc_km` | 电驱必填 | km | 同上；`phev` / `erev` 填 **CLTC 纯电续航**，不是综合续航 |
| `seats` | ✅ | 座 | 4 / 5 / 6 / 7 |
| `price_cny` | ✅ | 元 | 官方指导价 |
| `source_url` | ✅ | — | **每行必填**，缺来源的数据不收 |

**为什么只要 15 列**：匹配只用 8 个维度（见 3.5），其余是身份和溯源。整备质量、破百都不需要——真实车成本由引擎现算，不读表。

**铁律**
- 只放真实数据；`seats` / `price_cny` / `source_url` 缺失直接不收，其余查不到留空；
  但 `bev` / `phev` / `erev` 缺电池或续航时**整行不收**，不许只填一半（只填一半的车在匹配里会占便宜，见 HANDOFF #26）。
- 空单元格 = `null`，不写 `0` / `N/A` / `-`。
- **不要往 `cars.csv` 里加**：那会污染标定。

### 3.8 约束规则

与引擎输出分开返回，避免"算出来的数"和"能不能选"混在一起：

```json
{
  "legal": false,
  "violations": [
    {"code": "conflict", "item_id": "rear_suspension", "message": "四驱车型不能选扭力梁"}
  ]
}
```

**规则**
- `legal=false` 时，前端**不显示任何性能数字**，只显示 `violations`。
- 同一问题只报一条，不要正反各报一次（当前 Python 侧会双向报，属已知问题）。

### 3.9 AI 解读接口（板块 6）

**请求** `POST /api/explain`（同源，前端 `src/ui/explain.js` 调用；P1 加固后真实 HTTP 必须携带 `car_input`）：

```json
{
  "engine_result": {"...": "ARCH 3.3 原样"},
  "match_result": {"...": "ARCH 3.5 原样"},
  "car_brief": {"is_ev": true, "energy_type": "bev"},
  "car_input": {
    "length_mm": 4700, "width_mm": 1850, "height_mm": 1440, "wheelbase_mm": 2875,
    "battery_kwh": 75, "motor_power_kw": 200, "cd": 0.22,
    "engine_displacement_l": 0, "is_ev": true, "config": {}
  }
}
```

**服务端可信重算（P1）**：真实 HTTP 请求缺 `car_input` 返回 `400 car_input_required`。后端 `backend/trust.py::compute_trusted` 只从清洗后的 `car_input` 重算，覆盖客户端传来的 `engine_result`、`match_result`、`car_brief`；这些客户端结果不得进入提示词或白名单。`car_input` 必须恰含上述 10 项：9 个数值/布尔字段在服务端界限内，`config` 为最多 64 项、键≤64/值≤128 字符的字符串映射；非法/未知字段/非有限数字返回 `400 invalid_car_input`。重算调用冻结的 `scripts/simulate.py`、`scripts/config_engine.py`、`scripts/match.py`，不改公式。只有直接 Python 调用处理器且无 HTTP `Request` 的旧 P0 单元测试路径保留兼容，不是真实 HTTP 入口。

`car_brief` 由服务端根据 `car_input` 生成，承载“模型不该从数字里猜的事”（动力形式决定禁用词与维度过滤），不参与任何计算。`engine_result` / `match_result` 字段仍保留在 Pydantic 请求模型中以兼容现有前端载荷。

**成功** `200`：

```json
{"text": "最像的是……", "chars": 92, "limit": 120}
```

**失败**（前端一律整块隐藏，`message` 只给人看，不渲染）：

| 状态 | `error` | 含义 |
|---|---|---|
| 503 | `explain_disabled` | 服务端没有显式开启 AI 解读（默认状态；在读取 key / 调用模型之前直接返回） |
| 403 | `origin_not_allowed` | 启用后浏览器实际 `Origin` 与 `Host` 不一致且不在显式允许名单；`Sec-Fetch-Site: cross-site` 即使列名单也拒绝 |
| 413 | `payload_too_large` | `/api/explain` 请求体超过 64 KiB（快速失败；声明长度非法为 `400 bad_content_length`） |
| 400 | `car_input_required` / `invalid_car_input` | 真实 HTTP 请求缺造车参数，或参数校验/配置非法 |
| 429 | `rate_limited` / `too_many_concurrent` / `daily_limit` | 单进程内每客户端 IP 每分钟次数、全进程在途并发或每日真实模型调用额度用尽；前两者带 `Retry-After` |
| 400 | `no_match` | 没有匹配结果，没有可解读的东西 |
| 503 | `no_api_key` | 服务端没配 `DEEPSEEK_API_KEY`（预期状态，不算报错） |
| 502 | `upstream_error` | 模型服务不可达 / 超时（总预算 8s） |
| 422 | `verify_failed` | 文案没通过数字白名单 / 禁词 / 长度，已重试 1 次仍不合格 |

**默认关闭**：只有显式设置 `EXPLAIN_ENABLED` 为 `1/true/yes/on` 才启用；未设置或设为 `0` 时，处理器最先返回 `explain_disabled`，不构造 Settings、不读取 key、不扣额度、不调用模型。前端对失败照旧整块静默隐藏。目前没有工具调用或自主 Agent。

**防护配置（P1）**：`.env.example` 提供 `EXPLAIN_RATE_PER_MINUTE`（默认 6，范围 1–10000）、`EXPLAIN_DAILY_LIMIT`（默认 100，1–1000000，扣费单位为真实模型尝试，包含验证失败后的重试）、`EXPLAIN_MAX_CONCURRENT`（默认 2，1–100）、`EXPLAIN_ALLOWED_ORIGINS`（逗号分隔精确 Origin）。限制都在**单进程内存**，重启清零、多 worker/多实例不共享；公网部署应在网关做全局限流或改用共享存储。来源检查使用实际 HTTP 头，不信任可伪造的 `X-Forwarded-*`；反向代理需保留原始 Host。无 Origin 的非浏览器请求不在来源检查拦截范围，所以不要直接裸露后端到公网。跨站浏览器请求一律拒绝，白名单只适用于同站跨源，不宣称开箱支持完全跨站部署。

**规则**
- **单轮、无状态**：不吃对话历史、不给模型工具；模型不许反过来调引擎"再算一遍"。
- **上下文只放解读需要的东西**：`your_car`（破百 / 整备质量 / `reference_total_cost_wan` 参考总价，纯电另加续航）、
  `best_match`（brand + car_name + 相似度百分数）、`gaps`（按 `|delta_pct|` 取前 2，差值为 0 的不给）、
  `price_gap`（售价带 / 带内与否）。**不给 Top2 / Top3 或原始 BOM 成本**，避免模型把它们也念一遍或认错口径。
- **数字校验**：抽出的每个数字必须命中 `EngineResult` / `MatchResult` 的数值集合（容差 `0.051`），
  只允许三类展示换算：元→万元、`mm` 维度→米、`similarity` / 权重 0~1→百分数；
  另外只放行服务端派生的 `reference_total_cost_wan = manufacturing_cost_wan + price_delta_cny / 10000`
  （`backend/verify.py::reference_total_cost_wan`，保留 2 位小数）这一项参考总价；其他运算结果仍不许出现。
  还放行结构数字（第 1~3 名、3 辆车、8 个维度）与车型名里的数字（Model 3 / 2027款 / 380TSI）。
- **动力形式分流**：非纯电用户车，文案禁止出现"电池""续航"，且上下文里直接剔掉这两维。
- **长度**：正文引导 70~110 汉字（最多 3 句），**硬上限 120 字**（去掉空白后的字符数）；超长重试 1 次，
  重试消息里带上"上一轮具体原因"，仍不合格则整段丢弃，不截断。
- **价格**：只有 `price_gap.inside_band=false` 才让模型说一句贵 / 便宜多少；落在成本带内就不提价格。
- **key 不进仓库**：`backend/main.py` 读 `.env`（已被 `.gitignore`），仓库只留 `.env.example`（默认 `EXPLAIN_ENABLED=0`）；日志不打 key。

### 3.10 展示层补充（P1，非契约）

以下都是**只影响显示**的口径，不新增引擎字段、不参与匹配排序；改它们不需要动第 3 节契约。

| 项 | 位置 | 口径 |
|---|---|---|
| 雷达图五轴 | `src/ui/result.js::RADAR_AXES` | 动力 `0–800 kW`、空间 `2400–3300 mm`（轴距）、续航 `0–1000 km`、成本 `0–50 万元`（越低分越高）、配置丰富度 `0–120`；归一化到 0–100 仅用于画图 |
| 雷达图取值 | 同上 | 用户车与真实车都从 `MatchResult.diffs` 取；用户车成本用价带中点 `(band_low+band_high)/2`，真实车用 `price_cny`；`missing` / 非纯电续航直接不给顶点 |
| 雷达图缺值 | 同上 | 真实车没有 `config_score`，该轴只有用户车有点；不补 0、不猜 |
| 参考总价 | `src/app.js::referenceTotalWan`（供数字卡与预算条共用） | `参考总价 = manufacturing_cost_wan + price_delta_cny/10000`，是 BOM + 选装口径，不是售价；超预算只标红 + 显示徽章，**不阻止**继续选（SPEC §4.3） |
| 三视图 | `src/render/car_views.js` | 正视补车宽 / 轮距 / 离地，俯视补车长 / 轴距 / 座椅布局；轴距、离地、溜背角、轮径仍只改形不改数（ARCH 3.2） |
| 懒人入口 | `src/ui/oneliner.js` + `src/app.js::applyOneline` | 本地关键词匹配，不联网、不调 LLM；只产出"想改的项"；落地后统一走 `syncIsEv`，预设被句内能源词覆盖时也按最终能源同步电池、归一排量/功率并清理互斥配置 |

## 4. 契约变更流程
| 变更类型 | 例子 | 要求 |
|---|---|---|
| 新增字段 | 引擎多输出一个 `seats` | 兼容，直接加；下游可忽略 |
| 改单位 | `range_cltc_km` 改成 miles | 破坏性：必须改本节 + Python + JS + 所有调用点 + 记入 HANDOFF |
| 改语义 | `price_delta_cny` 改成计入成本 | 破坏性：同上，并说明理由 |
| 删除字段 | 删掉 `manufacturing_cost_wan` | 破坏性：先确认没有下游在用 |

**每个板块启动时先核对本节**：发现代码和契约不一致，停下来报告，不许自己改代码迁就。

## 5. 技术约束

| 约束 | 值 |
|------|------|
| 前端 | 原生 JS ES Module，无框架 |
| 后端 | 板块 6 起有一个**可选**的同源 FastAPI（`backend/`）：托管 `index.html` + `/src` + `/data`，并提供 `/api/explain`。不用解读时 `python -m http.server` 仍能跑造车台与匹配卡片 |
| 计算频率 | 100ms 防抖 |
| 渲染帧率 | 60fps 目标 |
| LLM 调用 | 不在主链路，失败降级；数字全部走 `verify.py` 白名单 |
