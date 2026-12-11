# car-sandbox 接续卡

> 用途：换会话/换模型时，读这一份就能接上。
> 产品规则见 `docs/SPEC.md`，架构与接口见 `docs/ARCH.md`。
> 更新规则：每个模块完成并提交后，同步更新本文件。

---

## 一、项目一句话

**造一辆你理想中的车，然后看看市面上哪辆车最像它。**

手机浏览器 H5。用户调 11 个参数 + 选配置造车，引擎实时算出
**破百 / 续航 / 制造成本**，再在真实车型库里找最像的 3 款，并说明差在哪。

**核心原则：LLM 管语言，代码管数字。数字只能来自引擎或数据文件。**

---

## 二、当前进度（代码基线 commit `1d0a818`；板块 6 改动在工作区，未提交）

| 阶段 | 内容 | 状态 |
|---|---|---|
| 骨架 | 目录 / .gitignore / SPEC / ARCH / options.yaml / validate.py | ✅ |
| Python 引擎 | simulate.py（质量、破百、能耗、续航、成本） | ✅ 已标定 |
| 标定 | calibrate.py + cars.csv（6 款真实车，3 电 3 油） | ✅ 第一版 |
| 评估 | evaluate.py（6 款车 18 项物理指标对比） | ✅ |
| 配置 effects | config_engine.py：39 项 110 选项接入引擎 | ✅ |
| 数据（板块 2） | cars.csv 补全 5 个 cd / 6 个 source_url / seats；新建 cars_library.csv 15 款 | ✅ |
| 接口契约 | docs/ARCH.md 第 3 节（输入/输出/match/URL/CSV/规则）+ 第 4 节变更流程 | ✅ 已确认 |
| 造车台（板块 4 + 4.5） | `index.html` + 6 步流程 + 4 预设 + 参数化侧视车图 + 进阶设置 + URL 状态 + JS 引擎（与 Python 逐项对齐） | ✅ 6 / 6 条验收已实跑 |
| 内核补排量（2026-12-12） | `engine_displacement_l` 接入：燃油/HEV 时 → 发动机整机质量（65 kg/L）+ 发动机 BOM（6500 元/L）；纯电无视该参数，排量 0 时结果与接入前逐位一致 | ✅ Python / JS 双端对齐，evaluate 基线未漂移 |
| 结果仪表 + 匹配卡片（板块 5） | `src/match/match.js`（match.py 的 JS 翻译）+ `src/ui/result.js`（仪表 + Top3 卡片）+ `scripts/export_match.py` → `data/match_data.json` | ✅ 7 / 7 条验收已实跑 |
| 匹配（板块 3） | `scripts/match.py` + `data/match_weights.yaml`：8 维加权欧氏距离 → Top3 + 结构化差异 JSON | ✅ 15 款跑通（40 款待补数据） |
| LLM 解读（板块 6） | `backend/{main,prompt,verify}.py` + `src/ui/explain.js` + `.env.example`：结构化差异 → DeepSeek 一段话 → 数字白名单校验 | ✅ 7 / 7 条验收已实跑（含 ③④⑦ 降级） |
| P1 LLM 其余 | RAG / 部署期 prompt 调优 | ❌ 0%（本板块只用单轮无状态调用） |
| 部署 | GitHub Pages / 博客 | ❌ 0% |

**一句话**：P0 全链路已通——拖参数 → 引擎算三个数 → 匹配库找最像的 3 辆真车 → 逐项说差在哪 → 卡片下方一段人话解读（数字全部回查过引擎输出）。
下一步是板块 7（部署），以及补 3.8 之后的收尾：真实 key 下的文案质量、排量对账（见已知问题 18）。

---

## 三、技术决策（已定，不要重复讨论）

| 决策 | 原因 |
|---|---|
| **只输出制造成本，不推导售价** | 售价由品牌溢价/渠道决定，与成本无稳定关系。拟合出毛利率 1.071、单车型误差 22.8%，假设已证伪 |
| 成本标注"BOM 估算"，售价只展示真实数据 | 数字必须口径清晰，不能把模型值和真实值混在一起 |
| **匹配用售价、验证用成本** | 售价是用户语言。但售价是唯一"模型算不准 + 真实车混入品牌溢价"的维度，所以用"成本→售价带 [成本, 成本×1.55]"表达不确定性，并降权 0.5；模型精度评估仍用成本 |
| 质量模型锁 `mass_b=6.0`、`mass_c=0.8`，只拟合 `a`、`d` | 6 个样本拟合 4 个参数会过拟合，全放开会得到 `mass_b=1.17kg/kWh`、`mass_d=-1760kg` 这种物理不可能值 |
| 燃油车走独立分支 | 起步系数、传动效率与纯电完全不同，不能用同一套参数 |
| 不引入 scipy | Python 3.14 可能无对应 wheel；网格搜索够用 |
| 配置 effects 一律"相对默认配置"取增量 | 默认值只是界面初始状态；这样全默认 = 零增量，不会污染已标定的常数和 evaluate.py 结果 |
| `price_delta` 不进 BOM 成本 | 它是选装价格不是制造成本；成本只受重量/功率/电池单价影响 |
| 体验型配置只改选装价差，不参与物理计算 | 大屏/冰箱/氛围灯等小件质量合计≤33kg，在评估噪声内。已清零 10 项物理键（座舱 8 + 座椅材质 + 零重力），只留 `price_delta` + `config_score`；座椅布局（±80kg）、轮毂、尾翼因真实质量/风阻保留 |
| 变速箱归性能组，保留 `weight_delta` | 重量与换挡逻辑确实影响性能；换挡逻辑待内核新增维度（见已知问题 11） |
| 不用框架、不用构建工具 | 原生 JS + ES Module |

---

## 四、标定结果（第一版，6 款车）

| 常数 | 值 | 拟合误差 |
|---|---|---|
| `mass_a` / `mass_d` | 0.023433 / 1090.8 kg | 8.3% |
| `mass_b` / `mass_c` | 6.0 kg/kWh / 0.8 kg/kW（锁定） | — |
| `cltc_drive_cycle_factor` | 0.971 | 3.8% |
| `equivalent_launch_g`（纯电） | 0.588 | 6.8% |
| `equivalent_launch_g_ice`（燃油） | 0.419 | 12.8% |

**注意**：`cltc_drive_cycle_factor` 早期被拍成 1.5，真实拟合值是 0.971。
说明 CLTC 台架值接近等速巡航能耗；真实使用需再乘 1.4~1.6。

---

## 五、已知问题（下次不要重复踩）

