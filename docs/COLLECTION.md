# 车辆数据采集与校验说明（板块 8 · 批次 01～03）

> 更新：2026-12-23。本文只描述采集专项，不改变 `docs/ARCH.md` 第 3 节的接口契约。
> 当前已完成三批采集，车辆库 127 台；仍在 100~150 台目标区间内。按用户 2026-12-23 决定，先用现有数据验证模型并优先上线，RAG 暂缓至后续迭代。

## 1. 当前状态

- `data/cars_library.csv`：15 → 27 → 42 → 127 台。批次 01 追加 12 行，批次 02 追加 15 行，批次 03 追加 85 行；每一批都只做尾部追加，已有行逐字节保持。
- 当前能源分布：`bev` 51、`hev` 11、`ice` 34、`phev` 19、`erev` 12，共 127 台、44 个 `brand` 字符串标签；五种能源类型均已覆盖。
- 批次 01：HEV 4、纯电 3（含 2 台 4.2~4.6m 的纯电候选）、高性能/跑车 3、小排量燃油 2。
- 批次 02：PHEV 8、EREV 7；由用户逐台确认后再采集。PHEV/EREV 的电池容量与续航统一记录 DCD 的电池电量及 CLTC **纯电**续航，不使用综合续航。
- 批次 03：按用户指定，以懂车帝全国零售量榜最新完整自然月（2026 年 11 月）前 100 名为选车范围。Top100 中 15 个车系已有库内配置，整系跳过；其余 85 个车系各有 1 个配置通过校验并入库。其中 3 个新增车系来自 Top100 内校验失败后的顺延位，故 Top100 实际覆盖 97 系，不宣称 100/100。
- 所有新增行的 `source_url` 都指向懂车帝对应车款配置页；`source_url` 的可访问性限制见 §5。
- `data/cars.csv`、引擎、匹配权重、已有 ARCH 契约均未改；本批交付经用户明确授权统一提交并推送。
- 当前总量 127 台，已进入 100~150 台目标区间。后续是否继续补充由用户决定；RAG 按用户决定暂缓至后续迭代。

## 2. 文件与可复跑流程

| 路径 | 作用 |
|---|---|
| `data/collection/manifest.csv` | 选车清单：候选、目标档位、来源、DCD 车系/车款 ID、出版状态 |
| `data/collection/raw/dcd/<candidate>/` | 公开配置接口原始 JSON、元信息、逐字段提取证据 |
| `data/collection/staging.csv` | 本批候选，15 列，与车辆库同表头（UTF-8 BOM） |
| `data/collection/staging_provenance.csv` | 每个候选行对应的原始响应文件、SHA-256、接口 URL 与映射备注；逐列取值规则在 `scripts/collection_common.py::extract_row` |
| `data/collection/reports/batch01_source_fields.csv` | 人工复核友好的原始字段摘录（万元、带单位原值）；不是入库表，也不替代原始 JSON |
| `data/collection/reports/batch02_source_fields.csv` | 批次 02 的 15 台原始字段摘录，含功率/电池/续航/座位原值及快照哈希 |
| `data/collection/rankings/` | 销量榜原始响应与哈希、Top100 库内/缺口清单、选款规则与失败/顺延报告 |
| `data/collection/reports/batch03_source_fields.csv` | 批次 03 的 85 台原始字段摘录，结构与批次 02 相同 |
| `data/collection/batches/batch_01/`、`batch_02/`、`batch_03/` | 每批冻结的 staging、provenance、校验报告及追加前库备份 |
| `data/collection/reports/` | 本批校验、发布、匹配差异的审计报告 |
| `scripts/collect_dcd.py` | 低频读取公开配置响应并保存原始证据（可断点续跑） |
| `scripts/build_staging.py` | 从快照按固定映射生成 staging，不猜缺失值 |
| `scripts/validate_collection.py` | 离线/在线校验；失败项会阻止发布 |
| `scripts/publish_collection.py` | 重验后仅追加已通过的整批，按 `--batch-id` 归档并核对旧行未变 |
| `scripts/test_validate_collection.py` | 校验器正/负例测试；两批归档资料都是测试输入 |
| `scripts/report_batch_match.py` | 用追加前库备份与当前库分别调用冻结的匹配函数，输出改前/改后、旧候选稳定性和新类型范围报告 |
| `scripts/sales_batch.py` | 销量榜盘点、逐车系限频抓取、按固定规则选款、追加 manifest；不写车辆库 |

