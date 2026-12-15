/**
 * 参数化侧视车图（板块 4.5 / 视觉 A2「蓝图展厅」）
 *
 * 原则不变：图上每一根线都由 11 个参数推出来，没有任何写死的车形坐标。
 * 本轮只改"怎么画"，不改"算不算"：不新增数字、不动引擎、不动 ARCH 契约。
 *
 * 造型分三层：
 *   1) 轮廓：前悬 / 后悬 / 前后保险杠圆角 / 轮眉 / 机盖 / 尾箱，
 *      全部由 u（车长比例，0=车尾 1=车头）与 t（车身高度比例，0=车身下沿 1=车顶）推导；
 *   2) 光影：车身三段渐变 + 顶面高光带 + 玻璃渐变与 45° 反光斑 + 轮拱径向阴影
 *      + 地面阴影与 8% 倒影 + 背景中心聚光；
 *   3) 尺子：车长 / 轴距 / 车高 / 离地间隙四条工程标注，拖滑块时跟着变，
 *      把"参数化"从口号变成看得见的东西。
 *
 * 性能：整张图每帧重建（app.js 的 rAF），所以只保留 2 个 filter（地面阴影与倒影的模糊）。
 * 灯晕用静态 radialGradient 椭圆实现，避免每帧申请滤镜缓冲（SPEC §13.4 #2 要求拖动 60fps）。
 * 轮毂、立柱、门缝全部是纯路径/圆，不加滤镜。
 */

const VW = 1000;      // viewBox 宽
const VH = 420;       // viewBox 高（含上下两条尺寸标注带）
const GROUND = 320;   // 地面基线
const MAX_W = 780;    // 车长最多占多少像素（A2：两侧各留 110 的呼吸）
const MAX_H = 236;    // 车身最多占多少像素（车顶与顶部尺寸线之间还留 38）

const clamp = (v, a, b) => Math.min(Math.max(Number(v) || 0, a), b);
const r1 = (n) => Math.round(n * 10) / 10;

/** 10 辐轮毂的辐条：内窄外宽的细长条，角度均分（参考图的多辐轻量化轮圈） */
function spokes(cx, cy, radius) {
  const N = 10;
  const rIn = radius * 0.26;
  const rOut = radius * 0.99;
  const wIn = radius * 0.042;
  const wOut = radius * 0.085;
  const out = [];
  for (let i = 0; i < N; i += 1) {
    const a = (Math.PI * 2 * i) / N - Math.PI / 2;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const nx = -sn;   // 辐条宽度方向
    const ny = c;
    const pt = (r, w) => `${r1(cx + c * r + nx * w)} ${r1(cy + sn * r + ny * w)}`;
    out.push(
      `<path d="M ${pt(rIn, wIn)} L ${pt(rOut, wOut)} L ${pt(rOut, -wOut)} L ${pt(
        rIn,
        -wIn,
      )} Z" fill="#b9c6da"/>`,
    );
  }
  return out.join('');
}

/**
 * 刹车卡钳：盘沿上一段四分之一圆弧（橙色）
 * 画在辐条之前，所以只在辐条缝隙里透出来，不会糊成一坨亮色。
 */
function caliper(cx, cy, radius) {
  const a0 = (132 * Math.PI) / 180;
  const a1 = (222 * Math.PI) / 180;
  const p0 = `${r1(cx + Math.cos(a0) * radius)} ${r1(cy + Math.sin(a0) * radius)}`;
  const p1 = `${r1(cx + Math.cos(a1) * radius)} ${r1(cy + Math.sin(a1) * radius)}`;
  return `<path d="M ${p0} A ${r1(radius)} ${r1(radius)} 0 0 1 ${p1}"
            fill="none" stroke="var(--caliper, #ff8a3d)" stroke-width="${r1(radius * 0.17)}"
            stroke-linecap="round"/>`;
}

/**
 * 生成一张侧视车图（SVG 字符串）
 *
 * @param {object} p CarInput 的相关字段 + 能源标注
 * @returns {string} SVG 标记
 */