1. **Model 3 质量 +15.7%**：样本里最小的车，体积系数被大车拉偏，需要更多小型车样本
2. **c200l 破百 -19.1%**：小功率燃油车，起步模型过粗（统一 0.419g 不适用慢车）
3. **5 款车缺风阻系数**：评估时用 0.25 占位，破百和续航误差里含"数据缺失型误差"
4. **zeekr007 的 370kW 与"后驱"矛盾**：极氪 007 后驱版是 310kW。若数据有误会导致该车成本算到 25.7 万 > 售价 22.4 万
5. **燃油车质量系统性偏低**（-3.9% ~ -14.1%）：发动机+变速箱按 0.8kg/kW 算太轻
6. **全部 6 款车缺 `source_url`**：数据来自懂车帝，链接未记录，暂不影响计算
7. **配置 effects 用"相对默认配置"口径**：options.yaml 里的 `weight_delta`（纯电 +200 / 燃油 +150）
   看起来是相对"无动力总成"的绝对值，但 base_mass 里已经含电池和电机质量，直接叠加会重复计算、
   并污染已标定的精度。因此 config_engine 一律按"选中值 − 默认值"给增量，全默认时增量为 0。
   后果：前端若允许纯电↔燃油切换，必须同时把 `battery_kwh` 归零，否则电池质量会被算两次
8. **配置价差不是成本**：`price_delta` 聚合为"配置价差"单独展示，不计入 BOM 成本；
   `price_per_kwh` 也是相对默认 LFP 的差值（默认 LFP 仍走引擎基价 500 元/kWh）
9. **HEV 的 effects 全是估算值**：+230kg / 8000 元 / 6 分，取燃油与插混之间，没有真实车标定。
   将来接入 HEV 真实车后必须重标这三项
10. **售价带系数 1.55 只来自 6 款车**：溢价率 7%~52%，样本太小。样本扩大后要重算；
    zeekr007 溢价为负（-15%），本身就说明该车数据可疑（见第 4 条）
11. **变速箱换挡逻辑未建模**：`transmission` 目前只有 `weight_delta`（AT 30 / DCT 20），
    引擎只有一个 `eta_transmission=0.97` 常数，没有换挡时间/速比维度。
    要让 DCT/CVT 真正影响破百，必须在板块 1 新增维度并重跑 calibrate + evaluate，不能只塞 yaml
12. **`source_url` 是懂车帝「车系参数页」，不保证默认选中本行版本**：实测
    `params-carIds-x-3762` 打开后默认是「2027款 后轮驱动版 62.5kWh/194kW/23.55万」，
    与本行「长续航后轮驱动版 78.4kWh/225kW/25.95万」不符。6 款标定车的链接需逐台核到具体车款
13. **库里 12 款新车只服务匹配，未进标定集**：进标定集会改变全局常数并让 13/15 基线失效，
    必须先补 `cd`（11 款缺）和 `0-100`（7 款缺）再重跑 calibrate + evaluate
14. **库中 model3 / su7pro / zeekr007 与标定集重复**：改任一处数值必须两处同步，
    否则匹配和评估会各说各话。将来若把 15 款扩到 40 款，考虑用脚本从 cars.csv 生成这 3 行
15. **库里缺 4.2~4.6 米 / 14~18 万纯电**：紧凑纯电输入（4600/2750/150kW）当前 Top1 落到卡罗拉，
    原因是库里 4 款纯电全是 B 级起步（bZ3 轴距 2880），而卡罗拉在 6 个可比维度上全部更近（轴距 2750 完全相同）。
    **这不是权重能修的**：无论怎么调 `match_weights.yaml`，bZ3 都无法反超（见板块 3 交接卡结果）。
    补库时优先补这一档，补完该案例的 Top1 自然会变
16. **`data/options.json` / `data/match_data.json` 都是生成物，不是数据源**：前者由 `scripts/export_options.py`
    从 `data/options.yaml` 导出，后者由 `scripts/export_match.py` 从 `match_weights.yaml` + `cars_library.csv` 导出；
    前端只读 JSON（浏览器没有 YAML / CSV 解析器，而本项目不引构建工具与第三方库）。
    **改了源文件必须重跑对应脚本**，否则前端仍读旧数据——且不会报错，属静默不一致。
    同理，新增配置项必须同时加进 `export_options.py` 里的 `TIER_P0/P1/P2` 清单（SPEC §9.4 的档位），
    新增匹配维度必须同时在 `export_match.py` 的 `DIM_LABELS` 里给中文名，否则脚本直接报错退出
17. **燃油车破百被起步抓地上限锁死**：`equivalent_launch_g_ice=0.419` 让 200 kW 的燃油车在
    整个速域都由 `F_max = g·m·g` 封顶，走的是"加速度与质量无关"的抓地力受限区间。
    所以燃油车的破百对功率、排量、质量都不敏感（200 kW 与 450 kW 都是 7.1 s 左右），
    排量接入后只体现在**整备质量**与**制造成本**两个数上。若要燃油破百对动力敏感，
    得回内核把 `launch_g_ice` 或 `f_max` 的建模方式改掉（属板块 1 变更，需重跑 calibrate）
18. **排量对账仍未修**：`match.py::_run_engine` 没把 `engine_displacement_l` 传给 `simulate()`，
    所以燃油车 `match.py --input` 的 EngineResult 与前端算出的整备质量 / 成本不一致。
    属板块 3 变更（本板块冻结 `scripts/*`，没动）；对账时要么传现成的 `engine_result`，要么单独开板块 3 补这一行
19. **解读只能经 uvicorn 访问**：用 `python -m http.server` 打开页面时 `/api/explain` 是 404，
    前端按降级处理（整块隐藏 + 控制台一条 warn），三张卡片与三个数字不受影响。要看到解读必须
    `uvicorn backend.main:app --port 8000`
20. **`verify.py` 的白名单口径（刻意放宽的三处，别当成漏洞）**：
    ① 容差 `0.051`，覆盖"92.94 → 92.9"这种展示取整；
    ② 额外放行结构数字（第 1~3 名、3 辆车、8 个维度）与**车型名里的数字**（Model 3 / 2027款 / 380TSI）——
    它们不是引擎数据，但模型点名车型时必然出现；
    ③ 只做三类换算：元→万元、`mm` 维度→米、`similarity`/权重 0~1→百分数。
    除此之外的数字一律回查 EngineResult / MatchResult，查不到就整段丢弃
21. **同源静态托管只挂了 `index.html` + `/src` + `/data`**，没有整目录托管仓库根：
    `StaticFiles(directory=仓库根)` 会让 `/.env` 可被直接下载。将来新增静态目录必须回 `backend/main.py` 加挂载
22. **真实模型已验**：填真实 DeepSeek key 后复跑，纯电连跑 3 次全部 200（103 / 106 / 106 字，数字全命中），
    燃油 1 次 200（68 字，无"电池/续航"）。第一次真跑时暴露过问题：模型按 60~120 字写会写到 138~150 字，
    重试仍超 → 整段丢弃。已把系统约束收紧到"70~110 个汉字、最多 3 句"并把**上一轮不合格原因**塞进重试消息，
    现在稳定落在 100 字上下。以后若换模型（`deepseek-reasoner` 等）需重跑一次 ①，仍超长就继续调 prompt，不许放宽校验
23. **120 字是硬上限**，按去掉空白后的字符数计；模型超长会重试一次，仍超长就整段不显示
    （宁可没有解读，也不截断成半句或标注"约 120 字"）
24. **品牌会被念两遍**：匹配库的 `car_name` 自带品牌（`特斯拉 Model 3 2027款 …`），卡片渲染 brand + car_name，
    于是卡片固定出现"特斯拉 特斯拉 Model 3"；文案是否重复取决于模型（实测 3 次里有 1 次跟着卡片重复）。
    属板块 2/3 的数据口径（改库要重跑 `export_match.py`），本板块按"模型照抄卡面"处理，没有在前端去重

