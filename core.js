// core.js — 수치지형도 DXF 처리 (브라우저/노드 공용, 외부 의존 없음: Delaunator는 인자로 받음)

export function decodeDXF(buf) {
  const u8 = new Uint8Array(buf);
  let txt;
  try { txt = new TextDecoder('euc-kr').decode(u8); } catch (e) { txt = new TextDecoder().decode(u8); }
  return txt;
}

// 최소 DXF 파서: ENTITIES 섹션의 선/점/문자/블록삽입만 읽음
export function parseDXF(text) {
  const lines = text.split(/\r?\n/);
  const n = lines.length;
  let i = 0;
  // ENTITIES 섹션 찾기
  for (; i < n - 1; i++) {
    if (lines[i].trim() === '2' && lines[i + 1].trim() === 'ENTITIES') { i += 2; break; }
  }
  const ents = [];
  let cur = null, poly = null;
  const finish = () => {
    if (!cur) return;
    if (cur.type === 'VERTEX') { if (poly) poly.pts.push([cur.x, cur.y]), poly.zs.push(cur.z || 0); cur = null; return; }
    if (cur.type === 'SEQEND') { if (poly) { poly.elev = poly.zs.length ? poly.zs[0] : 0; delete poly.zs; ents.push(poly); } poly = null; cur = null; return; }
    if (cur.type === 'POLYLINE') { poly = { type: 'POLY', layer: cur.layer, pts: [], zs: [], closed: !!(cur.flags & 1) }; cur = null; return; }
    if (cur.type === 'LWPOLYLINE') ents.push({ type: 'POLY', layer: cur.layer, pts: cur.pts, closed: !!(cur.flags & 1), elev: cur.elev || 0 });
    else if (cur.type === 'LINE') ents.push({ type: 'POLY', layer: cur.layer, pts: [[cur.x, cur.y], [cur.x2, cur.y2]], closed: false, elev: cur.z || 0 });
    else if (cur.type === 'POINT' || cur.type === 'INSERT') ents.push({ type: 'POINT', layer: cur.layer, x: cur.x, y: cur.y, z: cur.z || 0, name: cur.name });
    else if (cur.type === 'TEXT' || cur.type === 'MTEXT') ents.push({ type: 'TEXT', layer: cur.layer, x: cur.x, y: cur.y, z: cur.z || 0, text: cur.text || '' });
    cur = null;
  };
  for (; i < n - 1; i += 2) {
    const code = parseInt(lines[i], 10);
    const val = lines[i + 1];
    if (code === 0) {
      finish();
      const t = val.trim();
      if (t === 'ENDSEC') break;
      cur = { type: t, layer: '0', pts: [], flags: 0 };
      continue;
    }
    if (!cur) continue;
    switch (code) {
      case 8: cur.layer = val.trim(); break;
      case 10: if (cur.type === 'LWPOLYLINE') cur.pts.push([parseFloat(val), 0]); else cur.x = parseFloat(val); break;
      case 20: if (cur.type === 'LWPOLYLINE') cur.pts[cur.pts.length - 1][1] = parseFloat(val); else cur.y = parseFloat(val); break;
      case 30: cur.z = parseFloat(val); break;
      case 11: cur.x2 = parseFloat(val); break;
      case 21: cur.y2 = parseFloat(val); break;
      case 38: cur.elev = parseFloat(val); break;
      case 70: cur.flags = parseInt(val, 10); break;
      case 2: cur.name = val.trim(); break;
      case 1: cur.text = (cur.text || '') + val; break;
    }
  }
  finish();
  return ents;
}

