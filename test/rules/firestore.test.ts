/**
 * Firestore セキュリティルールテスト
 *
 * 前提：
 *   1. Firebase Emulator が起動していること
 *      $ firebase emulators:start --only firestore,auth
 *   2. `@firebase/rules-unit-testing` がインストール済み
 *      $ npm install -D @firebase/rules-unit-testing
 *
 * 実行：
 *   $ npx tsx test/rules/firestore.test.ts
 *
 * テスト観点（Phase 2 リリース判定の最低限）:
 *   - projects: メンバーのみ read、owner のみ update/delete
 *   - members:  owner のみ add/update、本人 or owner のみ delete
 *   - test:     editor+ のみ create / update（共同編集）、delete は作成者か owner、public プロジェクトは read 可
 *   - regions:  位置・形（selector）の更新は creator のみ（種類・他の項目は不変）、creator か作成プロジェクトの owner のみ delete
 *   - manifest_metadata: ログインユーザーは write 可
 */

import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { setDoc, doc, getDoc, updateDoc, deleteDoc } from 'firebase/firestore';

const PROJECT_ID = 'three-sample-rules-test';

async function withEnv(fn: (env: RulesTestEnvironment) => Promise<void>) {
  const env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync('firestore.rules', 'utf-8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
  try {
    await fn(env);
  } finally {
    await env.cleanup();
  }
}

async function seed(env: RulesTestEnvironment) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'projects/p1'), {
      id: 'p1',
      name: 'P1',
      visibility: 'private',
      createdAt: 0,
      createdBy: 'owner-uid',
    });
    await setDoc(doc(db, 'projects/p1/members/owner-uid'), {
      uid: 'owner-uid',
      role: 'owner',
      joinedAt: 0,
    });
    await setDoc(doc(db, 'projects/p1/members/editor-uid'), {
      uid: 'editor-uid',
      role: 'editor',
      joinedAt: 0,
    });
    await setDoc(doc(db, 'projects/p1/members/viewer-uid'), {
      uid: 'viewer-uid',
      role: 'viewer',
      joinedAt: 0,
    });
    await setDoc(doc(db, 'projects/pub'), {
      id: 'pub',
      name: 'Public',
      visibility: 'public',
      createdAt: 0,
      createdBy: 'owner-uid',
    });
    await setDoc(doc(db, 'test/ann-p1'), {
      id: 'ann-p1',
      researchProjectId: 'p1',
      creator: 'editor-uid',
      target_manifest: 'urn:m',
    });
    await setDoc(doc(db, 'test/ann-pub'), {
      id: 'ann-pub',
      researchProjectId: 'pub',
      creator: 'owner-uid',
      target_manifest: 'urn:m',
    });
    await setDoc(doc(db, 'test/ann-legacy'), {
      id: 'ann-legacy',
      creator: 'legacy-uid',
      target_manifest: 'urn:m',
    });
  });
}