---

## 六、当前所在位置

**已完成：板块 0（契约）、板块 1（内核）、板块 2（数据）、板块 3（匹配）、板块 4（造车台）、板块 4.5（步进式 + 侧视车图）、板块 5（结果仪表 + 匹配卡片）、板块 6（LLM 解读）。**
**下一步：板块 7（部署：Pages + 后端托管 + 博客）—— 交接卡待写。**
契约写在 `docs/ARCH.md` 第 3 节，是全项目唯一的数据格式约定；板块 2 起所有产出必须对上它。
板块全图见第七节，不要在别处维护第二份路线图。

### 板块 2 交接卡（已完成，留档）

- **目标**：补齐 6 款标定车的空值 + 新建 15 款匹配库
- **产物**：`data/cars.csv`（仍是 6 行）、`data/cars_library.csv`（15 行）
- **必做**：5 个风阻、6 个 `source_url`、`seats`（6 款都是 5 座）、zeekr007 功率核对、新建 15 款库
- **禁止**：往 `cars.csv` 加行；改 `simulate.py` 的公式与标定常数；编造查不到的数据
- **验收**：`evaluate.py` 数据检查全通过且仍是 6 款、误差不退化；新库 15 行必填无空、每行有 `source_url`
- **数据纪律**：查不到留空，宁缺毋假；每行必须能点开 `source_url` 自证
- **结果**：数据检查 0 问题；`cars_library.csv` 15 行（4 纯电 + 11 燃油），必填无空

### 板块 3 交接卡（已完成，留档）

- **目标**：用户车 → 匹配库 Top3，输出结构化差异，不出文案
- **产物**：`scripts/match.py` + 权重/基准区间配置（建议 `data/match_weights.yaml`）+ 差异 JSON（对 ARCH 3.4 `MatchResult`）
- **依赖**：板块 0（ARCH 3.4/3.5 契约）、板块 2（15 款库已就绪）
- **硬约定**（本会话已定的口径，别改）：
  1. 8 维加权欧氏距离，**售价维度权重 = 其他维度的 0.5 倍**（抵消品牌溢价）
  2. 非纯电车型的 `battery_kwh` / `range_cltc_km` **不参与**计算，不按 0 处理
  3. 权重与归一化区间写在配置里，**不写死在代码**；归一化用**固定基准区间**，不用库内 min/max（否则库扩到 100+ 时相似度整体漂移）
  4. `match.py` 只读数据，**不改** `simulate.py` / `cars.csv` / `cars_library.csv`
- **验收**：同一输入两次运行结果完全一致；差异是结构化字段（维度、双方值、差值、是否达标）；库从 15 扩到 40 后，5 组固定输入的 Top3 不出现“原第一名掉出前三”
- **库的扩张节奏**：15 款跑通 → 40 款（P0 验收线，≥10 品牌）→ 100+ 款（P1，纯数据工作，不动代码）
- **数据纪律**：新车只进 `cars_library.csv`；15 列必填无空；纯电必须有电池+续航，非纯电留空；每行一个能点开的 `source_url`
- **结果**（commit `a2971ba`）：8 维加权欧氏距离跑通，5 组固定输入两次运行输出哈希一致；库从 15 复制到 45 后对原车型相似度逐位不变（固定基准区间生效）；`evaluate.py` 基线不变；三个禁改文件零改动
  - 权重：性能 0.4 / 空间 0.3 / 经济 0.3；售价降权 0.5 后再归一化 → 实际 performance 0.421 / space 0.316 / economy 0.263
  - `diffs` 每条含 `metric / user / car / delta / delta_pct / unit / weight / missing / within_tolerance`；售价项另带 `band_low / band_high`（`user` 为 null）
  - 非纯电候选缺电池/续航两维 → 按剩余维度重新归一化，动力权重由 0.421 抬到 0.533（见已知问题 15）
  - 契约同步：`ARCH.md` 3.5 已补 `within_tolerance` 定义（阈值 15%，与 `evaluate.py` 同口径），
    并把示例里 `dimension_order` 误写的 `manufacturing_cost_cny` 修正为 `price_cny`（成本不参与匹配距离）

### 板块 4 交接卡（新会话照此执行）

- **目标**：造车台落地页——11 个滑块 + 配置卡片 → 实时算出破百 / 续航 / 制造成本；状态写进 URL，刷新还原
- **产物**：`index.html` + `src/`（engine / state / app / styles）+ `scripts/export_options.py` 与其生成物 `data/options.json`（前端读配置用，源仍是 `options.yaml`）
- **依赖**：板块 0（ARCH 3.2 输入 / 3.3 输出 / 3.4 配置 / 3.6 URL / 3.8 约束）、板块 1（`simulate.py` + `config_engine.py` 的公式与口径）
- **硬约定**（本会话已定的口径，别改）：
  1. JS 引擎是 `simulate.py` / `config_engine.py` 的**翻译**，常数与取整口径逐项对齐，不许"顺手调参"
  2. 配置增量一律"相对全默认"，全默认 = 零增量（与 `config_engine` 同口径，避免污染标定基线）
  3. `is_ev` 由 `energy_type` 映射（bev/erev/phev→true，ice/hev→false）；切到燃油车必须把电池归零，否则电池质量被算两次（已知问题 7）
  4. 引擎当前**未接入**的 5 个滑块（轴距 / 离地间隙 / 溜背角 / 轮径 / 排量）照常渲染，但必须标注"不影响结果"，不得假装有反馈（ARCH 3.2 ⏳）
  5. URL 严格按 ARCH 3.6：只写与默认值不同的项，顺序 `len/wid/hgt/wb/gc/angle/wheel/batt/kw/cd/ev/cfg/disp`，数字 ≤2 位小数；未知项忽略并 `console.warn`
  6. 计算防抖 100ms；配置非法（requires/conflicts）→ 黄色警示条 + 不显示性能数字（ARCH 3.8）
- **验收**：拖滑块三个数字实时变；刷新 / 直接开链接还原同一台车；控制台无报错
- **禁止**：改 `scripts/simulate.py`、`scripts/config_engine.py`、`data/*.csv`；不做 SVG 车图与匹配卡片（板块 5）；不接 LLM；不引框架与构建工具
- **结果**（commit `06f9b73`）：`index.html` + `src/{engine,state,app,styles}` + `scripts/export_options.py` → `data/options.json`（39 项 / 110 选项）
  - JS 引擎与 Python 逐项对齐：7 组固定输入（含燃油 / 插混 / 性能取向 / 经济取向）7 项物理量全部一致，
    浏览器实际显示的 5.32s/700km/21.1万、5.03s/627km/22.9万、5.61s/1078km/24.8万 均与 `simulate.py` 同输入结果相同
  - URL 往返：`?len=4720&wid=1848&hgt=1442&batt=78.4&kw=225&cfg=…&disp=2` 编解码一致，全默认不产生任何参数；`disp` 按 ARCH 3.6 排在 `cfg` 之后
  - 三条验收实跑：拖车长 → 5.27s/718km/20.9万；再拖电池 130 → 5.61s/1078km/24.8万；F5 后滑块位置与三个数字全部还原；控制台全程无 error
  - 冲突（双电机四驱 + 扭力梁）→ 黄条报两条冲突、三个数字变 `—`；`energy_type=ice` → 续航显示"不适用"、电池滑块禁用并归零