// 도엽번호(8자리)로 좌표계와 경위도 범위 추정 (1:5,000)
export function sheetInfo(name) {
  const m = String(name).match(/(\d{8})/);
  if (!m) return null;
  const s = m[1];
  const lat0 = parseInt(s.slice(0, 2)), lonD = parseInt(s[2]);
  const blk = parseInt(s.slice(3, 5)), sub = parseInt(s.slice(5, 8));
  if (!(blk >= 1 && blk <= 16 && sub >= 1 && sub <= 100)) return { id: s, epsg: zoneEPSG(lonD) };
  const lon0 = 120 + lonD + (lonD < 5 ? 10 : 0);
  const br = Math.floor((blk - 1) / 4), bc = (blk - 1) % 4;
  const sr = Math.floor((sub - 1) / 10), sc = (sub - 1) % 10;
  const top = lat0 + 1 - br * 0.25 - sr * 0.025;
  const left = lon0 + bc * 0.25 + sc * 0.025;
  return { id: s, epsg: zoneEPSG(lonD), lat: [top - 0.025, top], lon: [left, left + 0.025] };
}
export const BESSEL_OF = { 5185: 5173, 5186: 5174, 5187: 5176, 5188: 5177 };
function zoneEPSG(d) { return d <= 6 ? 5185 : d === 7 ? 5186 : d === 8 ? 5187 : 5188; }

export const CAT = {
  contour: '등고선', spot: '표고점', spotText: '표고 문자', building: '건물', road: '도로 선', roadArea: '도로·보도 면',
  water: '수계 면', waterLine: '수계 선', veg: '식생 경계', facility: '시설물', boundary: '행정경계', note: '주기', other: '기타'
};

export function classifyLayer(L) {
  const c = L.toUpperCase();
  if (/^F001/.test(c)) return 'contour';
  if (/^F0027217/.test(c) || /^F0027(2|3)/.test(c) && !/132/.test(c)) return 'spot';
  if (/^F0027132/.test(c) || /^H0027133|^H0027134/.test(c)) return 'spotText';
  if (/^B0014[1]/.test(c)) return 'building';
  if (/^A00[3-7]3/.test(c)) return 'roadArea';
  if (/^A00/.test(c)) return 'road';
  if (/^E003|^E005/.test(c)) return 'water';
  if (/^E00/.test(c)) return 'waterLine';
  if (/^D00/.test(c)) return 'veg';
  if (/^C0/.test(c)) return 'facility';
  if (/^G0/.test(c)) return 'boundary';
  if (/^H0/.test(c)) return 'note';
  if (/^F00/.test(c)) return 'other';
  return 'other';
}

// 건물 코드별 기본값 (명칭은 추정, 사용자 수정 가능)
export const BLDG_DEFAULT = {
  B0014111: { name: '일반건물', floors: 2, color: '#f2c94c' },
  B0014112: { name: '소형건물', floors: 1, color: '#f6d77a' },
  B0014113: { name: '공동주택(추정)', floors: 10, color: '#e0a82e' },
  B0014114: { name: '특수건물(추정)', floors: 2, color: '#9b51e0' },
  B0014115: { name: '온실·축사(추정)', floors: 1, color: '#bdbdbd', fh: 4.5 },
  B0014116: { name: '부속·가설건물(추정)', floors: 1, color: '#a8a8a8' },
  B0014117: { name: '무벽건물(추정)', floors: 1, color: '#8d8d8d' },
  B0014118: { name: '기타 소규모(추정)', floors: 1, color: '#7a7a7a' }
};

