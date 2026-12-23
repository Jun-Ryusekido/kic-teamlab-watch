# SESSION_NOTES (kic-teamlab-watch)
時刻の表記はJSTのみ(2026-12-23 に UTC と JST の混在を訂正)。

## 確定した内容
- **目的**: https://teamlabplanets.dmm.com/group/admission_date で「2027年3月」の開放を検知し、メールで1回だけ通知。自動予約・自動送信はしない。
- **ページの事実**: カレンダーは最初のHTMLに含まれる(JS/APIではない)。ログイン・Cookie不要。「次へ」矢印(`fn-calendarArrow-next`)はHTMLに常に存在し、JSが最後のページで隠す。3月が開いても2月と同じスライドに入り矢印は出ない(矢印が出るのは5か月以上)。
- **判定**: (a)「2027年3月」の文字 /(b)スライド3枚以上 /(c)既知の月に無い月が増えた。どれか1つで開放。
- **確認の間隔(日本時間の日付)**: 12/18-20=30分・12/21-25=10分・12/26以降=5分。`src/schedule.mjs` が枠の最初の起動だけ確認する。変更しない。
- **状態**: `state` ブランチの `state.json`(1コミット上書き)。確認の空白は `gapCount`・`longestGapMinutes`・`lastGapMinutes` に実測。
- **公開リポジトリ**: 宛先・ツアーリスト・文面は Secret `WATCH_CONFIG_JSON`。コード・履歴には無い。ログは `::add-mask::`・自前の `***`・スタックトレースなし・Resendのエラー本文なし。`selftest-log`(ダミー値)で実ログも確認済み。
- **メールが送れない間(仮対応)**: 3月を検知してメール送信に失敗した回だけ、ワークフローを失敗で終了(ログ `3月開放を検知。メール未送信`)。以降は失敗にせず、送信設定ができ次第、自動で1通だけ送る。12/25まではメールが使えず、検知時は失敗通知で知らせる。12/25にResendのDNSを追加する。
- **3月開放の通知(JUN指定)**: claude.ai側の毎時の定期タスクが通知する(私は未確認。JUNの説明による)。JUNに「Run workflow を押す」ことは案内しない。
- **定期実行の抜け(事実)**: schedule は約2.5日で16回(期待の約1割)・失敗0・起動されていない。12/21〜12/23 も数時間〜最長506分の空白が続く。実行者は Jun-Ryusekido。手動実行(`workflow_dispatch`)は約1〜15秒で動く。
- **自己再起動は採らない**: GitHubの追加利用規約(Actions)が、ソフトウェアプロジェクトと無関係な用途・サーバーに不釣り合いな負荷・常駐を禁じるため。cronの定期実行にもグレーな点は残る。
- **selftest-log**: 2026-12-23 10:01:28 JST に手動実行 → 10:01:40 に失敗で終了(想定どおり。ダミー値はログで `***`)。失敗通知メールが届くかは、JUNの受信箱でしか確認できない(実行時刻 10:01 JST)。

## 残タスク
1. **JUN**: 外部トリガー(cron-job.org)の設定を12/25までに行う(GitHubのfine-grained PAT〔Actions: Read and write・このリポジトリのみ〕→ 5分おきのPOSTで `watch.yml` の dispatches を呼ぶ)。設定後、`lastCheckedAt` が5〜10分おきに進むことを確認する。
2. **JUN**: 12/25に ResendのDNS(送信用サブドメイン)を追加し、`RESEND_API_KEY`・`MAIL_FROM` を登録 → `test-mail`(管理者宛てのみ・件名【テスト】)。
3. **JUN**: selftest-log(10:01 JST)の失敗通知メールが届いたか確認。Settings → Notifications → Actions の設定も確認。
4. **移行調査(Actionsを使わない構成: Cloudflare Workers Cron)は実施済み(2026-12-23・調べるだけ・コードは未作成)**。結論: 移植できる見込み。pure な `schedule/parse/detect/mail` は流用可。`config.mjs`・`run.mjs` が `node:fs` 等を読むので、核(`runOnce`)を切り出す必要がある。stateはKV(1キー)に置き換える。Freeで足りる見込み(cron 1本・KV書込288回/日<1,000)。未確認: Workers上での実測(CPU 10ms/回の枠・AbortSignal.timeout・KVの反映遅れ)、cronの遅延の実績。失敗通知(Actionsの赤い実行→GitHubメール)に相当する仕組みは、別途設計が必要。着手はJUNの判断待ち。