### 板块 4.5 交接卡（新会话照此执行）

**为什么有这一张卡**：板块 4 把 44 个决定一次性平铺，手机要滚 5~6 屏，没有节奏。改成步进式，车图常驻中间。

- **目标**：造车台改为「车图在中间 + 下方每次只出 1~3 个决定 + 点『确定』进下一组」；每步车形与数字同步变
- **产物**：改写 `index.html` / `src/app.js` / `src/styles.css`；新增 `src/ui/steps.js`（步骤定义）、`src/render/car_svg.js`（参数化侧视车图）、`src/data/presets.js`（4 个预设）
- **不改**：`src/engine/*`、`src/state/*`、`scripts/*`、`data/*` —— 本卡是纯呈现层改造，物理与契约一个字不动
- **硬约定**（2026-12-12 已与用户拍板，勿再改）：
  1. **6 步 + 第 0 步预设**：①尺寸（长/宽/高）②姿态（轴距/离地间隙/溜背角/轮径）③动力（能源类型/驱动形式/电机功率）④电池（化学体系/容量/电压平台）⑤底盘（后悬架/弹性元件/制动）⑥智驾（方案/激光雷达/能力等级）；剩余 14 项（前悬/减振/调校/进气/座椅/音响/外观等）全部收进末尾「进阶设置」折叠区，默认值给好
  2. **「确定」只翻页，不锁定**：参数即时生效；步骤条可点回任意已过步骤改，改完继续前进
  3. **姿态 4 项只改车图、不改数字**：轴距/离地间隙/溜背角/轮径引擎未接入（ARCH 3.2 ⏳），形态映射是真实几何，不算假装；**禁止**给它们编造数字反馈
  4. **P1 体验型 16 项不进主流步骤**，只留在「进阶设置」
  5. **第 0 步预设 4 个**（家用舒适/性能玩家/极简通勤/奶爸车，SPEC §9.6 + §19 决策 7）：选中即预填 11 参数 + 配置，之后每步只改用户想改的；预设值必须是 options.yaml 里真实存在的 choice id，不许编
  6. **步骤状态不进 URL**（ARCH 3.6 无 step 键，不改契约）：刷新回第 1 步，参数与配置全部保留
  7. **条件步骤**：`energy_type` 为 ice/hev 时电池步换成「发动机」步（形式/进气/排量），纯电类时反过来；不出现的步骤不计入总步数
  8. **车图按 SPEC §19 决策 9「参数化 2D 三视图」的路线，本卡先做侧视**：正/俯视留给后续；几何必须由 11 参数真实推出，不许写死坐标
- **验收**：①第 0 步选「性能玩家」→ 车图与三卡数字同时变；②尺寸步拖车长 → 车图长度与数字同步变；③姿态步拖离地间隙 → 只有车图变、数字不变；④回退改值再前进，值不丢；⑤刷新后回第 1 步、参数与配置全保留；⑥控制台无错
- **禁止**：改 `scripts/`、`data/*.csv`、`src/engine/`、`src/state/`；不引框架与构建工具；不做匹配卡片（板块 5）；不接 LLM
- **验证方式**：`python -m http.server 8000` + 浏览器实跑（file:// 打不开 fetch）；数值仍以 `python scripts/simulate.py` 为基准核对
- **结果**（commit `59b3002`）：改写 `index.html` / `src/app.js` / `src/styles.css`，新增 `src/ui/steps.js`（步骤表）、`src/render/car_svg.js`（11 参数 → 侧视轮廓）、`src/data/presets.js`（4 预设）；`src/engine/*`、`src/state/*`、`scripts/*`、`data/*` 零改动
  - 6 / 6 条验收实跑：
    ① 选「性能玩家」→ 4.97s / 725km / 30.4 万 / 2615kg，与 `simulate.py` 同输入逐位一致，车形变长变低
    ② 尺寸步拖车长到 5300 → 5.35s / 688km / 21.3 万（Python 同值），车图同步拉长
    ③ 姿态步拖离地间隙 150 → 245 → 车身下沿 y 291.3 → 273.1，三个数字保持 5.32 / 700 / 21.1 不动
    ④ 前进到姿态步再退回尺寸步，车长仍是 5300
    ⑤ 刷新后回到 2/7「尺寸」，`?len=5300&wb=3100&gc=245` 全保留
    ⑥ 控制台只有导航中止的 `net::ERR_ABORTED` 与编辑器内部 warn，无应用报错
  - 与卡片文字的两处取舍（照更具体的条款执行）：
    - 「进气」按约定 7 放进发动机条件步（约定 1 写的是收进进阶设置）；脚本已校验步骤 + 进阶设置无漏项、无重复
    - 切燃油时自动清掉电池专属配置（化学体系 / 电压平台 / 品牌），否则 `energy_type=ice` 的 conflicts 会让页面一进来就报非法、三个数字全变 `—`；切回纯电自动还原原选择
  - 进阶设置项数随动力类型变：纯电 21 项、燃油 20 项；纯电用「电池」步、燃油用「发动机」步，总步数恒为 7（第 0 步预设 + 6 步）
  - 刷新落点：链接无参数 → 停在第 0 步预设；链接带参数（别人分享的车）→ 停在第 1 步且步骤条全放开，不逼用户重选预设
  - 顺带修掉一个隐患：`H`（车身高度）最初按 `roofTop - bodyBottom` 算成负数，导致整个轮廓上下颠倒，已改为正值

### 板块 5 交接卡（新会话照此执行）

**为什么有这一张卡**：板块 4.5 之后用户已经能造出一台车、看到三个数字，但页面只回答"我的车多快/多远/多贵"，还没回答"我这台车最像市面上哪三辆真车、差在哪"。本卡只做这件事，车图已在 4.5 完成，别再动车图。

- **目标**：造车台跑出三个数字后，出现结果仪表 + 匹配卡片 Top3 —— 每张卡片给相似度、品牌与车型、逐维差异（差多少、算不算达标）；全部数字来自 MatchResult，前端不自算、不自创
- **产物（预计）**：
  - 改写 `index.html`（结果区容器）、`src/app.js`（`compute()` 之后接匹配）、`src/styles.css`
  - 新增 `src/ui/result.js`：MatchResult → DOM 的纯渲染函数（仪表 + 卡片）
  - 新增匹配数据通道（方案见下方「开放决策」）：`src/match/match.js` + `scripts/export_match.py` → `data/match_data.json`
- **依赖**：板块 0（ARCH 3.5 `MatchResult`：`similarity` / `diffs` / `within_tolerance` / `dimension_order` / `weights_used`）、板块 3（`scripts/match.py` + `data/match_weights.yaml`）、板块 4.5（现有步进式 UI 与 `compute()` 落点）
- **不改**：`src/engine/*`、`src/state/*`、`src/render/car_svg.js`、`src/ui/steps.js`、`src/data/presets.js` —— 物理、契约、步骤表、车图一个字不动