// 용도(건물통합정보 SHP) → 분류
export const USE_CAT = [
  ['주거', /주택|주거|아파트|다세대|연립|기숙/, '#fdd835'],
  ['근린생활', /근린/, '#cc5500'],
  ['업무', /업무|사무|금융/, '#1e88e5'],
  ['숙박', /숙박|호텔|모텔/, '#ec407a'],
  ['공업', /공장|창고|공업|위험물|자동차/, '#9e9e9e'],
  ['문화집회', /문화|집회|종교|관광|운동/, '#8e24aa'],
  ['교육복지', /교육|연구|의료|노유자|복지|수련/, '#26a69a'],
  ['판매', /판매|시장|상가/, '#ef6c00'],
  ['농업', /동물|식물|축사|온실|농/, '#7cb342'],
  ['기타', /./, '#616161'],
  ['정보 없음', /^$/, '#cfcfca']
];
// 건축물 용도코드(5자리) → 분류
const CODE_CAT = { '01': '주거', '02': '주거', '03': '근린생활', '04': '근린생활', '05': '문화집회', '06': '문화집회', '07': '판매', '08': '기타', '09': '교육복지', '10': '교육복지', '11': '교육복지', '12': '교육복지', '13': '문화집회', '14': '업무', '15': '숙박', '16': '숙박', '17': '공업', '18': '공업', '19': '공업', '20': '공업', '21': '농업', '22': '공업', '23': '기타', '24': '기타', '25': '업무', '26': '공업', '27': '기타', '28': '문화집회', '29': '기타' };
export function useCategory(s) {
  s = String(s ?? '').trim();
  if (/^\d{3,4}(\.0+)?$/.test(s)) s = String(parseInt(s, 10)).padStart(5, '0');   // 01000 → 1000 으로 앞자리 0이 빠진 경우
  const m = s.match(/^(\d{2})\d{3}$/);
  if (m) { const n = CODE_CAT[m[1]] || '기타'; const e = USE_CAT.find(u => u[0] === n); return { name: n, color: e ? e[2] : '#616161' }; }
  for (const [n, re, col] of USE_CAT) if (re.test(s)) return { name: n, color: col };
  return { name: '기타', color: '#616161' };
}

