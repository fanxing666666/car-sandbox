/**
 * 参数化正视 / 俯视车图（P1「三视图」）
 *
 * 造型按参考图重画：正视是"宽肩 + 圆润舱盖 + 大梯形格栅 + 后掠灯"，
 * 俯视是"胶囊车身 + 一整块黑色玻璃座舱 + 五座布局"，不再用方块拼。
 * 图上每一根线仍由 CarInput 推出来（车宽 / 车高 / 离地 / 长 / 轴距 / 溜背 / 轮径 / 座位数）。
 *
 * 性能沿用侧视约定：车图每帧整体重建，所以不加滤镜；
 * 地面阴影 / 灯晕一律用静态 radialGradient，避免每帧申请滤镜缓冲（SPEC §13.4 #2）。
 */

const VW = 1000;
const clamp = (v, a, b) => Math.min(Math.max(Number(v) || 0, a), b);
const r1 = (n) => Math.round(n * 10) / 10;

/** config.seat_layout → 座位数（与 match.js 的 SEAT_LAYOUT_MAP 同口径） */
const SEAT_LAYOUT_MAP = { s4: 4, s5: 5, s6: 6, s7: 7 };

function seatsOf(p) {
  const n = Number(p.seats);
  if (Number.isFinite(n) && n >= 4 && n <= 7) return Math.round(n);
  return SEAT_LAYOUT_MAP[p.seat_layout] || 5;
}

/** 后掠式前灯：内窄外宽的一条薄楔形（参考图里灯组很细，外侧带橙色转角灯） */
function headlightPoly(x0, x1, y, h, flip = false) {
  const w = x1 - x0;
  const pt = (dx, dy) => `${r1(flip ? x1 - dx : x0 + dx)} ${r1(y + dy)}`;
  return `M ${pt(0, h * 0.16)} L ${pt(w * 0.16, 0)} L ${pt(w, h * 0.16)}
          L ${pt(w, h * 0.76)} L ${pt(w * 0.22, h)} L ${pt(0, h * 0.8)} Z`;
}

// ============================================================
// 一、正视
// ============================================================

/**
 * @param {object} p CarInput 相关字段 + energy_type
 * @returns {string} SVG
 */
