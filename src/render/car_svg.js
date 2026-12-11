/**
 * 参数化侧视车图（板块 4.5，SPEC §19 决策 9「参数化 2D 三视图」的第一视图）
 *
 * 原则：图上每一根线都由 11 个参数推出来，没有任何写死的车形坐标。
 * 各参数的几何去向：
 *   车长 length_mm        → 整车像素宽度（并决定统一比例尺）
 *   车高 height_mm        → 车顶高度（与车长一起决定比例尺，保证不出框）
 *   车宽 width_mm         → 地面投影阴影宽度（侧视看不到车宽，只能用阴影表达）
 *   轴距 wheelbase_mm     → 前后轮心间距，同时决定前后悬长度
 *   离地间隙 gc_mm        → 车身下沿到地面的距离
 *   轮径 wheel_in         → 轮胎外径（轮辋 + 95mm 胎壁）
 *   溜背角 coupe_angle    → 后顶高度与后窗起点位置
 *   风阻 cd               → 风挡倾角（低风阻 = 更斜的 A 柱）
 *   能源类型 / 功率 / 电池 / 排量 → 左上角文字标注（不是几何量，不假装）
 *
 * 引擎未接入的 5 个参数里，前 4 个（轴距/离地/溜背/轮径）在这里是**真实几何**，
 * 不是伪造的数字反馈（ARCH 3.2 ⏳ / HANDOFF 板块 4.5 约定 3）。
 */

const VW = 1000;      // viewBox 宽
const VH = 380;       // viewBox 高
const GROUND = 320;   // 地面基线
const MAX_W = 900;    // 车长最多占多少像素
const MAX_H = 286;    // 车高最多占多少像素

const clamp = (v, a, b) => Math.min(Math.max(Number(v) || 0, a), b);
const r1 = (n) => Math.round(n * 10) / 10;

/** 5 辐轮毂的辐条（角度均分，纯几何） */
function spokes(cx, cy, radius) {
  const out = [];
  for (let i = 0; i < 5; i += 1) {
    const a = (Math.PI * 2 * i) / 5 - Math.PI / 2;
    out.push(
      `<line x1="${r1(cx)}" y1="${r1(cy)}" x2="${r1(cx + Math.cos(a) * radius)}" y2="${r1(
        cy + Math.sin(a) * radius,
      )}" stroke="#39404e" stroke-width="3" stroke-linecap="round"/>`,
    );
  }
  return out.join('');
}

/**
 * 生成一张侧视车图（SVG 字符串）
 *
 * @param {object} p CarInput 的相关字段 + 能源标注
 * @returns {string} SVG 标记
 */