export function polyArea(p) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]);
  return a / 2;
}
export function cleanRing(pts) {
  const r = pts.slice();
  if (r.length > 1) { const a = r[0], b = r[r.length - 1]; if (Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6) r.pop(); }
  return r;
}
export function centroid(p) {
  let x = 0, y = 0; for (const q of p) { x += q[0]; y += q[1]; } return [x / p.length, y / p.length];
}
export function pointInPoly(x, y, p) {
  let ins = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const xi = p[i][0], yi = p[i][1], xj = p[j][0], yj = p[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}

// 등고선·표고점 → TIN → 격자 DEM
export function buildDEM(ents, cats, Delaunator, opt = {}) {
  const step = opt.densify || 8, maxEdge = opt.maxEdge || 500;
  const xs = [], ys = [], zs = [];
  const add = (x, y, z) => { xs.push(x); ys.push(y); zs.push(z); };
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const e of ents) {
    const c = cats[e.layer];
    if (e.type === 'POLY') for (const p of e.pts) { if (p[0] < minx) minx = p[0]; if (p[0] > maxx) maxx = p[0]; if (p[1] < miny) miny = p[1]; if (p[1] > maxy) maxy = p[1]; }
    if (c === 'contour' && e.type === 'POLY' && e.elev) {
      const P = e.pts;
      for (let k = 0; k < P.length; k++) {
        add(P[k][0], P[k][1], e.elev);
        if (k + 1 < P.length) {
          const dx = P[k + 1][0] - P[k][0], dy = P[k + 1][1] - P[k][1], L = Math.hypot(dx, dy);
          const m = Math.floor(L / step);
          for (let s = 1; s < m; s++) add(P[k][0] + dx * s / m, P[k][1] + dy * s / m, e.elev);
        }
      }
    } else if (c === 'spot' && e.type === 'POINT' && e.z) add(e.x, e.y, e.z);
    else if (c === 'spotText' && e.type === 'TEXT') { const v = parseFloat(e.text); if (isFinite(v) && v > -50 && v < 2000 && !e.z) add(e.x, e.y, v); }
  }
  if (xs.length < 10) throw new Error('등고선/표고점 높이 자료가 부족합니다');
  // 중복 제거
  const key = new Map(); const X = [], Y = [], Z = [];
  for (let k = 0; k < xs.length; k++) { const h = Math.round(xs[k] * 2) + ',' + Math.round(ys[k] * 2); if (!key.has(h)) { key.set(h, 1); X.push(xs[k]); Y.push(ys[k]); Z.push(zs[k]); } }
  const coords = new Float64Array(X.length * 2);
  for (let k = 0; k < X.length; k++) { coords[2 * k] = X[k]; coords[2 * k + 1] = Y[k]; }
  const d = new Delaunator(coords);
  const cell = opt.cell || Math.max(2, Math.sqrt((maxx - minx) * (maxy - miny) / 1.2e6));
  const nx = Math.ceil((maxx - minx) / cell) + 1, ny = Math.ceil((maxy - miny) / cell) + 1;
  const z = new Float32Array(nx * ny).fill(NaN), flat = new Uint8Array(nx * ny);
  const T = d.triangles;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    const ax = X[a], ay = Y[a], bx = X[b], by = Y[b], cx = X[c], cy = Y[c];
    if (Math.hypot(ax - bx, ay - by) > maxEdge || Math.hypot(bx - cx, by - cy) > maxEdge || Math.hypot(cx - ax, cy - ay) > maxEdge) continue;
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-9) continue;
    const isFlat = Z[a] === Z[b] && Z[b] === Z[c];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - minx) / cell)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx, cx) - minx) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - miny) / cell)), j1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by, cy) - miny) / cell));
    for (let j = j0; j <= j1; j++) {
      const py = miny + j * cell;
      for (let i = i0; i <= i1; i++) {
        const px = minx + i * cell;
        const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det;
        const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) { const k = j * nx + i; if (z[k] !== z[k] || (flat[k] && !isFlat)) { z[k] = l1 * Z[a] + l2 * Z[b] + l3 * Z[c]; flat[k] = isFlat ? 1 : 0; } }
      }
    }
  }
  // 계단(층) 없애기: 같은 등고선 점끼리 만든 평평한 삼각형 자리를 위·아래 등고선 사이로 부드럽게 다시 채움
  if (opt.smooth !== false) {
    const known = new Uint8Array(nx * ny);
    for (let k = 0; k < z.length; k++) known[k] = z[k] === z[k] && !flat[k] ? 1 : 0;
    for (let k = 0; k < X.length; k++) { const i = Math.round((X[k] - minx) / cell), j = Math.round((Y[k] - miny) / cell); if (i >= 0 && j >= 0 && i < nx && j < ny) { const q = j * nx + i; if (z[q] === z[q]) { z[q] = Z[k]; known[q] = 1; } } }
    fillHarmonic(z, known, nx, ny);
    // 삼각형 면 자국을 약하게 다듬음 (등고선 자리 값은 유지)
    var zRaw = new Float32Array(z);   // 최고·최저점은 다듬기 전 값으로
    const passes = opt.smoothPasses ?? 3;
    for (let r = 0; r < passes; r++) {
      const t = new Float32Array(z);
      for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
        const k = j * nx + i; if (z[k] !== z[k]) continue;
        let s = 0, n = 0; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const v = t[k + dj * nx + di]; if (v === v) { const w = (di ? 1 : 2) * (dj ? 1 : 2); s += v * w; n += w; } }
        z[k] = s / n;
      }
    }
  }
  let zmin = Infinity, zmax = -Infinity;
  for (const v of z) if (v === v) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; }
  return { x0: minx, y0: miny, nx, ny, cell, z, zRaw: typeof zRaw !== 'undefined' ? zRaw : z, zmin, zmax, npts: X.length, bbox: [minx, miny, maxx, maxy] };
}

// known이 아닌 칸(값 있는 칸 중)을 주변 값으로 매끄럽게 채움. 굵은 격자부터 풀어 내려옴
export function fillHarmonic(z, known, nx, ny) {
  let need = 0; for (let k = 0; k < z.length; k++) if (z[k] === z[k] && !known[k]) need++;
  if (!need) return;
  if (nx > 48 && ny > 48) {
    const cx = Math.ceil(nx / 2), cy = Math.ceil(ny / 2), cz = new Float32Array(cx * cy).fill(NaN), ck = new Uint8Array(cx * cy);
    for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
      let s = 0, n = 0, sk = 0, nk = 0;
      for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) { const ii = 2 * i + di, jj = 2 * j + dj; if (ii >= nx || jj >= ny) continue; const k = jj * nx + ii, v = z[k]; if (v !== v) continue; s += v; n++; if (known[k]) { sk += v; nk++; } }
      const q = j * cx + i; if (nk) { cz[q] = sk / nk; ck[q] = 1; } else if (n) cz[q] = s / n;
    }
    fillHarmonic(cz, ck, cx, cy);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (z[k] === z[k] && !known[k]) { const v = cz[(j >> 1) * cx + (i >> 1)]; if (v === v) z[k] = v; } }
  }
  const it = nx > 48 && ny > 48 ? 40 : 300;
  for (let r = 0; r < it; r++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i; if (known[k] || z[k] !== z[k]) continue;
    let s = 0, n = 0;
    if (i > 0) { const v = z[k - 1]; if (v === v) { s += v; n++; } }
    if (i < nx - 1) { const v = z[k + 1]; if (v === v) { s += v; n++; } }
    if (j > 0) { const v = z[k - nx]; if (v === v) { s += v; n++; } }
    if (j < ny - 1) { const v = z[k + nx]; if (v === v) { s += v; n++; } }
    if (n) z[k] = s / n;
  }
}