export function buildFrontSvg(p) {
  const width = clamp(p.width_mm, 1600, 2100);
  const height = clamp(p.height_mm, 1300, 1900);
  const gc = clamp(p.ground_clearance_mm, 100, 250);
  const wheel = clamp(p.wheel_diameter_in, 16, 22);
  const cd = clamp(p.cd, 0.2, 0.45);
  const isIce = p.energy_type === 'ice' || p.energy_type === 'hev';

  const VH = 560;
  const GROUND = 470;
  const s = Math.min(560 / width, 420 / height);
  const cw = width * s;
  const ch = height * s;
  const cx = VW / 2;
  const x0 = cx - cw / 2;
  const x1 = cx + cw / 2;
  const yRoof = GROUND - ch;
  const yBottom = GROUND - gc * s;
  const yShoulder = yRoof + ch * 0.44;     // 舱盖线（风挡下沿）
  const faceH = yBottom - yShoulder;       // 前脸可用高度（车灯/格栅都按它算）

  // 舱顶宽度：风阻越低，A 柱收得越狠（与侧视同一套直觉）
  const rake = clamp((0.45 - cd) / 0.25, 0, 1);
  const gw = cw * (0.3 - 0.02 * rake);
  const gx0 = cx - gw;
  const gx1 = cx + gw;
  const wsBot = cw * 0.32;                 // 风挡下沿半宽（比车身收一截，才看得出 A 柱）
  const wsTop = gw - 4;                    // 风挡上沿半宽

  // 后视镜：按真实车比例，镜壳高 ≈ 车高 7.5%（约 110 mm），外伸 ≈ 车宽 5.5%（约 100 mm）
  const mirH = ch * 0.075;
  const mirW = cw * 0.055;
  const mirY = yShoulder + 14;             // 落到车门垂直边上（避开车身肩部圆角），镜壳与车身不留缝

  const rTire = ((wheel * 25.4) / 2 + 95) * s;
  const tireW = cw * 0.07;
  const axleY = GROUND - rTire;

  // 座舱：从肩线向车顶收拢的拱形（A 柱根部落到翼子板上，肩线才露得出来）
  const cabinD = [
    `M ${r1(cx - cw * 0.42)} ${r1(yShoulder + 8)}`,
    `C ${r1(cx - cw * 0.44)} ${r1(yShoulder - ch * 0.2)} ${r1(gx0 - 10)} ${r1(yRoof + 16)} ${r1(gx0 + 2)} ${r1(yRoof + 6)}`,
    `L ${r1(gx1 - 2)} ${r1(yRoof + 6)}`,
    `C ${r1(gx1 + 10)} ${r1(yRoof + 16)} ${r1(cx + cw * 0.44)} ${r1(yShoulder - ch * 0.2)} ${r1(cx + cw * 0.42)} ${r1(yShoulder + 8)}`,
    'Z',
  ].join(' ');

  // 风挡：下宽上窄的梯形（参考图的驾驶舱就是这种收口）
  const wsD = [
    `M ${r1(cx - wsBot)} ${r1(yShoulder + 2)}`,
    `C ${r1(cx - wsBot + 6)} ${r1(yShoulder - ch * 0.16)} ${r1(gx0 - 4)} ${r1(yRoof + 30)} ${r1(cx - wsTop)} ${r1(yRoof + 20)}`,
    `L ${r1(cx + wsTop)} ${r1(yRoof + 20)}`,
    `C ${r1(gx1 + 4)} ${r1(yRoof + 30)} ${r1(cx + wsBot - 6)} ${r1(yShoulder - ch * 0.16)} ${r1(cx + wsBot)} ${r1(yShoulder + 2)}`,
    'Z',
  ].join(' ');

  // 前脸尺寸：全部按 faceH（肩线到保险杠）算，不能用含离地高度的整车高
  const hlW = cw * 0.15;
  const hlH = faceH * 0.12;
  const hlY = yShoulder + faceH * 0.13;
  const hlL0 = x0 + cw * 0.035;
  const hlR1 = x1 - cw * 0.035;

  const gTop = yShoulder + faceH * 0.22;
  const gBot = yShoulder + faceH * 0.72;
  const gTopHalf = cw * 0.19;
  const gBotHalf = cw * 0.24;
  const grilleD = `M ${r1(cx - gTopHalf)} ${r1(gTop)} L ${r1(cx + gTopHalf)} ${r1(gTop)}
    L ${r1(cx + gBotHalf)} ${r1(gBot)} L ${r1(cx - gBotHalf)} ${r1(gBot)} Z`;
  const slats = Array.from({ length: 9 }, (_, i) => {
    const t = (i + 1) / 10;
    const xa = cx - gTopHalf + 2 * gTopHalf * t;
    const xb = cx - gBotHalf + 2 * gBotHalf * t;
    const inset = 6;
    const ya = gTop + inset;
    const yb = gBot - inset * 0.6;
    return `<path d="M ${r1(xa)} ${r1(ya)} L ${r1(xb)} ${r1(yb)}" stroke="${isIce ? '#0a0f17' : '#3a4658'}"
      stroke-width="${r1(isIce ? 4.2 : 2.4)}" stroke-linecap="round"/>`;
  }).join('');

  const intakeH = faceH * 0.16;
  const intakeY = yBottom - intakeH - faceH * 0.05;
  const sideW = cw * 0.16;                 // 两侧进气口（参考图前脸是"两侧大、中间小"）

  const widthLabel = `车宽 ${Math.round(width)} · 车高 ${Math.round(height)} mm`;
  const gcLabel = `离地 ${Math.round(gc)}`;

  return `
<svg viewBox="0 0 ${VW} ${VH}" xmlns="http://www.w3.org/2000/svg" role="img"
     aria-label="参数化正视车图：车宽 ${Math.round(width)} mm，车高 ${Math.round(height)} mm">
  <defs>
    <radialGradient id="fvSpot" cx="50%" cy="56%" r="62%">
      <stop offset="0%" stop-color="#223248"/>
      <stop offset="55%" stop-color="#151c27"/>
      <stop offset="100%" stop-color="#111318"/>
    </radialGradient>
    <linearGradient id="fvBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4a5a72"/>
      <stop offset="38%" stop-color="#33415a"/>
      <stop offset="100%" stop-color="#161d29"/>
    </linearGradient>
    <linearGradient id="fvCabin" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#3f4f68"/>
      <stop offset="100%" stop-color="#1b2331"/>
    </linearGradient>
    <linearGradient id="fvGlass" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0%" stop-color="#2a4059"/>
      <stop offset="55%" stop-color="#101a2b"/>
      <stop offset="100%" stop-color="#080d15"/>
    </linearGradient>
    <linearGradient id="fvGleam" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="fvLamp" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#dce9ff" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#dce9ff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="fvShadow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.78"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="fvCabinClip"><path d="${cabinD}"/></clipPath>
  </defs>

  <rect width="${VW}" height="${VH}" fill="url(#fvSpot)"/>
  <ellipse cx="${r1(cx)}" cy="${GROUND + 2}" rx="${r1(cw * 0.54)}" ry="18" fill="url(#fvShadow)"/>

  <!-- 轮胎：只从保险杠下沿露出一截 -->
  <rect x="${r1(cx - cw * 0.44 - tireW / 2)}" y="${r1(axleY - rTire)}"
        width="${r1(tireW)}" height="${r1(rTire * 2)}" rx="${r1(tireW * 0.4)}"
        fill="#0a0c12" stroke="#2b3444" stroke-width="1.4"/>
  <rect x="${r1(cx + cw * 0.44 - tireW / 2)}" y="${r1(axleY - rTire)}"
        width="${r1(tireW)}" height="${r1(rTire * 2)}" rx="${r1(tireW * 0.4)}"
        fill="#0a0c12" stroke="#2b3444" stroke-width="1.4"/>

  <!-- 车身主体：宽肩、圆角、下沿内收 -->
  <rect x="${r1(x0)}" y="${r1(yShoulder - 14)}" width="${r1(cw)}"
        height="${r1(yBottom - yShoulder + 14)}" rx="${r1(cw * 0.075)}"
        fill="url(#fvBody)" stroke="#5d6f8b" stroke-width="1.6"/>
  <path d="M ${r1(x0 + cw * 0.06)} ${r1(yBottom - 6)} Q ${r1(cx)} ${r1(yBottom + 10)}
           ${r1(x1 - cw * 0.06)} ${r1(yBottom - 6)}" fill="none"
        stroke="#0d1219" stroke-opacity="0.55" stroke-width="3"/>

  <!-- 座舱拱形 + 风挡 -->
  <path d="${cabinD}" fill="url(#fvCabin)" stroke="#5d6f8b" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="${wsD}" fill="url(#fvGlass)" stroke="#2f4664" stroke-width="1.2" stroke-linejoin="round"/>
  <g clip-path="url(#fvCabinClip)">
    <path d="M ${r1(gx0 - 6)} ${r1(yShoulder)} L ${r1(cx - gw + 16)} ${r1(yRoof + 14)}
             L ${r1(cx - gw + 40)} ${r1(yRoof + 14)} L ${r1(gx0 + 22)} ${r1(yShoulder)} Z"
          fill="url(#fvGleam)"/>
    <path d="M ${r1(gx1 - 22)} ${r1(yShoulder)} L ${r1(cx + gw - 40)} ${r1(yRoof + 14)}
             L ${r1(cx + gw - 20)} ${r1(yRoof + 14)} L ${r1(gx1 + 4)} ${r1(yShoulder)} Z"
          fill="url(#fvGleam)" opacity="0.6"/>
    <path d="${wsD}" fill="none" stroke="#0b111a" stroke-width="4" stroke-linejoin="round"/>
  </g>
  <!-- 车顶高光 -->
  <path d="M ${r1(cx - gw + 30)} ${r1(yRoof + 10)} Q ${r1(cx)} ${r1(yRoof + 2)} ${r1(cx + gw - 30)} ${r1(yRoof + 10)}"
        fill="none" stroke="#c9d8f2" stroke-opacity="0.28" stroke-width="2.4"/>

  <!-- 舱盖折线：从车标向两侧翼子板散开 -->
  <path d="M ${r1(cx)} ${r1(yShoulder + 16)} Q ${r1(cx - cw * 0.2)} ${r1(yShoulder + 2)} ${r1(cx - cw * 0.36)} ${r1(yShoulder + 22)}"
        fill="none" stroke="#0e141d" stroke-opacity="0.45" stroke-width="2"/>
  <path d="M ${r1(cx)} ${r1(yShoulder + 16)} Q ${r1(cx + cw * 0.2)} ${r1(yShoulder + 2)} ${r1(cx + cw * 0.36)} ${r1(yShoulder + 22)}"
        fill="none" stroke="#0e141d" stroke-opacity="0.45" stroke-width="2"/>
  <path d="M ${r1(cx - cw * 0.3)} ${r1(yShoulder + 4)} L ${r1(cx + cw * 0.3)} ${r1(yShoulder + 4)}"
        fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="3"/>

  <!-- 灯晕（静态渐变） -->
  <ellipse cx="${r1(hlL0 + hlW * 0.55)}" cy="${r1(hlY + hlH * 0.5)}"
           rx="${r1(hlW * 0.55)}" ry="${r1(hlH * 1.5)}" fill="url(#fvLamp)"/>
  <ellipse cx="${r1(hlR1 - hlW * 0.55)}" cy="${r1(hlY + hlH * 0.5)}"
           rx="${r1(hlW * 0.55)}" ry="${r1(hlH * 1.5)}" fill="url(#fvLamp)"/>

  <!-- 后掠前灯 + 外侧转角反光片 -->
  <path d="${headlightPoly(hlL0, hlL0 + hlW, hlY, hlH)}" fill="#eef5ff"/>
  <path d="${headlightPoly(hlR1 - hlW, hlR1, hlY, hlH, true)}" fill="#eef5ff"/>
  <path d="${headlightPoly(hlL0 + 4, hlL0 + hlW - 4, hlY + hlH * 0.3, hlH * 0.42)}" fill="#8fb4e8" opacity="0.8"/>
  <path d="${headlightPoly(hlR1 - hlW + 4, hlR1 - 4, hlY + hlH * 0.3, hlH * 0.42, true)}" fill="#8fb4e8" opacity="0.8"/>
  <path d="M ${r1(hlL0 + 2)} ${r1(hlY + hlH * 0.2)} L ${r1(hlL0 + hlW * 0.1)} ${r1(hlY + hlH * 0.05)}
           L ${r1(hlL0 + hlW * 0.12)} ${r1(hlY + hlH * 0.5)} Z" fill="#ffb26b" opacity="0.9"/>
  <path d="M ${r1(hlR1 - 2)} ${r1(hlY + hlH * 0.2)} L ${r1(hlR1 - hlW * 0.1)} ${r1(hlY + hlH * 0.05)}
           L ${r1(hlR1 - hlW * 0.12)} ${r1(hlY + hlH * 0.5)} Z" fill="#ffb26b" opacity="0.9"/>

  <!-- 大梯形格栅 + 竖条 + 车标 -->
  <path d="${grilleD}" fill="${isIce ? '#080c12' : '#111a26'}"
        stroke="#6c7f9c" stroke-width="3" stroke-linejoin="round"/>
  <g opacity="${isIce ? 1 : 0.75}">${slats}</g>
  <circle cx="${r1(cx)}" cy="${r1(gTop - 4)}" r="${r1(cw * 0.028)}" fill="#1a2432"
          stroke="#8da6c8" stroke-width="1.6"/>
  <path d="M ${r1(cx - cw * 0.014)} ${r1(gTop - 12)} L ${r1(cx + cw * 0.014)} ${r1(gTop - 12)}
           L ${r1(cx)} ${r1(gTop + 2)} Z" fill="#b9cdf0"/>

  <!-- 下进气 + 侧通风 + 前唇 -->
  <rect x="${r1(cx - cw * 0.15)}" y="${r1(intakeY + intakeH * 0.42)}" width="${r1(cw * 0.3)}"
        height="${r1(intakeH * 0.52)}" rx="${r1(intakeH * 0.24)}" fill="#0a0f17" stroke="#43536b" stroke-width="1.4"/>
  <rect x="${r1(x0 + cw * 0.03)}" y="${r1(intakeY)}" width="${r1(sideW)}"
        height="${r1(intakeH)}" rx="${r1(intakeH * 0.3)}" fill="#0a0f17"
        stroke="#43536b" stroke-width="1.4"/>
  <rect x="${r1(x1 - cw * 0.03 - sideW)}" y="${r1(intakeY)}" width="${r1(sideW)}"
        height="${r1(intakeH)}" rx="${r1(intakeH * 0.3)}" fill="#0a0f17"
        stroke="#43536b" stroke-width="1.4"/>
  <path d="M ${r1(x0 + cw * 0.04)} ${r1(yBottom - 4)} L ${r1(x1 - cw * 0.04)} ${r1(yBottom - 4)}"
        stroke="#8ea6c6" stroke-opacity="0.45" stroke-width="2.4"/>

  <!-- 后视镜：胶囊镜壳 + 短支臂，尺寸按真实车（高≈车高 7.5%，每侧外伸≈车宽 4.5%） -->
  <path d="M ${r1(x0 - mirW * 0.5)} ${r1(mirY + mirH * 0.82)} L ${r1(x0 + mirW * 0.12)} ${r1(mirY + mirH * 1.22)}"
        stroke="#2a3648" stroke-width="${r1(mirH * 0.2)}" stroke-linecap="round"/>
  <rect x="${r1(x0 - mirW * 0.75)}" y="${r1(mirY)}" width="${r1(mirW)}"
        height="${r1(mirH)}" rx="${r1(mirH * 0.3)}"
        fill="#33415a" stroke="#6f86a8" stroke-width="1.3"/>
  <path d="M ${r1(x0 - mirW * 0.66)} ${r1(mirY + mirH * 0.34)} L ${r1(x0 + mirW * 0.14)} ${r1(mirY + mirH * 0.26)}"
        stroke="#8ea6c6" stroke-opacity="0.34" stroke-width="1.6"/>
  <path d="M ${r1(x1 + mirW * 0.5)} ${r1(mirY + mirH * 0.82)} L ${r1(x1 - mirW * 0.12)} ${r1(mirY + mirH * 1.22)}"
        stroke="#2a3648" stroke-width="${r1(mirH * 0.2)}" stroke-linecap="round"/>
  <rect x="${r1(x1 - mirW * 0.25)}" y="${r1(mirY)}" width="${r1(mirW)}"
        height="${r1(mirH)}" rx="${r1(mirH * 0.3)}"
        fill="#33415a" stroke="#6f86a8" stroke-width="1.3"/>
  <path d="M ${r1(x1 + mirW * 0.66)} ${r1(mirY + mirH * 0.34)} L ${r1(x1 - mirW * 0.14)} ${r1(mirY + mirH * 0.26)}"
        stroke="#8ea6c6" stroke-opacity="0.34" stroke-width="1.6"/>

  <!-- 只留一条很淡的宽度线，标注集中到底部一行 -->
  <g stroke="#4d6c96" stroke-width="1" fill="none" opacity="0.7">
    <path d="M ${r1(x0)} ${GROUND + 22} L ${r1(x1)} ${GROUND + 22}"/>
    <path d="M ${r1(x0)} ${GROUND + 16} L ${r1(x0)} ${GROUND + 28}"/>
    <path d="M ${r1(x1)} ${GROUND + 16} L ${r1(x1)} ${GROUND + 28}"/>
  </g>
  <g class="cs-dim" fill="#9fb6d6" font-size="22"
     font-family="ui-monospace, SFMono-Regular, Consolas, monospace">
    <text x="${r1(cx)}" y="${GROUND + 52}" text-anchor="middle">${widthLabel}</text>
    <text class="cs-dim-sm" x="${r1(x0)}" y="${GROUND + 52}" text-anchor="start"
          fill="#7c8698" font-size="18">${gcLabel}</text>
  </g>
  <text class="cs-dim-sm" x="${r1(x0)}" y="34" fill="#8a90a0" font-size="18"
        font-family="inherit">正视 · 轮距 ${Math.round(width * 0.86)} mm</text>
</svg>`.trim();
}