每批实际执行顺序（批次 01 使用早期默认参数，批次 02 起显式指定批次）：

```powershell
$env:PYTHONUTF8 = '1'
python scripts/validate_collection.py
python scripts/validate_collection.py --online --delay 1.3 --report data/collection/batches/batch_02/validation_report.json
python scripts/publish_collection.py --batch-id batch_02 --delay 1.3
python scripts/validate.py
python scripts/export_match.py
python scripts/match.py
python scripts/test_validate_collection.py -v
```

发布脚本再次执行离线/在线校验后才追加；校验失败的设计行为是整批拒绝、不写库。成功后 staging/provenance 冻结到该批归档，manifest 中对应候选标记为 `published`，后续 `build_staging.py` 不再把已发布行当作新候选。
`--online` 使用默认 1.3 秒间隔并有超时控制，不并发抓取；被限制时应停止，换公开来源或等待。

批次 03 在其前面增加销量榜选车步骤；每一步都可断点续跑，已有完整快照时不会重复请求：

```powershell
python scripts/sales_batch.py inventory
python scripts/sales_batch.py collect --delay 1.3
# 如 Top100 内出现无法通过校验的车系，先抓后续名次，再由报告记录失败与补位
python scripts/sales_batch.py collect --tail-json dcd_rank_t11_n20_o100_raw.json --delay 1.3
python scripts/sales_batch.py select --tail-json dcd_rank_t11_n20_o100_raw.json --write-manifest
python scripts/build_staging.py --batch-id batch_03
```

第 1 步盘点已有车系时，本批用的 15 系中 8 系由已发布 manifest 的 DCD 车系 ID 直接识别；前 15 台早期人工行的 7 个车系用脚本内显式映射（品牌 + 精确车型，非模糊匹配）。原始盘点表为 `rankings/batch03_rank_top100_inventory.csv`，85 个新系逐个保存 DCD 完整配置响应，选择与拒绝原因在 `batch03_selection_report.json`。

## 3. 表头、单位与派生规则

实际表头（15 列，不新增或重排）：

`id, name, brand, year, energy_type, length_mm, width_mm, height_mm, wheelbase_mm, power_kw, battery_kwh, range_cltc_km, seats, price_cny, source_url`

| 列 | 规则 |
|---|---|
| `id` | `lib_` 加短名；批次 03 为 `lib_dcd_<车系ID>`，保证小写字母、数字、下划线且不重复 |
| `name`、`brand` | 使用 DCD 当前年款/配置全名，去掉与品牌重复的品牌展示前缀，保留车系、年款、配置 |
| `year` | 整数年款；不是上市年份的猜测 |
| `energy_type` | `bev/ice/hev/phev/erev` 五选一。DCD `纯电动→bev`、`油电混合→hev`、`插电式混合动力→phev`、`增程式→erev`；`汽油`及按既有口径归类的`48V轻混系统`→`ice`，原始燃料标签保留在证据中（本批 RS 6 即 48V 轻混，库内记 `ice`） |
| 尺寸/轴距/座位 | mm、mm、mm、mm、座，取整数字段 |
| `power_kw` | BEV/PHEV/EREV 取 DCD `total_electric_power`（驱动电机总功率）；ICE/HEV 取 `engine_max_power`（发动机最大功率）。没有把发动机功率和电机功率自行相加；PHEV 的发动机最大功率不混入该列 |
| `battery_kwh`、`range_cltc_km` | BEV/PHEV/EREV 必须有电池容量和 CLTC 续航；PHEV/EREV 统一取 DCD `battery_capacity` 与 `cltc_recharge_mileage`，即 **CLTC 纯电续航**，绝不回退到 `combined_cruising_range_cltc` 综合续航或 WLTC/NEDC。HEV/ICE 留空，不能填 0 |
| `price_cny` | 官方指导价整数元；DCD 万元值仅乘 10000，不取促销/现时优惠价 |
| `source_url` | `https://www.dongchedi.com/auto/params-carIds-<car_id>`，每条对应单一车款 ID |

