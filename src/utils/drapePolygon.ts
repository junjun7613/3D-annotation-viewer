import * as THREE from 'three';

/**
 * 3D ポリゴン領域の表示用ジオメトリを、モデル表面の凹凸に沿わせて生成する。
 *
 * クリックした頂点だけで平面ポリゴンを張ると、頂点間でモデル表面が盛り上がっている
 * 部分に隠れてしまう。そこで:
 *   1. 頂点群の近似平面（Newell 法）を求め、2D に投影して earcut で三角形分割
 *      （ShapeUtils.triangulateShape。凹多角形にも対応）
 *   2. 各三角形を同じ分割数 k で細分（共有辺の分割点が一致するので隙間ができない）
 *   3. 各サンプル点で、平面法線方向に沿ったモデル表面の高さを求め、そこへ移動
 *
 * 3. はレイキャストと等価だが、レイがすべて平行なのでモデルの三角形を平面に投影して
 * 2D の点包含判定で求める（BVH なしでも高速）。
 *
 * 保存する PolygonZSelector はクリックした頂点のまま。これは表示専用。
 */

const SURFACE_LIFT = 0.005; // 頂点作成時のオフセットと揃える
const TARGET_SEGMENTS = 32; // ポリゴン外接サイズあたりの分割数の目安
const MAX_TRIANGLES = 30000;

type WorldTriangles = { positions: Float32Array; matrixKey: string };
const worldTriangleCache = new WeakMap<THREE.Object3D, WorldTriangles>();

/** モデル内の全メッシュの三角形をワールド座標でフラットな配列に展開（キャッシュ付き） */
function getWorldTriangles(model: THREE.Object3D): Float32Array {
  model.updateMatrixWorld(true);
  const matrixKey = model.matrixWorld.elements.join(',');
  const cached = worldTriangleCache.get(model);
  if (cached && cached.matrixKey === matrixKey) return cached.positions;

  const chunks: Float32Array[] = [];
  let total = 0;
  const v = new THREE.Vector3();
  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos) return;
    const index = mesh.geometry.getIndex();
    const count = index ? index.count : pos.count;
    const triCount = Math.floor(count / 3);
    const out = new Float32Array(triCount * 9);
    for (let i = 0; i < triCount * 3; i++) {
      const vi = index ? index.getX(i) : i;
      v.fromBufferAttribute(pos, vi).applyMatrix4(mesh.matrixWorld);
      out[i * 3] = v.x;
      out[i * 3 + 1] = v.y;
      out[i * 3 + 2] = v.z;
    }
    chunks.push(out);
    total += out.length;
  });

  const positions = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    positions.set(c, offset);
    offset += c.length;
  }
  worldTriangleCache.set(model, { positions, matrixKey });
  return positions;
}

/** 平面への投影座標系で、モデル表面の高さ（法線方向）を引く関数を作る */
function createHeightSampler(
  model: THREE.Object3D,
  origin: THREE.Vector3,
  u: THREE.Vector3,
  v: THREE.Vector3,
  n: THREE.Vector3,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  maxHeight: number
): (x: number, y: number) => number | null {
  const world = getWorldTriangles(model);
  const { minX, minY, maxX, maxY } = bounds;

  // 候補三角形を平面座標 (x, y, h) に変換して抽出
  const cand: number[] = [];
  const p = new THREE.Vector3();
  const local = new Float64Array(9);
  for (let t = 0; t < world.length; t += 9) {
    let txMin = Infinity, txMax = -Infinity, tyMin = Infinity, tyMax = -Infinity;
    let hMin = Infinity, hMax = -Infinity;
    for (let k = 0; k < 3; k++) {
      p.set(world[t + k * 3], world[t + k * 3 + 1], world[t + k * 3 + 2]).sub(origin);
      const x = p.dot(u), y = p.dot(v), h = p.dot(n);
      local[k * 3] = x;
      local[k * 3 + 1] = y;
      local[k * 3 + 2] = h;
      if (x < txMin) txMin = x;
      if (x > txMax) txMax = x;
      if (y < tyMin) tyMin = y;
      if (y > tyMax) tyMax = y;
      if (h < hMin) hMin = h;
      if (h > hMax) hMax = h;
    }
    if (txMax < minX || txMin > maxX || tyMax < minY || tyMin > maxY) continue;
    if (hMin > maxHeight || hMax < -maxHeight) continue; // モデルの反対側などは除外
    for (let k = 0; k < 9; k++) cand.push(local[k]);
  }

  const triCount = cand.length / 9;
  if (triCount === 0) return () => null;

  // 2D バケットグリッドに登録
  const G = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(triCount / 4))));
  const w = Math.max(maxX - minX, 1e-9);
  const hgt = Math.max(maxY - minY, 1e-9);
  const cellOf = (x: number, range: number, min: number) =>
    Math.min(G - 1, Math.max(0, Math.floor(((x - min) / range) * G)));
  const buckets: number[][] = Array.from({ length: G * G }, () => []);
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const xs = [cand[b], cand[b + 3], cand[b + 6]];
    const ys = [cand[b + 1], cand[b + 4], cand[b + 7]];
    const cx0 = cellOf(Math.min(...xs), w, minX);
    const cx1 = cellOf(Math.max(...xs), w, minX);
    const cy0 = cellOf(Math.min(...ys), hgt, minY);
    const cy1 = cellOf(Math.max(...ys), hgt, minY);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) buckets[cy * G + cx].push(t);
    }
  }

  return (x: number, y: number) => {
    const list = buckets[cellOf(y, hgt, minY) * G + cellOf(x, w, minX)];
    let best: number | null = null;
    for (const t of list) {
      const b = t * 9;
      const x0 = cand[b], y0 = cand[b + 1], h0 = cand[b + 2];
      const x1 = cand[b + 3], y1 = cand[b + 4], h1 = cand[b + 5];
      const x2 = cand[b + 6], y2 = cand[b + 7], h2 = cand[b + 8];
      const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(det) < 1e-14) continue;
      const a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / det;
      const bb = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / det;
      const c = 1 - a - bb;
      const eps = -1e-7;
      if (a < eps || bb < eps || c < eps) continue;
      const h = a * h0 + bb * h1 + c * h2;
      // 平面に最も近い面（= ユーザーが見ていた面）を採用
      if (best === null || Math.abs(h) < Math.abs(best)) best = h;
    }
    return best;
  };
}

