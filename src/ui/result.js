/**
 * 结果仪表 + 匹配卡片渲染（板块 5）
 *
 * 纯渲染函数：输入 MatchResult（ARCH 3.5）+ data/match_data.json 的展示元数据，
 * 输出 HTML 字符串。**不算数、不排序、不截断**——排序规则在 match.py / match.js 里，
 * 这里只负责"把已经算好的结构化差异摆出来"。
 *
 * 五条口径（HANDOFF 板块 5 硬约定）：
 * 1. 卡片顺序 = MatchResult.matches 的顺序（只按 similarity 排），本文件不重排；
 * 2. `missing: true` → 显示「无此数据」，不显示 0、不标红"未达标"；
 *    非纯电用户车的电池 / 续航两维整项不出现（ARCH 3.5），不是显示 0；
 * 3. `within_tolerance` 只表达"差得算不算多"：true 绿 / false 红 / null 灰，
 *    不参与排序、不改卡片顺序；
 * 4. 售价维度 `user` 为 null → 展示成本带 band_low ~ band_high，绝不编单点售价；
 * 5. 车型名 / 品牌 / 维度中文名 / 单位 / 三档权重名全部来自 JSON，本文件不写死映射表。
 */

/** 只用纯电口径的两维：非纯电用户车整项不出现（ARCH 3.5 最后一条规则） */
const EV_ONLY_METRICS = new Set(['battery_kwh', 'range_cltc_km']);

/** HTML 转义：车型名来自 CSV，不能让数据里的尖括号变成标签 */
function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 数字 → 展示文本：最多 2 位小数，不补零（不在这里做单位换算） */
function fmtNum(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return String(Number(n.toFixed(2)));
}

/** 元 → 万元展示（只用于售价维度，值是 MatchResult 里的原值除以 1e4） */
function fmtWan(v) {
  if (v === null || v === undefined) return '—';
  return `${Number((Number(v) / 10000).toFixed(2))} 万`;
}

/** 带符号的差值文本（delta = user − car，正数表示用户更大） */
function fmtDelta(delta, unit) {
  if (delta === null || delta === undefined) return '';
  const sign = Number(delta) > 0 ? '+' : Number(delta) < 0 ? '−' : '';
  const abs = Math.abs(Number(delta));
  const text = unit === '元' ? fmtWan(abs) : `${fmtNum(abs)}${unit ? ' ' + unit : ''}`;
  return sign + text;
}