不把未知值用“行业惯例”补齐；源字段为空则留空并报告，校验不通过则不发布。
三批发布行的原始响应均有完整目标字段；表内单位换算仅做“万元 → 元”、去单位等机械解析，未做物理估算。`total_electric_power` 原值可能带 `kW(Ps)`，只取前缀 kW 数值。

## 4. 来源与证据规则

1. 起始阶段按用户要求尝试车企官网/公开参数页；官网对首批候选字段覆盖不一或部分页面需要渲染。
2. 用户在阶段一进行中明确批准“优先直接走懂车帝官网公开车辆数据”。最终已发布批次的统一主数据源是懂车帝公开车款配置接口；此前官网快照仅留作探索证据，不混入已发布数值。
3. 用户已明确批准使用懂车帝公开配置接口，并确认默认按懂车帝给出的数据为准。来源标识仍是懂车帝第三方聚合口径，不宣称是车企官方证书；若后续遇到字段缺失、口径冲突或接口被限制，仍停止并报告，不静默补齐或合并。
4. `collect_dcd.py` 保存原始响应及请求 URL、时间、状态、SHA-256；不保存登录 cookie、签名密钥或请求头。阶段一所试用的临时站点脚本不进入发布链。
5. 原始快照是本地核对证据，不整页复制到 RAG；RAG 只使用验证后的结构化字段生成的文档和手写原理文档。
6. 限频、顺序请求、可断点续跑；不绕过登录、验证码或付费墙。遇到限制先停下报告。

DCD 响应可能带动态字段，所以再次请求得到的新响应 SHA 与旧快照会不同；本批的原始证据仍是已落盘快照，离线校验用快照 SHA 和逐字段提取复核，在线校验仅确认“该车款当前仍存在且关键字段仍一致”，不宣称响应文本逐字相同。

批次 03 的候选范围来源是 DCD 公开排名接口（`rank_data_type=11`、全国、2026-11、100 行），不是销量字段入库，也不声称是车企公告销量。用户批准“默认懂车帝数据准确”，故批次 03 直接以 DCD 完整配置响应为唯一数值依据，未再宣称有第二份独立车企官方来源。

## 5. 校验规则与边界说明

离线校验至少覆盖：

- UTF-8 BOM 下 15 列表头与契约精确一致；类型正确、整数/小数字符串规范；ID 格式合法。
- 合理数值范围：年款 2015~2030、长度 2000~6500mm、宽度 1400~2400mm、高度 900~2500mm、轴距 1800~3800mm、功率 40~2500kW、电池 15~300kWh、续航 50~2000km、价格 3 万~5000 万元、座位 4~7。
- `bev/phev/erev` 必须有规范数字的电池容量和 CLTC 续航；`ice/hev` 两列必须为空；能源枚举合法。PHEV/EREV 缺失任一列会被 `electric_required` 拒绝，不回退到综合续航。
- staging 内和追加前库中，`id` 不得重复；staging 的 `source_url` 指向与车款 ID 一致；同一批重复的 `name` 不允许。
- 原始快照哈希匹配；每列能追溯到 DCD 原字段；独立重抽的结果与 staging 逐列一致；原始能源、价格、动力字段符合映射。
- 复核者可先看对应批次的 `batch0*_source_fields.csv` 原始值，再对照该批归档的 staging 与 `raw/dcd/<candidate>/api_full_config.json`；`api_full_config.meta.json` 保存请求/响应元信息。
- 测试覆盖错表头、类型错、范围越界、纯电/PHEV/EREV 缺电池或续航、燃油/HEV 这两列有水、PHEV/EREV 电池或续航被改、非法能源、重复 id、错误 URL、快照被改等负例。
- 批次 03 的选款规则是“先取原始接口中年款最新的有效配置，再取其中指导价最高者”；有效性先通过同一套物理/字段校验。这里“有效”受现有合理范围约束，未为让 Top100 满覆盖而临时放宽边界。

