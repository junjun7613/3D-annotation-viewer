/**
 * 機能の表示切り替え。
 * false にした機能は UI の導線（リンク・ボタン）を出さない。ページ自体は URL 直打ちで開ける。
 */
export const FEATURES = {
  /** Textual（TEI）エディタ。現在は使っていないため非表示 */
  textualEditor: false,
} as const;