/** 差值百分比文本 */
function fmtPct(pct) {
  if (pct === null || pct === undefined) return '';
  const n = Number(pct);
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toFixed(1)}%`;
}

/** within_tolerance → 行语义（true 绿 / false 红 / null 灰） */
function toneOf(diff) {
  if (diff.missing) return 'na';
  if (diff.within_tolerance === true) return 'ok';
  if (diff.within_tolerance === false) return 'bad';
  return 'na';
}

/**
 * 单条差异行
 *
 * @param {object} diff   MatchResult.diffs 的一项
 * @param {object} spec   match_data.json 里对应维度的元数据（label / unit / price_dim）
 * @param {boolean} isEv  用户车是否纯电（决定电池 / 续航两维是否跳过）
 */
function diffRow(diff, spec, isEv) {
  // 非纯电用户车：电池 / 续航整项不出现（不是显示 0，也不是「无此数据」）
  if (!isEv && EV_ONLY_METRICS.has(diff.metric)) return '';

  const label = esc(spec.label);

  if (diff.missing) {
    return `<li class="d-row na">
      <div class="d-line"><span class="d-label">${label}</span><span class="d-delta">无此数据</span></div>
      <div class="d-sub">这款车没有可比的${label}，本维度不参与相似度计算</div>
    </li>`;
  }

  // 售价维度：用户侧是成本带，不是单点售价
  if (spec.price_dim) {
    const within = diff.delta === 0;
    return `<li class="d-row ${toneOf(diff)}">
      <div class="d-line"><span class="d-label">${label}</span>
        <span class="d-delta">${within ? `带内（${fmtPct(diff.delta_pct)}）` : `${fmtDelta(diff.delta, '元')}（${fmtPct(diff.delta_pct)}）`}</span>
      </div>
      <div class="d-sub">你的成本带 ${fmtWan(diff.band_low)} – ${fmtWan(diff.band_high)}　·　它 ${fmtWan(diff.car)}</div>
    </li>`;
  }

  const unit = spec.unit ? esc(spec.unit) : '';
  return `<li class="d-row ${toneOf(diff)}">
    <div class="d-line"><span class="d-label">${label}</span>
      <span class="d-delta">${fmtDelta(diff.delta, unit)}（${fmtPct(diff.delta_pct)}）</span>
    </div>
    <div class="d-sub">你 ${fmtNum(diff.user)} ${unit}　·　它 ${fmtNum(diff.car)} ${unit}</div>
  </li>`;
}

/**
 * 结果仪表：Top1 的相似度半圆表 + 三档实际权重
 * 精度只到 0.1%，避免把四位小数的内部精度伪装成"多准"
 */
function gaugeMarkup(best, weightsUsed, cfg) {
  const pct = Math.max(0, Math.min(1, Number(best.similarity))) * 100;
  const angle = ((180 - pct * 1.8) * Math.PI) / 180;
  const nx = 100 + 58 * Math.cos(angle);
  const ny = 96 - 58 * Math.sin(angle);

  const weightChips = Object.entries(weightsUsed)
    .map(([g, w]) => `<span class="w-chip">${esc(cfg.groups[g] || g)}
      <b>${(Number(w) * 100).toFixed(1)}%</b></span>`)
    .join('');

  return `<div class="gauge-wrap">
    <svg class="gauge" viewBox="0 0 200 112" role="img"
         aria-label="最像的车相似度 ${pct.toFixed(1)}%">
      <path class="g-track" d="M18 96 A82 82 0 0 1 182 96" pathLength="100" />
      <path class="g-fill" d="M18 96 A82 82 0 0 1 182 96" pathLength="100"
            stroke-dasharray="${pct.toFixed(2)} 100" />
      <line class="g-needle" x1="100" y1="96" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" />
      <circle class="g-hub" cx="100" cy="96" r="3.5" />
      <text class="g-tick" x="12" y="110">0</text>
      <text class="g-tick" x="188" y="110" text-anchor="end">100</text>
    </svg>
    <div class="gauge-text">
      <div class="gauge-num">${pct.toFixed(1)}<em>%</em></div>
      <div class="gauge-cap">最像 · ${esc(best.brand)}</div>
    </div>
  </div>
  <div class="w-row">${weightChips}</div>`;
}

/**
 * 车型名去掉品牌前缀（HANDOFF 已知问题 24）
 *
 * data/cars_library.csv 的 name 自带品牌（`特斯拉 Model 3 …`），卡片又单独渲染 brand，
 * 直接拼接会变成「特斯拉 特斯拉 Model 3」。这里只负责展示层的去重：
 * MatchResult 的 car_name 原值不动（ARCH 3.5 契约与 match.py 对账都按原值）。
 */
function nameWithoutBrand(item) {
  const name = String(item.car_name ?? '');
  const brand = String(item.brand ?? '');
  if (!brand || !name.startsWith(brand)) return name;
  return name.slice(brand.length).replace(/^\s+/, '') || name;
}

/** 单张匹配卡片 */
function cardMarkup(item, specByMetric, isEv) {
  const sim = Math.max(0, Math.min(1, Number(item.similarity))) * 100;
  // 差异行严格按 diffs 的先后顺序渲染，不重排
  const rows = item.diffs
    .map((d) => diffRow(d, specByMetric.get(d.metric), isEv))
    .join('');

  return `<article class="mcard">
    <header class="mc-head">
      <span class="mc-rank">${item.rank}</span>
      <span class="mc-id">
        <span class="mc-brand">${esc(item.brand)}</span>
        <span class="mc-name">${esc(nameWithoutBrand(item))}</span>
      </span>
      <span class="mc-sim"><b>${sim.toFixed(1)}</b><em>%</em></span>
    </header>
    <div class="mc-meter"><i style="width:${sim.toFixed(2)}%"></i></div>
    <ul class="mc-diffs">${rows}</ul>
  </article>`;
}

/**
 * 雷达图五轴（P1）
 *
 * 轴名与 SPEC §4.5 对齐：动力 / 空间 / 续航 / 成本 / 配置丰富度。
 * 归一化区间是**展示口径**，只用于画图，不参与匹配排序、不改任何数字：
 *   power_kw 0–800、wheelbase_mm 2400–3300、range_cltc_km 0–1000、
 *   成本 0–50 万元（反过来算，越低分越高）、配置丰富度 0–120。
 * 真实车没有 config_score，该轴只有用户车有值；缺值的顶点直接不给。
 */
const RADAR_AXES = [
  { metric: 'power_kw', label: '动力', min: 0, max: 800 },
  { metric: 'wheelbase_mm', label: '空间', min: 2400, max: 3300 },
  { metric: 'range_cltc_km', label: '续航', min: 0, max: 1000 },
  { metric: 'price_cny', label: '成本（省）', min: 0, max: 500000, invert: true, price: true },
  { metric: 'config_score', label: '配置', min: 0, max: 120 },
];

const RADAR_COLORS = ['#2a6bff', '#6aa2ff', '#6f8fae', '#7d8798'];

/** 归一化到 0–1，超出区间按端点算（不因为参数极端把图形画出边界） */
function normAxis(axis, value) {
  const t = (Number(value) - axis.min) / (axis.max - axis.min);
  const clamped = Math.min(Math.max(t, 0), 1);
  return axis.invert ? 1 - clamped : clamped;
}

/**
 * 雷达图（P1）：你的车 + 最多 3 辆真实车
 *
 * 值全部从 MatchResult.diffs 里取（用户车的成本用价带中点，绝不编单点售价），
 * missing / 不适用（非纯电的续航）直接跳过该顶点。
 */
function radarMarkup(matches, { isEv, configScore }) {
  const axes = RADAR_AXES.filter((a) => isEv || a.metric !== 'range_cltc_km');
  if (axes.length < 3) return '';

  const diffMap = (m) => new Map((m.diffs || []).map((d) => [d.metric, d]));
  const ref = diffMap(matches[0]);          // 用户侧的值对每辆车都一样，取 Top1 这份
  const series = [
    { name: '你', color: RADAR_COLORS[0], fill: true, user: true, map: ref },
    ...matches.slice(0, 3).map((m, i) => ({
      name: `${m.rank} ${m.brand}`,
      color: RADAR_COLORS[i + 1],
      fill: false,
      user: false,
      map: diffMap(m),
    })),
  ];

  const W = 260;
  const H = 240;
  const cx = W / 2;
  const cy = 118;
  const R = 78;
  const n = axes.length;
  const angle = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const point = (t, i) => [
    cx + R * t * Math.cos(angle(i)),
    cy + R * t * Math.sin(angle(i)),
  ];

  /** 某一辆车在每条轴上的原始值（null = 没数据 / 不适用） */
  const valuesOf = (s) =>
    axes.map((axis) => {
      if (axis.metric === 'config_score') {
        const v = s.user ? Number(configScore) : NaN;
        return Number.isFinite(v) ? v : null;
      }
      const d = s.map.get(axis.metric);
      if (!d || d.missing) return null;
      if (axis.price) {
        return s.user
          ? (Number(d.band_low) + Number(d.band_high)) / 2
          : Number(d.car);
      }
      const v = s.user ? d.user : d.car;
      return Number.isFinite(Number(v)) ? Number(v) : null;
    });

  const grid = [0.25, 0.5, 0.75, 1]
    .map((t) => {
      const d = axes.map((_, i) => point(t, i).map((v) => v.toFixed(1)).join(',')).join(' ');
      return `<polygon points="${d}" fill="none" stroke="#2b3444" stroke-width="1"
        ${t === 1 ? 'stroke-opacity="0.9"' : 'stroke-opacity="0.55"'}/>`;
    })
    .join('');

  const spokes = axes
    .map((_, i) => {
      const [x, y] = point(1, i);
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"
        stroke="#2b3444" stroke-width="1"/>`;
    })
    .join('');

  const labels = axes
    .map((axis, i) => {
      const a = angle(i);
      const x = cx + (R + 18) * Math.cos(a);
      const y = cy + (R + 18) * Math.sin(a) + 4;
      const anchor = Math.cos(a) > 0.3 ? 'start' : Math.cos(a) < -0.3 ? 'end' : 'middle';
      return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}"
        fill="#8a90a0" font-size="11">${axis.label}</text>`;
    })
    .join('');

  const shapes = series
    .map((s) => {
      const vals = valuesOf(s);
      const pts = vals
        .map((v, i) => (v === null ? null : point(normAxis(axes[i], v), i)))
        .filter(Boolean);
      if (pts.length < 3) return '';
      const d = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      const dots = pts
        .map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" fill="${s.color}"/>`)
        .join('');
      return `<polygon points="${d}" fill="${s.fill ? s.color : 'none'}"
          fill-opacity="${s.fill ? 0.16 : 0}" stroke="${s.color}"
          stroke-width="${s.fill ? 2 : 1.3}" stroke-opacity="${s.fill ? 1 : 0.85}"/>${dots}`;
    })
    .join('');

  const legend = series
    .map((s) => `<span class="rlg"><i style="background:${s.color}"></i>${esc(s.name)}</span>`)
    .join('');

  return `<div class="radar">
    <div class="radar-head">
      <h3>五维对比</h3>
      <span>归一化 0–100 · 成本轴越低分越高</span>
    </div>
    <div class="radar-body">
      <svg class="radar-svg" viewBox="0 0 ${W} ${H}" role="img"
           aria-label="你的车与最像的三辆车在动力、空间、续航、成本、配置五个维度上的对比">
        ${grid}${spokes}${shapes}${labels}
      </svg>
      <div class="radar-legend">${legend}</div>
    </div>
    <p class="radar-cap">真实车没有配置丰富度数据，该轴只有你的车有点；非纯电的续航轴不画。
      雷达图只帮助看形状，不参与匹配排序。</p>
  </div>`;
}