在线校验：每行 `source_url` HTTP 200；公开配置接口 HTTP 200、业务状态成功、`car_id` 存在；接口当前返回的字段按同一映射重算后与 staging 逐列一致。DCD 响应含动态字段，不要求在线响应的原始字节哈希与本地快照相同；证据保存以首次落盘快照为准。
**限制说明**：本环境下 DCD 的 `params-carIds-*` 直接响应为 HTTP 200 但正文为空，真正返回配置数据的是同站公开配置接口；因此“URL 可打开”在这里的验证证据是“路由 200 + 同站公开接口返回该车款”，不是页面正文人工可读。此限制已写入报告，后续批次如用户要求必须观测到完整可读页面，应改用其他公开来源。

## 6. 批次 01 结果

### 入库

12 台全部通过离线/在线校验后追加；原 15 行内容保持。发布前后：

- 改前 SHA-256：`31158f099b3cfc761fae42ce9964f88dceed6ce2eb64416b9d5d540cce602209`
- 改后 SHA-256：`bea7ca50bdfba05bef98d66dbf843f5624b0864dea43570328ccabe9ae3ef7a5`

### 既有脚本回归

- `validate.py` 改前后均通过。
- `export_match.py` 改前后均成功：库从 15 行增至 27 行；非库字段完全一致，原 15 条导出记录完全相同，只追加 12 条。
- `match.py` 改前后均通过自检：6 组固定输入重复运行一致。
- 六个内部对照案例中，旧车与新库重算的原始 similarity 均稳定；新增候选会使排名变化，这是扩库的预期，不是分数漂移。

| 案例 | 改前 Top3（首项相似度） | 改后 Top3（首项相似度） |
|---|---|---|
| 紧凑纯电 A 级 | 铂智3X 0.9159、Model 3 0.8280、小米SU7 Pro 0.7479 | 铂智3X 0.9159、铂智3X 0.9085、smart精灵#1 0.8856 |
| HEV 目标 | 同类型无候选降级到同大类燃油候选 | 同类型 4 台可用，不再降级；亚洲龙 HEV 0.8898、CR-V HEV 0.8801、卡罗拉 HEV 0.8701 |

其余 4 个案例的 Top3 排名不变；完整逐项分数、scope 与旧分数稳定性见 `data/collection/reports/match_diff_report.json`。HEV 用例的改前/改后属于不同候选范围，不能直接比较相似度。

### 失败项与撤回项

- 原候选凯美瑞 HEV 因现售配置与目标版本不一致未采集，已在 manifest 标记撤回。
- 原候选 CR-V 两驱智逸版未在 DCD 当前列表找到对应年款，用户批准改用当前年款两驱风尚版后采集。
- 超跑原目标 Carrera S 在 DCD 当前列表无对应款，用户批准改用 2026 款 Carrera 3.0T 后采集。
- 首发 12 台没有“校验失败仍入库”的行；所有正式发布行均通过。前期来源字段不全的问题记录在 manifest/证据说明，没有用空值或编造值填库。

## 7. 批次 02 结果（PHEV / EREV）

### 采集与入库

- 用户先从接口候选中选定 15 台（PHEV 8、EREV 7），并批准校验通过后自动追加。多数价格落在 9~25 万，另保留高端 MPV 和高端 SUV；价格带为 9.09~30.99 万元。
- 唯一来源为懂车帝公开配置接口；逐台不可变快照在 `data/collection/raw/dcd/<candidate>/api_full_config.json`，原始字段摘录见 `reports/batch02_source_fields.csv`。
- PHEV 覆盖比亚迪秦 PLUS DM、宋 PLUS 新能源、吉利银河星舰 7、吉利银河星耀 8、长安启源 A05、哈弗猛龙新能源、红旗 H5 PHEV、广汽传祺向往 M8；EREV 覆盖理想 L6、AITO 问界 M7、零跑 C16、深蓝 S07、岚图 FREE、智己 LS6、北京 BJ40 增程。完整 ID、全名与年款见 `manifest.csv` 和归档 staging。
- PHEV/EREV 统一取官方配置接口的电池电量与 CLTC **纯电**续航：本批范围分别为 18.3~44.5kWh / 112~248km 与 38.9~66kWh / 252~450km；功率取驱动电机总功率。没有使用综合续航，也没有把发动机与电机功率相加。
- 两批之间已有 27 行未动，本批 15 行离线及在线校验全部通过（错误 0），追加后 42 行。改前 SHA-256：`bea7ca50…ef7a5`；改后：`6f84cab0…d3c8d`，完整哈希见发布记录。没有因校验失败而入库的行；也没有为了凑数补空缺字段。