export function sampleDEM(D, x, y) {
  const fx = (x - D.x0) / D.cell, fy = (y - D.y0) / D.cell;
  const i = Math.floor(fx), j = Math.floor(fy);
  if (i < 0 || j < 0 || i >= D.nx - 1 || j >= D.ny - 1) {
    const ii = Math.min(D.nx - 1, Math.max(0, Math.round(fx))), jj = Math.min(D.ny - 1, Math.max(0, Math.round(fy)));
    return D.z[jj * D.nx + ii];
  }
  const u = fx - i, v = fy - j, n = D.nx;
  const a = D.z[j * n + i], b = D.z[j * n + i + 1], c = D.z[(j + 1) * n + i], d = D.z[(j + 1) * n + i + 1];
  const vals = [a, b, c, d].filter(q => q === q);
  if (vals.length < 4) return vals.length ? vals.reduce((s, q) => s + q, 0) / vals.length : NaN;
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

// 태양 위치 (NOAA 근사) → 방위각(북=0, 시계방향), 고도(도)
export function sunPosition(date, lat, lon) {
  const rad = Math.PI / 180;
  const jd = date.getTime() / 86400000 + 2440587.5, T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M * rad) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * rad) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * rad) * 0.000289;
  const lam = L0 + C - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * T) * rad);
  const eps = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * Math.cos((125.04 - 1934.136 * T) * rad);
  const decl = Math.asin(Math.sin(eps * rad) * Math.sin(lam * rad));
  const y = Math.tan(eps * rad / 2) ** 2;
  const Et = 4 / rad * (y * Math.sin(2 * L0 * rad) - 2 * e * Math.sin(M * rad) + 4 * e * y * Math.sin(M * rad) * Math.cos(2 * L0 * rad) - 0.5 * y * y * Math.sin(4 * L0 * rad) - 1.25 * e * e * Math.sin(2 * M * rad));
  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  let tst = (utcMin + Et + 4 * lon) % 1440; if (tst < 0) tst += 1440;
  const ha = tst / 4 - 180;
  const cz = Math.sin(lat * rad) * Math.sin(decl) + Math.cos(lat * rad) * Math.cos(decl) * Math.cos(ha * rad);
  const zen = Math.acos(Math.max(-1, Math.min(1, cz)));
  let az = Math.acos(Math.max(-1, Math.min(1, (Math.sin(lat * rad) * Math.cos(zen) - Math.sin(decl)) / (Math.cos(lat * rad) * Math.sin(zen))))) / rad;
  az = ha > 0 ? (az + 180) % 360 : (540 - az) % 360;
  return { az, el: 90 - zen / rad };
}