**开放决策（需用户拍板，先定这一条再动手）**：浏览器里怎么拿到 MatchResult？

1. **把 `match.py` 移植成 JS（推荐）**：`src/match/match.js` 复刻 `compute_dim_weights` / `build_user_vector` / `_price_band` / `_z_value` / `_build_diffs` 与排序；权重、归一化区间、维度中文名从新增的 `data/match_data.json` 读 —— 由 `scripts/export_match.py` 从 `match_weights.yaml` + `cars_library.csv` 导出（浏览器没有 YAML 解析器，本项目不引第三方库；`data/options.json` 已有同样的先例，见已知问题 16）。滑块一动匹配即时重算，和现在三个数字的实时性一致。代价是又多一份双实现，必须逐位对账。
2. **预生成静态 JSON**：`python scripts/match.py --input in.json` 只能对固定几组输入出结果，滑块一动就没有新结果 —— **不推荐**，除非本轮只想先看视觉稿、把匹配数据留空壳。

建议走 1，对账办法直接复用板块 4 的经验：`match.py` 的 5 组 `DEMO_INPUTS` + 当前架构默认车，`--input in.json` 的输出与 JS 输出逐字段比。

- **硬约定**（本会话已定的口径，别改）：
  1. **只按 `similarity` 排序**：前端不重算距离、不重排、不截断（ARCH 3.5 明确规定规则在 `match.py` 里）
  2. **`missing: true` 的维度照实显示「无此数据」**，不得显示 0、不得算达标；非纯电车的 `battery_kwh` / `range_cltc_km` 是整项不出现，不是显示 0（ARCH 3.5）
  3. **`within_tolerance` 只表达"差得算不算多"**（|Δ%| ≤ 15）：`true` 用利好绿、`false` 用利空红、`null` 走中性灰；**不得**用它排序、改相似度或改卡片顺序
  4. **售价维度**：`user` 为 `null`，展示价带 `band_low` ~ `band_high`，不得编一个单点售价；"带内即达标"来自 `delta_pct = 0`
  5. **文案不许硬编码**：车型名 / 品牌来自 `car_name` / `brand`；维度中文名与单位来自 `data/match_data.json` 的 `dimensions`，不在 JS 里写死映射表
  6. **不显示引擎没算的数**：卡片里只出现 `diffs` 给的 8 个维度，不要顺手加"油耗""零百""保值率"等库里没有的列
  7. **三档权重如实展示** `weights_used`：售价降权 + 重新归一化后是 0.421 / 0.316 / 0.263 这类数，不是 0.4 / 0.3 / 0.3，不许取整成"好看"的数
  8. **不新增 URL 键**（ARCH 3.6 里没有匹配相关键）：刷新用同一台车 + 同一个库重算即可，`match.py` 是纯函数，结果自然一致
  9. **视觉沿用现有口径**：墨黑 `#111318` / 卡片 `#1a1d24` / 电光蓝 `#2A6BFF` 只用于焦点；绿 `#2FBF71` / 红 `#FF5C5C` 只用于达标对比；手机优先，卡片纵向单列不横滑
  10. **不替用户下结论**：价差只说"你的成本带 vs 它的指导价"，不写"你贵了 X 万""这台车不值"之类判断
- **验收**：
  ① 走完 7 步 → 出现 3 张卡片，顺序与 `python scripts/match.py --input` 同输入完全一致；
  ② 每张卡片的差异行与 MatchResult 的 `diffs` 逐项对得上（维度、双方值、差值、是否达标、先后顺序）；
  ③ 燃油车（`energy_type=ice`）→ 电池 / 续航两项不出现在任何卡片里，也不是 0；
  ④ 改一个滑块（如车长 4700 → 5000）→ 相似度与卡片跟着变，且与重跑 `match.py` 的结果一致；
  ⑤ 刷新页面 / 打开分享链接 → 同一台车、同一组卡片；
  ⑥ 库里缺数据的车（`missing`）显示「无此数据」而非 0，且不标红"未达标"；
  ⑦ 控制台无报错
- **禁止**：改 `scripts/match.py`、`scripts/simulate.py`、`data/cars_library.csv`、`data/match_weights.yaml`（对不上就回板块 3 提需求，不在前端打补丁）；改 `src/engine/*`、`src/state/*`；引框架与构建工具；不接 LLM 生成文案（板块 6 才做）；在 JS 里手写 YAML 解析器或引第三方 CSV 库
- **验证方式**：
  - 先跑 `python scripts/match.py`（5 组固定输入 Top3 + 可复现性断言），确认基线没漂
  - JS 对账：把 5 组 `DEMO_INPUTS` + 架构默认车写成 `in.json`，`python scripts/match.py --input in.json` 与浏览器同一台车的输出逐字段比
  - `python -m http.server 8000` + 浏览器实跑（`file://` 打不开 fetch）
  - 改了 `match_weights.yaml` 必须重跑 `scripts/export_match.py`，否则前端仍读旧权重且**不报错**（同已知问题 16 的静默不一致）
