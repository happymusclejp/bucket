# coach-log(コーチアプリの日報連携)

コーチアプリから「その日の報告」を受け取り、Obsidian の `プロジェクト/甘やかさないコーチ/01_コーチ日報.md` に1日1行で書く Cloudflare Worker。
CLFクエストの `clf-quest-log` と同じ作り(KV に置いて即返し、Cron が30分おきに obsidian-rag-proxy 経由で Vault に書く)。

- 送るのは記号と数字だけ(種目 P/U/L/W、状態、CLFの問題数、体重、連続回数)。自由な文章は受け付けない
- `GET /v1/public` だけは鍵なしで読める。返すのは「最新の日付・連続回数・その日にやったか・次の種目の記号」だけで、体重は出さない(ウィジェット用)
- 鍵(トークン)はコードに入れない。連携コード `https://…workers.dev/#トークン` をアプリに一度だけ貼る

## セットアップ(初回)

Mac で、obsidian-rag と同じ Cloudflare アカウントにログインした状態で:

```bash
cd coach/sync-worker
./setup.sh
```

1. 日報のノートを作っておく(中身は `vault-note.md`)
2. 表示された連携コードを、コーチアプリの「記録」タブ →「Vaultへの書き出し」に貼る

## テスト

```bash
npm test
```

KV と obsidian-rag をダミーにして、鍵のチェック、鍵なしの公開読み取り、日付順の挿入、同じ日の上書き、Mac が止まっていたときの持ち越しを確かめる。
