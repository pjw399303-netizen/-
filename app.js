import { THREE, OrbitControls, GLTFExporter, Sky, EffectComposer, RenderPass, GTAOPass, ShaderPass, OutputPass, Delaunator, proj4, polygonClipping, tiffFromArrayBuffer, parseShp, parseDbf, shpCombine, rhino3dmFactory, zipSync, unzipSync, strToU8 } from './vendor.js';
import * as C from './core.js?v=20261211c';

const $ = s => document.querySelector(s);
const tick = () => new Promise(r => setTimeout(r, 30));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v, d = 0) => Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });

const S = { loose: {}, topo: [], zones: [], orthos: [], world: {}, shpZip: null, shpParts: {}, shpName: '', cats: {}, counts: {}, bset: {}, epsg: 5186, epsgAuto: true, dem: null, o: [0, 0], ents: [], built: false, groups: {}, shpIdx: null, diff: null, sec: [], secMode: false };

// ---------- 좌표계 선택 ----------
for (const k of [5186, 5185, 5187, 5188, 5179, 5174, 5173, 5176, 5177]) $('#epsg').insertAdjacentHTML('beforeend', `<option value="${k}">EPSG:${k} ${C.PROJ_NAME[k]}</option>`);
$('#epsg').onchange = () => { S.epsg = +$('#epsg').value; S.epsgAuto = false; info(); };

// ---------- 슬라이더 표시 ----------
for (const sl of document.querySelectorAll('.sl')) {
  const r = sl.querySelector('input'), o = sl.querySelector('output');
  const show = () => o.textContent = r.value; show(); r.addEventListener('input', show);
}
// ---------- 화면 스타일 (밝게·어둡게·지도형) ----------
const SCENE_BG = { light: '#e9ede9', dark: '#2b3036' };
function setUI(t) {
  if (!SCENE_BG[t]) t = 'light';
  document.documentElement.dataset.ui = t;
  for (const b of document.querySelectorAll('.uisw button')) b.setAttribute('aria-pressed', b.dataset.ui === t);
  try { localStorage.setItem('ui', t); } catch (e) { }
  if (!$('#hq').checked) scene.background = new THREE.Color(SCENE_BG[t]);
  setTimeout(resize, 30);
}
for (const b of document.querySelectorAll('.uisw button')) b.onclick = () => setUI(b.dataset.ui);
// ---------- 탭 ----------
function showTab(t) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', b.dataset.tab === t);
  for (const p of document.querySelectorAll('.tabp')) p.hidden = p.dataset.tab !== t;
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => showTab(b.dataset.tab);
for (const l of document.querySelectorAll('[data-goto]')) l.onclick = ev => { ev.preventDefault(); showTab(l.dataset.goto); };
const today = new Date(); $('#sdate').value = `${today.getFullYear()}-12-21`;

// ---------- 3D 기본 ----------
const cv = $('#cv');
const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
queueMicrotask(() => { let u = 'light'; try { u = localStorage.getItem('ui') || 'light'; } catch (e) { } setUI(u); });
scene.background = new THREE.Color(SCENE_BG[document.documentElement.dataset.ui] || SCENE_BG.light);
const cam = new THREE.PerspectiveCamera(38, 1, 2, 120000);
cam.up.set(0, 0, 1); cam.position.set(-1500, -2500, 1500);
const ctl = new OrbitControls(cam, cv);
ctl.enableDamping = true; ctl.dampingFactor = 0.12; ctl.maxPolarAngle = Math.PI;
ctl.zoomToCursor = true; ctl.screenSpacePanning = true; ctl.zoomSpeed = 1.3; ctl.rotateSpeed = 0.8; ctl.panSpeed = 1.1;
ctl.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
ctl.listenToKeyEvents(window); ctl.keyPanSpeed = 40;
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });
let spaceDown = false;
const typing = () => /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '');
window.addEventListener('keydown', e => { if (e.code === 'Space' && !typing()) { e.preventDefault(); if (!spaceDown) { spaceDown = true; ctl.mouseButtons.LEFT = THREE.MOUSE.PAN; cv.style.cursor = 'grab'; } } });
window.addEventListener('keyup', e => { if (e.code === 'Space') { spaceDown = false; ctl.mouseButtons.LEFT = THREE.MOUSE.ROTATE; cv.style.cursor = ''; } });
ctl.addEventListener('end', () => {
  if (!S.dem || S.vpOn) return;
  const b = cv.getBoundingClientRect(), p = pickDEM({ clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 });
  if (p) ctl.target.set(p.lx, p.ly, p.z * +$('#exag').value);
});
const hemi = new THREE.HemisphereLight('#eef4fb', '#6b6150', 0.9); scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff4e2', 2.2); scene.add(sun); scene.add(sun.target);
sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 1.5;
const sky = new Sky(); sky.scale.setScalar(50000); sky.visible = false; scene.add(sky);
const su = sky.material.uniforms;
su.turbidity.value = 5; su.rayleigh.value = 1.3; su.mieCoefficient.value = 0.004; su.mieDirectionalG.value = 0.8;
if (su.up) su.up.value.set(0, 0, 1);
const root = new THREE.Group(); scene.add(root);           // 내보낼 모델
const helpers = new THREE.Group(); scene.add(helpers);     // 단면선 등

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, cam));
const gtao = new GTAOPass(scene, cam, 800, 600);
gtao.updateGtaoMaterial({ radius: 25, thickness: 12, distanceExponent: 1.4, scale: 1, samples: 16 });
composer.addPass(gtao);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, contrast: { value: 1.08 }, saturation: { value: 1.12 }, vignette: { value: 0.2 } },
  vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
  fragmentShader: 'uniform sampler2D tDiffuse;uniform float contrast,saturation,vignette;varying vec2 vUv;void main(){vec4 c=texture2D(tDiffuse,vUv);vec3 col=c.rgb;float l=dot(col,vec3(.2126,.7152,.0722));col=mix(vec3(l),col,saturation);col=(col-.5)*contrast+.5;float d=distance(vUv,vec2(.5));col*=1.-vignette*smoothstep(.3,.85,d);gl_FragColor=vec4(clamp(col,0.,1.),c.a);}'
});
composer.addPass(grade);

function resize() {
  const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
  renderer.setSize(w, h, false); composer.setSize(w, h); gtao.setSize(w, h);
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(cv);
const hq = () => $('#hq').checked;
function renderFrame() { if (hq()) composer.render(); else renderer.render(scene, cam); }
renderer.setAnimationLoop(() => { if (!S.vpOn) ctl.update(); renderFrame(); });

// ---------- 파일 불러오기 ----------
const drop = $('#drop');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('on'); });
drop.addEventListener('dragleave', () => drop.classList.remove('on'));
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('on'); addFiles(e.dataTransfer.files); });
$('#fin').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (e.target.closest && !e.target.closest('#drop')) addFiles(e.dataTransfer.files); });

function busy(t, err) { const b = $('#busy'); if (!t) { b.hidden = true; return; } b.hidden = false; b.textContent = t; b.style.background = err ? '#b3264d' : ''; }

async function addFiles(list) {
  const arr = [...list]; if (!arr.length) return;
  busy('파일 읽는 중…'); await tick();
  const news = { zone: 0, ortho: 0, shp: 0, topo: 0 };
  try {
    for (const f of arr) {
      const ext = f.name.split('.').pop().toLowerCase(), base = f.name.replace(/\.[^.]+$/, '');
      if (ext === 'dxf') {
        const ents = C.parseDXF(C.decodeDXF(await f.arrayBuffer()));
        const coded = ents.filter(e => /^[A-H]00\d{5}$/i.test(e.layer)).length;
        if (ents.some(e => /^F001/i.test(e.layer)) || coded > ents.length * 0.5) { S.topo.push({ name: f.name, ents, sheet: C.sheetInfo(f.name) }); news.topo++; }
        else { S.zones.push(makeZone(f.name, ents)); news.zone++; }
      } else if (['tif', 'tiff', 'jpg', 'jpeg', 'png'].includes(ext)) { S.orthos.push({ name: f.name, base: base.toLowerCase(), file: f, ext }); news.ortho++; }
      else if (['tfw', 'jgw', 'pgw', 'wld', 'tifw'].includes(ext)) S.world[base.toLowerCase()] = await f.text();
      else if (ext === 'zip') {
        const buf = await f.arrayBuffer(), files = unzipSync(new Uint8Array(buf)), names = Object.keys(files);
        const shps = names.filter(n => /\.shp$/i.test(n)), rest = [];
        for (const n of shps) {
          const b = n.replace(/\.shp$/i, ''), get = x => { const k = names.find(q => q.toLowerCase() === (b + '.' + x).toLowerCase()); return k ? files[k] : null; };
          const sx = get('shx'), nrec = sx ? (sx.length - 100) / 8 : 999, label = (b.split('/').pop() || f.name);
          if (isZoneShp(label + ' ' + f.name, nrec)) { const p = get('prj'); S.zones.push(shpToZone(label + '.shp', files[n].buffer.slice(files[n].byteOffset, files[n].byteOffset + files[n].byteLength), get('dbf'), p ? new TextDecoder().decode(p) : null)); news.zone++; }
          else rest.push(n);
        }
        if (rest.length) { S.shpZip = buf; S.shpParts = {}; S.shpName = f.name; news.shp++; }
      }
      else if (['shp', 'dbf', 'prj', 'cpg', 'shx'].includes(ext)) { (S.loose[base] ||= {})[ext] = (ext === 'prj' || ext === 'cpg') ? await f.text() : await f.arrayBuffer(); news.loose = 1; }
    }
    // 따로 넣은 .shp/.dbf/.prj 묶음 정리
    for (const [b, P] of Object.entries(S.loose)) {
      if (!P.shp) continue;
      const nrec = P.shx ? (P.shx.byteLength - 100) / 8 : 999;
      if (isZoneShp(b, nrec)) { S.zones.push(shpToZone(b + '.shp', P.shp, P.dbf, P.prj)); news.zone++; }
      else { S.shpParts = P; S.shpZip = null; S.shpName = b + '.shp'; news.shp++; }
      delete S.loose[b];
    }
  } catch (e) { console.error(e); busy('파일을 읽지 못했습니다: ' + e.message, 1); return; }
  if (news.topo) scanLayers();
  if (S.epsgAuto && S.topo[0]?.sheet) { S.epsg = topoEPSG(S.topo[0]); $('#epsg').value = S.epsg; }
  renderFiles(); info();
  $('#build').disabled = !S.topo.length;
  busy();
  if (S.built) {
    if (news.ortho) { await loadOrthos(); if (S.orC) $('#base').value = 'ortho'; }
    if (news.zone) { prepZones(); renderZones(); $('#d-zone').open = true; buildWalls(); }
    if (news.shp) { await loadShp(); buildBuildings(); }
    if (news.ortho || news.zone || news.shp) drawTexture();
    if (news.topo) busy('새 도엽을 넣었습니다. 3D 만들기를 다시 눌러 주세요.');
  } else if (news.zone || news.ortho || news.shp) renderZones();
}

function makeZone(name, ents) {
  let rings = ents.filter(e => e.type === 'POLY' && e.closed && e.pts.length >= 3).map(e => C.cleanRing(e.pts));
  if (!rings.length) rings = ents.filter(e => e.type === 'POLY' && e.pts.length >= 4).map(e => C.cleanRing(e.pts));
  const z = zoneFromRings(name, rings, null); z.ents = ents; return z;
}
// 도엽번호의 경위도 위치와 도면 좌표를 견줘 GRS80(5186 등)인지 베셀(5174 등)인지 고름
function topoEPSG(t) {
  const si = t.sheet, g = si.epsg; if (!si.lat) return g;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const e of t.ents) { if (e.type !== 'POLY') continue; for (const p of e.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } if (++n > 3000) break; }
  if (!isFinite(x0)) return g;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, ll = [(si.lon[0] + si.lon[1]) / 2, (si.lat[0] + si.lat[1]) / 2];
  let best = g, bd = Infinity;
  for (const k of [g, C.BESSEL_OF[g]]) { if (!k) continue; const p = proj4(C.PROJ[4326], C.PROJ[k]).forward(ll), d = Math.hypot(p[0] - cx, p[1] - cy); if (d < bd) { bd = d; best = k; } }
  return bd < 20000 ? best : g;
}
function zoneFromRings(name, rings, src) {
  const role = /기정/.test(name) ? '기정' : /변경/.test(name) ? '변경' : '기타';
  const sty = { 기정: ['#f2c200', 'dash'], 변경: ['#ff2a2a', 'dd2'], 기타: ['#ff5c8a', 'solid'] }[role];
  return { name, raw: rings, rings: [], role, color: sty[0], style: sty[1], w: 2.5, fill: 0, src, area: 0, on: true };
}
// 구역계 SHP: 이름에 건물 말이 없고, 구역·경계·기정·변경 등이 있거나 면 개수가 적으면 구역계로 봄
const ZONE_RE = /구역|경계|기정|변경|지구|계획|zone|bound|area|부지|사업/i, BLDG_RE = /건물|bldg|build|spbd|통합|AL_D0|TL_SP/i;
function shpToZone(name, shpB, dbfB, prj) {
  const geoms = prj ? parseShp(shpB, prj) : parseShp(shpB);
  const fs = Array.isArray(geoms) ? geoms : geoms.features ? geoms.features.map(f => f.geometry) : [geoms];
  const rings = [];
  for (const g of fs) {
    if (!g) continue;
    if (g.type === 'Polygon') rings.push(C.cleanRing(g.coordinates[0]));
    else if (g.type === 'MultiPolygon') for (const p of g.coordinates) rings.push(C.cleanRing(p[0]));
    else if (g.type === 'LineString' && g.coordinates.length >= 4) rings.push(C.cleanRing(g.coordinates));
    else if (g.type === 'MultiLineString') for (const l of g.coordinates) if (l.length >= 4) rings.push(C.cleanRing(l));
  }
  if (!rings.length) throw new Error(name + ': 면(폴리곤) 자료가 없습니다');
  const z = zoneFromRings(name, rings.map(r => r.map(p => [p[0], p[1]])), prj ? 4326 : null);
  z.shpData = { shp: toAB(shpB), dbf: toAB(dbfB), prj }; return z;
}
function isZoneShp(name, nrec) { return !BLDG_RE.test(name) && (ZONE_RE.test(name) || nrec <= 30); }

function scanLayers() {
  S.counts = {};
  for (const t of S.topo) for (const e of t.ents) S.counts[e.layer] = (S.counts[e.layer] || 0) + 1;
  for (const L in S.counts) {
    if (!S.cats[L]) S.cats[L] = C.classifyLayer(L);
    if (S.cats[L] === 'building' && !S.bset[L]) {
      const d = C.BLDG_DEFAULT[L] || { name: '건물 ' + L.slice(-4), floors: 1, color: '#b0b0b0' };
      S.bset[L] = { name: d.name, floors: d.floors, color: d.color, fh: d.fh || 0, on: true };
    }
  }
  renderLayers();
}

function renderFiles() {
  const rows = [];
  const sel = (k, i, cur, opts) => `<select class="role" data-k="${k}" data-i="${i}" aria-label="파일 종류">${opts.map(o => `<option${o === cur ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
  S.topo.forEach((t, i) => rows.push(`<div class="file"><span title="${esc(t.name)}">${esc(t.name)}</span>${sel('topo', i, '지형도', ['지형도', '구역계'])}<button class="x" data-k="topo" data-i="${i}" aria-label="빼기">✕</button></div>`));
  S.zones.forEach((z, i) => rows.push(`<div class="file"><span title="${esc(z.name)}">${esc(z.name)}</span>${sel('zones', i, '구역계', z.shpData ? ['구역계', '건물정보'] : z.ents ? ['구역계', '지형도'] : ['구역계'])}<button class="x" data-k="zones" data-i="${i}" aria-label="빼기">✕</button></div>`));
  S.orthos.forEach((o, i) => rows.push(`<div class="file"><span>${esc(o.name)}</span><span class="tag">영상${S.world[o.base] ? '+TFW' : ''}</span><button class="x" data-k="orthos" data-i="${i}" aria-label="빼기">✕</button></div>`));
  if (S.shpName) rows.push(`<div class="file"><span title="${esc(S.shpName)}">${esc(S.shpName)}</span>${sel('shp', 0, '건물정보', ['건물정보', '구역계'])}<button class="x" data-k="shp" aria-label="빼기">✕</button></div>`);
  $('#files').innerHTML = rows.join('');
  $('#s-load').textContent = S.topo.length ? `도엽 ${S.topo.length}장` : '';
}
const toAB = u => u ? (u instanceof ArrayBuffer ? u : u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)) : null;
// 자동 분류가 틀렸을 때 파일 종류를 직접 바꿈
$('#files').addEventListener('change', async e => {
  const s = e.target.closest('select.role'); if (!s) return;
  const k = s.dataset.k, i = +s.dataset.i, to = s.value; let topoChanged = false, bldChanged = false;
  try {
    if (k === 'topo' && to === '구역계') { const t = S.topo.splice(i, 1)[0]; S.zones.push(makeZone(t.name, t.ents)); topoChanged = true; }
    else if (k === 'zones' && to === '지형도') { const z = S.zones.splice(i, 1)[0]; S.topo.push({ name: z.name, ents: z.ents, sheet: C.sheetInfo(z.name) }); topoChanged = true; }
    else if (k === 'zones' && to === '건물정보') { const z = S.zones.splice(i, 1)[0]; S.shpZip = null; S.shpParts = { ...z.shpData }; S.shpName = z.name; bldChanged = true; }
    else if (k === 'shp' && to === '구역계') {
      let shp, dbf, prj;
      if (S.shpZip) { const files = unzipSync(new Uint8Array(S.shpZip)), get = x => { const n = Object.keys(files).find(q => q.toLowerCase().endsWith('.' + x)); return n ? files[n] : null; }; shp = get('shp'); dbf = get('dbf'); const p = get('prj'); prj = p ? new TextDecoder().decode(p) : null; }
      else ({ shp, dbf, prj } = S.shpParts);
      S.zones.push(shpToZone(S.shpName, toAB(shp), dbf, prj));
      S.shpZip = null; S.shpParts = {}; S.shpName = ''; S.shpIdx = null; $('#shpbox').hidden = true; bldChanged = true;
    } else return;
  } catch (err) { console.error(err); busy('바꾸지 못했습니다: ' + err.message, 1); setTimeout(() => busy(), 3000); renderFiles(); return; }
  if (topoChanged) { scanLayers(); $('#build').disabled = !S.topo.length; }
  renderFiles(); renderZones();
  if (S.built) {
    if (bldChanged) { if (S.shpName) { busy('건물 SHP 읽는 중…'); await tick(); await loadShp(); busy(); } buildBuildings(); }
    prepZones(); buildWalls(); drawTexture(); drawAnMarker();
    if (topoChanged) { busy('지형도가 바뀌었습니다. [3D 만들기]를 다시 누르세요.', 1); setTimeout(() => busy(), 4000); $('#d-load').open = true; }
  }
});
$('#files').onclick = async e => {
  const b = e.target.closest('.x'); if (!b) return;
  const k = b.dataset.k;
  if (k === 'shp') { S.shpZip = null; S.shpParts = {}; S.shpName = ''; S.shpIdx = null; $('#shpbox').hidden = true; if (S.built) buildBuildings(); }
  else S[k].splice(+b.dataset.i, 1);
  if (k === 'topo') { scanLayers(); $('#build').disabled = !S.topo.length; }
  renderFiles(); renderZones();
  if (S.built) { if (k === 'orthos') await loadOrthos(); if (k === 'zones') { prepZones(); buildWalls(); } drawTexture(); }
};

function info() {
  const kv = [];
  const sh = S.topo.map(t => t.sheet?.id).filter(Boolean);
  if (sh.length) kv.push(['도엽', sh.join(', ')]);
  $('#sheetchip').hidden = !sh.length; $('#sheetchip').textContent = sh.length > 1 ? sh[0] + ' 외 ' + (sh.length - 1) : (sh[0] || '');
  kv.push(['좌표계', `EPSG:${S.epsg} ${C.PROJ_NAME[S.epsg]}`]);
  const D = S.dem;
  if (D) {
    kv.push(['범위', `${fmt(D.bbox[2] - D.bbox[0])} × ${fmt(D.bbox[3] - D.bbox[1])} m`]);
    kv.push(['표고', `${fmt(D.zmin, 1)} ~ ${fmt(D.zmax, 1)} m`]);
    kv.push(['지형 격자', `${fmt(D.cell, 1)} m (${fmt(D.npts)}점)`]);
    kv.push(['원점(로컬 0,0)', `${fmt(S.o[0])}, ${fmt(S.o[1])}`]);
    kv.push(['건물', `${fmt(S.nb || 0)}동`]);
  }
  $('#info').innerHTML = kv.map(([a, b]) => `<span>${esc(a)}</span><b>${esc(b)}</b>`).join('');
  $('#b-crs').textContent = `EPSG:${S.epsg}`;
}

// ---------- 레이어 표 ----------
function renderLayers() {
  const Ls = Object.keys(S.counts).sort();
  const bl = Ls.filter(L => S.cats[L] === 'building');
  $('#btab').innerHTML = bl.length ? '<tr><td></td><td class="code">코드</td><td class="code">이름</td><td class="code">층</td><td class="code">색</td></tr>' + bl.map(L => {
    const b = S.bset[L];
    return `<tr data-l="${esc(L)}"><td><input type="checkbox" data-f="on" ${b.on ? 'checked' : ''} aria-label="표시"></td><td class="code">${esc(L.slice(-4))}<br>${S.counts[L]}</td><td><input type="text" data-f="name" value="${esc(b.name)}"></td><td><input type="number" data-f="floors" min="1" max="80" value="${b.floors}"></td><td><input type="color" data-f="color" value="${b.color}"></td></tr>`;
  }).join('') : '';
  const opts = Object.entries(C.CAT).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('#ltab').innerHTML = Ls.map(L => `<tr data-l="${esc(L)}"><td class="code">${esc(L)}</td><td class="code">${S.counts[L]}</td><td><select data-f="cat">${opts}</select></td></tr>`).join('');
  for (const tr of $('#ltab').rows) tr.querySelector('select').value = S.cats[tr.dataset.l];
  $('#s-layer').textContent = Ls.length ? `레이어 ${Ls.length}개` : '';
}
let rbT = 0;
$('#btab').addEventListener('change', e => {
  const tr = e.target.closest('tr'); if (!tr) return;
  const b = S.bset[tr.dataset.l], f = e.target.dataset.f;
  b[f] = f === 'on' ? e.target.checked : f === 'floors' ? Math.max(1, +e.target.value || 1) : e.target.value;
  clearTimeout(rbT); rbT = setTimeout(() => S.built && buildBuildings(), 150);
});
$('#ltab').addEventListener('change', e => {
  const tr = e.target.closest('tr'); const L = tr.dataset.l; const old = S.cats[L]; S.cats[L] = e.target.value;
  if (S.cats[L] === 'building' && !S.bset[L]) S.bset[L] = { name: '건물 ' + L.slice(-4), floors: 1, color: '#b0b0b0', fh: 0, on: true };
  renderLayers();
  if (!S.built) return;
  if ([old, S.cats[L]].some(c => c === 'contour' || c === 'spot' || c === 'spotText')) busy('높이 자료가 바뀌었습니다. 3D 만들기를 다시 눌러 주세요.');
  else { buildBuildings(); drawTexture(); }
});
$('#fh').onchange = () => S.built && buildBuildings();
$('#bcolor').onchange = () => S.built && buildBuildings();
$('#rebuild').onclick = () => buildBuildings();