export const PROJ = {
  4326: '+proj=longlat +datum=WGS84 +no_defs',
  5185: '+proj=tmerc +lat_0=38 +lon_0=125 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  5186: '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  5187: '+proj=tmerc +lat_0=38 +lon_0=129 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  5188: '+proj=tmerc +lat_0=38 +lon_0=131 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  5179: '+proj=tmerc +lat_0=38 +lon_0=127.5 +k=0.9996 +x_0=1000000 +y_0=2000000 +ellps=GRS80 +units=m +no_defs',
  5173: '+proj=tmerc +lat_0=38 +lon_0=125.0028902777778 +k=1 +x_0=200000 +y_0=500000 +ellps=bessel +units=m +no_defs +towgs84=-115.80,474.99,674.11,1.16,-2.31,-1.63,6.43',
  5174: '+proj=tmerc +lat_0=38 +lon_0=127.0028902777778 +k=1 +x_0=200000 +y_0=500000 +ellps=bessel +units=m +no_defs +towgs84=-115.80,474.99,674.11,1.16,-2.31,-1.63,6.43',
  5176: '+proj=tmerc +lat_0=38 +lon_0=129.0028902777778 +k=1 +x_0=200000 +y_0=500000 +ellps=bessel +units=m +no_defs +towgs84=-115.80,474.99,674.11,1.16,-2.31,-1.63,6.43',
  5177: '+proj=tmerc +lat_0=38 +lon_0=131.0028902777778 +k=1 +x_0=200000 +y_0=500000 +ellps=bessel +units=m +no_defs +towgs84=-115.80,474.99,674.11,1.16,-2.31,-1.63,6.43'
};
export const PROJ_NAME = { 5185: 'GRS80 서부원점', 5186: 'GRS80 중부원점', 5187: 'GRS80 동부원점', 5188: 'GRS80 동해원점', 5179: 'UTM-K', 5173: '베셀 서부(보정)', 5174: '베셀 중부(보정)', 5176: '베셀 동부(보정)', 5177: '베셀 동해(보정)', 4326: '경위도' };

// 좌표 범위로 좌표계 추정 (구역계 등)
export function guessEPSG(bbox, projEPSG, dem) {
  const cy = (bbox[1] + bbox[3]) / 2, cx = (bbox[0] + bbox[2]) / 2;
  if (Math.abs(cx) < 200 && Math.abs(cy) < 100) return 4326;
  if (cy > 1.2e6) return 5179;
  if (dem) {
    const dy = (dem[1] + dem[3]) / 2 - cy;
    if (dy > 80000 && dy < 120000) return { 5185: 5173, 5186: 5174, 5187: 5176, 5188: 5177 }[projEPSG] || projEPSG;   // 자료가 베셀, 작업은 GRS80
    if (dy < -80000 && dy > -120000) return { 5173: 5185, 5174: 5186, 5176: 5187, 5177: 5188 }[projEPSG] || projEPSG;  // 자료가 GRS80, 작업은 베셀
  }
  return projEPSG;
}

// 최소 면적 사각형 (박공·아치 지붕용)
export function minRect(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const c = Math.cos(ang), s = Math.sin(ang);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of ring) { const u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, c, s, u0, u1, v0, v1 };
  }
  const { c, s, u0, u1, v0, v1 } = best, P = (u, v) => [u * c - v * s, u * s + v * c];
  // 긴 변을 u 방향으로
  if (u1 - u0 >= v1 - v0) return { area: best.area, L: u1 - u0, W: v1 - v0, pts: [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)] };
  return { area: best.area, L: v1 - v0, W: u1 - u0, pts: [P(u0, v1), P(u0, v0), P(u1, v0), P(u1, v1)] };
}