// ============================================================
// 二、俯视
// ============================================================

/**
 * @param {object} p CarInput 相关字段 + seat_layout
 * @returns {string} SVG
 */
export function buildTopSvg(p) {
  const L = clamp(p.length_mm, 3800, 5300);
  const width = clamp(p.width_mm, 1600, 2100);
  const wb = clamp(p.wheelbase_mm, 2400, 3300);
  const wheel = clamp(p.wheel_diameter_in, 16, 22);
  const coupe = clamp(p.coupe_angle_deg, 0, 45) / 45;
  const seats = seatsOf(p);

  const VH = 340;
  const s = Math.min(760 / L, 200 / width);
  const carL = L * s;
  const carW = width * s;
  const cx = VW / 2;
  const cy = 166;
  const x0 = cx - carL / 2;
  const x1 = cx + carL / 2;
  const y0 = cy - carW / 2;
  const y1 = cy + carW / 2;

  const ux = (u) => x0 + carL * u;
  /** 座舱（玻璃）范围：溜背越大，后沿越靠前 */
  const uRear = 0.3 + 0.06 * coupe;
  const uFront = 0.78;
  const inset = carW * 0.105;              // 玻璃离车身侧边
  const roofH = carW - inset * 2;

  // 后视镜：俯视是一块横置镜壳，长 ≈ 车长 4.2%（约 200 mm），厚 ≈ 车宽 5.5%（约 100 mm）
  const mirU = 0.72;                        // 镜壳纵向位置（A 柱根部）
  const mirL = carL * 0.05;
  const mirT = carW * 0.06;

  const over = ((L - wb) / 2) * s;
  const xRearAxle = x0 + over;
  const xFrontAxle = x1 - over;
  const tireLen = ((wheel * 25.4) + 190) * s * 0.5;
  const tireW = carW * 0.07;

  // 五座：2 + 3；四座 2+2；六座 2+2+2；七座 2+3+2
  const seatW = carW * 0.19;
  const seatH = carL * 0.05;
  const seatMark = (u, dy) => `<rect data-seat="1" x="${r1(ux(u) - seatW / 2)}"
      y="${r1(cy + dy - seatH / 2)}" width="${r1(seatW)}" height="${r1(seatH)}"
      rx="${r1(seatH * 0.36)}" fill="#17232f" fill-opacity="0.92"
      stroke="#a8c4e8" stroke-opacity="0.6" stroke-width="1.3"/>`;

  const frontSeats = [seatMark(0.62, -carW * 0.19), seatMark(0.62, carW * 0.19)];
  const midSpread = seats === 4 || seats === 6 ? 0.19 : 0.26;
  const midCount = seats === 4 || seats === 6 ? 2 : 3;
  const midSeats = midCount === 2
    ? [seatMark(0.45, -carW * midSpread), seatMark(0.45, carW * midSpread)]
    : [
        seatMark(0.45, -carW * midSpread),
        seatMark(0.45, 0),
        seatMark(0.45, carW * midSpread),
      ];
  const backSeats = seats >= 6
    ? [seatMark(0.33, -carW * 0.18), seatMark(0.33, carW * 0.18)]
    : [];
  const seatLabel = `${seats} 座`;

  return `
<svg viewBox="0 0 ${VW} ${VH}" xmlns="http://www.w3.org/2000/svg" role="img"
     aria-label="参数化俯视车图：车长 ${Math.round(L)} mm，车宽 ${Math.round(width)} mm，${seatLabel}">
  <defs>
    <radialGradient id="tvSpot" cx="50%" cy="50%" r="66%">
      <stop offset="0%" stop-color="#223248"/>
      <stop offset="55%" stop-color="#151c27"/>
      <stop offset="100%" stop-color="#111318"/>
    </radialGradient>
    <linearGradient id="tvBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4b5b74"/>
      <stop offset="45%" stop-color="#33415a"/>
      <stop offset="100%" stop-color="#171e2a"/>
    </linearGradient>
    <linearGradient id="tvGlass" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#0b1420"/>
      <stop offset="46%" stop-color="#1b2c44"/>
      <stop offset="100%" stop-color="#080e17"/>
    </linearGradient>
    <linearGradient id="tvGleam" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="tvGlassClip">
      <rect x="${r1(ux(uRear))}" y="${r1(y0 + inset)}"
            width="${r1(carL * (uFront - uRear))}" height="${r1(roofH)}"
            rx="${r1(roofH * 0.26)}"/>
    </clipPath>
  </defs>

  <rect width="${VW}" height="${VH}" fill="url(#tvSpot)"/>

  <!-- 轮胎：只在车身两侧露一条很窄的边（俯视基本看不见轮胎，看到的是轮拱阴影） -->
  ${[xRearAxle, xFrontAxle].map((ax) => `
    <rect x="${r1(ax - tireLen / 2)}" y="${r1(y0 - tireW * 0.16)}" width="${r1(tireLen)}"
          height="${r1(tireW * 0.7)}" rx="${r1(tireW * 0.3)}" fill="#0a0e15" opacity="0.9"/>
    <rect x="${r1(ax - tireLen / 2)}" y="${r1(y1 - tireW * 0.54)}" width="${r1(tireLen)}"
          height="${r1(tireW * 0.7)}" rx="${r1(tireW * 0.3)}" fill="#0a0e15" opacity="0.9"/>`).join('')}

  <!-- 胶囊车身 -->
  <rect x="${r1(x0)}" y="${r1(y0)}" width="${r1(carL)}" height="${r1(carW)}"
        rx="${r1(carW * 0.46)}" fill="url(#tvBody)" stroke="#5d6f8b" stroke-width="1.6"/>

  <!-- 前后翼子板折线 + 中缝，模仿参考图的钣金高光 -->
  <path d="M ${r1(ux(0.9))} ${r1(y0 + carW * 0.16)} Q ${r1(ux(0.97))} ${r1(cy)} ${r1(ux(0.9))} ${r1(y1 - carW * 0.16)}"
        fill="none" stroke="#ffffff" stroke-opacity="0.1" stroke-width="2.2"/>
  <path d="M ${r1(ux(0.1))} ${r1(y0 + carW * 0.18)} Q ${r1(ux(0.04))} ${r1(cy)} ${r1(ux(0.1))} ${r1(y1 - carW * 0.18)}"
        fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="2.2"/>
  <path d="M ${r1(ux(0.82))} ${r1(cy)} L ${r1(ux(0.96))} ${r1(cy)}" stroke="#0d1219"
        stroke-opacity="0.35" stroke-width="1.4"/>

  <!-- 一整块黑色玻璃座舱（参考图里整个舱就是一个深色整体） -->
  <rect x="${r1(ux(uRear))}" y="${r1(y0 + inset)}" width="${r1(carL * (uFront - uRear))}"
        height="${r1(roofH)}" rx="${r1(roofH * 0.26)}"
        fill="url(#tvGlass)" stroke="#22344c" stroke-width="1.2"/>
  <g clip-path="url(#tvGlassClip)">
    <!-- 前风挡下沿 / 后窗上沿：只留两道很淡的玻璃分界 -->
    <path d="M ${r1(ux(0.71))} ${r1(y0 + inset)} Q ${r1(ux(0.665))} ${r1(cy)} ${r1(ux(0.71))} ${r1(y1 - inset)}"
          fill="none" stroke="#41618a" stroke-opacity="0.45" stroke-width="1.6"/>
    <path d="M ${r1(ux(0.36))} ${r1(y0 + inset)} Q ${r1(ux(0.4))} ${r1(cy)} ${r1(ux(0.36))} ${r1(y1 - inset)}"
          fill="none" stroke="#41618a" stroke-opacity="0.4" stroke-width="1.6"/>
    <!-- 反光斜带（很淡，避免整块玻璃发灰） -->
    <path d="M ${r1(ux(0.36))} ${r1(y0 + inset)} L ${r1(ux(0.54))} ${r1(y1 - inset)}
             L ${r1(ux(0.6))} ${r1(y1 - inset)} L ${r1(ux(0.42))} ${r1(y0 + inset)} Z"
          fill="url(#tvGleam)" opacity="0.55"/>
    <!-- B 柱 -->
    <path d="M ${r1(ux(0.53))} ${r1(y0 + inset)} L ${r1(ux(0.53))} ${r1(y1 - inset)}"
          stroke="#2a3a50" stroke-width="2"/>
    <!-- 座椅：五个位置一眼可数 -->
    ${[...frontSeats, ...midSeats, ...backSeats].join('')}
  </g>

  <!-- 后视镜：柄 + 横置镜壳，只向外伸约一个镜壳厚 -->
  <rect x="${r1(ux(mirU) - carW * 0.008)}" y="${r1(y0 - mirT * 0.55)}" width="${r1(carW * 0.016)}"
        height="${r1(mirT * 0.7)}" rx="${r1(carW * 0.006)}" fill="#273445"/>
  <rect x="${r1(ux(mirU) - carW * 0.008)}" y="${r1(y1 - mirT * 0.15)}" width="${r1(carW * 0.016)}"
        height="${r1(mirT * 0.7)}" rx="${r1(carW * 0.006)}" fill="#273445"/>
  <rect x="${r1(ux(mirU) - mirL / 2)}" y="${r1(y0 - mirT * 0.92)}" width="${r1(mirL)}"
        height="${r1(mirT)}" rx="${r1(mirT * 0.32)}" fill="#33415a" stroke="#6f86a8" stroke-width="1.1"/>
  <rect x="${r1(ux(mirU) - mirL / 2)}" y="${r1(y1 - mirT * 0.08)}" width="${r1(mirL)}"
        height="${r1(mirT)}" rx="${r1(mirT * 0.32)}" fill="#33415a" stroke="#6f86a8" stroke-width="1.1"/>

  <!-- 前后灯：参考图里是很细的一条 -->
  <rect x="${r1(x1 - carW * 0.062)}" y="${r1(y0 + carW * 0.17)}" width="${r1(carW * 0.036)}"
        height="${r1(carW * 0.14)}" rx="${r1(carW * 0.018)}" fill="#eaf3ff" opacity="0.9"/>
  <rect x="${r1(x1 - carW * 0.062)}" y="${r1(y1 - carW * 0.31)}" width="${r1(carW * 0.036)}"
        height="${r1(carW * 0.14)}" rx="${r1(carW * 0.018)}" fill="#eaf3ff" opacity="0.9"/>
  <rect x="${r1(x0 + carW * 0.075)}" y="${r1(y0 + carW * 0.19)}" width="${r1(carW * 0.038)}"
        height="${r1(carW * 0.12)}" rx="${r1(carW * 0.017)}" fill="#c94a44" opacity="0.9"/>
  <rect x="${r1(x0 + carW * 0.075)}" y="${r1(y1 - carW * 0.31)}" width="${r1(carW * 0.038)}"
        height="${r1(carW * 0.12)}" rx="${r1(carW * 0.017)}" fill="#c94a44" opacity="0.9"/>

  <!-- 一条底部标注，不再满图箭头 -->
  <g class="cs-dim" fill="#9fb6d6" font-size="22"
     font-family="ui-monospace, SFMono-Regular, Consolas, monospace">
    <text x="${r1(cx)}" y="${r1(y1 + 62)}" text-anchor="middle">车长 ${Math.round(L)} · 车宽 ${Math.round(width)} · 轴距 ${Math.round(wb)} mm</text>
  </g>
  <text class="cs-dim-sm" x="34" y="38" fill="#8a90a0" font-size="18" font-family="inherit">俯视 · ${seatLabel} · 前 →</text>
</svg>`.trim();
}