// ---------- 3D 만들기 ----------
$('#build').onclick = build;
async function build() {
  if (!S.topo.length) return;
  try {
    busy('등고선으로 지형 계산 중…'); await tick();
    S.ents = S.topo.flatMap(t => t.ents);
    const res = +$('#res').value;
    S.dem = C.buildDEM(S.ents, S.cats, Delaunator, { cell: res || undefined, smooth: $('#smooth').checked });
    const D = S.dem;
    S.o = [Math.round((D.bbox[0] + D.bbox[2]) / 20) * 10, Math.round((D.bbox[1] + D.bbox[3]) / 20) * 10];
    S.ll = proj4(C.PROJ[S.epsg], C.PROJ[4326], [S.o[0], S.o[1]]);
    busy('음영·표고·경사 계산 중…'); await tick();
    makeRasters(); setupTexture(); S.natC = null; S.canC = null; S.farm = null; S.vs = null; S.vp = null; drawVPMarker && drawVPMarker();
    busy('지형 메시 만드는 중…'); await tick();
    buildTerrain();
    if (S.orthos.length) { busy('항공사진 맞추는 중…'); await tick(); await loadOrthos(); if (S.orC) $('#base').value = 'ortho'; }
    prepZones(); renderZones();
    if (S.shpZip || S.shpParts.shp) { busy('건물 SHP 읽는 중…'); await tick(); await loadShp(); }
    busy('건물 세우는 중…'); await tick();
    buildBuildings(); initAnalysis(); drawTexture(); buildWalls();
    frameCamera(); updateSun();
    S.built = true; $('#empty').hidden = true; $('#birdbtn').disabled = false; renderShow(); drawAnMarker(); if ($('#bwater').checked || $('#btree').value) refreshDeco();
    for (const id of ['#satbtn', '#vpbtn', '#vwbtn', '#rebuild', '#secbtn', '#shotbtn', '#x3dm', '#xdae', '#xglb', '#xobj', '#xtex']) $(id).disabled = false;
    info(); busy();
    $('#d-load').open = false; $('#d-terr').open = true;
    // 인증키가 저장돼 있으면 건물 용도·층수를 바로 불러와 용도별 색·실제 층수로 세움
    if ($('#vwkey').value.trim() && !window.claude && /^https?:/.test(location.protocol) && !S.shpIdx) setTimeout(() => $('#vwbtn').onclick(), 300);
  } catch (e) { console.error(e); busy('만들지 못했습니다: ' + e.message, 1); }
}

// 음영 / 표고색 / 경사 래스터
function makeRasters() {
  const D = S.dem, { nx, ny, z, cell } = D;
  const mk = () => { const c = document.createElement('canvas'); c.width = nx; c.height = ny; return c; };
  const hsC = mk(), elC = mk(), slC = mk();
  const hI = hsC.getContext('2d').createImageData(nx, ny), eI = elC.getContext('2d').createImageData(nx, ny), sI = slC.getContext('2d').createImageData(nx, ny);
  const az = 315 * Math.PI / 180, el = 45 * Math.PI / 180, Lx = Math.cos(el) * Math.sin(az), Ly = Math.cos(el) * Math.cos(az), Lz = Math.sin(el);
  const ramp = [[0, [86, 128, 76]], [0.3, [151, 182, 104]], [0.55, [226, 214, 156]], [0.78, [181, 145, 104]], [1, [245, 243, 238]]];
  const rc = t => { for (let k = 1; k < ramp.length; k++) if (t <= ramp[k][0]) { const [a, A] = ramp[k - 1], [b, B] = ramp[k]; const u = (t - a) / (b - a); return A.map((v, q) => v + (B[q] - v) * u); } return ramp[ramp.length - 1][1]; };
  const scol = d => d < 5 ? [76, 175, 80] : d < 15 ? [192, 202, 51] : d < 25 ? [255, 179, 0] : d < 35 ? [244, 81, 30] : [183, 28, 28];
  const g = (i, j) => z[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = z[j * nx + i], p = ((ny - 1 - j) * nx + i) * 4;
    if (v !== v) continue;
    let zl = g(i - 1, j), zr = g(i + 1, j), zd = g(i, j - 1), zu = g(i, j + 1);
    if (zl !== zl) zl = v; if (zr !== zr) zr = v; if (zd !== zd) zd = v; if (zu !== zu) zu = v;
    const dx = (zr - zl) / (2 * cell) * 2, dy = (zu - zd) / (2 * cell) * 2;
    const hs = Math.max(0, (-dx * Lx - dy * Ly + Lz) / Math.sqrt(dx * dx + dy * dy + 1));
    const gv = Math.round(255 * Math.min(1, 0.18 + 0.95 * hs));
    hI.data[p] = hI.data[p + 1] = hI.data[p + 2] = gv; hI.data[p + 3] = 255;
    const c = rc((v - D.zmin) / Math.max(1, D.zmax - D.zmin)); eI.data.set([c[0], c[1], c[2], 255], p);
    const sd = Math.atan(Math.hypot(dx, dy) / 2) * 180 / Math.PI; sI.data.set([...scol(sd), 255], p);
  }
  hsC.getContext('2d').putImageData(hI, 0, 0); elC.getContext('2d').putImageData(eI, 0, 0); slC.getContext('2d').putImageData(sI, 0, 0);
  S.hsC = hsC; S.elC = elC; S.slC = slC;
}

function setupTexture() {
  const [x0, y0, x1, y1] = S.dem.bbox;
  const W = x1 - x0, H = y1 - y0;
  const maxT = Math.min(8192, renderer.capabilities.maxTextureSize || 4096, 4096);
  S.ppm = Math.min(maxT / Math.max(W, H), 2);
  S.tw = Math.round(W * S.ppm); S.th = Math.round(H * S.ppm);
  S.tex = document.createElement('canvas'); S.tex.width = S.tw; S.tex.height = S.th;
  S.tctx = S.tex.getContext('2d');
  if (S.ctex) S.ctex.dispose();
  S.ctex = new THREE.CanvasTexture(S.tex); S.ctex.colorSpace = THREE.SRGBColorSpace; S.ctex.anisotropy = 8;
  S.orC = null;
}
const W2C = (x, y) => [(x - S.dem.bbox[0]) * S.ppm, (S.dem.bbox[3] - y) * S.ppm];

function terrainGeom(maxV) {
  const D = S.dem, ex = +$('#exag').value;
  const s = Math.max(1, Math.ceil(Math.sqrt(D.nx * D.ny / maxV)));
  const cx = Math.floor((D.nx - 1) / s) + 1, cy = Math.floor((D.ny - 1) / s) + 1;
  const pos = new Float32Array(cx * cy * 3), uv = new Float32Array(cx * cy * 2), ok = new Uint8Array(cx * cy);
  const [bx0, by0, bx1, by1] = D.bbox;
  for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    const gi = Math.min(D.nx - 1, i * s), gj = Math.min(D.ny - 1, j * s), k = j * cx + i;
    const x = D.x0 + gi * D.cell, y = D.y0 + gj * D.cell, v = D.z[gj * D.nx + gi];
    ok[k] = v === v ? 1 : 0;
    pos[k * 3] = x - S.o[0]; pos[k * 3 + 1] = y - S.o[1]; pos[k * 3 + 2] = (v === v ? v : D.zmin) * ex;
    uv[k * 2] = (x - bx0) / (bx1 - bx0); uv[k * 2 + 1] = (y - by0) / (by1 - by0);
  }
  const idx = [];
  for (let j = 0; j < cy - 1; j++) for (let i = 0; i < cx - 1; i++) {
    const a = j * cx + i, b = a + 1, c = a + cx, d = c + 1;
    if (ok[a] && ok[b] && ok[c] && ok[d]) idx.push(a, b, d, a, d, c);
  }
  // 사용하지 않는 정점 정리
  const used = new Int32Array(cx * cy).fill(-1); let n = 0;
  for (const q of idx) if (used[q] < 0) used[q] = n++;
  const P = new Float32Array(n * 3), U = new Float32Array(n * 2);
  for (let k = 0; k < cx * cy; k++) { const t = used[k]; if (t < 0) continue; P.set(pos.subarray(k * 3, k * 3 + 3), t * 3); U.set(uv.subarray(k * 2, k * 2 + 2), t * 2); }
  const I = n > 65535 ? new Uint32Array(idx.length) : new Uint16Array(idx.length);
  for (let k = 0; k < idx.length; k++) I[k] = used[idx[k]];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  g.setIndex(new THREE.BufferAttribute(I, 1));
  g.computeVertexNormals();
  return g;
}
function buildTerrain() {
  const g = terrainGeom(1.6e6);
  if (S.terrain) { root.remove(S.terrain); S.terrain.geometry.dispose(); }
  const m = new THREE.MeshStandardMaterial({ map: S.ctex, roughness: 0.95, metalness: 0, name: '지형' });
  S.terrain = new THREE.Mesh(g, m); S.terrain.name = '지형'; S.terrain.receiveShadow = true; S.terrain.castShadow = true;
  root.add(S.terrain);
  if (S.tctx && $('#btree').value === 'tex' && ['natural', 'white'].includes($('#base').value)) applyCanopyNormal(true);
}
// 내보낼 때 지형 정밀도 바꾸기 (끝나면 원래대로)
const LOD = { full: 0, mid: 6e5, light: 2.5e5 };
function withTerrainLOD(kind, fn) {
  const sel = $('#xlod').value, lim = sel === 'auto' ? (kind === 'dae' ? LOD.light : 0) : LOD[sel];
  if (!lim || !S.terrain) return fn();
  const keep = S.terrain.geometry; S.terrain.geometry = terrainGeom(lim);
  const done = () => { S.terrain.geometry.dispose(); S.terrain.geometry = keep; };
  try { const r = fn(); if (r && r.then) return r.finally(done); done(); return r; } catch (e) { done(); throw e; }
}

// ---------- 건물 ----------
const edgeG = new THREE.Group(); scene.add(edgeG);
function buildBuildings() {
  if (!S.dem) return;
  for (const m of Object.values(S.groups)) { root.remove(m); m.geometry.dispose(); }
  while (edgeG.children.length) { const c = edgeG.children.pop(); c.geometry.dispose(); }
  S.groups = {};
  const ex = +$('#exag').value, fh = +$('#fh').value || 3.3, byUse = $('#bcolor').value === 'use' && S.shpIdx;
  const roofAuto = $('#roof').value === 'auto', ws = +$('#wshade').value;
  const acc = {}; let nb = 0; S.tops = []; S.useCnt = {}; S.useSel = S.useSel || new Set();
  for (const e of S.ents) {
    if (S.cats[e.layer] !== 'building' || e.type !== 'POLY') continue;
    const bs = S.bset[e.layer]; if (!bs || !bs.on) continue;
    const ring = C.cleanRing(e.pts); if (ring.length < 3) continue;
    const ar = C.polyArea(ring); if (Math.abs(ar) < 3) continue;
    if (ar < 0) ring.reverse();
    let zb = Infinity; for (const p of ring) { const z = C.sampleDEM(S.dem, p[0], p[1]); if (z === z && z < zb) zb = z; }
    if (!isFinite(zb)) continue;
    let h = bs.floors * (bs.fh || fh), key = e.layer, name = bs.name, color = bs.color, use = null, fromShp = false;
    if (S.shpIdx) {
      const m = matchRing(ring);
      if (m) {
        const fl = parseFloat(m[S.fFloor]), hg = parseFloat(m[S.fHgt]);
        if (hg > 0 && hg < 600) { h = hg; fromShp = true; } else if (fl > 0 && fl < 200) { h = fl * fh; fromShp = true; }
        const uv = m[S.fUse]; if (uv != null && String(uv).trim() !== '') use = C.useCategory(uv).name;
      }
    }
    if (!use) { const g = C.useCategory(name); if (g.name !== '기타') use = g.name; }   // 자료가 없으면 도면 레이어 이름(일반주택·공장·온실 등)으로 추정
    if (byUse) {
      const u = use ? C.useCategory(use) : { name: '정보 없음', color: '#cfcfca' };   // 건물통합정보와 연결 안 된 건물은 '기타'와 따로 셈
      S.useCnt[u.name] = (S.useCnt[u.name] || 0) + 1;
      if (S.useSel.size && !S.useSel.has(u.name)) { key = 'use:_off'; name = '선택 외'; color = '#d9d9d6'; }
      else { key = 'use:' + u.name; name = u.name; color = u.color; }
    }
    S.tops.push([ring, zb + h, null]); const topRef = S.tops[S.tops.length - 1];
    const A = acc[key] || (acc[key] = { pos: [], col: [], name, color, n: 0 });
    A.n++; nb++; topRef[2] = color;
    const P = ring.map(p => [p[0] - S.o[0], p[1] - S.o[1]]);
    const b0 = zb * ex - 0.5, base = zb * ex;
    // 지붕 형태 결정
    let kind = 'flat', R = null;
    if (roofAuto) {
      R = C.minRect(P); const rect = Math.abs(C.polyArea(P)) / R.area;
      const gh = /4115$/.test(e.layer) || use === '농업';
      if (gh && rect > 0.75 && R.W < 30 && R.L > R.W * 1.3) kind = 'vault';
      else if (rect > 0.82 && P.length <= 10 && R.area < 260 && h <= 8 && (!use || use === '주거' || use === '근린생활' || use === '기타' || use === '농업')) kind = 'gable';
    }
    const eave = kind === 'vault' ? base + Math.min(1.6, h * 0.4) : base + h;
    const v = (x, y, z, s) => { A.pos.push(x, y, z); A.col.push(s, s, s); };
    for (let k = 0; k < P.length; k++) {
      const [ax, ay] = P[k], [bx, by] = P[(k + 1) % P.length];
      v(ax, ay, b0, ws); v(bx, by, b0, ws); v(bx, by, eave, ws); v(ax, ay, b0, ws); v(bx, by, eave, ws); v(ax, ay, eave, ws);
    }
    if (kind === 'flat') {
      const tri = THREE.ShapeUtils.triangulateShape(P.map(p => new THREE.Vector2(p[0], p[1])), []);
      for (const f of tri) for (const q of f) v(P[q][0], P[q][1], eave, 1);
    } else if (kind === 'gable') {
      const [a, b, c, d] = R.pts, rh = Math.min(3.2, Math.max(1.2, R.W * 0.3)), top = eave + rh;
      const ra = [(a[0] + d[0]) / 2, (a[1] + d[1]) / 2], rb = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      const q = (p1, z1, p2, z2, p3, z3, s) => { v(p1[0], p1[1], z1, s); v(p2[0], p2[1], z2, s); v(p3[0], p3[1], z3, s); };
      q(a, eave, b, eave, rb, top, 1); q(a, eave, rb, top, ra, top, 1);
      q(c, eave, d, eave, ra, top, 1); q(c, eave, ra, top, rb, top, 1);
      q(d, eave, a, eave, ra, top, ws); q(b, eave, c, eave, rb, top, ws);
      q(a, eave, b, eave, c, eave, ws * 0.9); q(a, eave, c, eave, d, eave, ws * 0.9);
    } else {
      const [a, b, c, d] = R.pts, rh = Math.min(R.W * 0.45, Math.max(2, h * 0.7)), n = 10;
      const prof = []; for (let k = 0; k <= n; k++) { const t = k / n, th = Math.PI * t; prof.push([(1 - Math.cos(th)) / 2, Math.sin(th) * rh]); }
      const at = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      for (let k = 0; k < n; k++) {
        const [t0, z0] = prof[k], [t1, z1] = prof[k + 1];
        const p0 = at(a, d, t0), p1 = at(a, d, t1), q0 = at(b, c, t0), q1 = at(b, c, t1);
        v(p0[0], p0[1], eave + z0, 1); v(q0[0], q0[1], eave + z0, 1); v(q1[0], q1[1], eave + z1, 1);
        v(p0[0], p0[1], eave + z0, 1); v(q1[0], q1[1], eave + z1, 1); v(p1[0], p1[1], eave + z1, 1);
        v(a[0] + (d[0] - a[0]) * 0.5, a[1] + (d[1] - a[1]) * 0.5, eave, ws); v(p0[0], p0[1], eave + z0, ws); v(p1[0], p1[1], eave + z1, ws);
        const m0 = at(b, c, 0.5); v(m0[0], m0[1], eave, ws); v(q0[0], q0[1], eave + z0, ws); v(q1[0], q1[1], eave + z1, ws);
      }
    }
  }
  for (const [k, A] of Object.entries(acc)) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(A.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(A.col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: A.color, vertexColors: true, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, name: A.name }));
    m.name = '건물_' + A.name; m.castShadow = m.receiveShadow = true; m.visible = $('#o-bld').checked;
    root.add(m); S.groups[k] = m;
    if ($('#edges').checked) {
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(g, 28), new THREE.LineBasicMaterial({ color: '#262626', transparent: true, opacity: 0.38 }));
      l.visible = m.visible; edgeG.add(l);
    }
  }
  S.nb = nb; info(); makeDSM(); if (S.vp) scheduleVS();
  renderLegend(acc, byUse);
}
function renderLegend(acc, byUse) {
  const box = $('#legend');
  if (!byUse) {
    box.className = 'legend';
    box.innerHTML = Object.values(acc).sort((p, q) => q.n - p.n).map(a => `<span><i style="background:${esc(a.color)}"></i>${esc(a.name)} <span class="code">${a.n}</span></span>`).join('');
    return;
  }
  box.className = 'uselg';
  const order = C.USE_CAT.map(u => u[0]).filter(n => S.useCnt[n]);
  box.innerHTML = `<div class="ulh">건물 용도 · 복수 선택</div><button class="ulreset" type="button">원래 색으로 보기</button>` +
    order.map(n => { const col = C.USE_CAT.find(u => u[0] === n)[2], on = S.useSel.has(n); return `<button type="button" class="uli${on ? ' on' : ''}${S.useSel.size && !on ? ' dim' : ''}" data-u="${esc(n)}" aria-pressed="${on}"><i style="background:${col}"></i><span>${esc(n)}</span><b>${fmt(S.useCnt[n])}</b></button>`; }).join('');
}
$('#legend').addEventListener('click', e => {
  if (e.target.closest('.ulreset')) { S.useSel.clear(); buildBuildings(); return; }
  const b = e.target.closest('.uli'); if (!b) return;
  const n = b.dataset.u; S.useSel.has(n) ? S.useSel.delete(n) : S.useSel.add(n); buildBuildings();
});
for (const id of ['#roof', '#edges']) $(id).addEventListener('change', () => S.built && buildBuildings());
$('#wshade').addEventListener('change', () => S.built && buildBuildings());
$('#o-bld').onchange = () => { renderShow(); for (const m of Object.values(S.groups)) m.visible = $('#o-bld').checked; for (const l of edgeG.children) l.visible = $('#o-bld').checked; };