- **结果**（本次会话，实测记录；代码提交 `e9c91bd`，文档提交 `eecb905`）：
  - 产物：`scripts/export_match.py` → `data/match_data.json`（8 维 + 展示中文名 + 三档中文名 + 15 款库）；
    `src/match/match.js`（`computeDimWeights` / `buildUserVector` / `priceBand` / `zValue` / `buildDiffs` / `match` 全套翻译）；
    `src/ui/result.js`（Top1 半圆相似度仪表 + 三档权重 + 3 张卡片）；`index.html` / `src/app.js` / `src/styles.css` 接线
  - 7 / 7 条验收实跑：
    ① 默认车 → 特斯拉 Model 3 92.9% / 大众 CC 92.5% / 大众 迈腾 92.5%，与 `match.py` 同输入逐字段一致
    ② 卡片差异行严格按 `diffs` 顺序渲染；实测第 1 名 8 行与 MatchResult 逐项对上（如 `?len=5300` 第 1 名指导价
       `+1.97 万（+10.2%）`、价带 `21.26 万 – 32.95 万`、它 `19.29 万`，与 JSON 的 19708 / +10.2% / 212608~329542 / 192900 同源）
    ③ `?cfg=energy_type:ice` → 三张卡片只剩 6 行（指导价/功率/车高/车长/轴距/座位），电池与续航整项不出现，页头续航显示"不适用"
    ④ `?len=5300` → 帕萨特 89.5 / CC 87.9 / 迈腾 87.9；把车长滑块拖到 3800（地址栏同步变 `?len=3800`）→
       特斯拉 Model 3 79.7 / 高尔夫 79.5 / bZ3 78.9，两次均与 `match.py` 同输入结果一致，页面未重载
    ⑤ 在 `?len=3800` 按 F5 → 滑块仍 3800、三张卡片与相似度全部还原
    ⑥ `?len=5300` 的 3 辆候选都是燃油车（库里电池/续航为空）→ 每张卡片这两行显示「无此数据」且走中性灰，不标红
    ⑦ 控制台只有浏览器自身的 `net::ERR_ABORTED`（导航/刷新中止），无应用报错
  - **出现时机（验收①⑤，用户拍板后修正）**：结果区改为**走完 7 步才解锁**（`app.js` 的 `matchUnlocked`），
    第 1 步实测页面里没有「最像的 3 辆车」，点完 6 次「确定/完成」才出现；解锁后回退改参数仍保留并实时重算
    ——不保留的话验收④「改滑块 → 卡片跟着变」就没法观察
  - **分享链接（验收⑤）**：整备完成时 `app.js` 往 URL 末尾追加 `built=1`（UI 状态，不是 CarInput 字段，
    不参与 `decodeState`：解码前先摘掉，避免"未知参数"告警）。打开带 `built=1` 的链接**直接进完成态**
    （`done=true`，面板已是「整备完成」，底部是「回去改 / 重新开始」），3 张卡片立即可见，不用再走 7 步。
    实测：`?…&built=1` 打开即见 大众 CC 93.4 / 丰田 bZ3 93.3 / 大众 迈腾 93.2
    ——**这一条破了本卡硬约定 8「不新增 URL 键」**，按用户要求补的，已在 ARCH 3.6 登记 `built=1`
  - **两个按钮的边界**：「回去改」保留结果区（否则验收④改滑块看不到变化）；「重新开始」收起结果区、
    回到第 1 步并从 URL 去掉 `built=1`，车参数原样保留。实测：带 `built=1` 打开有 3 张卡片，
    点「重新开始」后 `最像的 3 辆车` 整块消失、地址栏无 `built=1`、停在「1/7 · 选一个起点」
  - **验收②的自动化核对**（临时脚本，未入库）：2 台车（EV/ICE）× 3 张卡片 × 每卡 6~8 行，
    逐行比对维度名、双方值、差值符号与数值、差值百分比、`within_tolerance` 色调与行序，全部一致；
    唯一差异是价带内那行写「带内」而不是「0.0%」（文案表述，数值等价，未改）
  - 预设实跑：家用舒适 → CC 93.4 / bZ3 93.3 / 迈腾 93.2，与 JS 参考值逐项一致
  - **①的已知例外**：燃油车且 `engine_displacement_l ≠ 0` 时，前端与 `match.py --input`（不给 `engine_result`）
    结果不同——`match.py` 的 `_run_engine` 没把 `engine_displacement_l` 传给 `simulate()`（板块 3 的漏项，
    本卡禁止改 `match.py`）。实测 2.0L：成本 168767 vs 151217，第 2 名 0.9851 vs 0.9836。
    对账时显式传 `engine_result` 则逐字段一致；要根治需回板块 3 补一行参数
  - 对账：5 组 `DEMO_INPUTS` + 架构默认车 + 「默认车 + 双电机四驱 + 六座」+「燃油车 + 2.0L 排量」共 8 组，
    `match.py` 的 `match()` 与 JS `match()` 输出**逐字段相同**；`python scripts/match.py --input in.json` 与 JS 亦一致
  - **已知写法差异（不是数值差异）**：JS 没有 int/float 之分，JSON 里 `0` 与 Python 的 `0.0` 文本不同
    （如 `delta_pct: 0` 对 `0.0`、未参与维度的 `weight: 0` 对 `0.0`）。值相等，前端展示不受影响
  - 与卡片文字的两处取舍（照更具体的条款执行）：
    - 「③ 燃料车电池/续航不出现在任何卡片里」与「⑥ missing 显示无此数据」冲突的解法：**按用户车是否纯电分流**——
      非纯电用户车整项不出现，纯电用户车遇到库内缺数据的候选车才显示「无此数据」（`result.js` 里 `EV_ONLY_METRICS`）
    - 售价行：`user` 为 null，展示 `你的成本带 band_low – band_high · 它 指导价`，带内写「带内」，
      带外给 `±X 万（±Y%）`；不写"贵了/不值"之类判断
  - 改了 `data/match_weights.yaml` 或 `data/cars_library.csv` 必须重跑 `python scripts/export_match.py`，
    否则前端仍读旧口径且**不报错**（同已知问题 16）

### 板块 6 交接卡（已完成，留档）

**完成记录（2026-12-12）**

- **实际产物**：`backend/prompt.py`（上下文压缩 + 系统约束）、`backend/verify.py`（数字白名单 + 禁词 + 长度，可单跑）、
  `backend/main.py`（FastAPI `POST /api/explain` + 同源托管）、`src/ui/explain.js`（防抖 / 缓存 / 静默降级）、
  `index.html` 容器、`src/app.js` 触发、`src/styles.css` 排版、`.env.example`；`requirements.txt` 补 fastapi / uvicorn / httpx
- **模型**：DeepSeek（OpenAI 兼容）。`DEEPSEEK_BASE_URL=https://api.deepseek.com` + `DEEPSEEK_MODEL=deepseek-chat`，
  换模型只改 `.env` 两行，代码零改动
- **与交接卡的三处偏差（都是有意的）**：
  1. **没有整目录托管仓库根**，只挂 `index.html` + `/src` + `/data`：`StaticFiles(directory=仓库根)` 会让人直接下载 `/.env`（已知问题 21）
  2. 超时用 `asyncio.wait_for` 包了一层并留 0.8s 取消余量：Windows 上 8s 的 socket 超时实测会拖到 8.7~9.4s，
     扣掉余量后浏览器侧实测 **7.9s 返回 502**（验收④要求"8s 内"）
  3. 验收⑥从"靠 prompt 自觉"落成**程序判定**：`verify.py` 对非纯电用户车直接禁"电池/续航"两个词（不通过就整段丢弃），
     同时 `prompt.py` 把这两维从上下文里剔掉
  4. 真实模型首跑会把"60~120 字"写成 138~150 字，重试也压不下来 → 系统约束改成"70~110 个汉字、最多 3 句"，
     并把上一轮不合格原因（超长 / 数字对不上 / 禁词）塞进重试消息；价格只在 `inside_band=false` 时才让说
- **验收实跑（7/7）**：

  | # | 场景 | 怎么跑的 | 结果 |
  |---|---|---|---|
  | ① | 卡片下方出现解读，点名 Top1、说中最大差距维 | 真实 DeepSeek key + 浏览器 `?built=1` | ✅ 真模型文案 92.9% 相似度、"续航 −15.7%" 与卡片 #1 完全一致（连跑 3 次均 200） |
  | ② | 文案喂 `verify.py --case` 逐个数字指来源 | `python backend/verify.py --case cases.json` | ✅ 7 个数字全部"← 数据里的 X" |
  | ③ | 删 key 重启 → 静默降级 | 8001 端口无 key | ✅ 段落不出现、三卡正常、控制台一条 warn |
  | ④ | base_url 挂住不回 → 8s 内降级 | 上游 sleep 30s 的 mock | ✅ 浏览器实测 7.9s 得 502，段落不出现，页面可滚动 |
  | ⑤ | 拖滑块防抖 + 同参数缓存 | Node 直接跑 `explain.js`（8 次连发 / 重复参数 / 失败） | ✅ 拖动中 0 次请求、停手 1 次；同参数复用缓存 |
  | ⑥ | 燃油车文案不出现"电池""续航" | 真实 key + `?built=1&cfg=energy_type:ice` | ✅ 文案讲「相似度 100.0%、没有明显差距项」，三卡也无电池/续航行 |
  | ⑦ | 模型编造"零百 3.1 秒" | 上游固定返回假文案的 mock | ✅ 校验器拦下 `[3.1, 1200]`，重试 1 次后整段不显示 |