export function buildCarSvg(p) {
  const L = clamp(p.length_mm, 3800, 5300);
  const Wmm = clamp(p.width_mm, 1600, 2100);
  const Hmm = clamp(p.height_mm, 1300, 1900);
  const WB = clamp(p.wheelbase_mm, 2400, 3300);
  const GC = clamp(p.ground_clearance_mm, 100, 250);
  const ANG = clamp(p.coupe_angle_deg, 0, 45);
  const WHEEL = clamp(p.wheel_diameter_in, 16, 22);
  const CD = clamp(p.cd, 0.2, 0.45);

  // 比例尺：车长与车高都不得出框，取更严格的那个（长宽高比例因此保持真实）
  const s = Math.min(MAX_W / L, MAX_H / Hmm);
  const carW = L * s;
  const x0 = (VW - carW) / 2;
  const x1 = x0 + carW;

  const bodyBottomY = GROUND - GC * s;      // 离地间隙 → 车身下沿
  const roofTopY = GROUND - Hmm * s;        // 车高 → 车顶
  const H = bodyBottomY - roofTopY;         // 车身本体高度（不含离地），屏幕坐标向下为正，必须取正值
  const coupe = ANG / 45;                   // 溜背角归一化
  const rake = (0.45 - CD) / 0.25;          // 风阻越低，A 柱越斜（0..1）

  // 轮胎：轮辋半径 + 95mm 胎壁
  const rTire = ((WHEEL * 25.4) / 2 + 95) * s;
  const over = ((L - WB) / 2) * s;          // 前后悬
  const xFrontAxle = x0 + over;
  const xRearAxle = x1 - over;

  // 车身关键线
  const beltY = bodyBottomY - H * 0.46;     // 腰线（车窗下沿）
  const hoodY = bodyBottomY - H * 0.34;     // 机盖
  const rearDeckY = bodyBottomY - H * 0.40; // 尾箱上沿
  const trunkX = x0 + carW * 0.09;

  // 溜背角：后窗上沿越靠前、越低
  const uRearRoof = 0.16 + 0.16 * coupe;
  const rearRoofY = roofTopY + H * (0.06 + 0.34 * coupe);
  const roofPeakX = x0 + carW * 0.5;
  const roofFrontX = x0 + carW * (0.70 - 0.06 * rake);   // 风阻决定前顶位置
  const cowlX = x0 + carW * (0.80 + 0.04 * rake);        // A 柱落点
  const hoodFrontX = x0 + carW * 0.955;

  // ---- 车身轮廓 ----
  const bodyD = [
    `M ${r1(x0)} ${r1(bodyBottomY)}`,
    `L ${r1(x0)} ${r1(bodyBottomY - H * 0.26)}`,
    `C ${r1(x0)} ${r1(bodyBottomY - H * 0.36)} ${r1(x0 + carW * 0.022)} ${r1(rearDeckY)} ${r1(
      trunkX,
    )} ${r1(rearDeckY)}`,
    `L ${r1(x0 + carW * uRearRoof)} ${r1(rearRoofY)}`,
    `C ${r1(x0 + carW * 0.32)} ${r1(rearRoofY - H * 0.1)} ${r1(roofPeakX - carW * 0.1)} ${r1(
      roofTopY,
    )} ${r1(roofPeakX)} ${r1(roofTopY)}`,
    `L ${r1(roofFrontX)} ${r1(roofTopY + H * 0.02)}`,
    `C ${r1(x0 + carW * 0.74)} ${r1(roofTopY + H * 0.02)} ${r1(cowlX - carW * 0.03)} ${r1(
      beltY - H * 0.04,
    )} ${r1(cowlX)} ${r1(beltY)}`,
    `L ${r1(hoodFrontX)} ${r1(hoodY)}`,
    `L ${r1(x1)} ${r1(bodyBottomY - H * 0.22)}`,
    `L ${r1(x1)} ${r1(bodyBottomY)}`,
    'Z',
  ].join(' ');

  // ---- 车窗（后窗下角 → 后窗上角 → 前窗上角 → 前窗下角）----
  const winBotY = beltY - H * 0.02;
  const winD = [
    `M ${r1(x0 + carW * 0.14)} ${r1(winBotY)}`,
    `L ${r1(x0 + carW * (uRearRoof - 0.05))} ${r1(rearRoofY + H * 0.1)}`,
    `L ${r1(roofFrontX + carW * 0.02)} ${r1(roofTopY + H * 0.07)}`,
    `L ${r1(cowlX - carW * 0.015)} ${r1(winBotY)}`,
    'Z',
  ].join(' ');

  // ---- 细节：门缝、充电口 / 进气格栅 ----
  const doorX = x0 + carW * 0.46;
  const isIce = p.energy_type === 'ice' || p.energy_type === 'hev';
  const frontDetail = isIce
    ? // 燃油车：车头进气格栅
      `<rect x="${r1(x1 - carW * 0.055)}" y="${r1(bodyBottomY - H * 0.19)}" width="${r1(
        carW * 0.045,
      )}" height="${r1(H * 0.1)}" rx="2" fill="#0b0d11" stroke="#2f3542" stroke-width="1"/>`
    : // 电车：后翼子板上的充电口
      `<circle cx="${r1(x0 + carW * 0.11)}" cy="${r1(beltY + H * 0.08)}" r="${r1(
        Math.max(3, carW * 0.008),
      )}" fill="none" stroke="#3d4553" stroke-width="1.5"/>`;

  // ---- 标注文字（全部来自参数，不是编的数字）----
  const energyLabel = {
    bev: '纯电',
    phev: '插电混动',
    erev: '增程',
    hev: '油电混动',
    ice: '燃油',
  }[p.energy_type] || '纯电';
  const spec = isIce
    ? `${energyLabel} · ${Number(p.engine_displacement_l || 0).toFixed(1)} L · ${Math.round(
        p.motor_power_kw || 0,
      )} kW`
    : `${energyLabel} · ${Math.round(p.motor_power_kw || 0)} kW · ${Number(
        p.battery_kwh || 0,
      ).toFixed(0)} kWh`;
  const dims = `${Math.round(L)} × ${Math.round(Wmm)} × ${Math.round(Hmm)} mm`;

  return `
<svg viewBox="0 0 ${VW} ${VH}" xmlns="http://www.w3.org/2000/svg" role="img"
     aria-label="参数化侧视车图：${dims}">
  <defs>
    <linearGradient id="bodyFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2b3240"/>
      <stop offset="55%" stop-color="#1f242e"/>
      <stop offset="100%" stop-color="#171b23"/>
    </linearGradient>
  </defs>

  <!-- 地面投影：宽度就是车宽 -->
  <ellipse cx="${r1((x0 + x1) / 2)}" cy="${GROUND + 4}" rx="${r1((Wmm * s) / 2)}" ry="7"
           fill="rgba(0,0,0,0.55)"/>
  <line x1="0" y1="${GROUND}" x2="${VW}" y2="${GROUND}" stroke="#20242d" stroke-width="1"/>

  <!-- 车身 -->
  <path d="${bodyD}" fill="url(#bodyFill)" stroke="#3a4252" stroke-width="2"
        stroke-linejoin="round"/>
  <!-- 轮拱：挖掉车身下沿，让轮子露出来 -->
  <circle cx="${r1(xFrontAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire * 1.12)}"
          fill="#111318"/>
  <circle cx="${r1(xRearAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire * 1.12)}"
          fill="#111318"/>

  <!-- 车窗 -->
  <path d="${winD}" fill="rgba(130,175,255,0.10)" stroke="rgba(150,190,255,0.32)"
        stroke-width="1.5" stroke-linejoin="round"/>
  <!-- 门缝 + 门把手 -->
  <line x1="${r1(doorX)}" y1="${r1(winBotY)}" x2="${r1(doorX)}" y2="${r1(
    bodyBottomY - H * 0.04,
  )}" stroke="#2c3340" stroke-width="1.5"/>
  <rect x="${r1(doorX + carW * 0.02)}" y="${r1(beltY + H * 0.06)}" width="${r1(
    carW * 0.03,
  )}" height="3" rx="1.5" fill="#4a5262"/>
  ${frontDetail}

  <!-- 车轮 -->
  <g>
    <circle cx="${r1(xFrontAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire)}"
            fill="#0c0e13" stroke="#3d4553" stroke-width="2.5"/>
    <circle cx="${r1(xFrontAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire * 0.62)}"
            fill="none" stroke="#2b3140" stroke-width="1.5"/>
    ${spokes(xFrontAxle, GROUND - rTire, rTire * 0.58)}
    <circle cx="${r1(xFrontAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire * 0.16)}"
            fill="#4a5262"/>
  </g>
  <g>
    <circle cx="${r1(xRearAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire)}"
            fill="#0c0e13" stroke="#3d4553" stroke-width="2.5"/>
    <circle cx="${r1(xRearAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire * 0.62)}"
            fill="none" stroke="#2b3140" stroke-width="1.5"/>
    ${spokes(xRearAxle, GROUND - rTire, rTire * 0.58)}
    <circle cx="${r1(xRearAxle)}" cy="${r1(GROUND - rTire)}" r="${r1(rTire * 0.16)}"
            fill="#4a5262"/>
  </g>

  <!-- 文字标注 -->
  <text x="16" y="26" fill="#8a90a0" font-size="15" font-family="inherit">${spec}</text>
  <text x="${VW - 16}" y="26" fill="#5f6673" font-size="14" text-anchor="end"
        font-family="inherit">侧视 · ${dims}</text>
</svg>`.trim();
}