// ---------- 건물통합정보 SHP ----------
async function loadShp() {
  try {
    let shpB, dbfB, prj, cpg;
    if (S.shpZip) {
      const files = unzipSync(new Uint8Array(S.shpZip));
      const get = ext => { const k = Object.keys(files).find(n => n.toLowerCase().endsWith('.' + ext)); return k ? files[k] : null; };
      shpB = get('shp'); dbfB = get('dbf'); const p = get('prj'), c = get('cpg');
      prj = p ? new TextDecoder().decode(p) : null; cpg = c ? new TextDecoder().decode(c) : null;
    } else { shpB = S.shpParts.shp; dbfB = S.shpParts.dbf; prj = S.shpParts.prj; cpg = S.shpParts.cpg; }
    if (!shpB) throw new Error('.shp 파일이 없습니다');
    const geoms = parseShp(shpB, prj || undefined);
    const props = dbfB ? parseDbf(dbfB, (cpg || 'EUC-KR').trim()) : [];
    const fc = shpCombine([geoms, props]);
    let bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const f of fc.features.slice(0, 200)) { const r = outer(f.geometry)[0]; if (r) for (const p of r) { bb[0] = Math.min(bb[0], p[0]); bb[1] = Math.min(bb[1], p[1]); bb[2] = Math.max(bb[2], p[0]); bb[3] = Math.max(bb[3], p[1]); } }
    const src = C.guessEPSG(bb, S.epsg, S.dem.bbox);
    setIndex(fc.features, src, '건물 SHP');
  } catch (e) { console.error(e); S.shpIdx = null; busy('건물 SHP를 읽지 못했습니다: ' + e.message, 1); }
}
function setIndex(features, src, label) {
  const tr = src === S.epsg ? null : proj4(C.PROJ[src], C.PROJ[S.epsg]);
  const polys = [], cell = 100, grid = new Map();
  const [x0, y0, x1, y1] = S.dem.bbox;
  for (const f of features) for (let r of outer(f.geometry)) {
    if (tr) r = r.map(p => tr.forward([p[0], p[1]]));
    const a = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of r) { a[0] = Math.min(a[0], p[0]); a[1] = Math.min(a[1], p[1]); a[2] = Math.max(a[2], p[0]); a[3] = Math.max(a[3], p[1]); }
    if (a[2] < x0 || a[0] > x1 || a[3] < y0 || a[1] > y1) continue;
    const id = polys.push({ r, a, p: f.properties || {} }) - 1;
    for (let gx = Math.floor(a[0] / cell); gx <= Math.floor(a[2] / cell); gx++) for (let gy = Math.floor(a[1] / cell); gy <= Math.floor(a[3] / cell); gy++) { const k = gx + ',' + gy; (grid.get(k) || grid.set(k, []).get(k)).push(id); }
  }
  S.shpIdx = { polys, grid, cell };
  const ks = new Set(); for (const f of features.slice(0, 800)) for (const k of Object.keys(f.properties || {})) ks.add(k);
  const keys = [...ks];
  const sample = k => { for (const p of polys) { const v = p.p[k]; if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).slice(0, 12); } return ''; };
  const pick = (re) => keys.find(k => re.test(k)) || '';
  S.fFloor = S.fFloor && keys.includes(S.fFloor) ? S.fFloor : pick(/GRND_?FLR|GRO_?FLO|지상층|층수|FLR_?CO|A26/i);
  S.fUse = S.fUse && keys.includes(S.fUse) ? S.fUse : (pick(/^usability$|BDTYP|MAIN_?PURPS|PURPS_?CD|PRPOS|용도|^A9$|^A10$/i) || detectUse(polys, keys));
  S.fHgt = S.fHgt && keys.includes(S.fHgt) ? S.fHgt : pick(/^HEIGHT|HGT|높이|A16$/i);
  if (S.fHgt) { const v = polys.slice(0, 600).map(p => parseFloat(p.p[S.fHgt])).filter(q => q === q); if (!v.length || v.filter(q => q > 0).length / v.length < 0.3) S.fHgt = ''; }
  if (S.fUse && /useapr|_day$|date/i.test(S.fUse)) S.fUse = detectUse(polys, keys);
  const opts = sel => '<option value="">(사용 안 함)</option>' + keys.map(k => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(k)}${sample(k) ? ' — ' + esc(sample(k)) : ''}</option>`).join('');
  $('#f-floor').innerHTML = opts(S.fFloor); $('#f-use').innerHTML = opts(S.fUse); $('#f-hgt').innerHTML = opts(S.fHgt);
  $('#shpbox').hidden = false;
  $('#shpinfo').textContent = `${label}: 범위 안 건물 ${fmt(polys.length)}개 · 원본 좌표 EPSG:${src}`;
  if (S.fUse) $('#bcolor').value = 'use';
  $('#d-layer').open = true;
}
function detectUse(polys, keys) {
  let best = '', bs = 0;
  for (const k of keys) {
    if (/mgt_sn|_no$|^id$|pnu|sn$|day|date|area|rat$/i.test(k)) continue;
    let n = 0, hit = 0;
    for (const p of polys) { const v = p.p[k]; if (v === undefined || v === null || String(v).trim() === '') continue; n++; const s = String(v).trim(); if (/^(0[1-9]|1\d|2[0-8])\d{3}$/.test(s) || /주택|근린|시설|공장|창고|아파트|교회|학교|축사/.test(s)) hit++; if (n > 400) break; }
    const sc = n ? hit / n : 0; if (sc > 0.6 && sc > bs) { bs = sc; best = k; }
  }
  return best;
}
function outer(g) { if (!g) return []; if (g.type === 'Polygon') return [g.coordinates[0]]; if (g.type === 'MultiPolygon') return g.coordinates.map(p => p[0]); return []; }
function matchShp([x, y]) {
  const I = S.shpIdx, ids = I.grid.get(Math.floor(x / I.cell) + ',' + Math.floor(y / I.cell)); if (!ids) return null;
  for (const id of ids) { const p = I.polys[id]; if (x < p.a[0] || x > p.a[2] || y < p.a[1] || y > p.a[3]) continue; if (C.pointInPoly(x, y, p.r)) return p.p; }
  return null;
}
// 도면 건물 외곽선 안 여러 점을 찍어, 가장 많이 겹치는 건물통합정보 건물을 고름 (겹친 건물·ㄱ자 건물 대응)
function matchRing(ring) {
  const I = S.shpIdx; let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (const p of ring) { a0 = Math.min(a0, p[0]); b0 = Math.min(b0, p[1]); a1 = Math.max(a1, p[0]); b1 = Math.max(b1, p[1]); }
  const cand = new Set();
  for (let gx = Math.floor(a0 / I.cell); gx <= Math.floor(a1 / I.cell); gx++) for (let gy = Math.floor(b0 / I.cell); gy <= Math.floor(b1 / I.cell); gy++) for (const id of I.grid.get(gx + ',' + gy) || []) { const p = I.polys[id]; if (p.a[2] >= a0 && p.a[0] <= a1 && p.a[3] >= b0 && p.a[1] <= b1) cand.add(id); }
  if (!cand.size) return null;
  const n = 6, pts = [C.centroid(ring)];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = a0 + (a1 - a0) * (i + 0.5) / n, y = b0 + (b1 - b0) * (j + 0.5) / n; if (C.pointInPoly(x, y, ring)) pts.push([x, y]); }
  let best = null, bs = 0;
  for (const id of cand) {
    const p = I.polys[id]; let s = 0;
    for (const q of pts) if (q[0] >= p.a[0] && q[0] <= p.a[2] && q[1] >= p.a[1] && q[1] <= p.a[3] && C.pointInPoly(q[0], q[1], p.r)) s++;
    // 같은 점수면 용도 값이 있는 쪽, 그다음 층수가 많은 쪽
    if (s > bs || (s === bs && s > 0 && best && !best.p[S.fUse] && p.p[S.fUse])) { bs = s; best = p; }
  }
  if (bs > 0) return best.p;
  // 겹치는 게 없으면 3 m 안에 있는 가장 가까운 건물 (좌표가 조금 어긋난 경우)
  const [cx, cy] = pts[0]; let nd = 3, near = null;
  for (const id of nearIds(cx, cy, 3)) {
    const r = I.polys[id].r;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const ax = r[j][0], ay = r[j][1], bx = r[i][0], by = r[i][1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / L)) : 0, d = Math.hypot(ax + t * dx - cx, ay + t * dy - cy);
      if (d < nd) { nd = d; near = I.polys[id]; }
    }
  }
  return near ? near.p : null;
}
function nearIds(x, y, r) {
  const I = S.shpIdx, out = new Set();
  for (let gx = Math.floor((x - r) / I.cell); gx <= Math.floor((x + r) / I.cell); gx++) for (let gy = Math.floor((y - r) / I.cell); gy <= Math.floor((y + r) / I.cell); gy++) for (const id of I.grid.get(gx + ',' + gy) || []) out.add(id);
  return out;
}
for (const [id, k] of [['#f-floor', 'fFloor'], ['#f-use', 'fUse'], ['#f-hgt', 'fHgt']]) $(id).onchange = () => { S[k] = $(id).value; buildBuildings(); };

// ---------- 브이월드 API (직접 운영하는 사이트에서만 동작) ----------
try { $('#vwkey').value = localStorage.getItem('vwkey') || ''; $('#vwdom').value = localStorage.getItem('vwdom') || ''; } catch (e) { }
if (!$('#vwdom').value) $('#vwdom').value = location.origin.startsWith('http') ? location.origin : '';
async function vwGet(url) {
  try { const r = await fetch(url); if (r.ok) { const j = await r.json(); if (j && j.response) return j; } } catch (e) { }
  return jsonp(url);
}
function jsonp(url) {
  return new Promise((res, rej) => {
    const cb = 'vw_' + Math.random().toString(36).slice(2), s = document.createElement('script');
    const done = () => { clearTimeout(t); delete window[cb]; s.remove(); };
    const t = setTimeout(() => { done(); rej(new Error('응답이 없습니다(접속 차단 가능성)')); }, 20000);
    window[cb] = d => { done(); res(d); };
    s.onerror = () => { done(); rej(new Error('브이월드에 접속하지 못했습니다(이 화면에서는 외부 접속이 차단되었을 수 있음)')); };
    s.src = url + '&callback=' + cb; document.head.appendChild(s);
  });
}
$('#vwbtn').onclick = async () => {
  const key = $('#vwkey').value.trim(), dom = $('#vwdom').value.trim();
  if (!key) { $('#vwinfo').textContent = '인증키를 넣어 주세요.'; return; }
  try { localStorage.setItem('vwkey', key); localStorage.setItem('vwdom', dom); } catch (e) { }
  const [x0, y0, x1, y1] = S.dem.bbox, T = proj4(C.PROJ[S.epsg], C.PROJ[4326]), step = 800;
  const nxT = Math.ceil((x1 - x0) / step), nyT = Math.ceil((y1 - y0) / step);
  let feats = [], used = '', notes = [];
  try {
    for (const ds of ['LT_C_BLDGINFO', 'LT_C_SPBD']) {
      const got = [], seen = new Set(); let n = 0;
      try {
        for (let i = 0; i < nxT; i++) for (let j = 0; j < nyT; j++) {
          busy(`브이월드 ${ds === 'LT_C_BLDGINFO' ? '건물통합정보' : '도로명주소 건물'} 받는 중… ${++n}/${nxT * nyT}`);
          const xa = x0 + i * step, ya = y0 + j * step, xb = Math.min(x1, xa + step), yb = Math.min(y1, ya + step);
          const cs = [[xa, ya], [xb, ya], [xa, yb], [xb, yb]].map(p => T.forward(p));
          const lo0 = Math.min(...cs.map(p => p[0])), la0 = Math.min(...cs.map(p => p[1])), lo1 = Math.max(...cs.map(p => p[0])), la1 = Math.max(...cs.map(p => p[1]));
          let page = 1, pages = 1;
          do {
            const url = `https://api.vworld.kr/req/data?service=data&request=GetFeature&data=${ds}&key=${encodeURIComponent(key)}&domain=${encodeURIComponent(dom)}&format=json&errorFormat=json&size=1000&page=${page}&geometry=true&attribute=true&crs=EPSG:4326&geomFilter=BOX(${lo0},${la0},${lo1},${la1})`;
            const r = (await vwGet(url)).response;
            if (r.status === 'NOT_FOUND') break;
            if (r.status !== 'OK') throw new Error(`[${r.error?.code || r.status}] ${r.error?.text || ''}`);
            for (const f of r.result.featureCollection.features) { const id = f.id || JSON.stringify(f.geometry.coordinates[0]?.[0]); if (seen.has(id)) continue; seen.add(id); got.push(f); }
            pages = +(r.page?.total || 1); page++;
          } while (page <= pages && page <= 30);
        }
      } catch (e) { notes.push(`${ds}: ${e.message}`); }
      if (got.length) { feats = got; used = ds; break; }
    }
    if (!feats.length) throw new Error('브이월드에서 받은 건물이 0개입니다. ' + (notes.join(' / ') || '인증키의 서비스 URL과 사용 API(데이터 API) 설정을 확인하세요.'));
    const ks = new Set(); for (const f of feats.slice(0, 800)) for (const x of Object.keys(f.properties || {})) ks.add(x);
    const k = [...ks];
    S.fFloor = k.find(x => /gro_flo_co|grnd_?flr/i.test(x)) || k.find(x => /flo_?co|flr|층|a26$/i.test(x)) || '';
    S.fUse = k.find(x => /^usability$/i.test(x)) || k.find(x => /bdtyp_cd|purps|prpos|용도|^a10$|^a9$/i.test(x) && !/useapr|day|date/i.test(x)) || '';
    S.fHgt = k.find(x => /^height$|hgt|높이|^a16$/i.test(x)) || '';
    if (S.fHgt) { const v = feats.slice(0, 600).map(f => parseFloat(f.properties?.[S.fHgt])).filter(q => q === q); if (!v.length || v.filter(q => q > 0).length / v.length < 0.3) S.fHgt = ''; }
    setIndex(feats, 4326, used === 'LT_C_BLDGINFO' ? '브이월드 건물통합정보' : '브이월드 도로명주소 건물');
    if (!S.fUse) { S.fUse = detectUse(S.shpIdx.polys, k); $('#f-use').value = S.fUse; }
    $('#f-floor').value = S.fFloor; $('#f-use').value = S.fUse; $('#f-hgt').value = S.fHgt; $('#bcolor').value = 'use'; S.useSel = new Set();
    buildBuildings(); busy(); $('#d-layer').open = true; showTab('model');
    let hit = 0, tot = 0;
    for (const e of S.ents) if (S.cats[e.layer] === 'building' && e.type === 'POLY' && e.pts.length > 2) { tot++; if (matchRing(C.cleanRing(e.pts))) hit++; }
    const ex = (feats.find(f => f.properties && f.properties[S.fUse]) || feats[0]).properties || {};
    $('#vwinfo').textContent = `${used} · 받은 건물 ${fmt(feats.length)}개 · 도면 건물 ${fmt(tot)}동 중 ${fmt(hit)}동 연결 · 층수 필드: ${S.fFloor || '없음'} · 용도 필드: ${S.fUse || '없음(이 자료에 용도 항목 없음)'} · 높이 필드: ${S.fHgt || '없음'}${notes.length ? ' · 참고: ' + notes.join(' / ') : ''} · 예시: ${Object.entries(ex).slice(0, 8).map(([p, q]) => p + '=' + String(q).slice(0, 10)).join(', ')}`;
  } catch (e) { console.error(e); busy(); $('#vwinfo').textContent = '실패: ' + e.message; }
};

// ---------- 정사영상 ----------
async function loadOrthos() {
  if (!S.dem) return;
  if (!S.orthos.length) { S.orC = null; return; }
  const c = document.createElement('canvas'); c.width = S.tw; c.height = S.th;
  const g = c.getContext('2d'); g.fillStyle = '#8a8f86'; g.fillRect(0, 0, S.tw, S.th);
  const notes = [];
  for (const o of S.orthos) {
    try {
      busy('항공사진 읽는 중: ' + o.name); await tick();
      let ox, oy, rx, ry, w, h, img, bmp, approx = false;
      if (o.ext === 'tif' || o.ext === 'tiff') {
        const tiff = await tiffFromArrayBuffer(await o.file.arrayBuffer());
        img = await tiff.getImage(); w = img.getWidth(); h = img.getHeight();
        try { const og = img.getOrigin(), rs = img.getResolution(); if (og && rs && isFinite(og[0]) && Math.abs(og[0]) > 1000) { ox = og[0]; oy = og[1]; rx = rs[0]; ry = rs[1]; } } catch (e) { }
      } else { bmp = await createImageBitmap(o.file); w = bmp.width; h = bmp.height; }
      const wf = S.world[o.base];
      if (ox === undefined && wf) { const v = wf.trim().split(/\s+/).map(Number); rx = v[0]; ry = v[3]; ox = v[4] - rx / 2; oy = v[5] - ry / 2; }
      if (ox === undefined) {
        const si = C.sheetInfo(o.name);
        if (!si || !si.lat) { notes.push(o.name + ': 위치 정보 없음(TFW 필요)'); continue; }
        const T = proj4(C.PROJ[4326], C.PROJ[S.epsg]);
        const P = [[si.lon[0], si.lat[0]], [si.lon[1], si.lat[0]], [si.lon[0], si.lat[1]], [si.lon[1], si.lat[1]]].map(p => T.forward(p));
        const minx = Math.min(...P.map(p => p[0])), maxx = Math.max(...P.map(p => p[0])), maxy = Math.max(...P.map(p => p[1]));
        ox = minx - 50; oy = maxy + 50; rx = (maxx - minx + 100) / w; ry = -rx; approx = true;
      }
      if (!approx) {   // 영상 좌표계가 지형도와 다르면(베셀↔GRS80) 네 모서리를 옮겨 맞춤
        const bb = [ox, oy + h * ry, ox + w * rx, oy], src = C.guessEPSG(bb, S.epsg, S.dem.bbox);
        if (src !== S.epsg) {
          const T = proj4(C.PROJ[src], C.PROJ[S.epsg]), a0 = T.forward([ox, oy]), a1 = T.forward([ox + w * rx, oy + h * ry]);
          ox = a0[0]; oy = a0[1]; rx = (a1[0] - a0[0]) / w; ry = (a1[1] - a0[1]) / h; notes.push(o.name + `: EPSG:${src} → ${S.epsg} 변환`);
        }
      }
      const [px, py] = W2C(ox, oy), pw = w * rx * S.ppm, ph = h * Math.abs(ry) * S.ppm;
      if (img) {
        const ow = Math.max(1, Math.round(pw)), oh = Math.max(1, Math.round(ph));
        const ras = await img.readRasters({ interleave: true, width: ow, height: oh, resampleMethod: 'bilinear' });
        const spp = img.getSamplesPerPixel(), id = new ImageData(ow, oh);
        for (let k = 0, n = ow * oh; k < n; k++) { const s = k * spp; id.data[k * 4] = ras[s]; id.data[k * 4 + 1] = ras[spp > 2 ? s + 1 : s]; id.data[k * 4 + 2] = ras[spp > 2 ? s + 2 : s]; id.data[k * 4 + 3] = 255; }
        const t = document.createElement('canvas'); t.width = ow; t.height = oh; t.getContext('2d').putImageData(id, 0, 0);
        g.drawImage(t, px, py);
      } else g.drawImage(bmp, px, py, pw, ph);
      if (approx) notes.push(o.name + ': 도엽번호로 위치 추정(오차 수 m 가능)');
    } catch (e) { console.error(e); notes.push(o.name + ': 읽기 실패 ' + e.message); }
  }
  S.orC = c; busy(notes.length ? notes.join(' · ') : '');
  if (notes.length) setTimeout(() => busy(), 6000);
}

// ---------- 지형 텍스처 ----------
const DASH = { solid: [], dash: [10, 6], dd1: [16, 4, 3, 4], dd2: [16, 4, 2.5, 4, 2.5, 4], dot: [2, 4] };
function drawTexture() {
  if (!S.tctx) return;
  const g = S.tctx, W = S.tw, H = S.th, D = S.dem, ppm = S.ppm, mode = $('#base').value, ortho = mode === 'ortho' && S.orC;
  g.setLineDash([]); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  g.fillStyle = '#f3f2ee'; g.fillRect(0, 0, W, H);
  const dw = D.nx * D.cell * ppm, dh = D.ny * D.cell * ppm, ddx = -0.5 * D.cell * ppm, ddy = (D.bbox[3] - (D.y0 + (D.ny - 0.5) * D.cell)) * ppm;
  g.imageSmoothingEnabled = true;
  const A = S.an, anDraw = cvs => { g.imageSmoothingEnabled = false; g.drawImage(cvs, (A.x0 - D.bbox[0]) * ppm, (D.bbox[3] - (A.y0 + A.ny * A.c)) * ppm, A.nx * A.c * ppm, A.ny * A.c * ppm); g.imageSmoothingEnabled = true; };
  if (mode === 'elev') A ? anDraw(A.elCv) : g.drawImage(S.elC, ddx, ddy, dw, dh);
  else if (mode === 'slope') A ? anDraw(A.slCv) : g.drawImage(S.slC, ddx, ddy, dw, dh);
  else if (ortho) g.drawImage(S.orC, 0, 0);
  else if (mode === 'natural') {
    if (!S.natC) makeNatural();
    g.drawImage(S.natC, ddx, ddy, dw, dh);
    for (const [r, k] of farmPolys()) { g.fillStyle = k === 'a' ? 'rgba(132,166,86,.92)' : 'rgba(168,166,108,.92)'; g.beginPath(); r.forEach((p, i) => { const [x, y] = W2C(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.fill(); g.strokeStyle = 'rgba(90,100,60,.5)'; g.lineWidth = Math.max(1, 0.6 * ppm); g.stroke(); }
  }
  const nat = mode === 'natural';
  const canopy = ($('#btree').value === 'tex' || $('#btree').value === 'model') && (mode === 'natural' || mode === 'white');
  if (canopy) g.drawImage(makeCanopy(), 0, 0);
  applyCanopyNormal(canopy && $('#btree').value === 'tex');
  const hs = +$('#hs').value;
  if (hs > 0) { g.globalCompositeOperation = 'multiply'; g.globalAlpha = ortho || nat ? hs * 0.6 : hs; g.drawImage(S.hsC, ddx, ddy, dw, dh); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; }
  const path = (pts, close) => { g.beginPath(); pts.forEach((p, k) => { const [x, y] = W2C(p[0], p[1]); k ? g.lineTo(x, y) : g.moveTo(x, y); }); if (close) g.closePath(); };
  const lw = m => Math.max(1, m * ppm);
  const each = (cat, fn) => { for (const e of S.ents) if (S.cats[e.layer] === cat && e.type === 'POLY') fn(e); };
  g.lineJoin = g.lineCap = 'round';
  if ($('#o-veg').checked) { g.strokeStyle = 'rgba(60,105,55,.45)'; g.lineWidth = lw(0.6); each('veg', e => { path(e.pts, e.closed); g.stroke(); }); }
  const photo = ortho;   // 항공사진·위성 위에는 도로·하천 선을 그리지 않음 (사진에 이미 보이고 흰 선으로 남음)
  if ($('#o-water').checked && !photo) {
    g.fillStyle = ortho ? 'rgba(70,140,200,.35)' : nat ? '#4a7f9e' : '#9cc9ec'; each('water', e => { if (e.closed) { path(e.pts, 1); g.fill(); } });
    g.strokeStyle = nat ? 'rgba(52,96,110,.55)' : '#3d85c6'; g.lineWidth = lw(nat ? 1 : 1); each('waterLine', e => { path(e.pts, e.closed); g.stroke(); });
  }
  if ($('#o-road').checked && !photo) {
    g.fillStyle = ortho ? 'rgba(220,220,220,.35)' : nat ? '#a9a8a2' : '#d3d3d0'; each('roadArea', e => { if (e.closed) { path(e.pts, 1); g.fill(); } });
    g.strokeStyle = ortho ? 'rgba(235,235,235,.75)' : nat ? '#b9b8b2' : '#7b7b78'; g.lineWidth = lw(nat ? 2.5 : 0.9); each('road', e => { path(e.pts, e.closed); g.stroke(); });
  }
  if ($('#o-cont').checked) {
    for (const e of S.ents) if (S.cats[e.layer] === 'contour' && e.type === 'POLY') {
      const idx = /7114$/.test(e.layer) || (e.elev % 25 === 0);
      g.strokeStyle = ortho || nat ? `rgba(255,255,255,${idx ? .3 : .14})` : `rgba(110,82,55,${idx ? .55 : .3})`; g.lineWidth = lw(idx ? 1 : 0.5);
      path(e.pts, e.closed); g.stroke();
    }
  }
  if ($('#o-adm').checked) { g.setLineDash([lw(8), lw(4)]); g.strokeStyle = '#555'; g.lineWidth = lw(1.2); each('boundary', e => { path(e.pts, e.closed); g.stroke(); }); g.setLineDash([]); }
  if (S.vs) { g.drawImage(S.vs, ddx, ddy, dw, dh); }
  // 구역계: 면 → 편입·제척 → 선
  const ZON = S.zones.filter(z => z.on !== false);
  for (const z of ZON) if (z.fill > 0) { g.fillStyle = hexA(z.color, z.fill); for (const r of z.rings) { path(r, 1); g.fill(); } }
  if (S.diff && S.show.diff && ZON.some(z => z.role === '기정') && ZON.some(z => z.role === '변경')) for (const [k, mp] of [['exc', S.diff.exc], ['inc', S.diff.inc]]) {
    const st = S.diff.sty[k]; if (st.a <= 0) continue; g.fillStyle = hexA(st.c, st.a);
    for (const poly of mp) { g.beginPath(); for (const r of poly) r.forEach((p, i) => { const [x, y] = W2C(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.fill('evenodd'); }
  }
  const chg = ZON.filter(z => z.role === '변경').flatMap(z => z.rings);
  for (const z of [...ZON].sort((a, b) => (a.role === '변경') - (b.role === '변경'))) {
    g.strokeStyle = z.color; g.lineWidth = Math.max(2.5, z.w * ppm);
    g.setLineDash((DASH[z.style] || []).map(v => Math.max(1.5, v * ppm * (z.w / 2.5))));
    for (const r of z.rings) {
      if (z.role === '기정' && chg.length) drawUnshared(g, r, chg); else { path(r, 1); g.stroke(); }
    }
    g.setLineDash([]);
  }
  S.ctex.needsUpdate = true;
  const showLeg = mode === 'slope' || mode === 'elev';
  $('#slopeleg').hidden = !showLeg;
  if (showLeg) {
    const items = A ? (mode === 'slope' ? A.slL.map((l, k) => [rgbHex(A.slC[k]), l]) : A.elL.map((l, k) => [rgbHex(A.elC[k]), l]))
      : mode === 'slope' ? [['#4caf50', '0~5°'], ['#c0ca33', '5~15°'], ['#ffb300', '15~25°'], ['#f4511e', '25~35°'], ['#b71c1c', '35° 이상']] : [];
    $('#slopeleg').innerHTML = (A ? `<span style="grid-column:1/-1"><b>${mode === 'slope' ? '경사' : '표고'} 범례</b> · 셀 ${A.c} m</span>` : '') + items.map(([c, t]) => `<span><i style="background:${c}"></i>${esc(t)}</span>`).join('');
  }
}
function hexA(h, a) { const n = parseInt(h.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }
function segDist(px, py, ax, ay, bx, by) { const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - ax - t * dx, py - ay - t * dy); }
function nearRings(x, y, rings, tol) { for (const r of rings) for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; if (segDist(x, y, a[0], a[1], b[0], b[1]) < tol) return true; } return false; }
function drawUnshared(g, ring, other) {
  const R = [...ring, ring[0]]; let open = false;
  g.beginPath();
  for (let i = 0; i < R.length - 1; i++) {
    const [ax, ay] = R[i], [bx, by] = R[i + 1], L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L / 1.5));
    for (let s = 0; s <= n; s++) {
      const x = ax + (bx - ax) * s / n, y = ay + (by - ay) * s / n, far = !nearRings(x, y, other, 2);
      const [cx, cy] = W2C(x, y);
      if (far) { open ? g.lineTo(cx, cy) : g.moveTo(cx, cy); open = true; } else open = false;
    }
  }
  g.stroke();
}
for (const id of ['#base', '#o-cont', '#o-road', '#o-water', '#o-veg', '#o-adm']) $(id).addEventListener('change', drawTexture);
$('#hs').addEventListener('change', drawTexture);
$('#exag').addEventListener('change', () => { if (!S.built) return; buildTerrain(); buildBuildings(); buildWalls(); clearSection(); });

// ---------- 구역계 ----------
function prepZones() {
  if (!S.dem) return;
  for (const z of S.zones) {
    if (!z.src) {
      const bb = [Infinity, Infinity, -Infinity, -Infinity];
      for (const r of z.raw) for (const p of r) { bb[0] = Math.min(bb[0], p[0]); bb[1] = Math.min(bb[1], p[1]); bb[2] = Math.max(bb[2], p[0]); bb[3] = Math.max(bb[3], p[1]); }
      z.src = C.guessEPSG(bb, S.epsg, S.dem.bbox);
    }
    const tr = z.src === S.epsg ? null : proj4(C.PROJ[z.src], C.PROJ[S.epsg]);
    z.rings = z.raw.map(r => tr ? r.map(p => tr.forward([p[0], p[1]])) : r);
    z.area = z.rings.reduce((s, r) => s + Math.abs(C.polyArea(r)), 0);
  }
  const G = S.zones.find(z => z.role === '기정'), B = S.zones.find(z => z.role === '변경');
  if (G && B && G.rings.length && B.rings.length) {
    const mp = z => z.rings.map(r => [[...r, r[0]]]);
    const clean = m => m.filter(poly => Math.abs(C.polyArea(poly[0])) >= 1);
    const area = m => m.reduce((s, poly) => s + Math.abs(C.polyArea(poly[0])) - poly.slice(1).reduce((t, h) => t + Math.abs(C.polyArea(h)), 0), 0);
    try {
      const inc = clean(polygonClipping.difference(mp(B), mp(G))), exc = clean(polygonClipping.difference(mp(G), mp(B)));
      const sty = S.diff?.sty || { inc: { c: '#ff2828', a: 0.2 }, exc: { c: '#2878ff', a: 0.2 } };
      S.diff = { inc, exc, aInc: area(inc), aExc: area(exc), aG: area(mp(G)), aB: area(mp(B)), sty };
    } catch (e) { console.error(e); S.diff = null; }
  } else S.diff = null;
}
function renderZones() {
  const eo = [5186, 5185, 5187, 5188, 5174, 5173, 5176, 5177, 5179, 4326].map(k => `<option value="${k}">${k} ${C.PROJ_NAME[k] || (k === 4326 ? 'WGS84 경위도 (.prj)' : '')}</option>`).join('');
  $('#zones').innerHTML = S.zones.map((z, i) => `<div class="zone" data-i="${i}">
    <div class="row"><label class="chk" style="flex:1;min-width:0"><input type="checkbox" data-f="on" ${z.on !== false ? 'checked' : ''} aria-label="표시"><b style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(z.name)}</b></label><span class="code">${z.area ? fmt(z.area) + ' ㎡' : ''}</span></div>
    <div class="grid2"><select data-f="role" aria-label="역할"><option>기정</option><option>변경</option><option>기타</option></select><select data-f="src" aria-label="원본 좌표계">${eo}</select></div>
    <div class="row"><input type="color" data-f="color" value="${z.color}" aria-label="색"><select data-f="style" aria-label="선 종류" style="flex:1"><option value="solid">실선</option><option value="dash">점선</option><option value="dd1">일점쇄선</option><option value="dd2">이점쇄선</option><option value="dot">점</option></select><input type="number" data-f="w" value="${z.w}" min="0.5" max="15" step="0.5" aria-label="굵기(m)" style="width:62px"></div>
    <div class="sl">면 채움<input type="range" data-f="fill" min="0" max="0.8" step="0.05" value="${z.fill}"><output>${z.fill}</output></div></div>`).join('');
  [...$('#zones').children].forEach((el, i) => { const z = S.zones[i]; el.querySelector('[data-f=role]').value = z.role; el.querySelector('[data-f=src]').value = z.src || S.epsg; el.querySelector('[data-f=style]').value = z.style; });
  $('#s-zone').textContent = S.zones.length ? `${S.zones.length}개` : '';
  renderShow(); if (S.built) drawAnMarker();
  const d = S.diff, box = $('#diff');
  box.hidden = !d;
  if (d) box.innerHTML = `<div class="kv"><span>기정 면적</span><b>${fmt(d.aG)} ㎡</b><span>변경 면적</span><b>${fmt(d.aB)} ㎡</b><span>증감</span><b>${d.aB - d.aG >= 0 ? '+' : ''}${fmt(d.aB - d.aG)} ㎡</b></div>
    <div class="row"><input type="color" data-d="exc" value="${d.sty.exc.c}" aria-label="제척 색"><span style="flex:1">제척 ${fmt(d.aExc)} ㎡</span><input type="range" data-d="exc" min="0" max="0.8" step="0.05" value="${d.sty.exc.a}" style="width:90px" aria-label="제척 진하기"></div>
    <div class="row"><input type="color" data-d="inc" value="${d.sty.inc.c}" aria-label="편입 색"><span style="flex:1">편입 ${fmt(d.aInc)} ㎡</span><input type="range" data-d="inc" min="0" max="0.8" step="0.05" value="${d.sty.inc.a}" style="width:90px" aria-label="편입 진하기"></div>
    <div class="hint">면적은 ${C.PROJ_NAME[S.epsg]} 좌표로 계산한 값으로, 결정조서(지적 기준)와 수 ㎡ 다를 수 있습니다.</div>`;
}
$('#zones').addEventListener('input', e => {
  const el = e.target.closest('.zone'); if (!el) return; const z = S.zones[+el.dataset.i], f = e.target.dataset.f;
  if (f === 'fill') { z.fill = +e.target.value; e.target.nextElementSibling.textContent = e.target.value; drawTexture(); }
  else if (f === 'color') { z.color = e.target.value; drawTexture(); buildWalls(); }
  else if (f === 'w') { z.w = Math.max(0.5, +e.target.value || 2.5); drawTexture(); }
});
$('#zones').addEventListener('change', e => {
  const el = e.target.closest('.zone'); if (!el) return; const z = S.zones[+el.dataset.i], f = e.target.dataset.f;
  if (f === 'on') { z.on = e.target.checked; renderShow(); drawTexture(); buildWalls(); drawAnMarker(); return; }
  if (f === 'role') z.role = e.target.value; else if (f === 'src') z.src = +e.target.value; else if (f === 'style') z.style = e.target.value; else return;
  prepZones(); renderZones(); drawTexture(); buildWalls();
});
$('#diff').addEventListener('input', e => { const k = e.target.dataset.d; if (!k) return; if (e.target.type === 'color') S.diff.sty[k].c = e.target.value; else S.diff.sty[k].a = +e.target.value; drawTexture(); });
$('#wall').onchange = () => { buildWalls(); renderShow(); }; $('#wallh').addEventListener('change', buildWalls);
function buildWalls() {
  if (S.walls) { root.remove(S.walls); S.walls.traverse(o => o.geometry && o.geometry.dispose()); S.walls = null; }
  if (!$('#wall').checked || !S.dem) return;
  const ex = +$('#exag').value, H = +$('#wallh').value;
  const ZON = S.zones.filter(z => z.on !== false), zs = ZON.filter(z => z.role === '변경'); const list = zs.length ? zs : ZON;
  const grp = new THREE.Group(); grp.name = '구역계_벽';
  for (const z of list) for (const r of z.rings) {
    const pos = [], R = [...r, r[0]], pts = [];
    for (let i = 0; i < R.length - 1; i++) { const [ax, ay] = R[i], [bx, by] = R[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 4)); for (let s = 0; s < n; s++) pts.push([ax + (bx - ax) * s / n, ay + (by - ay) * s / n]); }
    pts.push(pts[0]);
    const zz = pts.map(p => { const v = C.sampleDEM(S.dem, p[0], p[1]); return v === v ? v * ex : NaN; });
    for (let i = 0; i < pts.length - 1; i++) {
      const za = zz[i], zb = zz[i + 1]; if (za !== za || zb !== zb) continue;
      const ax = pts[i][0] - S.o[0], ay = pts[i][1] - S.o[1], bx = pts[i + 1][0] - S.o[0], by = pts[i + 1][1] - S.o[1];
      pos.push(ax, ay, za, bx, by, zb, bx, by, zb + H, ax, ay, za, bx, by, zb + H, ax, ay, za + H);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: z.color, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false, name: '구역계벽' }));
    m.name = '구역계벽_' + z.role; grp.add(m);
  }
  S.walls = grp; root.add(grp);
}