### 校验与回归

- `validate_collection.py`：离线、在线均为 0 错误；在线请求间隔 1.3 秒。报告在 `batches/batch_02/validation_report.json`。
- `publish_collection.py --batch-id batch_02 --delay 1.3`：追加前再次通过在线校验，旧 27 行前缀逐字节不变；冻结本批 staging、provenance 和报告。
- `validate.py`、`export_match.py`、`match.py` 均成功；`match_data.json` 已重新导出为 42 款。`test_validate_collection.py -v` 的校验器正/负例测试通过，其中包括故意破坏 PHEV 电池容量、EREV 续航等拒绝用例。
- 真正改前/改后的匹配差异由 `report_batch_match.py` 以追加前库备份 27 行和当前 42 行分别调用冻结的 `match.py` 函数得出，审计文件为 `reports/match_diff_report_batch_02.json`。6 组原固定输入的整份结果逐字节相同。
- 新 PHEV 输入：改前同大类降级、仅有 7 台纯电候选；改后命中 `same_type/phev` 8 台、`degraded=false`，Top3 为秦 PLUS DM-i 220KM 超越型、长安启源 A05 145 领先型、红旗 H5 PHEV 170 超混 Pro 版。新 EREV 输入：改前同样降级到 `same_group` 纯电 7 台；改后命中 `same_type/erev` 7 台，Top3 为理想 L6 Ultra、智己 LS6 增程 66 Max、岚图 FREE+ 四驱乾崑版。新类型内候选与改前的纯电候选不是同一比较池，不将它们的相似度直接比较。
- 2026-12-23 的回归曾误把“导出前留档的旧 `match_data.json`”当作运行旧库的输入；已确认 `match.py` 读取当前 `cars_library.csv`，因此作废并删除那两份同名伪“改前”匹配日志，以上结论仅引用以旧库备份正式重算的 `match_diff_report_batch_02.json`。

## 8. 批次 03 结果（销量榜前 100 补缺）

### 选车、失败与补位

- 榜单：懂车帝全国零售量总榜，`rank_data_type=11`，最新完整自然月 2026-11；原响应 `rankings/dcd_rank_t11_n100_o0_raw.json`（SHA-256 `b942d925b78f3624a36582167d9a500141bf3ad28585c09e39e09a0883bd54c5`）。
- Top100 共 100 个车系：15 个已有库内配置（跳过，不替换旧行）、85 个新增。新增 85 中 82 个来自 Top100 缺口的合格配置，另 3 个来自 Top100 内失败后顺延的第 101～103 名。
- 失败的 3 个 Top100 车系分别是第 4 名五菱宏光 MINIEV（13 个配置均未通过）、第 29 名奔腾小马（10 个配置均未通过）、第 79 名熊猫（5 个配置均未通过）。原因均为现有功率合理下限 `40kW` 的 `range` 校验；未修改下限、未填造字段、未将这些车入库。
- 顺延补位 3 台：第 101 名比亚迪海狮 06DM（2026 款 DM-i 310 旗舰版，`lib_dcd_25399`）、第 102 名红旗 H5（2026 款 2.0T 自动旗领 Pro 版，`lib_dcd_6132`）、第 103 名宝马 X5（2026 款 xDrive40Li 尊享型 M 运动曜夜套装，`lib_dcd_5273`）。因此 Top100 覆盖 **97 系**，不把顺延误记为 Top100 内车系。
- 全部新增采用同一规则：在同车系原始 `car_info` 的有效配置中，先取最新年款，再取 `official_price` 最高者（同价按 `car_id` 较大者）。选择过程及每条失败/补位记录见 `rankings/batch03_selection_report.json`，原始逐台参数摘录见 `reports/batch03_source_fields.csv`。