// ---------- 표고·경사 분석 / SHP ----------
export function parseBreaks(s) {
  return [...new Set(String(s).split(/[,\s]+/).map(Number).filter(v => isFinite(v)))].sort((a, b) => a - b);
}
export function niceStep(range) {
  for (const s of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500]) if (range / s <= 8) return s;
  return 1000;
}
export function autoBreaks(zmin, zmax, step) {
  const out = []; for (let v = Math.ceil(zmin / step) * step; v < zmax; v += step) if (v > zmin) out.push(v);
  return out;
}
export function classOf(v, br) { let k = 0; while (k < br.length && v >= br[k]) k++; return k; }
export function classLabels(br, unit) {
  const n = br.length + 1, L = [];
  for (let k = 0; k < n; k++) {
    if (k === 0) L.push(br.length ? `${br[0]}${unit} 미만` : '전체');
    else if (k === n - 1) L.push(`${br[k - 1]}${unit} 이상`);
    else L.push(`${br[k - 1]}~${br[k]}${unit}`);
  }
  return L;
}
// 격자 분류값(cls: Int16Array, -1 = 제외) → 등급별 링(시계방향 외곽, 반시계 구멍)
export function polygonize(cls, nx, ny, x0, y0, c, k) {
  const W = nx + 1, head = new Int32Array(W * (ny + 1)).fill(-1);
  const es = [], ed = [], nxt = [];
  const add = (v, d) => { es.push(v); ed.push(d); nxt.push(head[v]); head[v] = es.length - 1; };
  const at = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny) ? -2 : cls[j * nx + i];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (cls[j * nx + i] !== k) continue;
    if (at(i - 1, j) !== k) add(j * W + i, 0);             // 왼쪽 변: 북쪽으로
    if (at(i, j + 1) !== k) add((j + 1) * W + i, 1);       // 위 변: 동쪽으로
    if (at(i + 1, j) !== k) add((j + 1) * W + i + 1, 2);   // 오른쪽 변: 남쪽으로
    if (at(i, j - 1) !== k) add(j * W + i + 1, 3);         // 아래 변: 서쪽으로
  }
  const used = new Uint8Array(es.length), rings = [];
  const endV = (v, d) => d === 0 ? v + W : d === 1 ? v + 1 : d === 2 ? v - W : v - 1;
  for (let e0 = 0; e0 < es.length; e0++) {
    if (used[e0]) continue;
    const ring = []; let e = e0, prev = -1;
    for (;;) {
      used[e] = 1; const v = es[e], d = ed[e];
      if (d !== prev) ring.push(v); prev = d;
      const w = endV(v, d); let best = -1, bs = 9;
      for (let q = head[w]; q !== -1; q = nxt[q]) { const s = ((ed[q] - d) + 4) % 4, sc = s === 1 ? 0 : s === 0 ? 1 : s === 3 ? 2 : 3; if (sc < bs) { bs = sc; best = q; } }
      if (best === -1 || best === e0 || used[best]) break;
      e = best;
    }
    const pts = ring.map(v => [x0 + (v % W) * c, y0 + Math.floor(v / W) * c]);
    pts.push(pts[0]); rings.push(pts);
  }
  return rings;
}
function bboxOf(pts) { let a = Infinity, b = Infinity, cc = -Infinity, d = -Infinity; for (const p of pts) { if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > cc) cc = p[0]; if (p[1] > d) d = p[1]; } return [a, b, cc, d]; }
// type 5 = 폴리곤(geoms: 링 배열), 3 = 선(geoms: 선 배열), 1 = 점(geoms: [x,y])
export function writeShp(type, geoms) {
  const recs = geoms.map(g => {
    if (type === 1) { const b = new DataView(new ArrayBuffer(20)); b.setInt32(0, 1, true); b.setFloat64(4, g[0], true); b.setFloat64(12, g[1], true); return { buf: b.buffer, bb: [g[0], g[1], g[0], g[1]] }; }
    const np = g.reduce((s, r) => s + r.length, 0), len = 44 + 4 * g.length + 16 * np, b = new DataView(new ArrayBuffer(len));
    const bb = bboxOf(g.flat());
    b.setInt32(0, type, true); bb.forEach((v, q) => b.setFloat64(4 + 8 * q, v, true)); b.setInt32(36, g.length, true); b.setInt32(40, np, true);
    let o = 44, idx = 0; for (const r of g) { b.setInt32(o, idx, true); o += 4; idx += r.length; }
    for (const r of g) for (const p of r) { b.setFloat64(o, p[0], true); b.setFloat64(o + 8, p[1], true); o += 16; }
    return { buf: b.buffer, bb };
  });
  const BB = recs.length ? recs.reduce((a, r) => [Math.min(a[0], r.bb[0]), Math.min(a[1], r.bb[1]), Math.max(a[2], r.bb[2]), Math.max(a[3], r.bb[3])], [Infinity, Infinity, -Infinity, -Infinity]) : [0, 0, 0, 0];
  const shpLen = 100 + recs.reduce((s, r) => s + 8 + r.buf.byteLength, 0), shxLen = 100 + 8 * recs.length;
  const shp = new Uint8Array(shpLen), shx = new Uint8Array(shxLen), S = new DataView(shp.buffer), X = new DataView(shx.buffer);
  for (const [V, L] of [[S, shpLen], [X, shxLen]]) { V.setInt32(0, 9994); V.setInt32(24, L / 2); V.setInt32(28, 1000, true); V.setInt32(32, type, true); BB.forEach((v, q) => V.setFloat64(36 + 8 * q, v, true)); }
  let o = 100;
  recs.forEach((r, i) => { X.setInt32(100 + 8 * i, o / 2); X.setInt32(104 + 8 * i, r.buf.byteLength / 2); S.setInt32(o, i + 1); S.setInt32(o + 4, r.buf.byteLength / 2); shp.set(new Uint8Array(r.buf), o + 8); o += 8 + r.buf.byteLength; });
  return { shp, shx };
}
// fields: [{name, type:'C'|'N', len, dec}], rows: 객체 배열. 문자는 UTF-8(.cpg 동봉)
export function writeDbf(fields, rows) {
  const enc = new TextEncoder(), hl = 32 + 32 * fields.length + 1, rl = 1 + fields.reduce((s, f) => s + f.len, 0);
  const out = new Uint8Array(hl + rl * rows.length + 1), V = new DataView(out.buffer), d = new Date();
  out[0] = 3; out[1] = d.getFullYear() - 1900; out[2] = d.getMonth() + 1; out[3] = d.getDate();
  V.setUint32(4, rows.length, true); V.setUint16(8, hl, true); V.setUint16(10, rl, true);
  fields.forEach((f, i) => { const o = 32 + 32 * i; out.set(enc.encode(f.name.slice(0, 10)), o); out[o + 11] = f.type.charCodeAt(0); out[o + 16] = f.len; out[o + 17] = f.dec || 0; });
  out[hl - 1] = 0x0d;
  rows.forEach((r, n) => {
    let o = hl + rl * n; out[o++] = 0x20;
    for (const f of fields) {
      const v = r[f.name]; let b;
      if (f.type === 'N') { const s = v == null || !isFinite(v) ? '' : Number(v).toFixed(f.dec || 0); b = enc.encode(s.padStart(f.len).slice(-f.len)); }
      else { let s = v == null ? '' : String(v); b = enc.encode(s); while (b.length > f.len) { s = s.slice(0, -1); b = enc.encode(s); } const p = new Uint8Array(f.len).fill(0x20); p.set(b); b = p; }
      out.set(b, o); o += f.len;
    }
  });
  out[out.length - 1] = 0x1a;
  return out;
}
export function prjWKT(epsg) {
  const p = PROJ[epsg]; if (!p) return '';
  const g = k => { const m = p.match(new RegExp('\\+' + k + '=([^ ]+)')); return m ? m[1] : null; };
  if (g('proj') === 'longlat') return 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
  const bes = g('ellps') === 'bessel';
  const gcs = bes ? 'GEOGCS["GCS_Korean_Datum_1985",DATUM["D_Korean_Datum_1985",SPHEROID["Bessel_1841",6377397.155,299.1528128]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'
    : 'GEOGCS["GCS_Korea_2000",DATUM["D_Korea_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
  const name = (bes ? 'Korean_1985_' : 'Korea_2000_') + (PROJ_NAME[epsg] ? 'EPSG_' + epsg : 'TM');
  return `PROJCS["${name}",${gcs},PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",${+g('x_0')}],PARAMETER["False_Northing",${+g('y_0')}],PARAMETER["Central_Meridian",${+g('lon_0')}],PARAMETER["Scale_Factor",${+g('k')}],PARAMETER["Latitude_Of_Origin",${+g('lat_0')}],UNIT["Meter",1.0]]`;
}