// ---------- 시점 버튼 ----------
function setView(k) {
  if (!S.dem) return;
  const D = S.dem, ex = +$('#exag').value, diag = S.diag || 4000, zc = (D.zmin + D.zmax) / 2 * ex;
  const t = new THREE.Vector3(0, 0, zc), r = diag * 0.95;
  const dirs = { home: [-0.3, -0.85, 0.55], top: [0, -0.001, 1.15], s: [0, -0.9, 0.45], n: [0, 0.9, 0.45], e: [0.9, 0, 0.45], w: [-0.9, 0, 0.45] };
  const d = dirs[k] || dirs.home;
  ctl.target.copy(t); cam.position.set(t.x + d[0] * r, t.y + d[1] * r, t.z + d[2] * r); ctl.update(); updateSun();
}
$('#views').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setView(b.dataset.v); });

// ---------- 카메라·태양 ----------
function frameCamera() {
  const D = S.dem, ex = +$('#exag').value, W = D.bbox[2] - D.bbox[0], H = D.bbox[3] - D.bbox[1], diag = Math.hypot(W, H);
  const zc = (D.zmin + D.zmax) / 2 * ex;
  ctl.target.set(0, 0, zc);
  cam.position.set(-0.3 * diag, -0.85 * diag, zc + 0.55 * diag);
  ctl.maxDistance = diag * 8; ctl.minDistance = 3;
  cam.near = Math.max(1, diag / 5000); cam.far = 120000; cam.updateProjectionMatrix();
  S.diag = diag;
}
function updateSun() {
  let az = +$('#saz').value, el = +$('#sel').value;
  const on = $('#sunon').checked;
  if (on && S.ll) {
    const t = +$('#stime').value, hh = Math.floor(t), mm = Math.round((t - hh) * 60);
    $('#stime-o').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    const d = new Date(`${$('#sdate').value}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+09:00`);
    const p = C.sunPosition(d, S.ll[1], S.ll[0]); az = p.az; el = p.el;
    $('#suninfo').innerHTML = `<span>태양 방위</span><b>${fmt(az, 1)}°</b><span>태양 고도</span><b>${fmt(el, 1)}°${el <= 0 ? ' (해 진 후)' : ''}</b><span>기준 위치</span><b>${fmt(S.ll[1], 4)}, ${fmt(S.ll[0], 4)}</b>`;
  } else { $('#stime-o').textContent = ''; $('#suninfo').innerHTML = ''; }
  const r = THREE.MathUtils.degToRad, e = Math.max(el, 0.5);
  const dir = new THREE.Vector3(Math.sin(r(az)) * Math.cos(r(e)), Math.cos(r(az)) * Math.cos(r(e)), Math.sin(r(e)));
  const R = (S.diag || 5000);
  sun.position.copy(ctl.target).addScaledVector(dir, R); sun.target.position.copy(ctl.target);
  sun.intensity = el <= 0 ? 0.05 : (hq() ? 3.0 : 2.2) * Math.min(1, 0.35 + el / 30);
  const sc = sun.shadow.camera; sc.left = sc.bottom = -R * 0.6; sc.right = sc.top = R * 0.6; sc.near = 1; sc.far = R * 2.5; sc.updateProjectionMatrix();
  su.sunPosition.value.copy(dir);
  const shadows = hq() || on;
  renderer.shadowMap.enabled = shadows; sun.castShadow = shadows;
  for (const m of [S.terrain, ...Object.values(S.groups)]) if (m) m.material.needsUpdate = true;
}
for (const id of ['#saz', '#sel', '#stime']) $(id).addEventListener('input', updateSun);
$('#sdate').onchange = updateSun; $('#sunon').onchange = updateSun;
function applyLook() {
  const on = hq();
  sky.visible = on; scene.background = on ? null : new THREE.Color(SCENE_BG[document.documentElement.dataset.ui] || SCENE_BG.light);
  renderer.toneMapping = on ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = +$('#expo').value;
  hemi.intensity = on ? 0.6 : 0.9;
  const f = +$('#fog').value;
  scene.fog = on && f > 0 ? new THREE.FogExp2('#dfe7ef', f * 0.0004 * 4000 / Math.max(2000, S.diag || 4000)) : null;
  gtao.enabled = on && +$('#ao').value > 0; gtao.blendIntensity = +$('#ao').value;
  grade.uniforms.contrast.value = +$('#contr').value; grade.uniforms.saturation.value = +$('#satu').value; grade.uniforms.vignette.value = +$('#vig').value;
  if (S.terrain) S.terrain.material.needsUpdate = true;
  updateSun();
}
for (const id of ['#hq', '#expo', '#contr', '#satu', '#fog', '#ao', '#vig']) $(id).addEventListener('input', applyLook);
applyLook();


// ---------- 조감도 꾸미기: 물 색감 · 나무 ----------
const deco = new THREE.Group(); scene.add(deco);   // 화면 꾸미기용 (모델 파일로는 내보내지 않음)
S.water = null; S.trees = null;
function maskCanvas(scale, paint) {   // 지형 범위를 덮는 흑백 판. paint(g, P)로 칠함
  const D = S.dem, [x0, y0, x1, y1] = D.bbox, W = Math.ceil((x1 - x0) * scale), H = Math.ceil((y1 - y0) * scale);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const P = (pts, close) => { g.beginPath(); pts.forEach((p, k) => { const x = (p[0] - x0) * scale, y = (y1 - p[1]) * scale; k ? g.lineTo(x, y) : g.moveTo(x, y); }); if (close) g.closePath(); };
  paint(g, P, scale); return c;
}
const eachCat = (cat, fn) => { for (const e of S.ents) if (S.cats[e.layer] === cat && e.type === 'POLY') fn(e); };
let rippleTex = null;
function makeRipple() {
  if (rippleTex) return rippleTex;
  const n = 256, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), id = g.createImageData(n, n);
  const h = (x, y) => Math.sin(x * 0.21 + Math.sin(y * 0.13) * 2) * 0.5 + Math.sin(y * 0.27 + x * 0.05) * 0.35 + Math.sin((x + y) * 0.41) * 0.15;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const dx = h(x + 1, y) - h(x - 1, y), dy = h(x, y + 1) - h(x, y - 1), p = (y * n + x) * 4; id.data[p] = 128 + dx * 60; id.data[p + 1] = 128 + dy * 60; id.data[p + 2] = 255; id.data[p + 3] = 255; }
  g.putImageData(id, 0, 0); rippleTex = new THREE.CanvasTexture(c); rippleTex.wrapS = rippleTex.wrapT = THREE.RepeatWrapping; return rippleTex;
}
let envTex = null;
function skyEnv() {
  if (envTex) return envTex;
  const pm = new THREE.PMREMGenerator(renderer), es = new THREE.Scene(), s2 = new Sky(); s2.scale.setScalar(1000); es.add(s2);
  Object.assign(s2.material.uniforms, { turbidity: { value: 4 }, rayleigh: { value: 1.6 }, mieCoefficient: { value: 0.004 }, mieDirectionalG: { value: 0.8 } });
  s2.material.uniforms.sunPosition.value.set(-0.5, -0.6, 0.6);
  envTex = pm.fromScene(es).texture; pm.dispose(); return envTex;
}
function buildWater() {
  if (S.water) { deco.remove(S.water); S.water.material.alphaMap?.dispose(); S.water.material.dispose(); S.water = null; }
  if (!$('#bwater').checked || !S.terrain) return 0;
  let n = 0;
  const mc = maskCanvas(S.ppm, (g, P, sc) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, g.canvas.width, g.canvas.height); g.fillStyle = g.strokeStyle = '#fff'; g.lineJoin = g.lineCap = 'round';
    eachCat('water', e => { if (e.closed) { P(e.pts, 1); g.fill(); n++; } });
  });
  if (!n) return 0;
  const am = new THREE.CanvasTexture(mc); am.colorSpace = THREE.NoColorSpace;
  const rp = makeRipple().clone(); rp.needsUpdate = true; rp.repeat.set(S.dem.nx * S.dem.cell / 18, S.dem.ny * S.dem.cell / 18);
  const m = new THREE.MeshStandardMaterial({ color: '#2f6f88', roughness: 0.08, metalness: 0.15, transparent: true, opacity: 0.92, alphaMap: am, normalMap: rp, normalScale: new THREE.Vector2(0.35, 0.35), envMap: skyEnv(), envMapIntensity: 1.1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false, name: '수면' });
  S.water = new THREE.Mesh(S.terrain.geometry, m); S.water.renderOrder = 2; S.water.receiveShadow = true; deco.add(S.water);
  return n;
}
function buildTrees() {
  if (S.trees) { for (const o of S.trees) { deco.remove(o); o.geometry.dispose(); o.material.dispose(); } S.trees = null; }
  if ($('#btree').value !== '3d' || !S.dem) return 0;
  const D = S.dem, ex = +$('#exag').value, sc = 0.5;   // 2 m 판
  // 나무를 심지 않을 곳: 물·도로·건물·논밭
  const mc = maskCanvas(sc, (g, P, s) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, g.canvas.width, g.canvas.height); g.fillStyle = g.strokeStyle = '#000'; g.lineJoin = g.lineCap = 'round';
    eachCat('water', e => { if (e.closed) { P(e.pts, 1); g.fill(); } });
    g.lineWidth = 8 * s; eachCat('waterLine', e => { P(e.pts, e.closed); g.stroke(); });
    eachCat('roadArea', e => { if (e.closed) { P(e.pts, 1); g.fill(); } });
    g.lineWidth = 9 * s; eachCat('road', e => { P(e.pts, e.closed); g.stroke(); });
    g.lineWidth = 6 * s; for (const [r] of S.tops || []) { P(r, 1); g.fill(); g.stroke(); }
    for (const [r] of farmPolys()) { P(r, 1); g.fill(); }
  });
  const md = mc.getContext('2d').getImageData(0, 0, mc.width, mc.height).data, MW = mc.width;
  const [bx0, , , by1] = D.bbox;
  const ok = (x, y) => { const i = Math.floor((x - bx0) * sc), j = Math.floor((by1 - y) * sc); return i >= 0 && j >= 0 && i < MW && j < mc.height && md[(j * MW + i) * 4] > 128; };
  let sp = +$('#bdens').value; const area = (D.nx * D.cell) * (D.ny * D.cell);
  if (area / (sp * sp) > 400000) sp = Math.sqrt(area / 400000);
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const lowZ = D.zmin + (D.zmax - D.zmin) * 0.22, pts = [];
  for (let y = D.y0; y < D.y0 + (D.ny - 1) * D.cell; y += sp) for (let x = D.x0; x < D.x0 + (D.nx - 1) * D.cell; x += sp) {
    const px = x + (rnd() - 0.5) * sp * 0.9, py = y + (rnd() - 0.5) * sp * 0.9;
    const z = C.sampleDEM(D, px, py); if (z !== z || !ok(px, py)) continue;
    const zx = C.sampleDEM(D, px + 3, py), zy = C.sampleDEM(D, px, py + 3); if (zx !== zx || zy !== zy) continue;
    const sl = Math.atan(Math.hypot(zx - z, zy - z) / 3) * 180 / Math.PI;
    if (sl < 5 && z < lowZ + (D.zmax - D.zmin) * 0.05) continue;   // 낮고 평평한 곳(마을·들)은 비움
    if (rnd() < 0.12) continue;
    pts.push([px, py, z]);
    if (pts.length >= 150000) break;
  }
  const con = new THREE.ConeGeometry(1, 1, 7); con.translate(0, 0.5, 0); con.rotateX(Math.PI / 2);
  const brd = new THREE.IcosahedronGeometry(1, 1); brd.scale(1, 1, 0.85); brd.translate(0, 0, 0.55);
  const trk = new THREE.CylinderGeometry(0.12, 0.16, 1, 5); trk.translate(0, 0.5, 0); trk.rotateX(Math.PI / 2);
  const conP = [], brdP = [];
  for (const p of pts) (rnd() < 0.55 ? conP : brdP).push([...p, 7 + rnd() * 8, rnd()]);
  const mk = (geo, list, color, kind) => {
    const m = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true }), list.length);
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3(), c = new THREE.Color();
    list.forEach(([x, y, z, h, r], i) => {
      if (kind === 'trunk') { s.set(h * 0.06, h * 0.06, h * 0.45); t.set(x - S.o[0], y - S.o[1], z * ex - 0.3); }
      else if (kind === 'con') { s.set(h * 0.28, h * 0.28, h * 0.8); t.set(x - S.o[0], y - S.o[1], z * ex + h * 0.22); }
      else { s.set(h * 0.36, h * 0.36, h * 0.5); t.set(x - S.o[0], y - S.o[1], z * ex + h * 0.4); }
      q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), r * 6.28); M.compose(t, q, s); m.setMatrixAt(i, M);
      if (kind === 'trunk') c.set('#5b4532'); else { c.set(color); c.offsetHSL((r - 0.5) * 0.05, (r - 0.5) * 0.15, (r - 0.5) * 0.12); }
      m.setColorAt(i, c);
    });
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; deco.add(m); return m;
  };
  S.trees = [mk(con, conP, '#2f5a33', 'con'), mk(brd, brdP, '#4f7a3a', 'brd'), mk(trk, [...conP, ...brdP], '#5b4532', 'trunk')];
  return pts.length;
}
function refreshDeco() {
  const w = buildWater(), t = buildTrees();
  $('#binfo').textContent = [$('#bwater').checked ? (w ? `수면 ${fmt(w)}곳` : '물 자료가 없습니다') : '', $('#btree').value === '3d' ? `나무 ${fmt(t)}그루` : $('#btree').value ? '숲 표현 켜짐' : ''].filter(Boolean).join(' · ');
  renderShow();
}
$('#bwater').onchange = () => { buildWater(); refreshInfoOnly(); renderShow(); };
$('#btree').onchange = () => { busy('나무 입히는 중…'); setTimeout(() => { buildTrees(); drawTexture(); refreshInfoOnly(); renderShow(); busy(); }, 30); };
$('#bdens').onchange = () => { S.canC = null; if ($('#btree').value) $('#btree').onchange(); };
function refreshInfoOnly() {
  const t = S.trees ? S.trees[2].count : 0;
  $('#binfo').textContent = [$('#bwater').checked ? (S.water ? '수면 켜짐' : '물 자료가 없습니다') : '', $('#btree').value === '3d' ? `나무 ${fmt(t)}그루` : $('#btree').value ? '숲 표현 켜짐' : ''].filter(Boolean).join(' · ');
}
$('#exag').addEventListener('change', () => { if (S.built && ($('#btree').value === '3d' || $('#bwater').checked)) setTimeout(refreshDeco, 50); });
$('#birdbtn').onclick = () => {
  busy('조감도로 바꾸는 중…');
  setTimeout(() => {
    if ($('#base').value !== 'ortho') { $('#base').value = 'natural'; $('#base').dispatchEvent(new Event('change')); }
    const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('input')); };
    set('#saz', 215); set('#sel', 38); set('#expo', 1.05); set('#contr', 1.1); set('#satu', 1.15); set('#fog', 0.15); set('#ao', 0.6); set('#vig', 0.18);
    $('#hq').checked = true; $('#hq').dispatchEvent(new Event('input'));
    $('#bwater').checked = true; $('#btree').value = 'tex'; set('#hs', 0.8); refreshDeco(); drawTexture(); busy();
  }, 30);
};