### 入库统计与回归

- 批次新增 85 台：`bev 44 / hev 7 / ice 18 / phev 11 / erev 5`；总库从 42 → **127 台**，能源计数 `bev 51 / hev 11 / ice 34 / phev 19 / erev 12`，`brand` 字符串标签 44 个。新增车的指导价范围 7.38~74.80 万元，未写优惠价。
- 全部 85 行通过离线与在线校验（各 0 错误，错误分组检查通过），在线检查 85 行、请求间隔 1.3 秒；原始响应哈希和逐列映射均由 `validate_collection.py` 重算。失败项未入库。
- `publish_collection.py --batch-id batch_03 --delay 1.3` 追加前重验在线，旧 42 行逐字节不变，新 85 行与校验后的 staging 完全一致。改前库 SHA-256 `6f84cab0656856ea6f7a23b7461980164053e0436d858f0f3c6e127e05fd3c8d`；改后 `fbadd2aad9dbc43ebf032f1ec4956d6f507af89d3a1eed2c34a56e6d9db8f36e`。证据在 `batches/batch_03/` 与 `reports/publish_record_batch_03.json`。
- `validate.py`、`export_match.py`、`match.py` 全部成功；`data/match_data.json` 重导为 127 款；`test_validate_collection.py -v` 23 项测试通过（rc=0）。
- `report_batch_match.py` 用追加前 42 行备份与当前 127 行重算。6 个既有输入均重复运行一致；由于新增同类型候选，旧 Top3 成员和名次可合理变化，但旧库每个同范围候选的四位小数 similarity **全部保持**（分别核对 7、7、16、16、7、4 台，最大四舍五入差值 0），不是分数漂移。完整 `old_candidate_stability`、改前/改后 Top3 在 `reports/match_diff_report_batch_03.json`。
- 新 PHEV 输入由改前 8 台候选增到 19 台、`same_type/phev`、不降级；Top3 为大众 ID. ERA 5S 0.9397、比亚迪秦 PLUS DM 0.9286、比亚迪海狮 05DM 0.9163。新 EREV 输入由 7 台增到 12 台、`same_type/erev`、不降级；Top3 为理想 L6 0.9314、小米澎程 N70 0.9117、智己 LS6 0.8843。两新输入的旧候选排名变化是候选池扩大后的预期结果，相关性需看同旧候选分数和范围，而不能只看 Top1 是否同名。

## 9. 踩坑与后续

- DCD 搜索接口在本环境可能返回非 JSON/风控，车型 ID 只作为入口发现，最终以逐车系公开配置接口响应的 `car_id` 为准。
- 全量 JSON 嵌套很深，禁止直接打印；只提取匹配车辆的必要字段，避免输出巨大且误读。
- Windows 下直接跑既有脚本可能因 GBK 控制台无法编码 emoji；本专项只设置 `PYTHONUTF8=1` 后重跑，未修改封板脚本。
- `data/match_data.json` 是运行 `export_match.py` 后合法变化的生成物，不手改。
- 销量榜不等于所有车都在售；榜单是第三方的月度零售口径，只用它选候选，不能拿榜单销量当车辆参数或真实销量证书。榜单 API 分页的后续名次单独归档 `rankings/dcd_rank_t11_n20_o100_raw.json`；其中第 101～120 名均属于后续补位探测，仅 101～103 被采用，其余不进入库。
- 选款按最新有效年款+最高指导价，会偏向同车系高配，不代表最适合匹配引擎或最畅销的具体配置；这是用户批准的新增规则，后续批次如需按价格带/引擎拟合度选配置须另行确认。
- 当前总库 127 台已进入 100~150 目标区间；RAG 按用户决定暂缓——先验证现有数据/模型并优先上线，后续迭代再确认启动。RAG 与匹配库分开维护，涉及精确参数必须有已校验依据，计算继续走原引擎。后续新增采集仍需用户确认候选范围，并沿用来源限制、校验失败不放宽等规则。
