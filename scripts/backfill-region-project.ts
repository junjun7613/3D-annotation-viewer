/**
 * 既存の領域ノード（regions）に、作成したプロジェクト researchProjectId を付与する。
 * プロジェクト owner が領域を削除できるようにするため（firestore.rules の regions delete 参照）。
 *
 * 推定方法（上から順に適用）:
 *  1. その領域を参照するアノテーション（test）のうち最も古いものの researchProjectId
 *  2. 参照アノテーションがない領域（＝削除対象になりうる領域）は、同じマニフェスト（target_manifest）の
 *     アノテーションが属するプロジェクトが 1 つだけならそれを付与。複数あれば曖昧なのでスキップ
 *  3. --orphan-pid=<pid> 指定時、1・2 で決まらなかった参照なし領域にその pid を付与
 *     （--manifest=<url> で対象マニフェストを絞れる。複数指定可）
 * どれでも決まらない領域は付与しない（creator のみ削除可のまま）。
 *
 * Usage:
 *   npx tsx scripts/backfill-region-project.ts [--dry-run]
 *   npx tsx scripts/backfill-region-project.ts --dry-run --orphan-pid=<pid> --manifest=<url> [--manifest=<url2>]
 */

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import * as path from 'path';
import * as fs from 'fs';

function loadEnv() {
  const envPath = path.resolve(__dirname, '../.env.local');
  if (!fs.existsSync(envPath)) return;
  const envContent = fs.readFileSync(envPath, 'utf-8');
  envContent.split('\n').forEach((line) => {
    const match = line.match(/^([^=]+)=(.*)$/);
    if (match) {
      const key = match[1].trim();
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  });
}

loadEnv();

const isDryRun = process.argv.includes('--dry-run');
const argValues = (name: string) =>
  process.argv.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
const orphanPid = argValues('orphan-pid')[0] ?? null;
const manifestFilter = argValues('manifest');
if (manifestFilter.length > 0 && !orphanPid) {
  console.error('--manifest は --orphan-pid と一緒に指定してください');
  process.exit(1);
}

async function backfill() {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore();

  console.log('='.repeat(60));
  console.log((isDryRun ? '[DRY RUN] ' : '') + 'Backfill regions.researchProjectId');
  console.log('='.repeat(60));

  const regionsSnap = await db.collection('regions').get();
  const targets = regionsSnap.docs.filter((d) => !d.data().researchProjectId);
  console.log(`対象領域数（researchProjectId 未設定）: ${targets.length} / ${regionsSnap.size}`);
  if (targets.length === 0) return;

  // regionId → 最古のアノテーションの researchProjectId / manifest → プロジェクト集合
  const annSnap = await db.collection('test').get();
  const earliest = new Map<string, { pid: string; createdAt: number }>();
  const projectsPerRegion = new Map<string, Set<string>>();
  const projectsPerManifest = new Map<string, Set<string>>();
  annSnap.docs.forEach((d) => {
    const a = d.data();
    if (!a.researchProjectId) return;
    if (a.target_manifest) {
      if (!projectsPerManifest.has(a.target_manifest)) projectsPerManifest.set(a.target_manifest, new Set());
      projectsPerManifest.get(a.target_manifest)!.add(a.researchProjectId);
    }
    if (!a.regionId) return;
    const createdAt = typeof a.createdAt === 'number' ? a.createdAt : Number.MAX_SAFE_INTEGER;
    const cur = earliest.get(a.regionId);
    if (!cur || createdAt < cur.createdAt) earliest.set(a.regionId, { pid: a.researchProjectId, createdAt });
    if (!projectsPerRegion.has(a.regionId)) projectsPerRegion.set(a.regionId, new Set());
    projectsPerRegion.get(a.regionId)!.add(a.researchProjectId);
  });

  if (orphanPid) {
    const p = await db.collection('projects').doc(orphanPid).get();
    if (!p.exists) {
      console.error(`--orphan-pid のプロジェクトが存在しません: ${orphanPid}`);
      process.exit(1);
    }
  }

  const counts = { annotation: 0, manifest: 0, explicit: 0 };
  let updated = 0;
  let skipped = 0;
  let batch = db.batch();
  let inBatch = 0;
  for (const r of targets) {
    const manifest: string | undefined = r.data().target_manifest;
    let pid: string | null = null;
    let note = '';

    const hit = earliest.get(r.id);
    if (hit) {
      // 1. 参照アノテーションから
      pid = hit.pid;
      const multi = projectsPerRegion.get(r.id)!;
      note = multi.size > 1 ? `（複数プロジェクトから参照: ${[...multi].join(', ')}）` : '';
      counts.annotation++;
    } else {
      // 2. 同じマニフェストのプロジェクトが一意なら
      const ps = manifest ? projectsPerManifest.get(manifest) : undefined;
      if (ps && ps.size === 1) {
        pid = [...ps][0];
        note = '（参照なし・マニフェストから推定）';
        counts.manifest++;
      } else if (orphanPid && (manifestFilter.length === 0 || (manifest && manifestFilter.includes(manifest)))) {
        // 3. 明示指定
        pid = orphanPid;
        note = '（参照なし・--orphan-pid で指定）';
        counts.explicit++;
      } else {
        skipped++;
        const why = !ps
          ? 'マニフェストにプロジェクト付きアノテーションなし'
          : `マニフェストが複数プロジェクトにまたがる: ${[...ps].join(', ')}`;
        console.log(`  skip ${r.id}（参照なし・${why}） manifest=${manifest ?? '-'}`);
        continue;
      }
    }

    console.log(`  ${r.id} → ${pid}${note}`);
    updated++;
    if (isDryRun) continue;
    batch.update(r.ref, { researchProjectId: pid });
    if (++inBatch === 400) {
      await batch.commit();
      batch = db.batch();
      inBatch = 0;
    }
  }
  if (!isDryRun && inBatch > 0) await batch.commit();

  console.log('-'.repeat(60));
  console.log(
    `${isDryRun ? '付与予定' : '付与'}: ${updated} 件` +
      `（参照アノテ ${counts.annotation} / マニフェスト推定 ${counts.manifest} / 明示指定 ${counts.explicit}）` +
      ` / スキップ: ${skipped} 件`,
  );
}

backfill().catch((e) => {
  console.error(e);
  process.exit(1);
});