// ---------- 지형 위 좌표 (광선 행진) ----------
const rc = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pickDEM(ev) {
  if (!S.dem) return null;
  const b = cv.getBoundingClientRect(); ndc.set(((ev.clientX - b.left) / b.width) * 2 - 1, -((ev.clientY - b.top) / b.height) * 2 + 1);
  rc.setFromCamera(ndc, cam);
  const o = rc.ray.origin, d = rc.ray.direction, ex = +$('#exag').value;
  const ground = t => { const x = o.x + d.x * t + S.o[0], y = o.y + d.y * t + S.o[1], v = C.sampleDEM(S.dem, x, y); return v === v ? v * ex : -1e9; };
  let t = 0, prev = 0;
  const maxT = (S.diag || 5000) * 5;
  while (t < maxT) {
    const step = Math.max(1.5, t * 0.004);
    t += step;
    if (o.z + d.z * t <= ground(t)) {
      let a = prev, c = t;
      for (let k = 0; k < 18; k++) { const m = (a + c) / 2; if (o.z + d.z * m <= ground(m)) c = m; else a = m; }
      const lx = o.x + d.x * c, ly = o.y + d.y * c;
      return { lx, ly, x: lx + S.o[0], y: ly + S.o[1], z: C.sampleDEM(S.dem, lx + S.o[0], ly + S.o[1]) };
    }
    prev = t;
  }
  return null;
}
let hvT = 0;
cv.addEventListener('pointermove', ev => {
  if (performance.now() - hvT < 90) return; hvT = performance.now();
  const p = pickDEM(ev);
  $('#b-xy').textContent = p ? `X ${fmt(p.x, 1)}  Y ${fmt(p.y, 1)}` : 'X — Y —';
  $('#b-z').textContent = p ? `표고 ${fmt(p.z, 1)} m` : '표고 —';
});

cv.addEventListener('dblclick', ev => {
  const p = pickDEM(ev); if (!p) return;
  const nt = new THREE.Vector3(p.lx, p.ly, p.z * +$('#exag').value), d = nt.clone().sub(ctl.target);
  ctl.target.copy(nt); cam.position.add(d); cam.position.lerp(nt, 0.55); updateSun();
});

// ---------- 단면 ----------
let downAt = null;
cv.addEventListener('pointerdown', ev => { downAt = [ev.clientX, ev.clientY]; });
cv.addEventListener('pointerup', ev => {
  if (S.vpPick && downAt && Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) <= 5) { const p = pickDEM(ev); if (p) { S.vpPick = false; setVP(p); } return; }
  if (!S.secMode || !downAt || Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 5) return;
  const p = pickDEM(ev); if (!p) return;
  S.sec.push(p); marker(p);
  if (S.sec.length === 2) { S.secMode = false; $('#secbtn').textContent = '단면 다시 그리기'; $('#tip').hidden = true; profile(); }
});
$('#secbtn').onclick = () => { clearSection(); S.secMode = true; $('#secbtn').textContent = '첫 점을 클릭하세요…'; tip('지형 위를 두 번 클릭하면 그 사이의 단면을 그립니다.'); };
function tip(t) { $('#tip').hidden = !t; $('#tip').textContent = t || ''; }
function clearSection() { S.sec = []; S.secData = null; while (helpers.children.length) { const c = helpers.children.pop(); c.geometry?.dispose(); } $('#secsvg').hidden = true; $('#secinfo').innerHTML = ''; }
function marker(p) {
  const ex = +$('#exag').value, m = new THREE.Mesh(new THREE.SphereGeometry((S.diag || 4000) / 400, 16, 12), new THREE.MeshBasicMaterial({ color: '#ff5c8a' }));
  m.position.set(p.lx, p.ly, p.z * ex + 2); helpers.add(m);
}
function segX(ax, ay, bx, by, cx, cy, dx, dy) {
  const r1 = bx - ax, r2 = by - ay, s1 = dx - cx, s2 = dy - cy, den = r1 * s2 - r2 * s1;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((cx - ax) * s2 - (cy - ay) * s1) / den, u = ((cx - ax) * r2 - (cy - ay) * r1) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}
function crossT(a, b, pts, closed) {
  const ts = [], n = pts.length, m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) { const p = pts[i], q = pts[(i + 1) % n]; const t = segX(a.x, a.y, b.x, b.y, p[0], p[1], q[0], q[1]); if (t !== null) ts.push(t); }
  return ts.sort((x, y) => x - y);
}
function sectionData() {
  const [a, b] = S.sec, L = Math.hypot(b.x - a.x, b.y - a.y), N = Math.min(1500, Math.max(300, Math.round(L / (S.dem.cell * 0.7))));
  const prof = [];
  for (let k = 0; k <= N; k++) { const t = k / N; prof.push([t * L, C.sampleDEM(S.dem, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)]); }
  const blds = [];
  for (const [ring, top, color] of S.tops || []) {
    const ts = crossT(a, b, ring, true);
    if (C.pointInPoly(a.x, a.y, ring)) ts.unshift(0); if (C.pointInPoly(b.x, b.y, ring)) ts.push(1);
    for (let i = 0; i + 1 < ts.length; i += 2) {
      const d0 = ts[i] * L, d1 = ts[i + 1] * L; if (d1 - d0 < 0.3) continue;
      let zb = Infinity; for (let k = 0; k <= 4; k++) { const t = ts[i] + (ts[i + 1] - ts[i]) * k / 4, z = C.sampleDEM(S.dem, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t); if (z === z) zb = Math.min(zb, z); }
      if (isFinite(zb)) blds.push({ d0, d1, zb, zt: top, color: color || '#bbb' });
    }
  }
  const marks = [];
  for (const z of S.zones) for (const r of z.rings) for (const t of crossT(a, b, r, true)) marks.push({ d: t * L, label: z.role === '기타' ? '구역계' : z.role + ' 경계', color: z.color, kind: 'zone' });
  for (const e of S.ents) {
    const c = S.cats[e.layer];
    if (e.type !== 'POLY' || (c !== 'waterLine' && c !== 'water' && c !== 'road' && c !== 'roadArea')) continue;
    for (const t of crossT(a, b, e.pts, e.closed)) marks.push({ d: t * L, label: c.startsWith('water') ? '하천' : '도로', color: c.startsWith('water') ? '#3d85c6' : '#8a8a8a', kind: c });
  }
  // 가까운 같은 종류 표시는 하나로
  marks.sort((p, q) => p.d - q.d);
  const mk = [];
  for (const m of marks) {
    if (m.kind === 'zone') { const near = mk.find(x => x.kind === 'zone' && Math.abs(x.d - m.d) < 3); if (near) { if (near.label !== m.label) { near.label = '기정·변경 경계'; near.color = S.zones.find(z => z.role === '변경')?.color || near.color; } continue; } }
    const last = mk.filter(x => x.label === m.label).pop(); if (!last || m.d - last.d > (m.kind === 'zone' ? 3 : 25)) mk.push(m);
  }
  return { a, b, L, prof, blds, marks: mk };
}
function drawSection(cvs, D, vex, scale = 1) {
  const W = cvs.width, H = cvs.height, g = cvs.getContext('2d');
  const zs = D.prof.map(p => p[1]).filter(v => v === v);
  let zmin = Math.min(...zs), zmax = Math.max(...zs, ...D.blds.map(b => b.zt));
  const ml = 64 * scale, mr = 24 * scale, mt = 74 * scale, mb = 46 * scale, pw = W - ml - mr, ph = H - mt - mb;
  if (!vex) vex = Math.max(1, Math.min(10, Math.round((D.L / pw) / ((zmax - zmin) * 1.25 / ph))));
  // 수직 과장 적용: 가로 축척 기준으로 높이 범위 결정
  const hx = D.L / pw, zr = ph * hx / vex, zmid = (zmin + zmax) / 2;
  let z0 = Math.min(zmin - (zmax - zmin) * 0.08, zmid - zr / 2); const z1 = z0 + Math.max(zr, (zmax - zmin) * 1.15);
  const X = d => ml + d / D.L * pw, Y = z => mt + (1 - (z - z0) / (z1 - z0)) * ph;
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  // 눈금
  const nice = v => { const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; };
  const dz = nice((z1 - z0) / 6), dd = nice(D.L / 8);
  g.font = `${12 * scale}px "Pretendard Variable",sans-serif`; g.lineWidth = 1 * scale;
  for (let z = Math.ceil(z0 / dz) * dz; z <= z1; z += dz) { g.strokeStyle = '#e6e9ee'; g.beginPath(); g.moveTo(ml, Y(z)); g.lineTo(W - mr, Y(z)); g.stroke(); g.fillStyle = '#5b6573'; g.textAlign = 'right'; g.fillText(`EL.${Math.round(z)}`, ml - 6 * scale, Y(z) + 4 * scale); }
  for (let d = 0; d <= D.L + 1e-6; d += dd) { g.strokeStyle = '#eef0f3'; g.beginPath(); g.moveTo(X(d), mt); g.lineTo(X(d), mt + ph); g.stroke(); g.fillStyle = '#5b6573'; g.textAlign = 'center'; g.fillText(`${Math.round(d)}`, X(d), mt + ph + 16 * scale); }
  g.textAlign = 'right'; g.fillText('(m)', W - mr, mt + ph + 32 * scale);
  // 지형
  const P = D.prof.filter(p => p[1] === p[1]);
  const grd = g.createLinearGradient(0, mt, 0, mt + ph); grd.addColorStop(0, '#cdbd94'); grd.addColorStop(1, '#a58f63');
  g.beginPath(); g.moveTo(X(P[0][0]), Y(z0)); for (const p of P) g.lineTo(X(p[0]), Y(p[1])); g.lineTo(X(P[P.length - 1][0]), Y(z0)); g.closePath(); g.fillStyle = grd; g.fill();
  g.beginPath(); P.forEach((p, i) => i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1]))); g.strokeStyle = '#3f6b2a'; g.lineWidth = 2.2 * scale; g.stroke();
  // 건물
  for (const b of D.blds) { const x0 = X(b.d0), x1 = Math.max(X(b.d1), x0 + 1.5 * scale); g.fillStyle = b.color; g.fillRect(x0, Y(b.zt), x1 - x0, Y(b.zb) - Y(b.zt)); g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 0.8 * scale; g.strokeRect(x0, Y(b.zt), x1 - x0, Y(b.zb) - Y(b.zt)); }
  // 표시 (구역계·하천·도로)
  const zAt = d => { const k = Math.min(P.length - 1, Math.max(0, Math.round(d / D.L * (D.prof.length - 1)))); const v = D.prof[k][1]; return v === v ? v : zmin; };
  let lastX = -1e9, row = 0;
  for (const m of D.marks) {
    const x = X(m.d), yz = Y(zAt(m.d));
    if (m.kind === 'zone') { g.setLineDash([6 * scale, 4 * scale]); g.strokeStyle = m.color; g.lineWidth = 1.6 * scale; g.beginPath(); g.moveTo(x, mt - 6 * scale); g.lineTo(x, yz); g.stroke(); g.setLineDash([]); }
    else { g.fillStyle = m.color; g.beginPath(); g.moveTo(x, yz - 3 * scale); g.lineTo(x - 5 * scale, yz - 13 * scale); g.lineTo(x + 5 * scale, yz - 13 * scale); g.closePath(); g.fill(); }
    row = x - lastX < 70 * scale ? (row + 1) % 2 : 0; lastX = x;
    g.fillStyle = m.color; g.textAlign = 'center'; g.font = `600 ${11.5 * scale}px "Pretendard Variable",sans-serif`;
    g.fillText(m.label, x, (m.kind === 'zone' ? mt - 10 * scale : yz - 17 * scale) - row * 13 * scale);
  }
  // 제목·A/A'
  g.fillStyle = '#0a2540'; g.textAlign = 'left'; g.font = `700 ${16 * scale}px "Pretendard Variable",sans-serif`;
  g.fillText(`단면 A–A′   길이 ${fmt(D.L)} m · 고저차 ${fmt(Math.max(...zs) - Math.min(...zs), 1)} m · 수직 과장 ${vex}배`, ml, 22 * scale);
  g.font = `700 ${14 * scale}px "Pretendard Variable",sans-serif`; g.fillStyle = '#ff2a6d';
  g.fillText('A', ml, mt - 8 * scale); g.textAlign = 'right'; g.fillText('A′', W - mr, mt - 8 * scale);
  g.strokeStyle = '#9aa3ad'; g.lineWidth = 1 * scale; g.strokeRect(ml, mt, pw, ph);
  return vex;
}
function profile() {
  const D = sectionData(), ex = +$('#exag').value;
  const pv = D.prof.map(([d, z]) => { const t = d / D.L; return new THREE.Vector3(D.a.lx + (D.b.lx - D.a.lx) * t, D.a.ly + (D.b.ly - D.a.ly) * t, (z === z ? z : 0) * ex + 3); });
  helpers.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pv), new THREE.LineBasicMaterial({ color: '#ff5c8a' })));
  S.secData = D;
  const zs = D.prof.map(p => p[1]).filter(v => v === v);
  let smax = 0; for (let k = 1; k < D.prof.length; k++) { const p = D.prof[k], q = D.prof[k - 1]; if (p[1] === p[1] && q[1] === q[1]) smax = Math.max(smax, Math.abs(p[1] - q[1]) / (p[0] - q[0])); }
  $('#secinfo').innerHTML = `<span>길이</span><b>${fmt(D.L)} m</b><span>표고</span><b>${fmt(Math.min(...zs), 1)} ~ ${fmt(Math.max(...zs), 1)} m</b><span>최대 경사</span><b>${fmt(Math.atan(smax) * 180 / Math.PI, 1)}° (${fmt(smax * 100)}%)</b><span>지나는 건물</span><b>${D.blds.length}동</b>`;
  $('#secopen').hidden = false; openSection();
}
function openSection() {
  if (!S.secData) return;
  $('#secpanel').hidden = false;
  const c = $('#seccv'), r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio);
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  const v = drawSection(c, S.secData, +$('#secvex').value || 0, dpr);
  if (!+$('#secvex').value) $('#secauto').textContent = `자동 (${v}배)`;
}
$('#secopen').onclick = openSection;
$('#secclose').onclick = () => { $('#secpanel').hidden = true; };
$('#secvex').onchange = openSection;
$('#secclear').onclick = () => { clearSection(); $('#secpanel').hidden = true; $('#secopen').hidden = true; $('#secbtn').textContent = '단면 그리기 (지형에서 두 점 클릭)'; };
new ResizeObserver(() => { if (!$('#secpanel').hidden) openSection(); }).observe($('#secpanel'));
$('#secsave').onclick = () => {
  const c = document.createElement('canvas'); c.width = 2400; c.height = 800;
  drawSection(c, S.secData, +$('#secvex').value || 0, 2);
  saveFile(`${baseName()}_단면도_${stamp()}.png`, canvasBlob(c));
};

// ---------- 건물 포함 지표면(DSM) ----------
function makeDSM() {
  const D = S.dem; if (!D) return;
  const z = D.z.slice();
  for (const [ring, top] of S.tops || []) {
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of ring) { a0 = Math.min(a0, p[0]); a1 = Math.max(a1, p[0]); b0 = Math.min(b0, p[1]); b1 = Math.max(b1, p[1]); }
    const i0 = Math.max(0, Math.floor((a0 - D.x0) / D.cell)), i1 = Math.min(D.nx - 1, Math.ceil((a1 - D.x0) / D.cell));
    const j0 = Math.max(0, Math.floor((b0 - D.y0) / D.cell)), j1 = Math.min(D.ny - 1, Math.ceil((b1 - D.y0) / D.cell));
    let hit = false;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (C.pointInPoly(D.x0 + i * D.cell, D.y0 + j * D.cell, ring)) { const k = j * D.nx + i; if (!(z[k] >= top)) z[k] = top; hit = true; }
    if (!hit) { const [cx, cy] = C.centroid(ring); const i = Math.round((cx - D.x0) / D.cell), j = Math.round((cy - D.y0) / D.cell); if (i >= 0 && j >= 0 && i < D.nx && j < D.ny) { const k = j * D.nx + i; if (!(z[k] >= top)) z[k] = top; } }
  }
  S.dsm = z;
}

// ---------- 조망점·가시권 ----------
S.vp = null; S.vpOn = false; S.vpPick = false;
const vpMarker = new THREE.Group(); scene.add(vpMarker);
$('#vpbtn').onclick = () => { S.vpPick = true; S.secMode = false; tip('조망점으로 쓸 지점을 지형 위에서 클릭하세요.'); $('#vpbtn').textContent = '지점을 클릭하세요…'; };
function setVP(p) {
  S.vp = { x: p.x, y: p.y, z: p.z };
  if (!S.vpAzSet) {
    const z = S.zones.find(q => q.role === '변경') || S.zones[0];
    let tx = S.o[0], ty = S.o[1];
    if (z && z.rings[0]) [tx, ty] = C.centroid(z.rings[0]);
    let az = Math.atan2(tx - p.x, ty - p.y) * 180 / Math.PI; if (az < 0) az += 360;
    if (Math.hypot(tx - p.x, ty - p.y) > 5) $('#vpaz').value = Math.round(az);
  }
  $('#vpon').disabled = false; $('#vpshot').disabled = false; $('#vpbtn').textContent = '조망점 다시 찍기'; tip('');
  for (const r of document.querySelectorAll('#d-vp .sl output')) r.textContent = r.previousElementSibling.value;
  drawVPMarker(); scheduleVS(); if (S.vpOn) applyVP();
}
function drawVPMarker() {
  while (vpMarker.children.length) { const c = vpMarker.children.pop(); c.geometry?.dispose(); }
  if (!S.vp) return;
  const ex = +$('#exag').value, s = (S.diag || 4000) / 300, z0 = S.vp.z * ex;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(s * 0.12, s * 0.12, s * 3, 8), new THREE.MeshBasicMaterial({ color: '#ff5c8a' }));
  pole.rotation.x = Math.PI / 2; pole.position.set(S.vp.x - S.o[0], S.vp.y - S.o[1], z0 + s * 1.5); vpMarker.add(pole);
  const az = THREE.MathUtils.degToRad(+$('#vpaz').value), fov = THREE.MathUtils.degToRad(+$('#vpfov').value), L = s * 25;
  const pts = [new THREE.Vector3(0, 0, 0)];
  for (let k = 0; k <= 16; k++) { const a = az - fov / 2 + fov * k / 16; pts.push(new THREE.Vector3(Math.sin(a) * L, Math.cos(a) * L, 0)); }
  pts.push(new THREE.Vector3(0, 0, 0));
  const fan = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#ff5c8a' }));
  fan.position.set(S.vp.x - S.o[0], S.vp.y - S.o[1], z0 + s * 3); vpMarker.add(fan);
  vpMarker.visible = !S.vpOn;
}
function applyVP() {
  if (!S.vp) return;
  const ex = +$('#exag').value, h = +$('#vph').value || 1.6;
  const az = THREE.MathUtils.degToRad(+$('#vpaz').value), tl = THREE.MathUtils.degToRad(+$('#vptilt').value);
  let base = S.vp.z;
  if (S.dsm) { const D = S.dem, k = Math.round((S.vp.y - D.y0) / D.cell) * D.nx + Math.round((S.vp.x - D.x0) / D.cell); if (S.dsm[k] > base + 2) base = S.dsm[k]; }
  const pos = new THREE.Vector3(S.vp.x - S.o[0], S.vp.y - S.o[1], base * ex + h);
  const dir = new THREE.Vector3(Math.sin(az) * Math.cos(tl), Math.cos(az) * Math.cos(tl), Math.sin(tl));
  cam.position.copy(pos); cam.lookAt(pos.clone().add(dir));
  const w = cv.clientWidth, hh = cv.clientHeight, hf = THREE.MathUtils.degToRad(+$('#vpfov').value);
  cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hf / 2) * hh / w)); cam.near = 0.3; cam.updateProjectionMatrix();
  vpMarker.visible = false;
}
$('#vpclear').onclick = () => {
  if (S.vpOn) { $('#vpon').checked = false; $('#vpon').onchange(); }
  S.vp = null; S.vs = null; S.vsG = null; S.vpPick = false; S.vpAzSet = false; $('#vpshot').disabled = true;
  $('#vpon').disabled = true; $('#vson').checked = false; $('#vsinfo').innerHTML = ''; $('#vpbtn').textContent = '조망점 찍기 (지형 클릭)';
  drawVPMarker(); drawTexture(); tip('');
};
$('#vpon').onchange = () => {
  S.vpOn = $('#vpon').checked; resize();
  if (S.vpOn) { S.camSave = { p: cam.position.clone(), t: ctl.target.clone() }; ctl.enabled = false; applyVP(); tip('조망점 시점입니다. 화면을 드래그하면 둘러볼 수 있고, 체크를 끄면 원래 화면으로 돌아갑니다.'); setTimeout(() => tip(''), 5000); }
  else { ctl.enabled = true; cam.fov = 38; cam.near = Math.max(1, (S.diag || 4000) / 5000); cam.updateProjectionMatrix(); if (S.camSave) { cam.position.copy(S.camSave.p); ctl.target.copy(S.camSave.t); } vpMarker.visible = true; tip(''); }
};
for (const id of ['#vpaz', '#vptilt', '#vpfov', '#vph']) $(id).addEventListener('input', () => { S.vpAzSet = true; drawVPMarker(); if (S.vpOn) applyVP(); if (id !== '#vptilt') scheduleVS(); });
let vpDrag = null;
cv.addEventListener('pointerdown', e => { if (S.vpOn) { vpDrag = [e.clientX, e.clientY, +$('#vpaz').value, +$('#vptilt').value]; cv.setPointerCapture(e.pointerId); } });
cv.addEventListener('pointermove', e => {
  if (!S.vpOn || !vpDrag) return;
  let az = (vpDrag[2] - (e.clientX - vpDrag[0]) * 0.15) % 360; if (az < 0) az += 360;
  $('#vpaz').value = Math.round(az); $('#vptilt').value = Math.max(-45, Math.min(45, Math.round(vpDrag[3] + (e.clientY - vpDrag[1]) * 0.15)));
  $('#vpaz').dispatchEvent(new Event('input'));
});
cv.addEventListener('pointerup', () => { vpDrag = null; });
cv.addEventListener('wheel', e => { if (!S.vpOn) return; e.preventDefault(); const f = $('#vpfov'); f.value = Math.max(15, Math.min(100, +f.value + Math.sign(e.deltaY) * 3)); f.dispatchEvent(new Event('input')); }, { passive: false });
let vsT = 0;
function scheduleVS() { clearTimeout(vsT); vsT = setTimeout(() => { computeVS(); drawTexture(); }, 160); }
$('#vson').onchange = scheduleVS; $('#vsr').addEventListener('change', scheduleVS); $('#vssec').onchange = scheduleVS;
function computeVS() {
  S.vs = null; S.vsG = null;
  if (!S.vp || !$('#vson').checked || !S.dem) { $('#vsinfo').innerHTML = ''; return; }
  const D = S.dem, Z = S.dsm || D.z, R = +$('#vsr').value;
  const k0 = Math.round((S.vp.y - D.y0) / D.cell) * D.nx + Math.round((S.vp.x - D.x0) / D.cell), roof = Z[k0] > S.vp.z + 2 ? Z[k0] : S.vp.z;
  const eye = roof + (+$('#vph').value || 1.6);
  const out = new Uint8Array(D.nx * D.ny);
  const sector = $('#vssec').checked, az = +$('#vpaz').value, fov = +$('#vpfov').value;
  const nr = Math.min(4000, Math.ceil(2 * Math.PI * R / D.cell));
  const step = D.cell * 0.7;
  let vis = 0, all = 0;
  for (let r = 0; r < nr; r++) {
    const ang = 360 * r / nr;
    if (sector) { let d = Math.abs(((ang - az) % 360 + 540) % 360 - 180); if (d > fov / 2) continue; }
    const s = Math.sin(ang * Math.PI / 180), c = Math.cos(ang * Math.PI / 180);
    let maxS = -Infinity;
    for (let d = step; d <= R; d += step) {
      const x = S.vp.x + s * d, y = S.vp.y + c * d;
      const i = Math.round((x - D.x0) / D.cell), j = Math.round((y - D.y0) / D.cell);
      if (i < 0 || j < 0 || i >= D.nx || j >= D.ny) break;
      const k = j * D.nx + i, zt = Z[k]; if (zt !== zt) break;
      if (k === k0) continue;
      const sl = (zt - eye) / d;
      if (!out[k]) { out[k] = sl >= maxS ? 2 : 1; all++; if (out[k] === 2) vis++; }
      else if (out[k] === 1 && sl >= maxS) { out[k] = 2; vis++; }
      if (sl > maxS) maxS = sl;
    }
  }
  const cvs = document.createElement('canvas'); cvs.width = D.nx; cvs.height = D.ny;
  const g = cvs.getContext('2d'), id = g.createImageData(D.nx, D.ny);
  for (let j = 0; j < D.ny; j++) for (let i = 0; i < D.nx; i++) {
    const v = out[j * D.nx + i]; if (!v) continue; const p = ((D.ny - 1 - j) * D.nx + i) * 4;
    if (v === 2) id.data.set([255, 214, 0, 95], p); else id.data.set([25, 35, 70, 105], p);
  }
  g.putImageData(id, 0, 0); S.vs = cvs; S.vsG = { out, vis, all, eye, R, sector, az, fov, h: +$('#vph').value };
  const ca = D.cell * D.cell;
  $('#vsinfo').innerHTML = `<span>보이는 면적</span><b>${fmt(vis * ca / 1e4, 1)} ha (${fmt(all ? vis / all * 100 : 0, 0)}%)</b><span>분석 범위</span><b>반경 ${fmt(R)} m${sector ? ' · 화각 안' : ' · 360°'}</b><span>눈높이</span><b>지면 + ${$('#vph').value} m (건물 포함)</b>`;
}

