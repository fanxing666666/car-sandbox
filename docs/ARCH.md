# 架构文档 ARCH

> 本文档是 car-sandbox 项目的**工程架构总览**，描述模块划分、接口签名、数据流。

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

| 模块 | 目录 | 语言 | 职责 |
|------|------|------|------|
| 仿真引擎 | `src/engine/` | JS | 参数 → 性能 / 成本 / 售价 |
| 约束规则 | `src/rules/` | JS | 互斥 / 依赖 / 预算 解释器 |
| 匹配引擎 | `src/match/` | JS | 加权欧氏距离 → Top3 |
| 状态管理 | `src/state/` | JS | URL 编解码 |
| 渲染 | `src/render/` | JS | SVG 三视图参数化渲染 |
| Python 原型 | `scripts/` | Python | 引擎原型 + 标定 |
| 数据 | `data/` | YAML / CSV | 配置目录 + 车型库 |

## 3. 关键接口签名

### 3.1 仿真引擎（JS）

```typescript
// 输入：约 20 个参数的字典
interface CarParams {
  // 11 个滑块参数
  length_mm: number;      // 车长 3800–5300
  width_mm: number;       // 车宽 1600–2100
  height_mm: number;      // 车高 1300–1900
  wheelbase_mm: number;   // 轴距 2400–3300
  ground_clearance_mm: number; // 离地间隙 100–250
  coupe_angle_deg: number; // 溜背角 0–45
  wheel_diameter_in: number; // 轮径 16–22

  battery_kwh: number;    // 电池容量 0–130
  motor_power_kw: number; // 电机总功率 0–1200
  engine_displacement_l: number; // 发动机排量 0–6.5
  cd: number;             // 风阻系数 0.20–0.45

  // 选中的配置项 effects（来自 options.yaml）
  effects: Record<string, number | string>;
}

// 输出：派生量（引擎算，用户不可调）
interface EngineResult {
  curb_weight_kg: number;     // 整备质量
  frontal_area_m2: number;    // 迎风面积
  acceleration_0_100s: number; // 破百时间
  range_km: number;           // 续航
  consumption_kwh_per_100km: number; // 能耗
  manufacturing_cost_cny: number;    // 制造成本（内部用）
  suggested_price_cny: number;       // 建议售价
  legal: boolean;             // 是否合法（不违反约束规则）
  notes: string[];            // 解释性文字（溯源用）
}

// 函数签名（纯函数，无 IO）
export function simulate(params: CarParams): EngineResult;
```

### 3.2 匹配引擎（JS）

```typescript
// 匹配维度（8 个）
const MATCH_DIMENSIONS = [
  'length_mm', 'wheelbase_mm', 'height_mm',
  'power_kw', 'battery_kwh', 'range_cltc_km',
  'price_cny', 'seats'
];

// 用户权重（性能 / 空间 / 经济性，归一化）
interface MatchWeights {
  performance: number; // 权重 0–1
  space: number;       // 权重 0–1
  economy: number;     // 权重 0–1
}

// 匹配结果
interface MatchResult {
  car_id: string;
  car_name: string;
  brand: string;
  similarity: number;          // 相似度 0–1
  dimension_diffs: Record<string, number>; // 各维度差值
}

// 函数签名
export function findTop3(
  userCar: EngineResult,
  matchDB: CarRecord[],
  weights: MatchWeights
): MatchResult[];
```

### 3.3 约束规则（JS）

```typescript
// 规则解释器
interface Rule {
  type: 'mutex' | 'depends' | 'capacity' | 'budget';
  condition: (params: CarParams) => boolean;
  violation: string;  // 违反时的提示文字
}

// 函数签名
export function validate(params: CarParams): {
  legal: boolean;
  violations: string[];
};
```

## 4. 数据契约

详细字段定义见 `docs/INTERFACE.md`。

## 5. 技术约束

| 约束 | 值 |
|------|------|
| 前端 | 原生 JS ES Module，无框架 |
| 后端 | P0 无后端，纯静态 |
| 计算频率 | 100ms 防抖 |
| 渲染帧率 | 60fps 目标 |
| LLM 调用 | 不在主链路，失败降级 |