/**
 * 跨能源类型的参考卡（ARCH 3.5.1）
 *
 * 刻意不显示 similarity：它是"可比维度子集"口径，和主卡的相似度不同源，
 * 两个数字并排放会让人直接比大小（比的是两把不同的尺子）。
 * 只给"它和你选的第 1 名更像在哪几项"，差异行沿用 diffs 的原顺序，不重排。
 */
function crossCardMarkup(cross, specByMetric, isEv, cfg) {
  const label = (cfg.energy_labels || {})[cross.energy_type] || cross.energy_type || '其他能源';
  // 差异行最多 3 条（diffs 已按 |delta_pct| 降序，这里只截断不排序）
  const rows = cross.diffs
    .slice(0, 3)
    .map((d) => diffRow(d, specByMetric.get(d.metric), isEv))
    .join('');

  return `<article class="mcard mcard--cross">
    <header class="mc-head">
      <span class="mc-rank mc-rank--cross" aria-hidden="true">≠</span>
      <span class="mc-id">
        <span class="mc-brand">跨能源参考 · ${esc(label)}</span>
        <span class="mc-name">${esc(cross.brand)} ${esc(nameWithoutBrand(cross))}</span>
      </span>
    </header>
    <p class="mc-cross-note">它和你选的能源类型不同，本不该混在一起比。
      但在双方都有的 ${cross.comparable_metrics.length} 个维度上，它比你选的同类型第 1 名更接近。</p>
    <ul class="mc-diffs">${rows}</ul>
  </article>`;
}