// ---------- 자연색 지형 (도면 자료로 생성) ----------

// 숲 질감: 산림 자리에 나무 머리(수관)를 촘촘히 찍어 위에서 본 숲처럼 보이게 함
function canopyMask(Wc, Hc, sc) {
  const D = S.dem, [x0, , , y1] = D.bbox;
  // 1) 지형 기준: 낮고 평평한 곳(마을·들)은 뺌
  const dc = document.createElement('canvas'); dc.width = D.nx; dc.height = D.ny; const dg = dc.getContext('2d'), im = dg.createImageData(D.nx, D.ny);
  const lowZ = D.zmin + (D.zmax - D.zmin) * 0.22;
  for (let j = 0; j < D.ny; j++) for (let i = 0; i < D.nx; i++) {
    const k = j * D.nx + i, v = D.z[k]; if (v !== v) continue;
    const zx = D.z[k + (i < D.nx - 1 ? 1 : -1)], zy = D.z[k + (j < D.ny - 1 ? D.nx : -D.nx)];
    const sl = Math.atan(Math.hypot((zx - v) / D.cell, (zy - v) / D.cell)) * 180 / Math.PI;
    const flatLow = Math.max(0, Math.min(1, (7 - sl) / 4)) * Math.max(0, Math.min(1, (lowZ + (D.zmax - D.zmin) * 0.06 - v) / ((D.zmax - D.zmin) * 0.06)));
    im.data[((D.ny - 1 - j) * D.nx + i) * 4 + 3] = 255 * (1 - flatLow);
  }
  dg.putImageData(im, 0, 0);
  const mc = document.createElement('canvas'); mc.width = Wc; mc.height = Hc; const g = mc.getContext('2d');
  g.imageSmoothingEnabled = true; g.drawImage(dc, -0.5 * D.cell * sc, (D.bbox[3] - (D.y0 + (D.ny - 0.5) * D.cell)) * sc, D.nx * D.cell * sc, D.ny * D.cell * sc);
  // 2) 물·도로·건물·논밭 자리를 지움
  g.globalCompositeOperation = 'destination-out'; g.fillStyle = g.strokeStyle = '#000'; g.lineJoin = g.lineCap = 'round';
  const P = (pts, close) => { g.beginPath(); pts.forEach((p, k) => { const x = (p[0] - x0) * sc, y = (y1 - p[1]) * sc; k ? g.lineTo(x, y) : g.moveTo(x, y); }); if (close) g.closePath(); };
  eachCat('water', e => { if (e.closed) { P(e.pts, 1); g.fill(); } });
  eachCat('roadArea', e => { if (e.closed) { P(e.pts, 1); g.fill(); } });
  g.lineWidth = 7 * sc; eachCat('road', e => { P(e.pts, e.closed); g.stroke(); });
  g.lineWidth = 5 * sc; for (const [r] of S.tops || []) { P(r, 1); g.fill(); g.stroke(); }
  for (const [r] of farmPolys()) { P(r, 1); g.fill(); }
  return mc;
}
function makeCanopy() {
  const style = $('#btree').value;
  if (S.canC && S.canStyle === style) return S.canC;
  const W = S.tw, H = S.th, ppm = S.ppm, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const hash = (i, j) => { let h = (i * 374761393 + j * 668265263) ^ 0x5bd1e995; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  const vn = (x, y) => { const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, s = t => t * t * (3 - 2 * t); const a = hash(i, j), b = hash(i + 1, j), cc = hash(i, j + 1), d = hash(i + 1, j + 1); return a + (b - a) * s(u) + (cc - a) * s(v) + (a - b - cc + d) * s(u) * s(v); };
  // 잔잔한 색 얼룩 (넓은 숲 덩어리 차이) — 작은 판에 그려 늘림
  const sw = Math.ceil(W / 4), sh = Math.ceil(H / 4), sc2 = document.createElement('canvas'); sc2.width = sw; sc2.height = sh;
  const sg = sc2.getContext('2d'), im = sg.createImageData(sw, sh), m4 = 4 / ppm;   // m per small px
  const base = style === 'model' ? [96, 140, 78] : [62, 98, 52], amp = style === 'model' ? 10 : 22;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const X = x * m4, Y = y * m4, n = 0.55 * vn(X / 60, Y / 60) + 0.3 * vn(X / 22, Y / 22) + 0.15 * vn(X / 8, Y / 8) - 0.5, p = (y * sw + x) * 4;
    im.data[p] = base[0] + n * amp * 0.8; im.data[p + 1] = base[1] + n * amp; im.data[p + 2] = base[2] + n * amp * 0.5; im.data[p + 3] = 255;
  }
  sg.putImageData(im, 0, 0); g.imageSmoothingEnabled = true; g.drawImage(sc2, 0, 0, W, H);
  if (style === 'tex' && ppm > 0.6) {
    // 아주 잔 결: 낮은 대비의 작은 점 (멀리서는 매끈, 가까이서만 숲 결)
    let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const r = Math.max(0.8, 1.6 * ppm), n = Math.min(700000, Math.round(W * H / (r * r * 3.2)));
    for (let k = 0; k < n; k++) { const v = rnd(); g.fillStyle = v < 0.5 ? `rgba(28,52,24,${0.10 + v * 0.12})` : `rgba(150,190,110,${0.04 + (v - 0.5) * 0.1})`; g.beginPath(); g.arc(rnd() * W, rnd() * H, r * (0.6 + rnd() * 0.6), 0, 6.29); g.fill(); }
  }
  g.globalCompositeOperation = 'destination-in'; g.drawImage(canopyMask(W, H, ppm), 0, 0);
  S.canC = c; S.canStyle = style; S.canN = null; return c;
}
// 숲 질감의 오돌토돌함을 빛에 반응하게 하는 노멀맵
function canopyNormal() {
  if (S.canN) return S.canN;
  const src = makeCanopy(), k = Math.min(1, 2048 / Math.max(src.width, src.height)), W = Math.round(src.width * k), H = Math.round(src.height * k);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.drawImage(src, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, hgt = new Float32Array(W * H), out = g.createImageData(W, H);
  for (let i = 0; i < W * H; i++) hgt[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) / 255 * (d[i * 4 + 3] / 255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, dx = hgt[y * W + Math.min(W - 1, x + 1)] - hgt[y * W + Math.max(0, x - 1)], dy = hgt[Math.min(H - 1, y + 1) * W + x] - hgt[Math.max(0, y - 1) * W + x];
    const nx = -dx * 3, ny = dy * 3, nz = 1, l = Math.hypot(nx, ny, nz);
    out.data[i * 4] = (nx / l * 0.5 + 0.5) * 255; out.data[i * 4 + 1] = (ny / l * 0.5 + 0.5) * 255; out.data[i * 4 + 2] = (nz / l * 0.5 + 0.5) * 255; out.data[i * 4 + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4;
  return S.canN = t;
}
function applyCanopyNormal(on) {
  if (!S.terrain) return;
  const m = S.terrain.material, want = on ? canopyNormal() : null;
  if (m.normalMap !== want) { m.normalMap = want; m.normalScale = new THREE.Vector2(0.35, -0.35); m.needsUpdate = true; }
}

function makeNatural() {
  const D = S.dem, { nx, ny, z, cell } = D;
  const c = document.createElement('canvas'); c.width = nx; c.height = ny;
  const g = c.getContext('2d'), id = g.createImageData(nx, ny);
  const hash = (i, j) => { let h = (i * 374761393 + j * 668265263) ^ 0x5bd1e995; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  const vn = (x, y) => { const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, s = t => t * t * (3 - 2 * t); const a = hash(i, j), b = hash(i + 1, j), cc = hash(i, j + 1), d = hash(i + 1, j + 1); return a + (b - a) * s(u) + (cc - a) * s(v) + (a - b - cc + d) * s(u) * s(v); };
  const noise = (x, y) => 0.5 * vn(x / 3, y / 3) + 0.3 * vn(x / 9, y / 9) + 0.2 * vn(x / 25, y / 25);
  const rel = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = z[j * nx + i], p = ((ny - 1 - j) * nx + i) * 4; if (v !== v) continue;
    const gz = (a, b) => { const q = z[Math.min(ny - 1, Math.max(0, b)) * nx + Math.min(nx - 1, Math.max(0, a))]; return q === q ? q : v; };
    const sl = Math.atan(Math.hypot(gz(i + 1, j) - gz(i - 1, j), gz(i, j + 1) - gz(i, j - 1)) / (2 * cell)) * 180 / Math.PI;
    const n = noise(i * cell / 2, j * cell / 2), low = Math.max(0, Math.min(1, (D.zmin + (D.zmax - D.zmin) * 0.22 - v) / ((D.zmax - D.zmin) * 0.12)));
    const open = Math.max(0, Math.min(1, (6 - sl) / 5)) * low;
    const fr = [38 + 30 * n, 72 + 46 * n, 30 + 18 * n], fd = [140 + 22 * n, 152 + 20 * n, 98 + 14 * n];
    for (let q = 0; q < 3; q++) id.data[p + q] = fr[q] * (1 - open) + fd[q] * open;
    id.data[p + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  S.natC = c;
}
function farmPolys() {
  if (S.farm) return S.farm;
  const syms = S.ents.filter(e => e.type === 'POINT' && /^D001521[12]/i.test(e.layer));
  const polys = S.ents.filter(e => e.type === 'POLY' && e.closed && /^D0015112/i.test(e.layer));
  S.farm = [];
  for (const p of polys) {
    const r = C.cleanRing(p.pts); let kind = null;
    for (const s of syms) if (C.pointInPoly(s.x, s.y, r)) { kind = /5211$/.test(s.layer) ? 'a' : 'b'; break; }
    if (kind) S.farm.push([r, kind]);
  }
  return S.farm;
}

// ---------- 브이월드 위성영상 (내 사이트·인증키) ----------
$('#satbtn').onclick = async () => {
  const key = $('#vwkey').value.trim(); if (!key) { $('#satinfo').textContent = '2번의 브이월드 인증키 칸에 키를 먼저 넣어 주세요.'; $('#d-layer').open = true; return; }
  const [x0, y0, x1, y1] = S.dem.bbox, T = proj4(C.PROJ[S.epsg], C.PROJ[4326]), B = proj4(C.PROJ[4326], C.PROJ[S.epsg]);
  const cs = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(p => T.forward(p));
  const lo0 = Math.min(...cs.map(p => p[0])), lo1 = Math.max(...cs.map(p => p[0])), la0 = Math.min(...cs.map(p => p[1])), la1 = Math.max(...cs.map(p => p[1]));
  const Z = Math.max(12, Math.min(18, Math.round(Math.log2(156543 * Math.cos(la0 * Math.PI / 180) / (1 / S.ppm)))));
  const tx = lo => (lo + 180) / 360 * 2 ** Z, ty = la => (1 - Math.log(Math.tan(la * Math.PI / 180) + 1 / Math.cos(la * Math.PI / 180)) / Math.PI) / 2 * 2 ** Z;
  const lon = x => x / 2 ** Z * 360 - 180, lat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** Z))) * 180 / Math.PI;
  const X0 = Math.floor(tx(lo0)), X1 = Math.floor(tx(lo1)), Y0 = Math.floor(ty(la1)), Y1 = Math.floor(ty(la0));
  const jobs = []; for (let X = X0; X <= X1; X++) for (let Y = Y0; Y <= Y1; Y++) jobs.push([X, Y]);
  const c = document.createElement('canvas'); c.width = S.tw; c.height = S.th; const g = c.getContext('2d');
  let done = 0, fail = 0;
  const load = ([X, Y]) => new Promise(res => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { const nw = B.forward([lon(X), lat(Y)]), se = B.forward([lon(X + 1), lat(Y + 1)]); const [px, py] = W2C(nw[0], nw[1]), [qx, qy] = W2C(se[0], se[1]); g.drawImage(im, px, py, qx - px, qy - py); done++; busy(`위성영상 받는 중… ${done}/${jobs.length}`); res(); };
    im.onerror = () => { fail++; res(); };
    im.src = `https://api.vworld.kr/req/wmts/1.0.0/${encodeURIComponent(key)}/Satellite/${Z}/${Y}/${X}.jpeg`;
  });
  busy(`위성영상 받는 중… 0/${jobs.length}`);
  for (let k = 0; k < jobs.length; k += 8) await Promise.all(jobs.slice(k, k + 8).map(load));
  busy();
  if (!done) { $('#satinfo').textContent = '위성영상을 받지 못했습니다. claude.ai 안에서는 외부 접속이 막혀 있고, 내 사이트에서는 인증키의 서비스 URL·2D지도 API 설정을 확인하세요.'; return; }
  try { g.getImageData(0, 0, 1, 1); } catch (e) { $('#satinfo').textContent = '브이월드가 영상 사용을 허용하지 않아(CORS) 지형에 입힐 수 없습니다. 정사영상 TIF를 넣는 방식을 쓰세요.'; return; }
  S.orC = c; $('#base').value = 'ortho'; drawTexture();
  $('#satinfo').textContent = `위성영상 타일 ${done}장을 입혔습니다${fail ? ` (실패 ${fail}장)` : ''}. 줌 레벨 ${Z}.`;
};


// ---------- 표고·경사 분석 (SHP) ----------
S.an = null; S.elAuto = true;
const anMarker = new THREE.Group(); scene.add(anMarker);
const SL_PAL = [[76, 175, 80], [192, 202, 51], [255, 179, 0], [244, 81, 30], [183, 28, 28]];
const EL_PAL = [[86, 128, 76], [151, 182, 104], [226, 214, 156], [181, 145, 104], [245, 243, 238]];
function palAt(P, t) { const f = Math.max(0, Math.min(1, t)) * (P.length - 1), k = Math.min(P.length - 2, Math.floor(f)), u = f - k; return P[k].map((v, q) => Math.round(v + (P[k + 1][q] - v) * u)); }
const rgbHex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
function anGrid() {
  const D = S.dem, c = Math.max(0.5, +$('#ancell').value || 5);
  const W = (D.nx - 1) * D.cell, H = (D.ny - 1) * D.cell;
  return { c, nx: Math.max(1, Math.ceil(W / c)), ny: Math.max(1, Math.ceil(H / c)) };
}
function anCount() {
  if (!S.dem) return;
  const { nx, ny } = anGrid(), n = nx * ny;
  $('#ancnt').textContent = `격자 ${fmt(nx)} × ${fmt(ny)} = ${fmt(n)}칸` + (n > 6e6 ? ' · 너무 많습니다. 셀을 키워 주세요 (600만 칸 이하)' : '');
}
function anAreaOpts() {
  const v = $('#anarea').value;
  $('#anarea').innerHTML = '<option value="all">도엽 전체</option>' + S.zones.map((z, i) => z.rings?.length ? `<option value="${i}">${esc(z.role !== '기타' ? z.role + ' 구역계' : z.name)}</option>` : '').join('');
  if ([...$('#anarea').options].some(o => o.value === v)) $('#anarea').value = v;
}
function fillElAuto() {
  const D = S.dem; if (!D) return;
  const st = +$('#elstep').value || C.niceStep(D.zmax - D.zmin);
  $('#elbrk').value = C.autoBreaks(D.zmin, D.zmax, st).join(',');
}
function zoneLabel(z) { return z.role !== '기타' ? z.role + ' 구역계' : z.name; }
function runAnalysis() {
  const D = S.dem; if (!D) return;
  const { c, nx, ny } = anGrid(), n = nx * ny;
  if (n > 6e6) { busy('분석 격자가 너무 많습니다. 셀 크기를 키워 주세요.', 1); setTimeout(() => busy(), 3000); return; }
  const elB = C.parseBreaks($('#elbrk').value), slB = C.parseBreaks($('#slbrk').value).filter(v => v > 0 && v < 90);
  const x0 = D.x0, y0 = D.y0;
  const z = new Float32Array(n), sl = new Float32Array(n).fill(NaN);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) z[j * nx + i] = C.sampleDEM(D, x0 + (i + 0.5) * c, y0 + (j + 0.5) * c);
  const ec = new Int16Array(n).fill(-1), sc = new Int16Array(n).fill(-1);
  const g = (i, j) => z[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, v = z[k]; if (v !== v) continue;
    let zl = g(i - 1, j), zr = g(i + 1, j), zd = g(i, j - 1), zu = g(i, j + 1);
    if (zl !== zl) zl = v; if (zr !== zr) zr = v; if (zd !== zd) zd = v; if (zu !== zu) zu = v;
    const sd = Math.atan(Math.hypot((zr - zl) / (2 * c), (zu - zd) / (2 * c))) * 180 / Math.PI;
    sl[k] = sd; ec[k] = C.classOf(v, elB); sc[k] = C.classOf(sd, slB);
  }
  const nE = elB.length + 1, nS = slB.length + 1;
  const elC = [...Array(nE).keys()].map(k => palAt(EL_PAL, nE > 1 ? k / (nE - 1) : 0.5));
  const slC = [...Array(nS).keys()].map(k => palAt(SL_PAL, nS > 1 ? k / (nS - 1) : 0));
  S.an = { c, nx, ny, x0, y0, z, sl, ec, sc, elB, slB, elC, slC, elL: C.classLabels(elB, 'm'), slL: C.classLabels(slB, '°') };
  const ai = $('#anarea').value, zone = ai === 'all' ? null : S.zones[+ai];
  const R = scopeStats(zone);
  const mask = R.mask;
  const mk = (cls, cols) => { const cv3 = document.createElement('canvas'); cv3.width = nx; cv3.height = ny; const gg = cv3.getContext('2d'), im = gg.createImageData(nx, ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i, q = cls[k]; if (q < 0) continue; const p = ((ny - 1 - j) * nx + i) * 4, col = cols[q], dim = mask && !mask[k];
      im.data[p] = dim ? (col[0] + 2 * 238) / 3 : col[0]; im.data[p + 1] = dim ? (col[1] + 2 * 236) / 3 : col[1]; im.data[p + 2] = dim ? (col[2] + 2 * 230) / 3 : col[2]; im.data[p + 3] = 255; }
    gg.putImageData(im, 0, 0); return cv3; };
  Object.assign(S.an, { R, elCv: mk(ec, elC), slCv: mk(sc, slC) });
  renderAnInfo(); drawAnMarker(); drawTexture();
  for (const id of ['#anshp', '#anel', '#ansl']) $(id).disabled = false;
  $('#anshpz').disabled = !S.zones.some(q => q.rings?.length);
}
function zoneMask(zone, dil) {
  const A = S.an, { nx, ny, c, x0, y0 } = A;
  const cv2 = document.createElement('canvas'); cv2.width = nx; cv2.height = ny; const g = cv2.getContext('2d');
  g.setTransform(1 / c, 0, 0, -1 / c, -x0 / c, (y0 + ny * c) / c);
  g.beginPath(); for (const r of zone.rings) { r.forEach((p, q) => q ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); }
  g.fillStyle = '#000'; g.fill('evenodd');
  if (dil) { g.lineWidth = 3 * c; g.strokeStyle = '#000'; g.stroke(); }
  const px = g.getImageData(0, 0, nx, ny).data, m = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) m[j * nx + i] = px[((ny - 1 - j) * nx + i) * 4 + 3] > (dil ? 0 : 127) ? 1 : 0;
  return m;
}
const shoe = r => { let s = 0; for (let i = 0; i < r.length - 1; i++) s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return s / 2; };
const mpArea = mp => mp.reduce((s, poly) => s + Math.abs(shoe(poly[0])) - poly.slice(1).reduce((t, h) => t + Math.abs(shoe(h)), 0), 0);
// 범위별 집계. zone이 있으면 구역계 선으로 정확히 잘라 면적을 계산
function scopeStats(zone, wantGeom) {
  const A = S.an, D = S.dem, { nx, ny, c, x0, y0 } = A, ca = c * c, nE = A.elL.length, nS = A.slL.length;
  const mask = zone ? zoneMask(zone, false) : null;
  let tot = 0, sumZ = 0, sumS = 0; const cntE = new Float64Array(nE), cntS = new Float64Array(nS);
  for (let k = 0; k < nx * ny; k++) { if (A.ec[k] < 0 || (mask && !mask[k])) continue; tot++; sumZ += A.z[k]; sumS += A.sl[k]; cntE[A.ec[k]]++; cntS[A.sc[k]]++; }
  let hi = null, lo = null, zb = null;
  if (zone) { zb = [Infinity, Infinity, -Infinity, -Infinity]; for (const r of zone.rings) for (const p of r) { zb[0] = Math.min(zb[0], p[0]); zb[1] = Math.min(zb[1], p[1]); zb[2] = Math.max(zb[2], p[0]); zb[3] = Math.max(zb[3], p[1]); } }
  for (let j = 0; j < D.ny; j++) for (let i = 0; i < D.nx; i++) {
    const v = D.zRaw[j * D.nx + i]; if (v !== v) continue;
    const x = D.x0 + i * D.cell, y = D.y0 + j * D.cell;
    if (zone && (x < zb[0] || x > zb[2] || y < zb[1] || y > zb[3] || !zone.rings.some(r => C.pointInPoly(x, y, r)))) continue;
    if (!hi || v > hi.z) hi = { x, y, z: v }; if (!lo || v < lo.z) lo = { x, y, z: v };
  }
  const R = { zone, label: zone ? zoneLabel(zone) : '도엽 전체', mask, tot, hi, lo, meanZ: tot ? sumZ / tot : NaN, meanS: tot ? sumS / tot : NaN,
    areaE: [...cntE].map(v => v * ca), areaS: [...cntS].map(v => v * ca), totA: tot * ca, exact: false };
  if (!zone && !wantGeom) return R;
  if (!zone) {
    R.geomE = [], R.geomS = [];
    for (const [cls, n, G] of [[A.ec, nE, R.geomE], [A.sc, nS, R.geomS]]) for (let k = 0; k < n; k++) G.push(cls.some(v => v === k) ? C.polygonize(cls, nx, ny, x0, y0, c, k) : []);
    return R;
  }
  // 구역계: 구역 둘레 셀까지 넣어 면을 만들고 구역계 선으로 잘라냄
  let zoneMP;
  const zp = zone.rings.map(r => [[...r, r[0]]]);
  try { zoneMP = polygonClipping.union(...zp); } catch (e) { zoneMP = zp; }
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const r of zone.rings) for (const p of r) { bx0 = Math.min(bx0, p[0]); by0 = Math.min(by0, p[1]); bx1 = Math.max(bx1, p[0]); by1 = Math.max(by1, p[1]); }
  const i0 = Math.max(0, Math.floor((bx0 - x0) / c) - 2), i1 = Math.min(nx - 1, Math.ceil((bx1 - x0) / c) + 2);
  const j0 = Math.max(0, Math.floor((by0 - y0) / c) - 2), j1 = Math.min(ny - 1, Math.ceil((by1 - y0) / c) + 2);
  const snx = i1 - i0 + 1, sny = j1 - j0 + 1, dm = zoneMask(zone, true);
  const crop = cls => { const o = new Int16Array(snx * sny).fill(-1); for (let j = 0; j < sny; j++) for (let i = 0; i < snx; i++) { const k = (j + j0) * nx + i + i0; if (dm[k]) o[j * snx + i] = cls[k]; } return o; };
  const sx0 = x0 + i0 * c, sy0 = y0 + j0 * c;
  const clipSet = (cls, n) => {
    const sub = crop(cls), geoms = [], areas = [];
    for (let k = 0; k < n; k++) {
      const rings = sub.some(v => v === k) ? C.polygonize(sub, snx, sny, sx0, sy0, c, k) : [];
      if (!rings.length) { geoms.push([]); areas.push(0); continue; }
      const outers = rings.filter(r => shoe(r) < 0).map(r => [r.slice().reverse()]), holes = rings.filter(r => shoe(r) > 0).map(r => [r]);
      let mp = holes.length ? polygonClipping.difference(outers, holes) : outers;
      mp = polygonClipping.intersection(mp, zoneMP);
      areas.push(mpArea(mp));
      // SHP: 바깥 링 시계방향, 구멍 반시계방향
      geoms.push(mp.flatMap(poly => poly.map((r, q) => (shoe(r) > 0) === (q === 0) ? r.slice().reverse() : r)));
    }
    return { geoms, areas };
  };
  try {
    const E = clipSet(A.ec, nE), Sl = clipSet(A.sc, nS);
    Object.assign(R, { geomE: E.geoms, geomS: Sl.geoms, areaE: E.areas, areaS: Sl.areas, totA: E.areas.reduce((s, v) => s + v, 0), zoneA: mpArea(zoneMP), exact: true });
  } catch (e) {
    console.error(e);
    const m = A.ec.map((v, k) => mask[k] ? v : -1), ms = A.sc.map((v, k) => mask[k] ? v : -1);
    R.geomE = [...Array(nE).keys()].map(k => C.polygonize(m, nx, ny, x0, y0, c, k)); R.geomS = [...Array(nS).keys()].map(k => C.polygonize(ms, nx, ny, x0, y0, c, k));
  }
  return R;
}
function renderAnInfo() {
  const A = S.an; if (!A) { $('#aninfo').innerHTML = ''; return; }
  const R = A.R, tab = (title, L, cols, ar) => `<table class="antab"><tr><th>${title}</th><th>면적(㎡)</th><th>비율</th></tr>` +
    L.map((l, k) => `<tr><td><i style="background:${rgbHex(cols[k])}"></i>${esc(l)}</td><td>${fmt(ar[k])}</td><td>${R.totA ? (ar[k] / R.totA * 100).toFixed(1) : 0}%</td></tr>`).join('') +
    `<tr><td><b>합계</b></td><td><b>${fmt(R.totA)}</b></td><td>100%</td></tr></table>`;
  const pt = p => p ? `<b>${p.z.toFixed(1)} m</b> <span class="code">(X ${p.x.toFixed(1)}, Y ${p.y.toFixed(1)})</span>` : '-';
  $('#aninfo').innerHTML = `<div class="peak">범위: ${esc(R.label)} · 셀 ${A.c} m${R.exact ? ' · 구역계 선으로 잘라 계산' : ''}<br>▲ 최고점 ${pt(R.hi)}<br>▼ 최저점 ${pt(R.lo)}<br>표고차 ${R.hi && R.lo ? (R.hi.z - R.lo.z).toFixed(1) : '-'} m · 평균 표고 ${R.meanZ.toFixed(1)} m · 평균 경사 ${R.meanS.toFixed(1)}°${R.zoneA ? `<br>구역계 면적 ${fmt(R.zoneA)} ㎡ 중 지형자료 안 ${fmt(R.totA)} ㎡ (${(R.totA / R.zoneA * 100).toFixed(1)}%)` + (R.totA < R.zoneA * 0.98 ? `<br><span style="color:#ffb74d">구역계 일부가 불러온 도엽 밖에 있습니다. 옆 도엽 DXF도 함께 넣으면 전체가 계산됩니다.</span>` : '') : ''}</div>` +
    tab('표고', A.elL, A.elC, R.areaE) + tab('경사', A.slL, A.slC, R.areaS);
}
function labelSprite(text, color) {
  const cv3 = document.createElement('canvas'), g = cv3.getContext('2d'), f = 'bold 44px "Noto Sans KR",sans-serif';
  g.font = f; const w = Math.ceil(g.measureText(text).width) + 36; cv3.width = w; cv3.height = 72;
  g.font = f; g.fillStyle = 'rgba(20,24,32,.82)'; g.beginPath(); g.roundRect(0, 0, w, 72, 16); g.fill();
  g.fillStyle = color; g.textBaseline = 'middle'; g.fillText(text, 18, 38);
  const t = new THREE.CanvasTexture(cv3); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));
  const hgt = 0.032; sp.scale.set(hgt * w / 72, hgt, 1); sp.center.set(0.5, 0); sp.renderOrder = 10; return sp;
}
// 최고·최저점 표지: 도엽 전체 / 구역계별 (표시 패널에서 켜고 끔)
S.show = { pkAll: false, pkZone: true, diff: true };
function zonePeaks(z) {
  if (z._pk && z._pk.r === z.rings && z._pk.d === S.dem) return z._pk.v;
  const D = S.dem; let hi = null, lo = null, zb = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of z.rings) for (const p of r) { zb[0] = Math.min(zb[0], p[0]); zb[1] = Math.min(zb[1], p[1]); zb[2] = Math.max(zb[2], p[0]); zb[3] = Math.max(zb[3], p[1]); }
  const i0 = Math.max(0, Math.floor((zb[0] - D.x0) / D.cell)), i1 = Math.min(D.nx - 1, Math.ceil((zb[2] - D.x0) / D.cell));
  const j0 = Math.max(0, Math.floor((zb[1] - D.y0) / D.cell)), j1 = Math.min(D.ny - 1, Math.ceil((zb[3] - D.y0) / D.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const v = D.zRaw[j * D.nx + i]; if (v !== v) continue;
    const x = D.x0 + i * D.cell, y = D.y0 + j * D.cell;
    if (!z.rings.some(r => C.pointInPoly(x, y, r))) continue;
    if (!hi || v > hi.z) hi = { x, y, z: v }; if (!lo || v < lo.z) lo = { x, y, z: v };
  }
  z._pk = { r: z.rings, d: S.dem, v: { hi, lo } }; return z._pk.v;
}
function sheetPeaks() {
  const D = S.dem; if (D._pk) return D._pk; let hi = null, lo = null;
  for (let j = 0; j < D.ny; j++) for (let i = 0; i < D.nx; i++) { const v = D.zRaw[j * D.nx + i]; if (v !== v) continue; if (!hi || v > hi.z) hi = { x: D.x0 + i * D.cell, y: D.y0 + j * D.cell, z: v }; if (!lo || v < lo.z) lo = { x: D.x0 + i * D.cell, y: D.y0 + j * D.cell, z: v }; }
  return D._pk = { hi, lo };
}
function drawAnMarker() {
  while (anMarker.children.length) { const o = anMarker.children.pop(); o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }
  if (!S.dem) return;
  const ex = +$('#exag').value, s = (S.diag || 4000) / 300, list = [];
  if (S.show.pkAll) { const P = sheetPeaks(); list.push([P.hi, `▲ 도엽 최고 ${P.hi?.z.toFixed(1)}m`, '#ffd54f'], [P.lo, `▼ 도엽 최저 ${P.lo?.z.toFixed(1)}m`, '#80deea']); }
  if (S.show.pkZone) for (const z of S.zones) {
    if (z.on === false || !z.rings?.length) continue;
    const P = zonePeaks(z), nm = z.role !== '기타' ? z.role : z.name.replace(/\.[^.]+$/, '').slice(0, 10);
    list.push([P.hi, `▲ ${nm} 최고 ${P.hi?.z.toFixed(1)}m`, z.color], [P.lo, `▼ ${nm} 최저 ${P.lo?.z.toFixed(1)}m`, z.color]);
  }
  for (const [p, txt, col] of list) {
    if (!p) continue;
    const x = p.x - S.o[0], y = p.y - S.o[1], z0 = p.z * ex;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(s * 0.1, s * 0.1, s * 4, 8), new THREE.MeshBasicMaterial({ color: col, depthTest: false }));
    pole.rotation.x = Math.PI / 2; pole.position.set(x, y, z0 + s * 2); pole.renderOrder = 9; anMarker.add(pole);
    const sp = labelSprite(txt, col); sp.position.set(x, y, z0 + s * 4.2); anMarker.add(sp);
  }
}
// 화면 오른쪽 위 '표시' 패널
function renderShow() {
  if (!S.built) { $('#layers').hidden = true; return; }
  $('#layers').hidden = false;
  const zs = S.zones.map((z, i) => z.rings?.length ? `<label class="chk"><input type="checkbox" data-z="${i}" ${z.on !== false ? 'checked' : ''}><i class="sw" style="border-color:${z.color}"></i>${esc(z.role !== '기타' ? z.role + ' 구역계' : z.name)}</label>` : '').join('');
  $('#lybody').innerHTML = (zs ? `<span class="hint">구역계</span>${zs}` : '') +
    (S.diff ? `<label class="chk"><input type="checkbox" data-s="diff" ${S.show.diff ? 'checked' : ''}>편입·제척 색칠</label>` : '') +
    (S.zones.length ? `<label class="chk"><input type="checkbox" data-s="wall" ${$('#wall').checked ? 'checked' : ''}>반투명 벽</label>` : '') +
    `<span class="hint" style="margin-top:4px">최고·최저점</span>` +
    (S.zones.some(z => z.rings?.length) ? `<label class="chk"><input type="checkbox" data-s="pkZone" ${S.show.pkZone ? 'checked' : ''}>구역계 안</label>` : '') +
    `<label class="chk"><input type="checkbox" data-s="pkAll" ${S.show.pkAll ? 'checked' : ''}>도엽 전체</label>` +
    `<span class="hint" style="margin-top:4px">기타</span><label class="chk"><input type="checkbox" data-s="bld" ${$('#o-bld').checked ? 'checked' : ''}>건물</label>` + (S.trees ? `<label class="chk"><input type="checkbox" data-s="tree" ${deco.visible && S.trees[0].visible ? 'checked' : ''}>나무</label>` : '') + (S.water ? `<label class="chk"><input type="checkbox" data-s="water" ${S.water.visible ? 'checked' : ''}>수면</label>` : '') + `<label class="chk"><input type="checkbox" data-s="cont" ${$('#o-cont').checked ? 'checked' : ''}>등고선</label>`;
}
if (innerWidth < 760) { $('#lybody').hidden = true; $('#lyhead span').textContent = '▾'; }
$('#lyhead').onclick = () => { const b = $('#lybody'), h = !b.hidden; b.hidden = h; $('#lyhead span').textContent = h ? '▾' : '▴'; };
$('#lybody').addEventListener('change', ev => {
  const t = ev.target, zi = t.dataset.z, k = t.dataset.s;
  if (zi != null) { S.zones[+zi].on = t.checked; renderZones(); drawTexture(); buildWalls(); drawAnMarker(); return; }
  if (k === 'wall') { $('#wall').checked = t.checked; buildWalls(); }
  else if (k === 'bld') { $('#o-bld').checked = t.checked; $('#o-bld').onchange(); }
  else if (k === 'cont') { $('#o-cont').checked = t.checked; drawTexture(); }
  else if (k === 'tree') { for (const o of S.trees || []) o.visible = t.checked; }
  else if (k === 'water') { if (S.water) S.water.visible = t.checked; }
  else if (k === 'diff') { S.show.diff = t.checked; drawTexture(); }
  else { S.show[k] = t.checked; drawAnMarker(); }
});
function anFiles(R, dir, sheet, files) {
  const A = S.an, P = dir ? dir + '/' : '';
  const layer = (pre, G, L, B, ar, unit) => {
    const geoms = [], rows = [];
    L.forEach((l, k) => { if (!ar[k] || !G[k]?.length) return; geoms.push(G[k]); rows.push({ GRADE: k + 1, LABEL: l, LOW: k ? B[k - 1] : null, HIGH: k < B.length ? B[k] : null, UNIT: unit, AREA_M2: ar[k], RATIO: ar[k] / R.totA * 100, CELL_M: A.c, SCOPE: R.label }); });
    Object.assign(files, Object.fromEntries(Object.entries(shpFiles(pre, 5, geoms, [{ name: 'GRADE', type: 'N', len: 4 }, { name: 'LABEL', type: 'C', len: 40 }, { name: 'LOW', type: 'N', len: 10, dec: 2 }, { name: 'HIGH', type: 'N', len: 10, dec: 2 }, { name: 'UNIT', type: 'C', len: 6 }, { name: 'AREA_M2', type: 'N', len: 16, dec: 2 }, { name: 'RATIO', type: 'N', len: 8, dec: 2 }, { name: 'CELL_M', type: 'N', len: 8, dec: 2 }, { name: 'SCOPE', type: 'C', len: 60 }], rows)).map(([k, v]) => [P + k, v])));
  };
  layer(`ELEV_${sheet}`, R.geomE, A.elL, A.elB, R.areaE, 'm');
  layer(`SLOPE_${sheet}`, R.geomS, A.slL, A.slB, R.areaS, 'deg');
  const pts = [[R.hi, '최고점'], [R.lo, '최저점']].filter(q => q[0]);
  Object.assign(files, Object.fromEntries(Object.entries(shpFiles(`PEAK_${sheet}`, 1, pts.map(q => [q[0].x, q[0].y]), [{ name: 'TYPE', type: 'C', len: 20 }, { name: 'ELEV', type: 'N', len: 10, dec: 2 }, { name: 'X', type: 'N', len: 14, dec: 3 }, { name: 'Y', type: 'N', len: 14, dec: 3 }, { name: 'SCOPE', type: 'C', len: 60 }],
    pts.map(([p, t]) => { const [x, y] = XY(p.x, p.y); return { TYPE: t, ELEV: p.z, X: x, Y: y, SCOPE: R.label }; }))).map(([k, v]) => [P + k, v])));
  const rows = [['범위', R.label], ['분석 셀(m)', A.c], ['면적 계산', R.exact ? '구역계 선으로 잘라 계산' : '격자 칸 합계'], R.zoneA ? ['구역계 면적(㎡)', R.zoneA.toFixed(2)] : null, R.zoneA ? ['지형자료 안 면적(㎡)', R.totA.toFixed(2), `구역계의 ${(R.totA / R.zoneA * 100).toFixed(1)}%`] : null, [],
    ['구분', '등급', '구간', '면적(㎡)', '비율(%)'], ...A.elL.map((l, k) => ['표고', k + 1, l, R.areaE[k].toFixed(2), (R.areaE[k] / R.totA * 100).toFixed(2)]), ['표고', '', '합계', R.totA.toFixed(2), '100.00'],
    ...A.slL.map((l, k) => ['경사', k + 1, l, R.areaS[k].toFixed(2), (R.areaS[k] / R.totA * 100).toFixed(2)]), ['경사', '', '합계', R.totA.toFixed(2), '100.00'],
    [], ['항목', '값', 'X', 'Y'], ...pts.map(([p, t]) => { const [x, y] = XY(p.x, p.y); return [t + '(m)', p.z.toFixed(2), x.toFixed(3), y.toFixed(3)]; }), ['표고차(m)', R.hi && R.lo ? (R.hi.z - R.lo.z).toFixed(2) : ''], ['평균 표고(m)', R.meanZ.toFixed(2)], ['평균 경사(°)', R.meanS.toFixed(2)],
    ['좌표계', 'EPSG:' + outCRS() + ' ' + (C.PROJ_NAME[outCRS()] || '')]].filter(Boolean);
  files[`${P}TABLE_${sheet}.csv`] = csvU8(rows);
}
function buildAnZip(scope) {
  const sheet = sheetId(), files = {};
  if (scope === 'all') anFiles(scopeStats(null, true), '', sheet, files);
  else {
    const used = {};
    S.zones.forEach((z, i) => { if (!z.rings?.length) return; let d = zoneLabel(z).replace(/[\\/:*?"<>|]/g, '_'); if (used[d]) d += '_' + (i + 1); used[d] = 1; anFiles(scopeStats(z, true), d, sheet, files); });
  }
  return zipSync(files, { level: 6 });
}
$('#anshp').onclick = () => { if (S.an) zipSave(`${baseName()}_표고경사_도엽전체_${stamp()}.zip`, () => buildAnZip('all')); };
$('#anshpz').onclick = () => { if (S.an) zipSave(`${baseName()}_표고경사_구역계별_${stamp()}.zip`, () => buildAnZip('zones')); };
$('#anrun').onclick = () => { busy('표고·경사 분석 중…'); setTimeout(() => { try { runAnalysis(); busy(); } catch (e) { console.error(e); busy('분석하지 못했습니다: ' + e.message, 1); } }, 30); };
$('#elauto').onclick = () => { fillElAuto(); S.elAuto = true; };
$('#elbrk').addEventListener('input', () => { S.elAuto = false; });
$('#slstd1').onclick = () => { $('#slbrk').value = '5,15,25,35'; };
$('#slstd2').onclick = () => { $('#slbrk').value = '15,20,25,30'; };
$('#ancell').addEventListener('input', anCount);
$('#anarea').addEventListener('focus', anAreaOpts);
$('#anarea').addEventListener('mousedown', anAreaOpts);
$('#exag').addEventListener('change', drawAnMarker);
// 표고·경사 보기: 한 번 누르면 켜고, 다시 누르면 원래 바탕으로
function anToggle(m) {
  const cur = $('#base').value;
  if (cur === m) $('#base').value = S.baseBefore && S.baseBefore !== m ? S.baseBefore : 'white';
  else { if (cur !== 'elev' && cur !== 'slope') S.baseBefore = cur; $('#base').value = m; }
  drawTexture(); anLabels();
}
function anLabels() {
  const m = $('#base').value;
  $('#anel').textContent = m === 'elev' ? '표고 끄기' : '표고 보기'; $('#anel').classList.toggle('pri', m === 'elev');
  $('#ansl').textContent = m === 'slope' ? '경사 끄기' : '경사 보기'; $('#ansl').classList.toggle('pri', m === 'slope');
}
$('#anel').onclick = () => anToggle('elev');
$('#ansl').onclick = () => anToggle('slope');
$('#base').addEventListener('change', () => { const m = $('#base').value; if (m !== 'elev' && m !== 'slope') S.baseBefore = m; anLabels(); });
function initAnalysis() {
  const D = S.dem; if (!D) return;
  if (S.elAuto || !$('#elbrk').value.trim()) { $('#elstep').value = C.niceStep(D.zmax - D.zmin); fillElAuto(); S.elAuto = true; }
  anAreaOpts(); anCount(); $('#anrun').disabled = false;
  try { runAnalysis(); } catch (e) { console.error(e); }
}


// ---------- 분석 자료 내보내기 (단면·조망) ----------
const csvU8 = rows => strToU8('﻿' + rows.map(r => r.map(v => v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\r\n'));
const sheetId = () => S.topo.map(t => t.sheet?.id).filter(Boolean).join('-') || 'model';
// SHP·CSV를 내보낼 좌표계 (내보내기 탭에서 고름). 작업 좌표계와 다르면 좌표를 바꿔서 씀
const outCRS = () => +$('#shpcrs').value || S.epsg;
let _xt = null;
function XT(p) {
  const o = outCRS(); if (o === S.epsg) return p;
  if (!_xt || _xt.k !== S.epsg + '>' + o) _xt = { k: S.epsg + '>' + o, t: proj4(C.PROJ[S.epsg], C.PROJ[o]) };
  return _xt.t.forward([p[0], p[1]]);
}
const XY = (x, y) => XT([x, y]);
function shpFiles(pre, type, geoms, fields, rows) {
  const g = type === 1 ? geoms.map(XT) : geoms.map(rs => rs.map(r => r.map(XT)));
  const { shp, shx } = C.writeShp(type, g);
  return { [`${pre}.shp`]: shp, [`${pre}.shx`]: shx, [`${pre}.dbf`]: C.writeDbf(fields, rows), [`${pre}.prj`]: strToU8(C.prjWKT(outCRS())), [`${pre}.cpg`]: strToU8('UTF-8') };
}
function secZip() {
  const D = S.secData, { a, b, L } = D, sid = sheetId(), f = {};
  const at = d => [a.x + (b.x - a.x) * d / L, a.y + (b.y - a.y) * d / L];
  Object.assign(f, shpFiles(`SECTION_LINE_${sid}`, 3, [[[[a.x, a.y], [b.x, b.y]]]], [{ name: 'NAME', type: 'C', len: 20 }, { name: 'LENGTH_M', type: 'N', len: 12, dec: 2 }, { name: 'X1', type: 'N', len: 14, dec: 3 }, { name: 'Y1', type: 'N', len: 14, dec: 3 }, { name: 'X2', type: 'N', len: 14, dec: 3 }, { name: 'Y2', type: 'N', len: 14, dec: 3 }],
    (() => { const [x1, y1] = XY(a.x, a.y), [x2, y2] = XY(b.x, b.y); return [{ NAME: 'A-A\'', LENGTH_M: L, X1: x1, Y1: y1, X2: x2, Y2: y2 }]; })()));
  const pts = D.prof.filter(p => p[1] === p[1]);
  Object.assign(f, shpFiles(`SECTION_PROFILE_${sid}`, 1, pts.map(p => at(p[0])), [{ name: 'DIST_M', type: 'N', len: 12, dec: 2 }, { name: 'ELEV_M', type: 'N', len: 10, dec: 2 }], pts.map(p => ({ DIST_M: p[0], ELEV_M: p[1] }))));
  const rows = [['구분', '거리(m)', 'X', 'Y', '표고(m)', '비고'], ...pts.map(p => { const [x, y] = XT(at(p[0])); return ['지형', p[0].toFixed(2), x.toFixed(3), y.toFixed(3), p[1].toFixed(2), '']; }),
    [], ['구분', '시작 거리(m)', '끝 거리(m)', '바닥 표고(m)', '지붕 표고(m)', '높이(m)'], ...D.blds.map(q => ['건물', q.d0.toFixed(2), q.d1.toFixed(2), q.zb.toFixed(2), q.zt.toFixed(2), (q.zt - q.zb).toFixed(2)]),
    [], ['구분', '거리(m)', 'X', 'Y', '표고(m)', '이름'], ...D.marks.map(m => { const q = at(m.d), z = C.sampleDEM(S.dem, q[0], q[1]), [x, y] = XT(q); return ['교차', m.d.toFixed(2), x.toFixed(3), y.toFixed(3), z === z ? z.toFixed(2) : '', m.label]; }),
    [], ['단면 길이(m)', L.toFixed(2)], ['좌표계', 'EPSG:' + outCRS() + ' ' + (C.PROJ_NAME[outCRS()] || '')]];
  f[`SECTION_${sid}.csv`] = csvU8(rows);
  const c = document.createElement('canvas'); c.width = 2400; c.height = 800; drawSection(c, D, +$('#secvex').value || 0, 2);
  f[`SECTION_${sid}.png`] = (() => { const u = c.toDataURL('image/png'), s = atob(u.slice(u.indexOf(',') + 1)), arr = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i); return arr; })();
  return zipSync(f, { level: 6 });
}
function vpZip() {
  const sid = sheetId(), f = {}, vp = S.vp, az = +$('#vpaz').value, fov = +$('#vpfov').value, h = +$('#vph').value;
  Object.assign(f, shpFiles(`VIEWPOINT_${sid}`, 1, [[vp.x, vp.y]], [{ name: 'NAME', type: 'C', len: 20 }, { name: 'GROUND_M', type: 'N', len: 10, dec: 2 }, { name: 'EYE_H_M', type: 'N', len: 8, dec: 2 }, { name: 'AZIMUTH', type: 'N', len: 6, dec: 0 }, { name: 'TILT', type: 'N', len: 6, dec: 0 }, { name: 'FOV', type: 'N', len: 6, dec: 0 }],
    [{ NAME: '조망점', GROUND_M: vp.z, EYE_H_M: h, AZIMUTH: az, TILT: +$('#vptilt').value, FOV: fov }]));
  const R = +$('#vsr').value, fan = [[vp.x, vp.y]];
  for (let k = 0; k <= 32; k++) { const t = (az - fov / 2 + fov * k / 32) * Math.PI / 180; fan.push([vp.x + Math.sin(t) * R, vp.y + Math.cos(t) * R]); }
  fan.push([vp.x, vp.y]);
  Object.assign(f, shpFiles(`VIEW_SECTOR_${sid}`, 5, [[fan]], [{ name: 'AZIMUTH', type: 'N', len: 6 }, { name: 'FOV', type: 'N', len: 6 }, { name: 'RADIUS_M', type: 'N', len: 10 }], [{ AZIMUTH: az, FOV: fov, RADIUS_M: R }]));
  const vq = XY(vp.x, vp.y), rows = [['항목', '값'], ['X', vq[0].toFixed(3)], ['Y', vq[1].toFixed(3)], ['지반고(m)', vp.z.toFixed(2)], ['눈높이(m)', h], ['방위(°)', az], ['상하각(°)', $('#vptilt').value], ['화각(°)', fov]];
  const G = S.vsG;
  if (G) {
    const D = S.dem, cls = new Int16Array(G.out.length); for (let k = 0; k < cls.length; k++) cls[k] = G.out[k] - 1;
    const ca = D.cell * D.cell, geoms = [], recs = [];
    for (const [k, nm] of [[1, '보임'], [0, '안 보임']]) {
      const cnt = k ? G.vis : G.all - G.vis; if (!cnt) continue;
      geoms.push(C.polygonize(cls, D.nx, D.ny, D.x0 - D.cell / 2, D.y0 - D.cell / 2, D.cell, k));
      recs.push({ VISIBLE: k, LABEL: nm, AREA_M2: cnt * ca, RATIO: cnt / G.all * 100 });
    }
    Object.assign(f, shpFiles(`VIEWSHED_${sid}`, 5, geoms, [{ name: 'VISIBLE', type: 'N', len: 2 }, { name: 'LABEL', type: 'C', len: 20 }, { name: 'AREA_M2', type: 'N', len: 16, dec: 2 }, { name: 'RATIO', type: 'N', len: 8, dec: 2 }], recs));
    rows.push(['가시권 반경(m)', G.R], ['분석 범위', G.sector ? '화각 안' : '360°'], ['보이는 면적(㎡)', (G.vis * ca).toFixed(2)], ['안 보이는 면적(㎡)', ((G.all - G.vis) * ca).toFixed(2)], ['보이는 비율(%)', (G.vis / G.all * 100).toFixed(2)], ['격자(m)', D.cell.toFixed(2)]);
  } else rows.push(['가시권', '분석하지 않음 (가시권 표시를 켜면 함께 저장됩니다)']);
  rows.push(['좌표계', 'EPSG:' + outCRS() + ' ' + (C.PROJ_NAME[outCRS()] || '')]);
  f[`VIEWPOINT_${sid}.csv`] = csvU8(rows);
  return zipSync(f, { level: 6 });
}
const zipSave = (name, fn) => { try { saveFile(name, new Blob([fn()], { type: 'application/zip' })); } catch (e) { console.error(e); msg('만들지 못했습니다: ' + e.message); } };
$('#secdata').onclick = () => { if (S.secData) zipSave(`${baseName()}_단면자료_${stamp()}.zip`, secZip); };
$('#vpdata').onclick = () => { if (S.vp) zipSave(`${baseName()}_조망점자료_${stamp()}.zip`, vpZip); };
$('#e-secpng').onclick = () => $('#secsave').onclick();
setInterval(() => {
  const sec = !!S.secData, vp = !!S.vp, an = !!S.an, zn = S.zones.some(q => q.rings?.length);
  $('#secdata').disabled = !sec; $('#e-secpng').disabled = !sec;
  $('#vpdata').disabled = !vp; $('#vpshot').disabled = !vp;
  $('#anshp').disabled = !an; $('#anshpz').disabled = !an || !zn;
  $('#e-hint').textContent = S.built ? [!an && '표고·경사: 분석 탭에서 [분석 적용]', !sec && '단면도: 분석 탭에서 단면을 그리면 켜짐', !vp && '조망점: 분석 탭에서 조망점을 찍으면 켜짐'].filter(Boolean).join(' · ') : '먼저 모델 탭에서 3D를 만드세요.';
}, 500);

// ---------- 저장 ----------
function canvasBlob(c, type = 'image/png', q) {
  const u = c.toDataURL(type, q), b = atob(u.slice(u.indexOf(',') + 1)), arr = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) arr[i] = b.charCodeAt(i);
  return new Blob([arr], { type });
}
function offerLink(name, data) {
  const u = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
  const el = document.createElement('a'); el.href = u; el.download = name; document.body.appendChild(el); el.click(); el.remove();
  const box = $('#dlpop'); box.hidden = false;
  box.innerHTML = `<span>파일이 준비됐습니다. 저장되지 않았다면 눌러 주세요.</span><a class="dlbtn" href="${u}" download="${esc(name)}">${esc(name)} 저장</a><button class="x" type="button" aria-label="닫기">✕</button>`;
  box.querySelector('.x').onclick = () => { box.hidden = true; };
  box.querySelector('.dlbtn').onclick = () => setTimeout(() => { box.hidden = true; }, 300);
  setTimeout(() => URL.revokeObjectURL(u), 10 * 60000);
}
let DL;
async function saveFile(name, data) {
  try { if (DL === undefined) DL = window.claude?.use ? await window.claude.use('downloads') : null; } catch (e) { DL = null; }
  if (!DL) {
    if (!window.claude) { offerLink(name, data); return; }
    msg('이 화면에서는 파일 저장이 허용되지 않습니다.'); return;
  }
  try { await DL.save({ filename: name, data }); msg('저장했습니다: ' + name); }
  catch (e) { msg(e.code === 'declined' ? '저장을 취소했습니다.' : '저장하지 못했습니다: ' + (e.message || e.code)); }
}
function msg(t) { $('#xmsg').textContent = t; busy(t); setTimeout(() => busy(), 3500); }
const stamp = () => { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`; };
const baseName = () => '수치지형도3D_' + (S.topo.map(t => t.sheet?.id).filter(Boolean).join('-') || 'model');
function infoText(extra = '') {
  return [`수치지형도 3D 모델링 내보내기 (${new Date().toLocaleString('ko-KR')})`, `좌표계: EPSG:${S.epsg} ${C.PROJ_NAME[S.epsg]}`,
    `로컬 원점(0,0): X ${S.o[0]}, Y ${S.o[1]}  → 실제 좌표 = 모델 좌표 + 원점`, `수직 과장: ${$('#exag').value}배 (높이 값에 곱해짐)`,
    `도엽: ${S.topo.map(t => t.name).join(', ')}`, S.zones.length ? `구역계: ${S.zones.map(z => z.name + '(' + z.role + ', 원본 EPSG:' + z.src + ')').join(', ')}` : '',
    S.diff ? `기정 ${Math.round(S.diff.aG)}㎡ / 변경 ${Math.round(S.diff.aB)}㎡ / 편입 ${Math.round(S.diff.aInc)}㎡ / 제척 ${Math.round(S.diff.aExc)}㎡` : '', extra,
    '참고용 자료이며 공식 측량성과가 아닙니다.'].filter(Boolean).join('\r\n');
}
function shotNow(suffix) {
  const k = +$('#shot').value, w = cv.clientWidth, h = cv.clientHeight;
  const lim = Math.min(renderer.capabilities.maxTextureSize || 8192, 8192);
  const kk = Math.max(1, Math.min(k, Math.floor(lim / Math.max(w, h))));
  const pr = renderer.getPixelRatio();
  renderer.setPixelRatio(1); renderer.setSize(w * kk, h * kk, false); composer.setPixelRatio(1); composer.setSize(w * kk, h * kk); gtao.setSize(w * kk, h * kk);
  if (S.vpOn) applyVP();
  renderFrame();
  const blob = canvasBlob(cv);
  renderer.setPixelRatio(pr); composer.setPixelRatio(pr); resize(); if (S.vpOn) applyVP();
  return saveFile(`${baseName()}_${suffix}_${stamp()}.png`, blob);
}
$('#shotbtn').onclick = () => shotNow('렌더');
$('#vpshot').onclick = () => {
  if (!S.vp) return;
  const was = S.vpOn; if (!was) { $('#vpon').checked = true; $('#vpon').onchange(); }
  const r = shotNow(`조망_방위${$('#vpaz').value}_화각${$('#vpfov').value}`);
  if (!was) { $('#vpon').checked = false; $('#vpon').onchange(); }
  return r;
};
$('#xtex').onclick = () => saveFile(`${baseName()}_지형이미지.png`, canvasBlob(S.tex));

function exportMeshes() {
  const out = [];
  root.updateMatrixWorld(true);
  root.traverse(o => { if (o.isMesh && o.visible) out.push(o); });
  return out;
}
// GLB: 고른 바탕마다 지형을 하나씩 넣어 뷰어에서 켜고 끌 수 있게 함
const BASE_NAME = { white: '흰색명암', natural: '자연색', ortho: '항공사진_위성', elev: '표고', slope: '경사' };
function baseSnapshot(mode) {
  const cur = $('#base').value; $('#base').value = mode; drawTexture();
  const src = S.tex, k = Math.min(1, 4096 / Math.max(src.width, src.height)), c = document.createElement('canvas');
  c.width = Math.round(src.width * k); c.height = Math.round(src.height * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  $('#base').value = cur;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.flipY = S.terrain.material.map?.flipY ?? true; t.userData.mimeType = 'image/jpeg';
  return t;
}
$('#xglb').onclick = async () => {
  busy('GLB 만드는 중…'); await tick();
  const bases = [...document.querySelectorAll('#glbbases input:checked')].map(i => i.value).filter(v => v !== 'ortho' || S.orC);
  if (!bases.length) bases.push($('#base').value);
  const extra = [], restore = [];
  try { await withTerrainLOD('glb', async () => {
    // 바탕별 지형 사본
    for (const b of bases) {
      busy(`GLB 지형 바탕 만드는 중: ${BASE_NAME[b] || b}`); await tick();
      const m = new THREE.Mesh(S.terrain.geometry, new THREE.MeshStandardMaterial({ map: baseSnapshot(b), roughness: 0.95, metalness: 0, name: '지형_' + (BASE_NAME[b] || b) }));
      m.name = '지형_' + (BASE_NAME[b] || b); root.add(m); extra.push(m);
    }
    drawTexture();
    S.terrain.visible = false;
    // 건물 용도색: 꼭짓점 색 대신 재질 색으로 (뷰어에 따라 꼭짓점 색이 재질 색을 덮어써 회색이 되는 문제)
    root.traverse(o => { if (o.isMesh && o.geometry.attributes.color && o !== S.terrain) { restore.push([o, o.geometry.attributes.color, o.material.vertexColors]); o.geometry.deleteAttribute('color'); o.material.vertexColors = false; o.material.needsUpdate = true; } });
    busy('GLB 저장 중…'); await tick();
    const wrap = new THREE.Group(); wrap.rotation.x = -Math.PI / 2;
    scene.remove(root); wrap.add(root); wrap.updateMatrixWorld(true);
    let buf; try { buf = await new GLTFExporter().parseAsync(wrap, { binary: true, onlyVisible: true }); } finally { wrap.remove(root); scene.add(root); }
    const z = zipSync({ [`${baseName()}.glb`]: new Uint8Array(buf), 'info.txt': strToU8(infoText(`GLB는 Y-up 좌표계로 저장됨(뷰어 표준).\n지형 바탕: ${bases.map(b => '지형_' + (BASE_NAME[b] || b)).join(', ')}\n뷰어의 모델 목록(Meshes)에서 지형을 하나만 켜 두고 나머지는 끄세요. 여러 개를 함께 켜면 겹쳐서 얼룩져 보입니다.`)) }, { level: 6 });
    busy(); await saveFile(`${baseName()}_glb_${stamp()}.zip`, new Blob([z]));
  }); } catch (e) { console.error(e); busy('GLB 실패: ' + e.message, 1); }
  finally {
    for (const m of extra) { root.remove(m); m.material.map.dispose(); m.material.dispose(); }
    for (const [o, col, vc] of restore) { o.geometry.setAttribute('color', col); o.material.vertexColors = vc; o.material.needsUpdate = true; }
    if (S.terrain) S.terrain.visible = true;
  }
};
$('#xobj').onclick = async () => {
  busy('OBJ 만드는 중…'); await tick();
  try { await withTerrainLOD('obj', async () => {
    const parts = ['# 수치지형도 3D 모델링\nmtllib model.mtl\n'], mtl = [];
    let vo = 1, to = 1;
    for (const m of exportMeshes()) {
      const g = m.geometry, P = g.attributes.position.array, UV = g.attributes.uv?.array, I = g.index?.array;
      const nm = (m.material.name || m.name || 'mesh').replace(/\s+/g, '_');
      if (!mtl.some(s => s.startsWith('newmtl ' + nm + '\n'))) {
        const c = m.material.color || new THREE.Color(1, 1, 1);
        mtl.push(`newmtl ${nm}\nKd ${c.r.toFixed(3)} ${c.g.toFixed(3)} ${c.b.toFixed(3)}\nKa 0 0 0\nd ${m.material.transparent ? m.material.opacity : 1}\n${m === S.terrain ? 'map_Kd terrain.jpg\n' : ''}`);
      }
      const L = [`o ${m.name}\nusemtl ${nm}\n`];
      for (let k = 0; k < P.length; k += 3) L.push(`v ${P[k].toFixed(2)} ${P[k + 2].toFixed(2)} ${(-P[k + 1]).toFixed(2)}\n`);
      if (UV) for (let k = 0; k < UV.length; k += 2) L.push(`vt ${UV[k].toFixed(5)} ${UV[k + 1].toFixed(5)}\n`);
      const n = I ? I.length : P.length / 3;
      for (let k = 0; k < n; k += 3) {
        const a = (I ? I[k] : k) , b = (I ? I[k + 1] : k + 1), c = (I ? I[k + 2] : k + 2);
        L.push(UV ? `f ${a + vo}/${a + to} ${b + vo}/${b + to} ${c + vo}/${c + to}\n` : `f ${a + vo} ${b + vo} ${c + vo}\n`);
      }
      vo += P.length / 3; if (UV) to += UV.length / 2;
      parts.push(L.join(''));
    }
    const tex = new Uint8Array(await (await new Promise(r => S.tex.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
    const z = zipSync({ 'model.obj': strToU8(parts.join('')), 'model.mtl': strToU8(mtl.join('\n')), 'terrain.jpg': tex, 'info.txt': strToU8(infoText('OBJ는 Y-up(x, z, -y)로 저장됨.')) }, { level: 6 });
    busy(); await saveFile(`${baseName()}_obj_${stamp()}.zip`, new Blob([z]));
  }); } catch (e) { console.error(e); busy('OBJ 실패: ' + e.message, 1); }
};
let rhino;
$('#x3dm').onclick = async () => {
  busy('라이노 모듈 불러오는 중…'); await tick();
  try { await withTerrainLOD('3dm', async () => {
    rhino = rhino || await rhino3dmFactory({ locateFile: f => new URL(f, import.meta.url).href });
    busy('3DM 만드는 중…'); await tick();
    const doc = new rhino.File3dm();
    try { doc.settings().modelUnitSystem = rhino.UnitSystem.Meters; } catch (e) { }
    const tm = $('#xcoord').value === 'tm', ox = tm ? S.o[0] : 0, oy = tm ? S.o[1] : 0;
    const tctx = S.tex.getContext('2d'), tdata = tctx.getImageData(0, 0, S.tw, S.th).data;
    for (const m of exportMeshes()) {
      const g = m.geometry, P = g.attributes.position.array, I = g.index?.array, UV = g.attributes.uv?.array;
      const c = m === S.terrain ? { r: 230, g: 230, b: 225 } : (m.material.color ? { r: Math.round(m.material.color.r * 255), g: Math.round(m.material.color.g * 255), b: Math.round(m.material.color.b * 255) } : { r: 200, g: 200, b: 200 });
      const li = doc.layers().addLayer(m.name, { r: c.r, g: c.g, b: c.b, a: 255 });
      const rm = new rhino.Mesh(), vs = rm.vertices(), fs = rm.faces();
      for (let k = 0; k < P.length; k += 3) vs.add(P[k] + ox, P[k + 1] + oy, P[k + 2]);
      const n = I ? I.length : P.length / 3;
      for (let k = 0; k < n; k += 3) fs.addTriFace(I ? I[k] : k, I ? I[k + 1] : k + 1, I ? I[k + 2] : k + 2);
      if (UV && m === S.terrain) {
        const vc = rm.vertexColors();
        for (let k = 0; k < UV.length; k += 2) { const px = Math.min(S.tw - 1, Math.max(0, Math.round(UV[k] * (S.tw - 1)))), py = Math.min(S.th - 1, Math.max(0, Math.round((1 - UV[k + 1]) * (S.th - 1)))), q = (py * S.tw + px) * 4; vc.add(tdata[q], tdata[q + 1], tdata[q + 2]); }
      } else if (!I) { try { vs.combineIdentical(true, true); } catch (e) { } }
      try { rm.normals().computeNormals(); } catch (e) { }
      try { rm.compact(); } catch (e) { }
      const at = new rhino.ObjectAttributes(); at.layerIndex = li; at.name = m.name;
      doc.objects().add(rm, at);
      await tick();
    }
    const bytes = doc.toByteArray();
    const z = zipSync({ [`${baseName()}.3dm`]: bytes, 'terrain.png': new Uint8Array(await (await new Promise(r => S.tex.toBlob(r, 'image/png'))).arrayBuffer()), 'info.txt': strToU8(infoText(tm ? '3DM: 원래 TM 좌표로 저장됨.' : '3DM: 로컬 좌표로 저장됨. 지형은 정점 색으로 표현(텍스처 이미지는 terrain.png).')) }, { level: 6 });
    busy(); await saveFile(`${baseName()}_3dm_${stamp()}.zip`, new Blob([z]));
  }); } catch (e) { console.error(e); busy('3DM 실패: ' + e.message, 1); }
};
// ---------- 스케치업(DAE) ----------
const xe = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
$('#xdae').onclick = async () => {
  busy('스케치업용 DAE 만드는 중…'); await tick();
  try { await withTerrainLOD('dae', async () => {
    const meshes = exportMeshes(), geo = [], fx = [], mat = [], nodes = [], seen = {};
    meshes.forEach((m, mi) => {
      const g = m.geometry, P = g.attributes.position.array, UV = m === S.terrain ? g.attributes.uv.array : null, I = g.index?.array;
      const nm = m.material.name || m.name, key = nm + (UV ? '_tex' : '');
      let mid = seen[key];
      if (!mid) {
        mid = seen[key] = 'mat' + Object.keys(seen).length;
        const c = m.material.color || new THREE.Color(1, 1, 1), tr = m.material.transparent ? m.material.opacity : 1;
        const diff = UV ? '<texture texture="samp" texcoord="UV0"/>' : `<color>${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)} 1</color>`;
        const np = UV ? '<newparam sid="surf"><surface type="2D"><init_from>terrainImg</init_from></surface></newparam><newparam sid="samp"><sampler2D><source>surf</source></sampler2D></newparam>' : '';
        fx.push(`<effect id="${mid}-fx"><profile_COMMON>${np}<technique sid="common"><lambert><diffuse>${diff}</diffuse>${tr < 1 ? `<transparent opaque="A_ONE"><color>1 1 1 1</color></transparent><transparency><float>${tr}</float></transparency>` : ''}</lambert></technique></profile_COMMON></effect>`);
        mat.push(`<material id="${mid}" name="${xe(nm)}"><instance_effect url="#${mid}-fx"/></material>`);
      }
      const gid = 'g' + mi, n = I ? I.length : P.length / 3;
      const pf = Array.from(P, v => v.toFixed(2)).join(' ');
      const idx = []; for (let k = 0; k < n; k++) { const v = I ? I[k] : k; idx.push(UV ? v + ' ' + v : v); }
      geo.push(`<geometry id="${gid}" name="${xe(m.name)}"><mesh><source id="${gid}-p"><float_array id="${gid}-pa" count="${P.length}">${pf}</float_array><technique_common><accessor source="#${gid}-pa" count="${P.length / 3}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>` +
        (UV ? `<source id="${gid}-t"><float_array id="${gid}-ta" count="${UV.length}">${Array.from(UV, v => v.toFixed(5)).join(' ')}</float_array><technique_common><accessor source="#${gid}-ta" count="${UV.length / 2}" stride="2"><param name="S" type="float"/><param name="T" type="float"/></accessor></technique_common></source>` : '') +
        `<vertices id="${gid}-v"><input semantic="POSITION" source="#${gid}-p"/></vertices><triangles material="m" count="${n / 3}"><input semantic="VERTEX" source="#${gid}-v" offset="0"/>${UV ? `<input semantic="TEXCOORD" source="#${gid}-t" offset="1" set="0"/>` : ''}<p>${idx.join(' ')}</p></triangles></mesh></geometry>`);
      nodes.push(`<node id="n${mi}" name="${xe(m.name)}"><instance_geometry url="#${gid}"><bind_material><technique_common><instance_material symbol="m" target="#${mid}">${UV ? '<bind_vertex_input semantic="UV0" input_semantic="TEXCOORD" input_set="0"/>' : ''}</instance_material></technique_common></bind_material></instance_geometry></node>`);
    });
    const dae = `<?xml version="1.0" encoding="utf-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><contributor><authoring_tool>수치지형도 3D 모델링</authoring_tool></contributor><unit name="meter" meter="1"/><up_axis>Z_UP</up_axis></asset><library_images><image id="terrainImg"><init_from>terrain.jpg</init_from></image></library_images><library_effects>${fx.join('')}</library_effects><library_materials>${mat.join('')}</library_materials><library_geometries>${geo.join('')}</library_geometries><library_visual_scenes><visual_scene id="scene">${nodes.join('')}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#scene"/></scene></COLLADA>`;
    const tex = new Uint8Array(await (await new Promise(r => S.tex.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
    const z = zipSync({ [`${baseName()}.dae`]: strToU8(dae), 'terrain.jpg': tex, 'info.txt': strToU8(infoText('DAE: 스케치업에서 파일 > 가져오기 > COLLADA(*.dae)로 여세요. terrain.jpg를 dae와 같은 폴더에 두어야 지형 이미지가 보입니다.')) }, { level: 6 });
    busy(); await saveFile(`${baseName()}_sketchup_${stamp()}.zip`, new Blob([z]));
  }); } catch (e) { console.error(e); busy('DAE 실패: ' + e.message, 1); }
};
info();