export function buildCarSvg(p) {
  const L = clamp(p.length_mm, 3800, 5300);
  const Hmm = clamp(p.height_mm, 1300, 1900);
  const WB = clamp(p.wheelbase_mm, 2400, 3300);
  const GC = clamp(p.ground_clearance_mm, 100, 250);
  const ANG = clamp(p.coupe_angle_deg, 0, 45);
  const WHEEL = clamp(p.wheel_diameter_in, 16, 22);
  const CD = clamp(p.cd, 0.2, 0.45);
  const Wmm = clamp(p.width_mm, 1600, 2100);

  // 比例尺：车长与车高都不得出框，取更严格的那个（长宽高比例因此保持真实）
  const s = Math.min(MAX_W / L, MAX_H / Hmm);
  const carW = L * s;
  const x0 = (VW - carW) / 2;
  const x1 = x0 + carW;
  const yBottom = GROUND - GC * s;   // 离地间隙 → 车身下沿
  const yRoof = GROUND - Hmm * s;    // 车高 → 车顶
  const Hpx = yBottom - yRoof;       // 车身本体高度（不含离地）

  /** u：车长比例（0=车尾 1=车头）→ 屏幕 x */
  const ux = (u) => x0 + carW * u;
  /** t：车身高度比例（0=车身下沿 1=车顶）→ 屏幕 y */
  const ty = (t) => yBottom - Hpx * t;
  /** 一个点的 "x y" 文本 */
  const P = (u, t) => `${r1(ux(u))} ${r1(ty(t))}`;

  const coupe = ANG / 45;                        // 溜背角归一化 0..1
  const rake = clamp((0.45 - CD) / 0.25, 0, 1);  // 风阻越低，A 柱越斜 0..1

  // ---- 轮廓关键点（u 随溜背角 / 风阻移动，t 固定为造型比例）----
  const uDeckFront = 0.2;                        // 尾箱与 C 柱的交界
  const uRoofRear = 0.41 - 0.1 * coupe;          // 溜背越大，车顶越靠前
  const uPeak = 0.545;                           // 车顶最高点
  const uRoofFront = 0.632;                      // 车顶前沿
  const uCowl = 0.72 + 0.03 * rake;              // A 柱落点（前风挡下沿）：往后挪，机盖变长、座舱靠后
  const uHood = 0.937;                           // 机盖前沿

  const pC1 = { u: uDeckFront + (uRoofRear - uDeckFront) * 0.34, t: 0.635 + (0.974 - 0.635) * 0.4 };
  const pC2 = { u: uDeckFront + (uRoofRear - uDeckFront) * 0.72, t: 0.635 + (0.974 - 0.635) * 0.86 };
  const rC1 = { u: uRoofRear + (uPeak - uRoofRear) * 0.3, t: 0.993 };
  const rC2 = { u: uRoofRear + (uPeak - uRoofRear) * 0.62, t: 1 };
  const fC1 = { u: uPeak + (uRoofFront - uPeak) * 0.35, t: 1 };
  const fC2 = { u: uPeak + (uRoofFront - uPeak) * 0.72, t: 0.985 };
  const hC1 = { u: uCowl + (uHood - uCowl) * 0.31, t: 0.645 };
  const hC2 = { u: uCowl + (uHood - uCowl) * 0.68, t: 0.627 };

  // ---- 车身轮廓：车尾 → 尾箱 → C 柱 → 车顶 → 前风挡 → 机盖 → 保险杠 ----
  const bodyD = [
    `M ${P(0.012, 0)}`,
    `C ${P(0.0013, 0.075)} ${P(-0.0023, 0.169)} ${P(0.004, 0.27)}`,
    `C ${P(0.0027, 0.394)} ${P(0.0126, 0.5)} ${P(0.035, 0.562)}`,
    `L ${P(uDeckFront, 0.635)}`,
    `C ${P(pC1.u, pC1.t)} ${P(pC2.u, pC2.t)} ${P(uRoofRear, 0.974)}`,
    `C ${P(rC1.u, rC1.t)} ${P(rC2.u, rC2.t)} ${P(uPeak, 1)}`,
    `C ${P(fC1.u, fC1.t)} ${P(fC2.u, fC2.t)} ${P(uRoofFront, 0.956)}`,
    `L ${P(uCowl, 0.659)}`,
    `C ${P(hC1.u, hC1.t)} ${P(hC2.u, hC2.t)} ${P(uHood, 0.603)}`,
    `C ${P(0.9733, 0.585)} ${P(0.992, 0.543)} ${P(0.996, 0.478)}`,
    `C ${P(0.9992, 0.394)} ${P(0.9974, 0.297)} ${P(0.992, 0.212)}`,
    `C ${P(0.9867, 0.1205)} ${P(0.9833, 0.0537)} ${P(0.977, 0)}`,
    'Z',
  ].join(' ');

  // 顶面高光带：从尾箱一路贴到前风挡下沿（车顶被"灯"打亮的那条边）
  const topEdgeD = [
    `M ${P(uDeckFront, 0.635)}`,
    `C ${P(pC1.u, pC1.t)} ${P(pC2.u, pC2.t)} ${P(uRoofRear, 0.974)}`,
    `C ${P(rC1.u, rC1.t)} ${P(rC2.u, rC2.t)} ${P(uPeak, 1)}`,
    `C ${P(fC1.u, fC1.t)} ${P(fC2.u, fC2.t)} ${P(uRoofFront, 0.956)}`,
    `L ${P(uCowl, 0.659)}`,
  ].join(' ');

  // ---- 车窗：下沿贴腰线，上沿比车顶低约 0.045H（玻璃有厚度感）----
  const beltT = 0.651;
  const guBase = 0.19 + 0.06 * coupe;
  const guRearTop = uRoofRear - 0.015;
  const guFrontTop = uRoofFront - 0.02;
  const guCowl = uCowl - 0.017;
  const glassD = [
    `M ${P(guBase, beltT)}`,
    `C ${P(guBase + 0.04, 0.742)} ${P(guRearTop - 0.05, 0.886)} ${P(guRearTop, 0.9225)}`,
    `C ${P(uPeak - 0.09, 0.944)} ${P(uPeak + 0.02, 0.953)} ${P(guFrontTop, 0.938)}`,
    `L ${P(guCowl, 0.667)}`,
    `L ${P(guCowl, beltT)}`,
    'Z',
  ].join(' ');

  // ---- 轮胎与轴距 ----
  const rTire = ((WHEEL * 25.4) / 2 + 95) * s;
  const over = ((L - WB) / 2) * s;
  const xRearAxle = x0 + over;
  const xFrontAxle = x1 - over;
  const axleY = GROUND - rTire;
  const archR = rTire * 1.14;   // 轮眉贴紧轮胎（参考图：缝隙只有一个指头宽）
  const archChord = Math.sqrt(Math.max(0, archR * archR - (yBottom - axleY) * (yBottom - axleY)));

  /** 轮拱：从车身下沿起拱到另一侧下沿（sweep=1 = 走上半圆） */
  const archD = (cx) =>
    `M ${r1(cx - archChord)} ${r1(yBottom)} A ${r1(archR)} ${r1(archR)} 0 0 1 ${r1(
      cx + archChord,
    )} ${r1(yBottom)}`;

  // ---- 细节：门缝 / 门把手 / 后视镜 / 充电口 ----
  const isIce = p.energy_type === 'ice' || p.energy_type === 'hev';
  const doorH = r1(ty(0.06));
  const handleY = r1(ty(0.582));
  const handleW = r1(carW * 0.04);
  const handleH = r1(Math.max(3.2, Hpx * 0.019));
  const portR = r1(Math.max(4, carW * 0.0117));

  const frontDetail = isIce
    ? `<rect x="${r1(ux(0.9))}" y="${r1(ty(0.30))}" width="${r1(carW * 0.05)}" height="${r1(
        Hpx * 0.12,
      )}" rx="3" fill="#0b1018" stroke="#4a576d" stroke-width="1.2"/>`
    : `<circle cx="${r1(ux(0.1))}" cy="${r1(ty(0.272))}" r="${portR}" fill="none"
        stroke="#55637c" stroke-width="1.6"/>`;

  // ---- 尺寸标注：车长 / 车高 / 轴距 / 离地 ----
  const dimX = r1(x1 + 54);          // 车高标注线的 x
  const dimY = r1((yRoof + GROUND) / 2);
  const gcX = r1(x0 - 14);
  const gcY = r1((yBottom + GROUND) / 2 + 6);

  // ---- 地面阴影 / 倒影 / 聚光 ----
  const cxCar = r1((x0 + x1) / 2);
  const shadowRy = r1(Math.max(5, Hpx * 0.042));

  /** 一只车轮：胎 → 胎侧沟 → 轮辋亮圈 → 轮辋 → 卡钳 → 辐条 → 中心盖 */
  const wheelG = (cx) => {
    const r = rTire;
    return `
  <g>
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r)}" fill="#0a0c12"
            stroke="#2b3444" stroke-width="1.8"/>
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r * 0.82)}" fill="none"
            stroke="#161d27" stroke-width="${r1(r * 0.07)}"/>
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r * 0.735)}" fill="none"
            stroke="#a9b8cd" stroke-width="1.8"/>
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r * 0.70)}" fill="#0d131c"/>
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r * 0.655)}" fill="url(#csRim)"/>
    ${caliper(cx, axleY, r * 0.58)}
    ${spokes(cx, axleY, r * 0.62)}
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r * 0.118)}" fill="#cfdaea"/>
    <circle cx="${r1(cx)}" cy="${r1(axleY)}" r="${r1(r * 0.042)}" fill="#2a3444"/>
  </g>`;
  };

  // ---- 文字标注（全部来自参数，不是编的数字）----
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
     aria-label="参数化侧视车图：${dims}，轴距 ${Math.round(WB)} mm">
  <defs>
    <radialGradient id="csSpot" cx="50%" cy="55%" r="62%">
      <stop offset="0%" stop-color="#1d2a3d"/>
      <stop offset="45%" stop-color="#141b26"/>
      <stop offset="100%" stop-color="#111318"/>
    </radialGradient>
    <radialGradient id="csFloor" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#2a6bff" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#2a6bff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="csBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#414c61"/>
      <stop offset="38%" stop-color="#2a3445"/>
      <stop offset="100%" stop-color="#141a24"/>
    </linearGradient>
    <linearGradient id="csGlass" x1="0" y1="0" x2="0.15" y2="1">
      <stop offset="0%" stop-color="#31496a"/>
      <stop offset="45%" stop-color="#16233a"/>
      <stop offset="100%" stop-color="#0a1019"/>
    </linearGradient>
    <linearGradient id="csGlare" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="csArch" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.92"/>
      <stop offset="72%" stop-color="#000000" stop-opacity="0.42"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="csRim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3c4860"/>
      <stop offset="100%" stop-color="#1d2532"/>
    </linearGradient>
    <linearGradient id="csFade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="30%" stop-color="#8a8a8a"/>
      <stop offset="70%" stop-color="#242424"/>
      <stop offset="100%" stop-color="#000000"/>
    </linearGradient>
    <radialGradient id="csLampCool" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#dce9ff" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#dce9ff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="csLampWarm" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ff4d4d" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#ff4d4d" stop-opacity="0"/>
    </radialGradient>
    <filter id="csSoft" x="-20%" y="-160%" width="140%" height="420%">
      <feGaussianBlur stdDeviation="8"/>
    </filter>
    <filter id="csRefl" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur stdDeviation="4"/>
    </filter>
    <mask id="csFadeMask">
      <rect x="0" y="${GROUND}" width="${VW}" height="120" fill="url(#csFade)"/>
    </mask>
    <mask id="csShellMask">
      <path d="${bodyD}" fill="#ffffff"/>
      <circle cx="${r1(xRearAxle)}" cy="${r1(axleY)}" r="${r1(archR)}" fill="#000000"/>
      <circle cx="${r1(xFrontAxle)}" cy="${r1(axleY)}" r="${r1(archR)}" fill="#000000"/>
    </mask>
    <clipPath id="csGlassClip">
      <path d="${glassD}"/>
    </clipPath>
  </defs>

  <!-- 背景：中心聚光，四周压暗 -->
  <rect width="${VW}" height="${VH}" fill="url(#csSpot)"/>
  <ellipse cx="${cxCar}" cy="${r1(GROUND - 6)}" rx="${r1(carW * 0.55)}" ry="${r1(
    Hpx * 0.4,
  )}" fill="url(#csFloor)"/>
  <line x1="30" y1="${GROUND}" x2="${VW - 30}" y2="${GROUND}" stroke="#26303f" stroke-width="1"/>

  <!-- 车底倒影：只倒下半身，5% + 模糊 + 快速淡出（不糊的话会变成一块蓝板）-->
  <g mask="url(#csFadeMask)" opacity="0.05" filter="url(#csRefl)">
    <g transform="translate(0,${GROUND * 2}) scale(1,-1)">
      <path d="${bodyD}" fill="#7d90ad"/>
    </g>
  </g>

  <!-- 地面阴影 -->
  <ellipse cx="${cxCar}" cy="${r1(GROUND + 3)}" rx="${r1(carW * 0.456)}" ry="${shadowRy}"
           fill="#000000" opacity="0.85" filter="url(#csSoft)"/>

  <!-- 车身：三段渐变 + 下裙压暗 + 腰线（轮拱处用 mask 真正挖空）-->
  <g mask="url(#csShellMask)">
    <path d="${bodyD}" fill="url(#csBody)" stroke="#55637c" stroke-width="1.6"
          stroke-linejoin="round"/>
    <path d="M ${P(0.05, 0.257)} L ${P(0.97, 0.3)}" fill="none" stroke="#0d1219"
          stroke-width="${r1(Math.max(6, Hpx * 0.045))}" opacity="0.45"/>
    <path d="M ${P(0.2, 0.295)} L ${P(0.985, 0.341)}" fill="none" stroke="#5d6c86"
          stroke-width="1.2" opacity="0.55"/>
  </g>

  <!-- 顶面高光带：白色 10% 宽描边 + 一道硬边（不用滤镜）-->
  <path d="${topEdgeD}" fill="none" stroke="#ffffff" stroke-opacity="0.10"
        stroke-width="7" stroke-linecap="round"/>
  <path d="${topEdgeD}" fill="none" stroke="#ffffff" stroke-opacity="0.24"
        stroke-width="1.4" stroke-linecap="round"/>

  <!-- 车窗：渐变 + 45° 反光斜斑 -->
  <path d="${glassD}" fill="url(#csGlass)" stroke="#3d5679" stroke-width="1.4"
        stroke-linejoin="round"/>
  <g clip-path="url(#csGlassClip)">
    <path d="M ${r1(ux(guBase) - carW * 0.005)} ${r1(ty(0.64))}
             L ${r1(ux(guBase) + carW * 0.16)} ${r1(ty(1.03))}
             L ${r1(ux(guBase) + carW * 0.31)} ${r1(ty(1.03))}
             L ${r1(ux(guBase) + carW * 0.145)} ${r1(ty(0.64))} Z" fill="url(#csGlare)"/>
    <path d="M ${P(0.58, 0.594)} L ${P(0.705, 1.05)} L ${P(0.756, 0.967)} L ${P(0.628, 0.584)} Z"
          fill="#ffffff" opacity="0.05"/>
    <!-- 立柱：A 柱沿前风挡斜边（被玻璃裁掉外侧一半，正好压在玻璃边沿上）-->
    <path d="M ${P(guFrontTop, 0.936)} L ${P(guCowl, 0.667)} L ${P(guCowl, beltT)}"
          fill="none" stroke="#0b111a" stroke-width="14" stroke-linejoin="round"/>
    <path d="M ${P(guFrontTop - 0.006, 0.930)} L ${P(guCowl - 0.006, 0.667)}"
          fill="none" stroke="#6f829f" stroke-opacity="0.5" stroke-width="1"/>
    <!-- B 柱 -->
    <path d="M ${P(0.502, 0.95)} L ${P(0.498, beltT)}" fill="none" stroke="#0b111a"
          stroke-width="7"/>
    <!-- C 柱（后三角窗前方的粗柱）-->
    <path d="M ${P(guRearTop - 0.006, 0.912)} L ${P(guBase + 0.008, beltT)}" fill="none"
          stroke="#0b111a" stroke-width="20"/>
    <!-- 后门后沿：把后三角窗从后门玻璃里切出来 -->
    <path d="M ${P(0.272, 0.95)} L ${P(0.274, beltT)}" fill="none" stroke="#0b111a"
          stroke-width="4.5"/>
  </g>
  <path d="M ${P(guBase, beltT)} L ${P(guCowl, beltT)}" stroke="#ffffff"
        stroke-opacity="0.12" stroke-width="1.2"/>

  <!-- 门缝 / 门把手 / 后视镜（门缝用车身 mask 裁一刀，永远不会画到轮子上去）-->
  <g mask="url(#csShellMask)">
    <path d="M ${P(0.272, beltT)} C ${P(0.271, 0.5)} ${P(0.272, 0.3)} ${P(0.271, 0.02)}"
          fill="none" stroke="#212b39" stroke-width="1.6"/>
    <path d="M ${P(0.498, beltT)} C ${P(0.497, 0.5)} ${P(0.498, 0.3)} ${P(0.497, 0.02)}"
          fill="none" stroke="#212b39" stroke-width="1.6"/>
    <path d="M ${P(guCowl, beltT)} C ${P(guCowl - 0.004, 0.5)} ${P(guCowl - 0.008, 0.3)}
             ${P(guCowl - 0.012, 0.02)}" fill="none" stroke="#212b39" stroke-width="1.6"/>
    <rect x="${r1(ux(0.512))}" y="${handleY}" width="${handleW}" height="${handleH}"
          rx="${r1(Number(handleH) / 2)}" fill="#71819c" stroke="#39465c" stroke-width="1"/>
    <rect x="${r1(ux(0.284))}" y="${handleY}" width="${handleW}" height="${handleH}"
          rx="${r1(Number(handleH) / 2)}" fill="#71819c" stroke="#39465c" stroke-width="1"/>
  </g>
  <path d="M ${P(uCowl + 0.002, 0.636)} L ${P(uCowl + 0.012, 0.654)}" fill="none"
        stroke="#3a4659" stroke-width="3"/>
  <path d="M ${P(uCowl - 0.004, 0.644)} C ${P(uCowl + 0.006, 0.682)} ${P(uCowl + 0.030, 0.684)}
           ${P(uCowl + 0.036, 0.658)} C ${P(uCowl + 0.040, 0.638)} ${P(uCowl + 0.010, 0.629)}
           ${P(uCowl - 0.004, 0.644)} Z" fill="#334156" stroke="#5f7295" stroke-width="1.2"/>
  <path d="M ${P(uCowl + 0.002, 0.653)} C ${P(uCowl + 0.012, 0.674)} ${P(uCowl + 0.026, 0.674)}
           ${P(uCowl + 0.033, 0.661)}" fill="none" stroke="#93a8c8" stroke-opacity="0.55"
        stroke-width="1.2"/>

  <!-- 轮拱：径向阴影 + 轮眉立边 -->
  <circle cx="${r1(xRearAxle)}" cy="${r1(axleY)}" r="${r1(archR * 0.98)}" fill="url(#csArch)"/>
  <circle cx="${r1(xFrontAxle)}" cy="${r1(axleY)}" r="${r1(archR * 0.98)}" fill="url(#csArch)"/>
  <path d="${archD(xRearAxle)}" fill="none" stroke="#3a4659" stroke-width="2"/>
  <path d="${archD(xFrontAxle)}" fill="none" stroke="#3a4659" stroke-width="2"/>

  <!-- 车轮 -->
  ${wheelG(xRearAxle)}${wheelG(xFrontAxle)}

  <!-- 前灯（冷白）/ 尾灯（红）：柔光在外，实心灯体用车身 mask 裁一刀，保证永远长在车身上 -->
  <ellipse cx="${r1(ux(0.93))}" cy="${r1(ty(0.54))}" rx="${r1(carW * 0.075)}"
           ry="${r1(Hpx * 0.09)}" fill="url(#csLampCool)"/>
  <ellipse cx="${r1(ux(0.03))}" cy="${r1(ty(0.4))}" rx="${r1(carW * 0.05)}"
           ry="${r1(Hpx * 0.08)}" fill="url(#csLampWarm)"/>
  <g mask="url(#csShellMask)">
    <!-- 前灯：五边形切面灯组（全直线，不用曲线/圆）-->
    <path d="M ${P(0.884, 0.524)} L ${P(0.912, 0.572)} L ${P(0.948, 0.578)}
             L ${P(0.967, 0.548)} L ${P(0.951, 0.515)} Z" fill="#e8f1ff"
          stroke-linejoin="miter"/>
    <path d="M ${P(0.892, 0.533)} L ${P(0.914, 0.562)} L ${P(0.946, 0.567)}" fill="none"
          stroke="#8fb4e8" stroke-width="2" stroke-opacity="0.85"/>
    <path d="M ${P(0.910, 0.540)} L ${P(0.921, 0.566)} L ${P(0.941, 0.572)} L ${P(0.930, 0.545)}
             Z" fill="#ffffff" opacity="0.75"/>
    <path d="M ${P(0.951, 0.515)} L ${P(0.938, 0.517)} L ${P(0.958, 0.545)} Z"
          fill="#9dc0ee" opacity="0.55"/>
    <rect x="${r1(ux(0.012))}" y="${r1(ty(0.47))}" width="${r1(carW * 0.033)}"
          height="${r1(Hpx * 0.17)}" rx="2.5" fill="#c94a44"/>
    <path d="M ${r1(ux(0.024))} ${r1(ty(0.445))} L ${r1(ux(0.024))} ${r1(ty(0.325))}"
          stroke="#ff8a7a" stroke-width="2" opacity="0.7" stroke-linecap="round"/>
  </g>
  ${frontDetail}

  <!-- 工程标注：车长 / 车高 / 轴距 / 离地 -->
  <g stroke="#4d6c96" stroke-width="1" fill="none">
    <path d="M ${r1(x0)} 46 L ${r1(x1)} 46"/>
    <path d="M ${r1(x0)} 40 L ${r1(x0)} 52"/>
    <path d="M ${r1(x1)} 40 L ${r1(x1)} 52"/>
    <path d="M ${gcX} ${r1(yBottom)} L ${gcX} ${GROUND}"/>
    <path d="M ${r1(Number(gcX) - 6)} ${r1(yBottom)} L ${r1(Number(gcX) + 6)} ${r1(yBottom)}"/>
    <path d="M ${r1(Number(gcX) - 6)} ${GROUND} L ${r1(Number(gcX) + 6)} ${GROUND}"/>
    <path d="M ${dimX} ${r1(yRoof)} L ${dimX} ${GROUND}"/>
    <path d="M ${r1(Number(dimX) - 6)} ${r1(yRoof)} L ${r1(Number(dimX) + 6)} ${r1(yRoof)}"/>
    <path d="M ${r1(Number(dimX) - 6)} ${GROUND} L ${r1(Number(dimX) + 6)} ${GROUND}"/>
    <path d="M ${r1(xRearAxle)} 356 L ${r1(xFrontAxle)} 356"/>
    <path d="M ${r1(xRearAxle)} 350 L ${r1(xRearAxle)} 362"/>
    <path d="M ${r1(xFrontAxle)} 350 L ${r1(xFrontAxle)} 362"/>
  </g>
  <g class="cs-dim" fill="#9fb6d6" font-size="20"
     font-family="ui-monospace, SFMono-Regular, Consolas, monospace">
    <text x="${cxCar}" y="36" text-anchor="middle">车长 ${Math.round(L)} mm</text>
    <text x="${r1((xRearAxle + xFrontAxle) / 2)}" y="380" text-anchor="middle">轴距 ${Math.round(
      WB,
    )} mm</text>
    <text x="${r1(Number(dimX) + 18)}" y="${dimY}" text-anchor="middle"
          transform="rotate(-90 ${r1(Number(dimX) + 18)} ${dimY})">车高 ${Math.round(Hmm)} mm</text>
    <text class="cs-dim-sm" x="${r1(x0 - 22)}" y="${gcY}" text-anchor="end" font-size="17">离地 ${Math.round(GC)}</text>
  </g>
  <text class="cs-dim-sm" x="${r1(x0)}" y="26" fill="#8a90a0" font-size="17"
        font-family="inherit">${spec}</text>
</svg>`.trim();
}
