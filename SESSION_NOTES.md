# SESSION_NOTES (kic-teamlab-watch)

## 状態(2026-12-18)
- 実装・テスト完了(`npm test` 37件)。GitHub への push・Secrets 登録・Resend ドメイン認証は、JUN の作業待ち(README と作業報告を参照)。
- 実ページ(2026-12-18)で確認: カレンダーは最初のHTMLに含まれる(JS/APIではない)。ログイン・Cookie不要。月は2026-12/2027-01/2027-02、スライド(fn-calendarSliderSet)2枚(12・1月 / 2月)。
- **「次へ」矢印(`fn-calendarArrow-next`)はHTMLに常に存在**し、JS(groupAdmission.min.js)が「ページ数=ceil(月数/2)の最後のページ」で隠す。よって矢印の有無そのものでは判定できない。3月が開いても(2月と同じスライドに入るため)矢印は出ない。矢印が最後の月にも出るのは5か月以上(スライド3枚以上)。判定(b)はこれを使う。判定の本命は(a)文字と(c)月の増加。
- 日の種類のクラス: available(営業時間確定)・undecided(未定)・noStock/soldOut(売り切れ)・close(休館)。

## 残タスク
1. JUN: リポジトリ作成後の push、Secrets(RESEND_API_KEY, MAIL_FROM)、Resend のドメイン認証、`test-mail` の手動実行で届くか確認。
2. 本番稼働後: Actions の実行履歴で、実際の起動間隔・失敗がないかを数日見る。
3. 課金: 非公開リポジトリは Actions の無料枠(Free: 月$12≒Linux 2,000分)を、5分おきでは使い切る(月約8,600分)。プランの確認が必要(作業報告を参照)。

## 公開リポジトリ化(2026-12-18)
- 5分おきの課金を避けるため公開にする方針(JUN了承)。宛先・ツアーリスト・メール文面は Secret `WATCH_CONFIG_JSON` へ移した。コード・履歴には無い(`config.example.json` とテストはダミー値)。
- 公開ログに会社の情報を出さない: Variables は `env:` 表示でログに出るので Secret を使う。テストモードのログにも宛先を出さない。