/**
 * 匹配范围说明（ARCH 3.5.1）：告诉用户这 3 辆是从哪个池子里挑的
 *
 * 降级必须明说，否则用户会以为"库里就这么几台纯电"。
 */
function scopeNote(scope, cfg) {
  if (!scope) return '按 8 维加权距离排序；相似度只由匹配引擎给出，页面不重算';
  const labels = cfg.energy_labels || {};
  const typeLabel = labels[scope.energy_type] || scope.energy_type || '同类型';
  if (scope.level === 'same_type') {
    return `只在${typeLabel}车里挑（${scope.candidates} 款）· 按 8 维加权距离排序；相似度只由匹配引擎给出，页面不重算`;
  }
  if (scope.level === 'same_group') {
    const types = ((cfg.energy && cfg.energy.groups && cfg.energy.groups[scope.group]) || [])
      .map((t) => labels[t] || t)
      .join(' / ');
    return `库里还没有${typeLabel}车，退到同大类（${types}）里挑（${scope.candidates} 款）`;
  }
  return `库里没有${typeLabel}车，退到全库（${scope.candidates} 款）`;
}

/**
 * 渲染整块结果区
 *
 * @param {object} matchResult MatchResult（ARCH 3.5 / 3.5.1）
 * @param {object} cfg         data/match_data.json
 * @param {{isEv: boolean}} ctx 用户车的动力类型（决定电池 / 续航两维是否出现）
 * @returns {string} HTML
 */
export function renderResult(matchResult, cfg, { isEv = true, configScore = 0 } = {}) {
  const specByMetric = new Map(cfg.dimensions.map((d) => [d.metric, d]));
  const matches = matchResult.matches || [];
  const cross = matchResult.cross_energy_match || null;
  if (!matches.length) {
    return '<p class="muted">匹配库里没有可比的车型。</p>';
  }

  const cards = matches
    .map((m) => cardMarkup(m, specByMetric, isEv))
    .join('');
  const crossCard = cross ? crossCardMarkup(cross, specByMetric, isEv, cfg) : '';

  return `<div class="match-head">
      <h2>最像的 ${matches.length} 辆车</h2>
      <p class="match-sub">${esc(scopeNote(matchResult.match_scope, cfg))}</p>
    </div>
    ${gaugeMarkup(matches[0], matchResult.weights_used, cfg)}
    ${radarMarkup(matches, { isEv, configScore })}
    <div class="mcards">${cards}</div>
    ${crossCard}
    <p class="match-note">「你」= 按你造的参数算出的车。「它的指导价」是真实车官方价；
      你这边没有单点售价，用制造成本带（BOM 估算 ~ 成本 × 溢价上限）表达不确定性，
      价格维度按其他维度的一半计权。</p>`;
}