- **遗留**：真实 key 下的文案质量未验（已知问题 22）；排量对账仍属板块 3（已知问题 18）

**为什么有这一张卡**：板块 5 之后页面能回答"最像哪三辆、差在哪"，但全是数字和差值行，
用户读不出"所以我这台车到底是个什么车"。本卡把 MatchResult 讲成一段人话，
并且立一条前 5 个板块没有的规矩：**模型说的每个数字都要能被引擎原始输出对上**。
车图、匹配算法、仪表一律不碰。

**开工前先清两笔（各几分钟，顺序别混）**：
1. 板块 5 遗留的文案：价带内那行写「带内」，②要求逐项对得上，改成「带内（0.0%）」（`src/ui/result.js`，1 行）
2. 排量对账：`match.py::_run_engine` 没把 `engine_displacement_l` 传给 `simulate()`，导致燃油车 CLI 与前端不一致。
   属**板块 3 变更**，不在本卡范围内（本卡禁止改 `scripts/*`），要么单独开一次板块 3 补那一行，要么明确接受"对账时传 `engine_result`"

- **目标**：整备完成、匹配卡片出现后，在卡片下方补一段 **60~120 字**中文解读——点名最像的那台车、
  说清差距最大的 1~2 项和它的代价；**每个数字都必须能在 `EngineResult` / `MatchResult` 里找到**，
  模型不得自算、不得下购买结论；没 key / 断网 / 超时 / 校验不过时这段静默消失，页面其余部分照常
- **产物（预计）**：
  - 新增 `backend/main.py`：FastAPI，`POST /api/explain`，收 `{engine_result, match_result, car_brief}`，回 `{text}` 或 `{error}`；
    同时用 `StaticFiles` 托管仓库根目录，做到**同源**（免 CORS、免两个端口）
  - 新增 `backend/prompt.py`：把结构化结果压成紧凑 JSON + 系统约束（只许引用给定数字、只讲 Top1 与最大差距项、120 字内、不下结论）
  - 新增 `backend/verify.py`：**数字白名单校验**——抽出回答里所有数字，逐个回查输入数值集合（含单位换算：元→万、mm、km、kg、s、kW、kWh），有一个不中就整段判废；可单独跑
  - 新增 `src/ui/explain.js`：调用 → 渲染段落 → 失败静默；`index.html` 加容器、`src/app.js` 在解锁后触发（带防抖与缓存）、`src/styles.css` 加排版
  - 新增 `.env.example`（只写 key 的变量名）；`.gitignore` 补 `.env`
- **依赖**：板块 0（ARCH 3.3 `EngineResult` / 3.5 `MatchResult`）、板块 5（`data/match_data.json`、`src/ui/result.js` 的渲染落点、`matchUnlocked` 门禁）、板块 4.5（`compute()` 与步进流程）
- **不改**：`scripts/*`（含 `match.py`、`simulate.py`、`export_match.py`）、`data/*.csv`、`data/match_weights.yaml`、`src/engine/*`、`src/match/*`、`src/state/*`、`src/render/car_svg.js` —— 物理、匹配、契约、车图一个字不动

**开放决策（需用户拍板，先定这一条再动手）**：模型与 key 从哪来

1. **本地 FastAPI 同源托管（推荐，也是 7.1 已写的路线）**：`uvicorn backend.main:app` 起一个服务，
   它同时吐静态文件和 `/api/explain`，浏览器只认一个 `http://127.0.0.1:8000`；
   key 放 `.env`，只在服务端读。换模型只改 `base_url` + `model` 两个值（按 OpenAI 兼容格式写）。
2. **前端直连厂商 API**：key 会明文出现在 DevTools 与源码里，只能自己用，且等于把密钥交给浏览器 —— **不做**。
3. **不接模型，规则模板拼句**：不属本板块目标；只留作将来纯静态部署的兜底（本卡不实现）。

**技术栈（定了就别扩散）**：Python 3 + FastAPI + uvicorn + 一个 HTTP 客户端（`httpx` 或官方 SDK）；
前端原生 `fetch`。**不引**：LangChain（单轮模板化调用用不上编排，徒增依赖；想练它请另开学习项目）、
前端框架、构建工具、向量库、RAG、function calling、多轮对话。

- **硬约定**（本卡新定，前 5 个板块没有这些）：
  1. **数字只能来自输入**：段落里每个数字必须命中 `EngineResult` / `MatchResult` 的数值集合（允许元→万等展示换算）；
     校验不过**整段丢弃**，不做"改一改再展示"，也不标"估算"（等价于 7.1 的"拒答"，取更严的一侧）
  2. **不下结论**：不写"值得买 / 建议 / 性价比高 / 吊打 / 完胜"；只描述差异与代价（延续板块 5 硬约定 10）
  3. **只讲差距最大的 1~2 项**：按 `|delta_pct|` 挑，不把 8 个维度念一遍；**不重排卡片、不改相似度**
  4. **车型名只能取自 `match_data.json`**：`brand` + `car_name` 由后端注入，模型不许自己拼车型名
  5. **缺失数据不编**：`missing: true` 的维度不许出现；非纯电车的电池 / 续航同理（沿用板块 5 的分流规则）
  6. **降级是硬要求**：无 key / 超时 8s / 非 2xx / 校验失败 → 段落容器整块不出现，控制台最多一条 `warn`，
     三个数字 + 三张卡片必须完好；不许白屏、不许转圈卡住
  7. **同参数不重复请求**：以"车辆参数 + 匹配结果"双指纹做缓存；滑块拖动防抖 ≥600ms，拖动过程中不发请求
  8. **长度上限 120 字**，超了重试一次即放弃，不无限重试；单次请求最多 1 次重试
  9. **key 不进仓库**：`.env` 进 `.gitignore`，仓库只留 `.env.example`；日志里不许打印 key
  10. **单轮、无状态**：不存对话历史、不给模型工具权限；模型不许反过来调引擎"再算一遍"

- **验收**：
  ① 起服务 → 走完 7 步 → 卡片下方出现一段解读，点名的 Top1 车型与卡片第一张一致，且**说中了 `|delta_pct|` 最大的那一维**
  ② 把这段文字喂给 `backend/verify.py` → 输出"全部命中"，逐个数字能在 `EngineResult` / `MatchResult` 里指出来源
  ③ 删掉 `.env` 里的 key 重启 → 段落不出现、卡片与三个数字正常、控制台只有一条 warn、无报错
  ④ 把 `base_url` 指向不可达地址 → 8s 内静默降级，页面可继续拖滑块
  ⑤ 连续拖动车长滑块 → 停止 600ms 后只发 1 次请求；参数不变时不重复请求
  ⑥ 燃油车（`energy_type=ice`）→ 文案里不出现"电池""续航"
  ⑦ 人为让模型返回一个引擎里没有的数字（如"零百 3.1 秒"而引擎是 8.2 秒）→ 校验器拦截，整段不显示
