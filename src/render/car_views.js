/**
 * 参数化正视 / 俯视车图（P1「三视图」）
 *
 * 与侧视同一套原则：图上每根线都由 CarInput 推出来，没有写死的车形坐标。
 * 分工（SPEC §13.3）：
 *   正视 —— 车宽、轮距、姿态、前脸（侧视里车宽完全看不见，用户拖了会以为坏了）
 *   俯视 —— 座椅布局、长轴比、轮距
 *
 * 性能沿用侧视的约定：车图每帧整体重建，所以不加滤镜；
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

/** 前灯：五边形切面（与侧视同一造型语言，全直线不用圆） */
function headlightPoly(x0, x1, y, h, flip = false) {
  const w = x1 - x0;
  const pt = (dx, dy) => `${r1(flip ? x1 - dx : x0 + dx)} ${r1(y + dy)}`;
  return `M ${pt(0, h * 0.2)} L ${pt(w * 0.18, 0)} L ${pt(w, h * 0.16)}
          L ${pt(w * 0.9, h)} L ${pt(0, h * 0.8)} Z`;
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

  const VH = 420;
  const GROUND = 330;
  const s = Math.min(560 / width, 230 / height);
  const cw = width * s;
  const ch = height * s;
  const cx = VW / 2;
  const x0 = cx - cw / 2;
  const x1 = cx + cw / 2;
  const yRoof = GROUND - ch;
  const yBottom = GROUND - gc * s;
  const bodyH = yBottom - yRoof;
  const yShoulder = yRoof + bodyH * 0.4;

  // 车顶比车身窄：风阻越低，收得越狠（与侧视 A 柱斜度同一套直觉）
  const rake = clamp((0.45 - cd) / 0.25, 0, 1);
  const gw = cw * (0.82 - 0.1 * rake);
  const gx0 = cx - gw / 2;
  const gx1 = cx + gw / 2;

  const rTire = ((wheel * 25.4) / 2 + 95) * s;
  const tireW = cw * 0.075;
  const axleY = GROUND - rTire;

  const bodyD = [
    `M ${r1(x0 + 18)} ${r1(yBottom)}`,
    `L ${r1(x1 - 18)} ${r1(yBottom)}`,
    `Q ${r1(x1)} ${r1(yBottom)} ${r1(x1)} ${r1(yBottom - 18)}`,
    `L ${r1(x1)} ${r1(yShoulder + 10)}`,
    `Q ${r1(x1)} ${r1(yShoulder)} ${r1(x1 - 14)} ${r1(yShoulder)}`,
    `L ${r1(gx1 + 10)} ${r1(yShoulder)}`,
    `Q ${r1(gx1)} ${r1(yShoulder)} ${r1(gx1)} ${r1(yShoulder - 16)}`,
    `L ${r1(gx1)} ${r1(yRoof + 26)}`,
    `Q ${r1(gx1)} ${r1(yRoof + 8)} ${r1(gx1 - 16)} ${r1(yRoof + 8)}`,
    `L ${r1(gx0 + 16)} ${r1(yRoof + 8)}`,
    `Q ${r1(gx0)} ${r1(yRoof + 8)} ${r1(gx0)} ${r1(yRoof + 26)}`,
    `L ${r1(gx0)} ${r1(yShoulder - 16)}`,
    `Q ${r1(gx0)} ${r1(yShoulder)} ${r1(gx0 - 10)} ${r1(yShoulder)}`,
    `L ${r1(x0 + 14)} ${r1(yShoulder)}`,
    `Q ${r1(x0)} ${r1(yShoulder)} ${r1(x0)} ${r1(yShoulder + 10)}`,
    `L ${r1(x0)} ${r1(yBottom - 18)}`,
    `Q ${r1(x0)} ${r1(yBottom)} ${r1(x0 + 18)} ${r1(yBottom)}`,
    'Z',
  ].join(' ');

  // 前风挡：上窄下宽
  const wsTopY = yRoof + 18;
  const wsBotY = yShoulder - 8;
  const wsTopHalf = gw / 2 - 16;
  const wsBotHalf = cw / 2 - 30;
  const glassD = [
    `M ${r1(cx - wsTopHalf)} ${r1(wsTopY)}`,
    `Q ${r1(cx)} ${r1(wsTopY - 5)} ${r1(cx + wsTopHalf)} ${r1(wsTopY)}`,
    `L ${r1(cx + wsBotHalf)} ${r1(wsBotY)}`,
    `Q ${r1(cx)} ${r1(wsBotY + 8)} ${r1(cx - wsBotHalf)} ${r1(wsBotY)}`,
    'Z',
  ].join(' ');

  // 前灯 / 格栅 / 下进气
  const hlW = cw * 0.21;
  const hlH = bodyH * 0.085;
  const hlY = yShoulder + bodyH * 0.3;
  const hlL0 = x0 + cw * 0.055;
  const hlR1 = x1 - cw * 0.055;
  const grilleW = cw * 0.38;
  const grilleH = bodyH * 0.1;
  const grilleY = yShoulder + bodyH * 0.31;

  const grille = isIce
    ? `<rect x="${r1(cx - grilleW / 2)}" y="${r1(grilleY)}" width="${r1(grilleW)}"
         height="${r1(grilleH)}" rx="${r1(grilleH * 0.25)}" fill="#0b1018" stroke="#4a576d" stroke-width="1.2"/>
       ${[0.25, 0.5, 0.75].map((t) => `<path d="M ${r1(cx - grilleW * 0.44)} ${r1(grilleY + grilleH * t)}
         L ${r1(cx + grilleW * 0.44)} ${r1(grilleY + grilleH * t)}" stroke="#2b3444" stroke-width="2"/>`).join('')}`
    : `<rect x="${r1(cx - grilleW / 2)}" y="${r1(grilleY)}" width="${r1(grilleW)}"
         height="${r1(grilleH)}" rx="${r1(grilleH * 0.3)}" fill="#1b2331" stroke="#3a4659" stroke-width="1"/>
       <path d="M ${r1(cx - grilleW * 0.4)} ${r1(grilleY + grilleH * 0.5)}
         L ${r1(cx + grilleW * 0.4)} ${r1(grilleY + grilleH * 0.5)}" stroke="#2f3b4e" stroke-width="1.4"/>`;

  const intakeW = cw * 0.56;
  const intakeH = bodyH * 0.1;
  const intakeY = yBottom - intakeH - bodyH * 0.06;

  const dimX = r1(x1 + 52);
  const dimY = r1((yRoof + GROUND) / 2);
  const gcX = r1(x0 - 26);
  const gcY = r1((yBottom + GROUND) / 2 + 6);

  return `
<svg viewBox="0 0 ${VW} ${VH}" xmlns="http://www.w3.org/2000/svg" role="img"
     aria-label="参数化正视车图：车宽 ${Math.round(width)} mm，车高 ${Math.round(height)} mm">
  <defs>
    <radialGradient id="fvSpot" cx="50%" cy="62%" r="66%">
      <stop offset="0%" stop-color="#1d2a3d"/>
      <stop offset="52%" stop-color="#141b26"/>
      <stop offset="100%" stop-color="#111318"/>
    </radialGradient>
    <radialGradient id="fvFloor" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#2a6bff" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#2a6bff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="fvBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3d4859"/>
      <stop offset="42%" stop-color="#2a3445"/>
      <stop offset="100%" stop-color="#141a24"/>
    </linearGradient>
    <linearGradient id="fvGlass" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0%" stop-color="#31496a"/>
      <stop offset="50%" stop-color="#16233a"/>
      <stop offset="100%" stop-color="#0a1019"/>
    </linearGradient>
    <linearGradient id="fvGlare" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.20"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="fvLamp" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#dce9ff" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#dce9ff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="fvShadow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.8"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="fvBodyClip"><path d="${bodyD}"/></clipPath>
  </defs>

  <rect width="${VW}" height="${VH}" fill="url(#fvSpot)"/>
  <ellipse cx="${r1(cx)}" cy="${GROUND + 4}" rx="${r1(cw * 0.52)}" ry="16" fill="url(#fvShadow)"/>
  <ellipse cx="${r1(cx)}" cy="${GROUND - 4}" rx="${r1(cw * 0.5)}" ry="26" fill="url(#fvFloor)"/>
  <line x1="40" y1="${GROUND}" x2="${VW - 40}" y2="${GROUND}" stroke="#26303f" stroke-width="1"/>

  <!-- 轮胎：从保险杠下沿露到地面 -->
  <rect x="${r1(cx - cw * 0.43 - tireW / 2)}" y="${r1(axleY - rTire)}"
        width="${r1(tireW)}" height="${r1(rTire * 2)}" rx="${r1(tireW * 0.42)}"
        fill="#0a0c12" stroke="#2b3444" stroke-width="1.6"/>
  <rect x="${r1(cx + cw * 0.43 - tireW / 2)}" y="${r1(axleY - rTire)}"
        width="${r1(tireW)}" height="${r1(rTire * 2)}" rx="${r1(tireW * 0.42)}"
        fill="#0a0c12" stroke="#2b3444" stroke-width="1.6"/>

  <!-- 车身 -->
  <path d="${bodyD}" fill="url(#fvBody)" stroke="#55637c" stroke-width="1.6" stroke-linejoin="round"/>

  <!-- 风挡 + 反光 + A 柱 -->
  <path d="${glassD}" fill="url(#fvGlass)" stroke="#3d5679" stroke-width="1.4" stroke-linejoin="round"/>
  <g clip-path="url(#fvBodyClip)">
    <path d="M ${r1(cx - wsTopHalf + 6)} ${r1(wsTopY + 2)}
             L ${r1(cx - wsTopHalf + gw * 0.34)} ${r1(wsBotY)}
             L ${r1(cx - wsTopHalf + gw * 0.5)} ${r1(wsBotY)}
             L ${r1(cx - wsTopHalf + gw * 0.2)} ${r1(wsTopY + 2)} Z"
          fill="url(#fvGlare)"/>
    <path d="${glassD}" fill="none" stroke="#0b111a" stroke-width="5" stroke-linejoin="round"/>
  </g>
  <path d="M ${r1(gx0 + 14)} ${r1(yRoof + 8)} L ${r1(gx1 - 14)} ${r1(yRoof + 8)}"
        stroke="#ffffff" stroke-opacity="0.16" stroke-width="2"/>

  <!-- 灯晕（静态渐变，不加滤镜） -->
  <ellipse cx="${r1(hlL0 + hlW * 0.5)}" cy="${r1(hlY + hlH * 0.5)}"
           rx="${r1(hlW * 0.8)}" ry="${r1(hlH * 1.9)}" fill="url(#fvLamp)"/>
  <ellipse cx="${r1(hlR1 - hlW * 0.5)}" cy="${r1(hlY + hlH * 0.5)}"
           rx="${r1(hlW * 0.8)}" ry="${r1(hlH * 1.9)}" fill="url(#fvLamp)"/>

  <!-- 前灯：左右对称的五边形 -->
  <path d="${headlightPoly(hlL0, hlL0 + hlW, hlY, hlH)}" fill="#e8f1ff" stroke-linejoin="miter"/>
  <path d="${headlightPoly(hlR1 - hlW, hlR1, hlY, hlH, true)}" fill="#e8f1ff" stroke-linejoin="miter"/>
  <path d="${headlightPoly(hlL0 + 4, hlL0 + hlW - 4, hlY + 3, hlH * 0.5)}" fill="#8fb4e8" opacity="0.8"/>
  <path d="${headlightPoly(hlR1 - hlW + 4, hlR1 - 4, hlY + 3, hlH * 0.5, true)}" fill="#8fb4e8" opacity="0.8"/>

  <!-- 格栅 / 下进气 / 牌照 / 保险杠折线 -->
  ${grille}
  <rect x="${r1(cx - intakeW / 2)}" y="${r1(intakeY)}" width="${r1(intakeW)}"
        height="${r1(intakeH)}" rx="${r1(intakeH * 0.28)}" fill="#0b1018" stroke="#39465c" stroke-width="1.2"/>
  <rect x="${r1(cx - cw * 0.075)}" y="${r1(yBottom - bodyH * 0.2)}" width="${r1(cw * 0.15)}"
        height="${r1(bodyH * 0.075)}" rx="2" fill="#243040" stroke="#56657f" stroke-width="1"/>
  <path d="M ${r1(x0 + 10)} ${r1(yShoulder + bodyH * 0.62)} L ${r1(x1 - 10)} ${r1(yShoulder + bodyH * 0.62)}"
        stroke="#0d1219" stroke-opacity="0.5" stroke-width="1.6"/>
  <path d="M ${r1(x0 + 8)} ${r1(yBottom - 3)} L ${r1(x1 - 8)} ${r1(yBottom - 3)}"
        stroke="#5d6c86" stroke-opacity="0.5" stroke-width="1.2"/>

  <!-- 后视镜 -->
  <path d="M ${r1(x0 + 2)} ${r1(yShoulder - 8)} L ${r1(x0 - 16)} ${r1(yShoulder - 14)}
           L ${r1(x0 - 18)} ${r1(yShoulder + 2)} L ${r1(x0 + 2)} ${r1(yShoulder + 8)} Z"
        fill="#334156" stroke="#5f7295" stroke-width="1.2"/>
  <path d="M ${r1(x1 - 2)} ${r1(yShoulder - 8)} L ${r1(x1 + 16)} ${r1(yShoulder - 14)}
           L ${r1(x1 + 18)} ${r1(yShoulder + 2)} L ${r1(x1 - 2)} ${r1(yShoulder + 8)} Z"
        fill="#334156" stroke="#5f7295" stroke-width="1.2"/>

  <!-- 工程标注：车宽 / 车高 / 离地 -->
  <g stroke="#4d6c96" stroke-width="1" fill="none">
    <path d="M ${r1(x0)} ${GROUND + 40} L ${r1(x1)} ${GROUND + 40}"/>
    <path d="M ${r1(x0)} ${GROUND + 34} L ${r1(x0)} ${GROUND + 46}"/>
    <path d="M ${r1(x1)} ${GROUND + 34} L ${r1(x1)} ${GROUND + 46}"/>
    <path d="M ${dimX} ${r1(yRoof)} L ${dimX} ${GROUND}"/>
    <path d="M ${r1(Number(dimX) - 6)} ${r1(yRoof)} L ${r1(Number(dimX) + 6)} ${r1(yRoof)}"/>
    <path d="M ${r1(Number(dimX) - 6)} ${GROUND} L ${r1(Number(dimX) + 6)} ${GROUND}"/>
    <path d="M ${gcX} ${r1(yBottom)} L ${gcX} ${GROUND}"/>
    <path d="M ${r1(Number(gcX) - 6)} ${r1(yBottom)} L ${r1(Number(gcX) + 6)} ${r1(yBottom)}"/>
    <path d="M ${r1(Number(gcX) - 6)} ${GROUND} L ${r1(Number(gcX) + 6)} ${GROUND}"/>
  </g>
  <g class="cs-dim" fill="#9fb6d6" font-size="20"
     font-family="ui-monospace, SFMono-Regular, Consolas, monospace">
    <text x="${r1(cx)}" y="${GROUND + 62}" text-anchor="middle">车宽 ${Math.round(width)} mm</text>
    <text x="${r1(Number(dimX) + 18)}" y="${dimY}" text-anchor="middle"
          transform="rotate(-90 ${r1(Number(dimX) + 18)} ${dimY})">车高 ${Math.round(height)} mm</text>
    <text class="cs-dim-sm" x="${r1(Number(gcX) - 8)}" y="${gcY}" text-anchor="end" font-size="17">离地 ${Math.round(gc)}</text>
  </g>
  <text class="cs-dim-sm" x="${r1(x0)}" y="26" fill="#8a90a0" font-size="17"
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

  const VH = 330;
  const s = Math.min(820 / L, 170 / width);
  const carL = L * s;
  const carW = width * s;
  const cx = VW / 2;
  const cy = 155;
  const x0 = cx - carL / 2;
  const x1 = cx + carL / 2;
  const y0 = cy - carW / 2;
  const y1 = cy + carW / 2;
  const rad = carW * 0.3;

  const ux = (u) => x0 + carL * u;
  /** 座舱（车顶）范围：溜背越大，后沿越靠前 */
  const uRoofRear = 0.3 + 0.06 * coupe;
  const uRoofFront = 0.78;
  const inset = carW * 0.15;

  // 轴距 → 前后轮位置（俯视前方在右）
  const over = ((L - wb) / 2) * s;
  const xRearAxle = x0 + over;
  const xFrontAxle = x1 - over;
  const tireLen = ((wheel * 25.4) + 190) * s * 0.62;
  const tireW = carW * 0.13;

  // 座椅：前排 2，二排按座位数，三排只给 6 / 7 座
  const seatW = carW * 0.2;
  const seatH = carL * 0.052;
  const rowFront = 0.63;
  const rowMid = 0.45;
  const rowBack = 0.335;
  const seatMark = (u, dy) => `<rect x="${r1(ux(u) - seatW / 2)}" y="${r1(cy + dy - seatH / 2)}"
      width="${r1(seatW)}" height="${r1(seatH)}" rx="${r1(seatH * 0.3)}"
      fill="#334156" stroke="#5f7295" stroke-width="1"/>`;

  const frontSeats = [seatMark(rowFront, -carW * 0.19), seatMark(rowFront, carW * 0.19)];
  const midSpread = seats === 4 || seats === 6 ? 0.19 : 0.26;
  const midCount = seats === 4 || seats === 6 ? 2 : 3;
  const midSeats = [];
  if (midCount === 2) {
    midSeats.push(seatMark(rowMid, -carW * midSpread), seatMark(rowMid, carW * midSpread));
  } else {
    midSeats.push(
      seatMark(rowMid, -carW * midSpread),
      seatMark(rowMid, 0),
      seatMark(rowMid, carW * midSpread),
    );
  }
  const backSeats = seats >= 6
    ? [seatMark(rowBack, -carW * 0.19), seatMark(rowBack, carW * 0.19)]
    : [];

  const seatLabel = { 4: '4 座', 5: '5 座', 6: '6 座', 7: '7 座' }[seats];

  return `
<svg viewBox="0 0 ${VW} ${VH}" xmlns="http://www.w3.org/2000/svg" role="img"
     aria-label="参数化俯视车图：车长 ${Math.round(L)} mm，车宽 ${Math.round(width)} mm，${seatLabel}">
  <defs>
    <radialGradient id="tvSpot" cx="50%" cy="50%" r="64%">
      <stop offset="0%" stop-color="#1d2a3d"/>
      <stop offset="55%" stop-color="#141b26"/>
      <stop offset="100%" stop-color="#111318"/>
    </radialGradient>
    <linearGradient id="tvBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3d4859"/>
      <stop offset="45%" stop-color="#2a3445"/>
      <stop offset="100%" stop-color="#141a24"/>
    </linearGradient>
    <linearGradient id="tvGlass" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0%" stop-color="#31496a"/>
      <stop offset="55%" stop-color="#16233a"/>
      <stop offset="100%" stop-color="#0a1019"/>
    </linearGradient>
    <linearGradient id="tvGlare" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="tvRoofClip">
      <rect x="${r1(ux(uRoofRear))}" y="${r1(y0 + inset)}"
            width="${r1(carL * (uRoofFront - uRoofRear))}" height="${r1(carW - inset * 2)}"
            rx="${r1((carW - inset * 2) * 0.26)}"/>
    </clipPath>
  </defs>

  <rect width="${VW}" height="${VH}" fill="url(#tvSpot)"/>

  <!-- 轮胎：俯视只露出车身两侧 -->
  ${[xRearAxle, xFrontAxle].map((ax) => `
    <rect x="${r1(ax - tireLen / 2)}" y="${r1(y0 - tireW * 0.35)}" width="${r1(tireLen)}"
          height="${r1(tireW)}" rx="${r1(tireW * 0.3)}" fill="#0a0c12" stroke="#2b3444" stroke-width="1.4"/>
    <rect x="${r1(ax - tireLen / 2)}" y="${r1(y1 - tireW * 0.65)}" width="${r1(tireLen)}"
          height="${r1(tireW)}" rx="${r1(tireW * 0.3)}" fill="#0a0c12" stroke="#2b3444" stroke-width="1.4"/>`).join('')}

  <!-- 车身 -->
  <rect x="${r1(x0)}" y="${r1(y0)}" width="${r1(carL)}" height="${r1(carW)}" rx="${r1(rad)}"
        fill="url(#tvBody)" stroke="#55637c" stroke-width="1.6"/>

  <!-- 车顶 / 玻璃 / 反光 -->
  <rect x="${r1(ux(uRoofRear))}" y="${r1(y0 + inset)}" width="${r1(carL * (uRoofFront - uRoofRear))}"
        height="${r1(carW - inset * 2)}" rx="${r1((carW - inset * 2) * 0.26)}"
        fill="url(#tvGlass)" stroke="#3d5679" stroke-width="1.4"/>
  <g clip-path="url(#tvRoofClip)">
    <!-- 前风挡（右侧）/ 后风挡（左侧）：深色梯形，模拟玻璃与车顶的分界 -->
    <path d="M ${r1(ux(0.7))} ${r1(y0 + inset)} L ${r1(ux(uRoofFront))} ${r1(y0 + inset * 1.5)}
             L ${r1(ux(uRoofFront))} ${r1(y1 - inset * 1.5)} L ${r1(ux(0.7))} ${r1(y1 - inset)} Z"
          fill="#0c131f" opacity="0.72"/>
    <path d="M ${r1(ux(uRoofRear))} ${r1(y0 + inset * 1.6)} L ${r1(ux(0.36))} ${r1(y0 + inset)}
             L ${r1(ux(0.36))} ${r1(y1 - inset)} L ${r1(ux(uRoofRear))} ${r1(y1 - inset * 1.6)} Z"
          fill="#0c131f" opacity="0.6"/>
    <path d="M ${r1(ux(0.3))} ${r1(y0 + inset)} L ${r1(ux(0.52))} ${r1(y1 - inset)}
             L ${r1(ux(0.58))} ${r1(y1 - inset)} L ${r1(ux(0.36))} ${r1(y0 + inset)} Z"
          fill="url(#tvGlare)"/>
  </g>

  <!-- 座椅 -->
  ${[...frontSeats, ...midSeats, ...backSeats].join('')}

  <!-- 后视镜 -->
  <ellipse cx="${r1(ux(0.74))}" cy="${r1(y0 - carW * 0.06)}" rx="${r1(carW * 0.045)}"
           ry="${r1(carW * 0.028)}" fill="#334156" stroke="#5f7295" stroke-width="1"/>
  <ellipse cx="${r1(ux(0.74))}" cy="${r1(y1 + carW * 0.06)}" rx="${r1(carW * 0.045)}"
           ry="${r1(carW * 0.028)}" fill="#334156" stroke="#5f7295" stroke-width="1"/>

  <!-- 前灯（右）/ 尾灯（左） -->
  <path d="M ${r1(x1 - carW * 0.1)} ${r1(y0 + carW * 0.08)} L ${r1(x1 - 4)} ${r1(y0 + carW * 0.16)}
           L ${r1(x1 - 4)} ${r1(y0 + carW * 0.3)} L ${r1(x1 - carW * 0.12)} ${r1(y0 + carW * 0.24)} Z"
        fill="#e8f1ff"/>
  <path d="M ${r1(x1 - carW * 0.1)} ${r1(y1 - carW * 0.08)} L ${r1(x1 - 4)} ${r1(y1 - carW * 0.16)}
           L ${r1(x1 - 4)} ${r1(y1 - carW * 0.3)} L ${r1(x1 - carW * 0.12)} ${r1(y1 - carW * 0.24)} Z"
        fill="#e8f1ff"/>
  <path d="M ${r1(x0 + carW * 0.1)} ${r1(y0 + carW * 0.1)} L ${r1(x0 + 4)} ${r1(y0 + carW * 0.16)}
           L ${r1(x0 + 4)} ${r1(y0 + carW * 0.28)} L ${r1(x0 + carW * 0.1)} ${r1(y0 + carW * 0.22)} Z"
        fill="#c94a44"/>
  <path d="M ${r1(x0 + carW * 0.1)} ${r1(y1 - carW * 0.1)} L ${r1(x0 + 4)} ${r1(y1 - carW * 0.16)}
           L ${r1(x0 + 4)} ${r1(y1 - carW * 0.28)} L ${r1(x0 + carW * 0.1)} ${r1(y1 - carW * 0.22)} Z"
        fill="#c94a44"/>

  <!-- 工程标注：车长（下）/ 车宽（左）/ 轴距（上） -->
  <g stroke="#4d6c96" stroke-width="1" fill="none">
    <path d="M ${r1(x0)} ${y1 + 46} L ${r1(x1)} ${y1 + 46}"/>
    <path d="M ${r1(x0)} ${y1 + 40} L ${r1(x0)} ${y1 + 52}"/>
    <path d="M ${r1(x1)} ${y1 + 40} L ${r1(x1)} ${y1 + 52}"/>
    <path d="M ${r1(x0 - 30)} ${r1(y0)} L ${r1(x0 - 30)} ${r1(y1)}"/>
    <path d="M ${r1(x0 - 36)} ${r1(y0)} L ${r1(x0 - 24)} ${r1(y0)}"/>
    <path d="M ${r1(x0 - 36)} ${r1(y1)} L ${r1(x0 - 24)} ${r1(y1)}"/>
    <path d="M ${r1(xRearAxle)} ${r1(y0 - 38)} L ${r1(xFrontAxle)} ${r1(y0 - 38)}"/>
    <path d="M ${r1(xRearAxle)} ${r1(y0 - 44)} L ${r1(xRearAxle)} ${r1(y0 - 32)}"/>
    <path d="M ${r1(xFrontAxle)} ${r1(y0 - 44)} L ${r1(xFrontAxle)} ${r1(y0 - 32)}"/>
  </g>
  <g class="cs-dim" fill="#9fb6d6" font-size="20"
     font-family="ui-monospace, SFMono-Regular, Consolas, monospace">
    <text x="${r1(cx)}" y="${y1 + 68}" text-anchor="middle">车长 ${Math.round(L)} mm</text>
    <text x="${r1(x0 - 46)}" y="${r1(cy)}" text-anchor="middle"
          transform="rotate(-90 ${r1(x0 - 46)} ${r1(cy)})">车宽 ${Math.round(width)} mm</text>
    <text x="${r1((xRearAxle + xFrontAxle) / 2)}" y="${r1(y0 - 48)}" text-anchor="middle">轴距 ${Math.round(wb)} mm</text>
  </g>
  <text class="cs-dim-sm" x="30" y="34" fill="#8a90a0" font-size="17" font-family="inherit">俯视 · ${seatLabel} · 前 →</text>
</svg>`.trim();
}
