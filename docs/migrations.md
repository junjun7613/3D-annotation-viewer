# マイグレーション履歴

| スクリプト | 内容 | 状態 |
|---|---|---|
| `migrate-regions.ts` | アノテーション → regions コレクション生成 | 実行済み（151件） |
| `migrate-added-comment.ts` | bibliography/wikidata/media に `addedComment: ""` 追加 | 実行済み（95件） |
| `migrate-object-annotations.ts` | manifest_metadata → test（isObjectLevel: true） | 実行済み（1件） |
| `migrate-tei-elements.ts` | tei_line_mappings → tei_element_mappings | 未実行 |
| `migrate-description-to-markdown.ts` | body.value: Editor.js JSON → Markdown 文字列 | 未実行 |
| `migrate-to-projects.ts` | creator ごとに Project を作成、test に `researchProjectId` 付与 | 実行済み（2026-06-07、154件） |
| `delete-empty-projects.ts` | 指定 email ユーザーが作成したアノテ 0 件プロジェクトを削除（`--dry-run`/`--yes` 対応） | 随時 |
| `backfill-region-project.ts` | regions に `researchProjectId` を付与（参照する最古のアノテ → 参照なしは同マニフェストのプロジェクトが一意ならそれ → `--orphan-pid=<pid> [--manifest=<url>]` で明示指定）。owner による領域削除のため | 2026-12-19 実行（194/197 件付与） |
| `backup-firestore.ts` | 全コレクションのスナップショットを `.firestore-backups/` に保存 | 随時 |

### 手作業でのデータ削除

- 2026-12-25: 作成者（`creator`）が空の領域 `6bb0d55c-ff53-4e4f-b7fb-bdfe8e99bd2c` とアノテーション `fkgqdW4thwferjCYbrF4`（「あああ」、NDL 1307825）を Admin SDK で削除。2D エディタ開発中（2026-04-26）に作成者なしで保存されたテストデータで、`migrate-regions.ts` が空の creator を写し、`migrate-to-projects.ts` でメンバー 0 人の「Orphan Annotations (legacy)」に入っていたため UI から削除できなかった。他に参照なし。削除前のバックアップは `.firestore-backups/backup-2026-12-25T06-58-08-046Z/`

## migrate-tei-elements.ts

```bash
npx tsx scripts/migrate-tei-elements.ts --dry-run
npx tsx scripts/migrate-tei-elements.ts
```

旧 `tei_line_mappings` / `annotationId` を `tei_element_mappings` の要素ベース構造に変換。

## migrate-description-to-markdown.ts

```bash
npx tsx scripts/migrate-description-to-markdown.ts --dry-run
npx tsx scripts/migrate-description-to-markdown.ts
```

旧データ（Editor.js JSON `{ blocks: [...] }`）を Markdown 文字列に一括変換。

| Editor.js ブロック | Markdown 変換 |
|---|---|
| `paragraph` | 段落そのまま（`<br>` は改行に） |
| `header` (level N) | `#` × N + テキスト |
| `list` (unordered) | `- ` 付きリスト |
| `list` (ordered) | `1. ` 付きリスト |

新形式（string）のみが残るため、コードに後方互換分岐は残していない。