- **禁止**：改 `scripts/*`、`data/*.csv`、`data/match_weights.yaml`、`src/engine/*`、`src/match/*`、`src/state/*`、`src/render/car_svg.js`；
  引 LangChain / 前端框架 / 构建工具；把 key 提交进仓库；让模型参与排序、相似度或任何数值计算；
  把这段解读做成阻断首屏的关键路径（它只能是锦上添花）
- **验证方式**：
  - 先跑 `python scripts/match.py`、`python scripts/evaluate.py`、`python scripts/export_match.py`，确认前 5 个板块的基线没漂
  - `uvicorn backend.main:app --reload` → 浏览器 `http://127.0.0.1:8000`（同源，不再用 `python -m http.server`）
  - 校验器单独跑：把板块 5 的 MatchResult 存成 `cases.json`，`python backend/verify.py --case cases.json`
  - ③④⑦ 三个降级场景必须**真的动手做**，不许只写在文档里；⑦ 可以用构造的假返回（把模型响应替换成固定字符串）验证

---

## 七、板块划分与协作规则

### 7.1 板块表（唯一路线图）

| # | 板块 | 产物 | 依赖 | 验收标准 | 状态 |
|---|---|---|---|---|---|
| 0 | 契约 | `docs/ARCH.md` 第 3 节：CarInput / EngineResult / config / MatchResult / URL / CSV / 约束规则；第 4 节变更流程 | 无 | 下游照着写不用问人 | ✅ 已确认 |
| 1 | 内核 | simulate.py / config_engine.py / evaluate.py / calibrate.py | 0 | 4 个脚本跑通；18 项中 ≥14 项 ≤15% | ✅ 已锁定 |
| 2 | 数据 | `cars.csv` 只补空值（5 个 `cd`、6 个 `source_url`、`seats`）；新建 `cars_library.csv` 15 款；核对 zeekr007 | 0、1 | `cars.csv` 仍 6 行、`evaluate.py` 数据检查全通过、误差不退化；新库 15 行必填无空、每行有 source_url | ✅ |
| 3 | 匹配 | `scripts/match.py` + 权重配置 + Top3 差异 JSON | 1、2 | 同一输入可复现；差异是结构化 JSON 而非文案 | ✅ |
| 4 | 前端·造车台 | index.html + 滑块 + 配置面板 + URL 状态 | 0、1 | 拖滑块数字实时变；刷新恢复；控制台无错 | ✅ |
| 4.5 | 造车台改步进式 + 侧视车图 | 6 步流程 / 4 预设 / 参数化 SVG 侧视 / 进阶设置 | 4 | 每步 1~3 个决定；车形与数字同步变；姿态只改形不改数；刷新回第 1 步参数不丢 | ✅ 6 / 6 条验收已实跑 |
| 5 | 前端·可视化 | 结果仪表 + 匹配卡片（车图已在 4.5 完成）；`src/ui/result.js` + `src/match/match.js` + `scripts/export_match.py` → `data/match_data.json` | 0、3、4.5 | 卡片按匹配度排序且与 `match.py` 同输入一致；文案来自 JSON 而非硬编码 | ✅ 7 / 7 条验收已实跑 |
| 6 | LLM | `backend/` FastAPI（同源托管前端）+ Prompt + `verify.py` 数字校验 → 卡片下一段 60~120 字解读 | 3、4、5 | 每个数字都能在 `engine_result` / `match_result` 里命中，命中不了整段不显示；无 key / 断网静默降级 | ✅ 7 / 7 条验收已实跑 |
| 7 | 部署 | Pages + 后端托管 + 博客 | 6 | 线上手机能打开 | ❌ |

**依赖链**：`0 → 1 → 2 → 3 → 4 → 5 → 6 → 7`，基本串行。3 和 4 可以并行，但前提是先把 0 的契约定死；
5 必须等 4，两者都动 index.html，并行必冲突。

### 7.2 会话规则

- **一个会话只负责一个板块**；同板块的微调、答疑、代码 review 留在原会话，不另开。
- **切换前必须依次做完三件事**：① 跑一遍相关脚本 ② commit ③ 更新第二节进度表和 7.1 的状态列。
  少做第 ③ 步，下一个会话就只能靠猜。
- **新会话开场四句话**（可直接复制）：
  ```
  读 HANDOFF.md 和 docs/ARCH.md 的接口契约章节。
  本次只做【板块 X：名字】，产物是【具体文件】。
  不改 scripts/ 下的物理引擎和数据文件（除非本板块就是它们）。
  done 的标准是：【从 7.1 验收标准里抄】。
  ```
- **一个会话内不要跨板块写文件**，否则改动没法归因。

### 7.3 边界规矩

- **上游只加不改**：可以新增输出字段；但改已有字段语义、改物理常数、改 options.yaml 结构，
  必须回到【板块 1 内核】做，并重跑 calibrate + evaluate。
- **下游只提需求**：前端 / LLM 发现少字段，回内核板块加，不许自己改 `scripts/` 蒙混过去。
- **数据只进 data/**：板块 2 的产物只写 `data/`，不改脚本；数据有问题就在 CSV 里改，不在代码里打补丁。
- **HANDOFF 串行更新**：不要两个会话同时改本文件，会冲突。

### 7.4 对账规则

- **触发**：每完成 2~3 个板块，或出现返工 / 两边接口对不上。
- **动作**：`git log --oneline` → 实际跑 4 个脚本 → 检查有没有越界改动 → 输出下一张任务卡。
- **只信命令输出**，不凭印象报进度；说不出来源的一律算未完成。
- **任务卡格式**：目标 / 产物 / 验收标准 / 禁止改动项。四行，多了就是空话。

### 7.5 通用约定（所有板块都适用）

- 代码必须有中文注释，说明物理含义或业务含义
- 常数改动必须在注释里写明来源（拟合值 / 行业经验值 / 拍的）
- 不确定就说不确定，不编造数据
- 每个板块完成后用真实命令跑一遍再汇报

## 八、常用命令

```bash
python scripts/simulate.py        # 单车仿真 + 经济/性能配置对比
python scripts/config_engine.py   # 配置聚合自检（默认零增量 / 增量方向 / 冲突拦截）
python scripts/evaluate.py        # 6 款车误差对比 + 成本溢价
python scripts/match.py           # 匹配自检：5 组固定输入 Top3 + 可复现性断言
python scripts/match.py --input in.json   # 只输出 MatchResult JSON（{car_input, engine_result?, top_n?}）
python scripts/calibrate.py       # 重新标定常数
python scripts/validate.py        # 校验 options.yaml 契约
python scripts/export_options.py  # 把 options.yaml 导出成前端读的 data/options.json（改了 yaml 就要重跑）
python scripts/export_match.py    # 把 match_weights.yaml + cars_library.csv 导出成 data/match_data.json（改了两者任一就要重跑）
uvicorn backend.main:app --port 8000   # 起带解读接口的服务，浏览器打开 http://127.0.0.1:8000/（解读唯一的打开方式）
python backend/verify.py --case cases.json   # 单独校验一段文案的数字来源（cases.json 里放 engine_result / match_result / text）
python -m http.server 8000        # 只看造车台与匹配卡片时可用；此模式下 /api/explain 404，解读会静默隐藏
```