async function main() {
  await withEnv(async (env) => {
    await seed(env);

    const ownerDb = env.authenticatedContext('owner-uid').firestore();
    const editorDb = env.authenticatedContext('editor-uid').firestore();
    const viewerDb = env.authenticatedContext('viewer-uid').firestore();
    const strangerDb = env.authenticatedContext('stranger-uid').firestore();
    const anonDb = env.unauthenticatedContext().firestore();

    console.log('— projects read —');
    await assertSucceeds(getDoc(doc(ownerDb, 'projects/p1')));
    await assertSucceeds(getDoc(doc(editorDb, 'projects/p1')));
    await assertFails(getDoc(doc(strangerDb, 'projects/p1')));
    await assertSucceeds(getDoc(doc(strangerDb, 'projects/pub'))); // public は誰でも

    console.log('— projects update —');
    await assertSucceeds(updateDoc(doc(ownerDb, 'projects/p1'), { name: 'P1!' }));
    await assertFails(updateDoc(doc(editorDb, 'projects/p1'), { name: 'no' }));

    console.log('— members add (only owner) —');
    await assertSucceeds(
      setDoc(doc(ownerDb, 'projects/p1/members/new-uid'), {
        uid: 'new-uid', role: 'viewer', joinedAt: 0,
      })
    );
    await assertFails(
      setDoc(doc(editorDb, 'projects/p1/members/another'), {
        uid: 'another', role: 'viewer', joinedAt: 0,
      })
    );

    console.log('— members self-leave —');
    await assertSucceeds(deleteDoc(doc(viewerDb, 'projects/p1/members/viewer-uid')));
    // 以降で viewer 権限を試すため、退会させた viewer とは別の viewer を登録し直す
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'projects/p1/members/viewer2-uid'), {
        uid: 'viewer2-uid', role: 'viewer', joinedAt: 0,
      });
    });
    const viewerDb2 = env.authenticatedContext('viewer2-uid').firestore();

    console.log('— test create —');
    await assertSucceeds(
      setDoc(doc(editorDb, 'test/new-ann'), {
        id: 'new-ann',
        researchProjectId: 'p1',
        creator: 'editor-uid',
        target_manifest: 'urn:m',
      })
    );
    // viewer は editor 未満なので作成不可
    await assertFails(
      setDoc(doc(viewerDb, 'test/forbidden'), {
        id: 'forbidden',
        researchProjectId: 'p1',
        creator: 'viewer-uid',
        target_manifest: 'urn:m',
      })
    );

    console.log('— test update / delete —');
    await assertSucceeds(updateDoc(doc(editorDb, 'test/ann-p1'), { 'data.body.value': 'edited' }));
    // 共同編集: 同プロジェクトの editor 以上なら作成者（editor-uid）でなくても編集できる
    await assertSucceeds(updateDoc(doc(ownerDb, 'test/ann-p1'), { 'data.body.value': 'co-edited' }));
    await assertFails(updateDoc(doc(viewerDb2, 'test/ann-p1'), { 'data.body.value': 'no' }));
    await assertFails(updateDoc(doc(strangerDb, 'test/ann-p1'), { 'data.body.value': 'no' }));
    // 作成者・所属プロジェクトは書き換えられない（作成者本人でも）
    await assertFails(updateDoc(doc(editorDb, 'test/ann-p1'), { creator: 'owner-uid' }));
    await assertFails(updateDoc(doc(editorDb, 'test/ann-p1'), { researchProjectId: 'pub' }));
    // legacy (researchProjectId 無し) は creator のみ
    await assertFails(updateDoc(doc(editorDb, 'test/ann-legacy'), { 'data.body.value': 'no' }));

    // owner は自プロジェクトの他人のアノテも削除できる
    await assertFails(deleteDoc(doc(viewerDb, 'test/ann-p1')));
    // editor は他人のアノテを削除できない（共同編集は update のみ）。自分のものは削除できる
    await assertSucceeds(
      setDoc(doc(ownerDb, 'test/ann-by-owner'), {
        id: 'ann-by-owner', researchProjectId: 'p1', creator: 'owner-uid', target_manifest: 'urn:m',
      })
    );
    await assertFails(deleteDoc(doc(editorDb, 'test/ann-by-owner')));
    await assertSucceeds(deleteDoc(doc(editorDb, 'test/new-ann')));
    await assertSucceeds(deleteDoc(doc(ownerDb, 'test/ann-p1')));
    // legacy は owner でも不可
    await assertFails(deleteDoc(doc(ownerDb, 'test/ann-legacy')));

    console.log('— test read —');
    // 注意: test の read は旧ルール（allow read: if true）との後方互換のため公開に据え置いている。
    //   private プロジェクトのアノテーションも現状は読める。所有モデルは create/update/delete で担保する。
    //   将来プロジェクト非公開アノテーションを実装する際、ここを assertFails に変えること。
    await assertSucceeds(getDoc(doc(anonDb, 'test/ann-pub')));      // public プロジェクト
    await assertSucceeds(getDoc(doc(strangerDb, 'test/ann-p1')));   // private だが read は公開
    await assertSucceeds(getDoc(doc(anonDb, 'test/ann-legacy')));   // 過渡期データ

    console.log('— regions —');
    await assertSucceeds(
      setDoc(doc(editorDb, 'regions/r1'), {
        creator: 'editor-uid',
        createdAt: 0,
        target_manifest: 'urn:m',
        target_canvas: '',
        selector: { type: '3DSelector', value: [0, 0, 0] },
      })
    );
    // 位置・形は作成者のみ編集できる
    await assertSucceeds(updateDoc(doc(editorDb, 'regions/r1'), {
      selector: { type: '3DSelector', value: [1, 1, 1] },
      updatedAt: 1,
    }));
    await assertFails(updateDoc(doc(strangerDb, 'regions/r1'), {
      selector: { type: '3DSelector', value: [2, 2, 2] },
    }));
    await assertFails(updateDoc(doc(ownerDb, 'regions/r1'), {
      selector: { type: '3DSelector', value: [2, 2, 2] },
    }));
    // 種類は変えられない
    await assertFails(updateDoc(doc(editorDb, 'regions/r1'), {
      selector: { type: 'PolygonSelector', area: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
    }));
    // selector 以外（作成者・対象など）は作成者でも変えられない
    await assertFails(updateDoc(doc(editorDb, 'regions/r1'), { creator: 'stranger-uid' }));
    await assertFails(updateDoc(doc(editorDb, 'regions/r1'), { target_manifest: 'urn:other' }));
    await assertFails(updateDoc(doc(editorDb, 'regions/r1'), {
      selector: { type: '3DSelector', value: [3, 3, 3] },
      researchProjectId: 'p1',
    }));
    // 削除は creator のみ
    await assertFails(deleteDoc(doc(strangerDb, 'regions/r1')));
    await assertSucceeds(deleteDoc(doc(editorDb, 'regions/r1')));
    // 作成プロジェクトの owner は他人の領域も削除できる。editor / viewer / 非メンバーは不可
    await assertSucceeds(
      setDoc(doc(editorDb, 'regions/r2'), {
        creator: 'editor-uid',
        researchProjectId: 'p1',
        createdAt: 0,
        target_manifest: 'urn:m',
        target_canvas: '',
        selector: { type: '3DSelector', value: [0, 0, 0] },
      })
    );
    await assertFails(deleteDoc(doc(viewerDb, 'regions/r2')));
    await assertFails(deleteDoc(doc(strangerDb, 'regions/r2')));
    await assertSucceeds(deleteDoc(doc(ownerDb, 'regions/r2')));
    // researchProjectId のない旧データは owner でも不可
    await assertSucceeds(
      setDoc(doc(editorDb, 'regions/r3'), {
        creator: 'editor-uid',
        createdAt: 0,
        target_manifest: 'urn:m',
        target_canvas: '',
        selector: { type: '3DSelector', value: [0, 0, 0] },
      })
    );
    await assertFails(deleteDoc(doc(ownerDb, 'regions/r3')));

    console.log('— tagVocabulary —');
    // editor 以上は語彙を書ける（タグ付与権限と一致）
    await assertSucceeds(
      setDoc(doc(editorDb, 'projects/p1/tagVocabulary/%E8%BA%AB%E5%88%86'), {
        key: '身分', values: ['武士'], updatedAt: 0,
      })
    );
    // viewer は書けない（語彙だけ汚せる状態を作らない）
    await assertFails(
      setDoc(doc(viewerDb2, 'projects/p1/tagVocabulary/forbidden'), {
        key: 'x', values: ['y'], updatedAt: 0,
      })
    );
    // 非メンバーは読めない（private プロジェクト）
    await assertFails(getDoc(doc(strangerDb, 'projects/p1/tagVocabulary/%E8%BA%AB%E5%88%86')));
    // メンバーは読める
    await assertSucceeds(getDoc(doc(editorDb, 'projects/p1/tagVocabulary/%E8%BA%AB%E5%88%86')));
    // 型チェック: values が list でなければ拒否
    await assertFails(
      setDoc(doc(editorDb, 'projects/p1/tagVocabulary/bad'), {
        key: 'k', values: 'not-a-list', updatedAt: 0,
      })
    );
    // 削除は owner のみ
    await assertFails(deleteDoc(doc(editorDb, 'projects/p1/tagVocabulary/%E8%BA%AB%E5%88%86')));
    await assertSucceeds(deleteDoc(doc(ownerDb, 'projects/p1/tagVocabulary/%E8%BA%AB%E5%88%86')));

    console.log('— manifest_metadata —');
    await assertSucceeds(setDoc(doc(editorDb, 'manifest_metadata/m1'), {
      manifest_url: 'urn:m', media: [], wikidata: [], bibliography: [],
    }));
    await assertFails(setDoc(doc(anonDb, 'manifest_metadata/m1'), {
      manifest_url: 'urn:m', media: [], wikidata: [], bibliography: [],
    }));

    console.log('All rule assertions passed.');
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