/** 旧来の扇状分割による平面ポリゴン（フォールバック用） */
function buildFlatGeometry(vertices: THREE.Vector3[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
  const indices: number[] = [];
  for (let i = 1; i < vertices.length - 1; i++) indices.push(0, i, i + 1);
  geometry.setIndex(indices);
  return geometry;
}

export function buildDrapedPolygonGeometry(
  vertices: THREE.Vector3[],
  model: THREE.Object3D | null
): THREE.BufferGeometry {
  if (vertices.length < 3) return buildFlatGeometry(vertices);

  // 近似平面（Newell 法）
  const origin = new THREE.Vector3();
  vertices.forEach((p) => origin.add(p));
  origin.divideScalar(vertices.length);
  const n = new THREE.Vector3();
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  if (n.lengthSq() < 1e-18) return buildFlatGeometry(vertices);
  n.normalize();
  const helper = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(helper, n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);

  const contour = vertices.map((p) => {
    const d = p.clone().sub(origin);
    return new THREE.Vector2(d.dot(u), d.dot(v));
  });
  const baseTris = THREE.ShapeUtils.triangulateShape(contour, []);
  if (baseTris.length === 0) return buildFlatGeometry(vertices);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  contour.forEach((c) => {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  });
  const size = Math.max(maxX - minX, maxY - minY);

  // 全三角形で共通の分割数 k（共有辺の分割点が一致し、T 字接合による隙間が出ない）
  let maxEdge = 0;
  for (const [a, b, c] of baseTris) {
    maxEdge = Math.max(
      maxEdge,
      contour[a].distanceTo(contour[b]),
      contour[b].distanceTo(contour[c]),
      contour[c].distanceTo(contour[a])
    );
  }
  const step = size / TARGET_SEGMENTS;
  let k = Math.max(1, Math.ceil(maxEdge / step));
  const kMax = Math.max(1, Math.floor(Math.sqrt(MAX_TRIANGLES / baseTris.length)));
  k = Math.min(k, kMax);

  // 表面高さのサンプラ
  const margin = size * 0.05;
  const sampler = model
    ? createHeightSampler(
        model,
        origin,
        u,
        v,
        n,
        { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin },
        Math.max(size * 0.25, SURFACE_LIFT * 10)
      )
    : () => null;

  // どちら側から頂点を打ったか（頂点はカメラ側に浮かせてある）で持ち上げ方向を決める
  let side = 0;
  contour.forEach((c, i) => {
    const h = sampler(c.x, c.y);
    if (h !== null) side += vertices[i].clone().sub(origin).dot(n) - h;
  });
  const lift = (side >= 0 ? 1 : -1) * SURFACE_LIFT;

  const positions: number[] = [];
  const indices: number[] = [];
  const pt = new THREE.Vector3();
  for (const [ia, ib, ic] of baseTris) {
    const A = contour[ia], B = contour[ib], C = contour[ic];
    const base = positions.length / 3;
    // 重心座標グリッド: i 行目に (k - i + 1) 点
    for (let i = 0; i <= k; i++) {
      for (let j = 0; j <= k - i; j++) {
        const wb = i / k, wc = j / k, wa = 1 - wb - wc;
        const x = wa * A.x + wb * B.x + wc * C.x;
        const y = wa * A.y + wb * B.y + wc * C.y;
        const h = sampler(x, y);
        pt.copy(origin)
          .addScaledVector(u, x)
          .addScaledVector(v, y)
          .addScaledVector(n, (h ?? 0) + (h === null ? 0 : lift));
        positions.push(pt.x, pt.y, pt.z);
      }
    }
    const rowStart = (i: number) => base + i * (k + 1) - (i * (i - 1)) / 2;
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k - i; j++) {
        const p0 = rowStart(i) + j;
        const p1 = rowStart(i + 1) + j;
        indices.push(p0, p1, p0 + 1);
        if (j < k - i - 1) indices.push(p0 + 1, p1, p1 + 1);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}
