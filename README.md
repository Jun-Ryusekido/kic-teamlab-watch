# kic-teamlab-watch

チームラボプラネッツ団体予約ページ(https://teamlabplanets.dmm.com/group/admission_date)で
**2027年3月が開放された**ことを検知して、メールで1回だけ通知する小さな監視プログラム。
自動予約・自動送信はしない(入力と送信は別の担当が行う)。Node 20以上・依存パッケージなし。

## 仕組み
- GitHub Actions(`.github/workflows/watch.yml`)が起動 → `src/run.mjs` が判定。
- **実行間隔**(日本時間の日付で切り替え): 12/18〜12/20=30分おき、12/21〜12/25=10分おき、12/26以降=5分おき。
  cron(UTC)を期間ごとに分けて、必要な回だけ起動する。さらに `src/schedule.mjs` が日本時間で「今回は確認する回か」を最終判断(確認しない回は何もせず終了)。
- **判定**(どれか1つでも成立で開放とみなす。メールに検知条件を書く):
  (a)「2027年3月」の文字がページに出現 / (b)「次へ」矢印が最後の月にも出る状態(カレンダーのスライドが3枚以上) /
  (c) 今までに見えた月の集合に無い月が増えた(4月など3月以外が先に開いても検知)。
- **状態**は `state` ブランチの `state.json`(1コミット・毎回上書き)。通知済み・見えた月・連続失敗回数などを保存。
- **壊れた時**: 取得失敗やカレンダーが読めない状態が6回連続 → 管理者宛て(設定の `adminRecipient`)だけに1回通知。
- **メールが送れない間(Resend未設定など)**: 開放を検知したのにメール送信に失敗した場合は、その回だけワークフローを「失敗」で終わらせ、ログに `3月開放を検知。メール未送信` と出す(GitHubの失敗通知メールで知らせるため。宛先・Secretsの値は出さない)。検知は `state` に記録し、以降の実行は失敗にしない。送信設定(`RESEND_API_KEY`・`MAIL_FROM`)ができたら、次の確認の枠で自動的に1通だけ送る。
- **通知後**: 定期実行を自動で止める(`gh workflow disable`)。監視期間(`config.json` の `stopAfter`、2027-03-31)を過ぎても止まる。

## ファイル
`config.example.json`(設定の見本・ダミー値)/ `src/config.mjs`(設定の読み込み) / `src/schedule.mjs`(間隔) / `src/parse.mjs`(解析) / `src/detect.mjs`(判定) /
`src/mail.mjs`(メール) / `src/run.mjs`(1回分の処理) / `tests/`(`npm test`)

## 必要な設定(リポジトリの Settings → Secrets and variables → Actions → **Secrets**)
このリポジトリは**公開**。宛先・ツアーのリスト・メール文面などの会社の情報は、コードにも履歴にも置かず、Secret に入れる。
| 名前 | 内容 |
|---|---|
| `RESEND_API_KEY` | Resend の API キー(送信権限のみ) |
| `MAIL_FROM` | 送信元。Resend でドメイン認証したアドレス(例 `名前 <watch@send.example.com>`) |
| `WATCH_CONFIG_JSON` | 宛先・件名・入力リストなどを1行にまとめた JSON(形は `config.example.json`)。**Variables ではなく Secrets** に入れる(Variables は公開ログに値が出るため) |

ローカル確認では、環境変数 `WATCH_CONFIG_FILE` にJSONファイルのパスを渡せる。

## 手動実行(Actions → teamlab-watch → Run workflow)
- `test-mail`: 通知メールのテスト。**宛先は管理者(`adminRecipient`)のみ**・件名の先頭に【テスト】。状態は変えない。
- `test-failure-mail`: 故障通知のテスト(同じく管理者のみ)。
- `check`: 通常の確認を今すぐ1回(間隔の枠に従う)。
- `selftest-log`: 公開ログの伏せ字の自己点検(ダミー値だけを使う)。

## ローカル確認
```bash
npm test
```

## 公開ログに会社の情報を出さない仕組み
- 設定(宛先・ツアーコード・文面・送信元)は、読み込んだ直後に `::add-mask::` で伏せ字にする(`src/config.mjs`)。
- 自前でも、ログに出す前に `***` へ置き換える。想定外の例外はスタックトレースを出さず、伏せ字にした1行だけ出す。
- Resend のエラー本文(宛先を含みうる)はログに出さず、HTTP状態とエラーの種類だけ出す。
- `state` ブランチの内容は、月のリスト・時刻・通知済みの印・連続失敗回数などの決まった項目だけ(`tests/leak.test.mjs` が確認)。
