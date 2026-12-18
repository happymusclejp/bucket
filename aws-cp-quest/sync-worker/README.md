# clf-quest-log (CLFクエストの学習ログ連携)

アプリから「その日のまとめ」を受け取り、Obsidian の `プロジェクト/CLFクエスト/01_CLFクエスト_学習ログ.md` に1日1行で書く Cloudflare Worker。

```mermaid
flowchart LR
  A[iPhone のアプリ] -- PUT /v1/days/日付 + トークン --> B[clf-quest-log Worker]
  B -- 保存 --> K[(KV)]
  C[Cron 30分おき] --> B
  B -- Service Binding --> P[obsidian-rag-proxy Worker]
  P -- Quick Tunnel --> M[Mac の obsidian-rag :8080]
  M --> V[(Vault)]
```

- アプリへはすぐ返す(KV に置くだけ)。Vault への書き込みは Cron がまとめて行うので、Mac が寝ていても取りこぼさない(起きたあとの Cron で書く)
- 同じ日の行は置き換え。何回送られても1日1行
- `X-Exclude-Private: 1` を付けて呼ぶので、`private/` には触れない
- `GET /v1/latest` で最新の連続日数を返す(あとで「連続◯日目」ウィジェットに使う)

## 鍵の扱い

- アプリのコードには鍵を入れない(公開リポジトリ・公開サイトなので)。連携コード `https://…workers.dev/#トークン` を、iPhone のアプリに一度だけ貼る。トークンはその端末の localStorage にだけ残る。`#` 以降は URL として送られないので、アクセスログにも残らない
- トークンで許されるのは「CLFクエストのまとめを書く・最新の連続日数を読む」だけ。受け付ける形は数字とドメイン番号に限っていて、自由な文章は書けない。漏れても最悪「ウソの学習記録が書かれる」まで
- Vault の MCP の秘密のパスは Worker の secret(`VAULT_MCP_PATH`)にだけ置く
- 漏れた・端末を替えたら `openssl rand -hex 32 | tee /dev/stderr | npx wrangler@4 secret put SYNC_TOKEN` で新しいトークンにして、アプリで連携コードを貼り直す

## セットアップ(初回)

Mac で、obsidian-rag と同じ Cloudflare アカウントにログインした状態で:

```bash
cd aws-cp-quest/sync-worker
./setup.sh
```

1. 学習ログのノートを作っておく(中身は `vault-note.md`)
2. 表示された連携コードを、iPhone のアプリ → ホーム下の「記録の連携(Obsidian)」に貼る

## テスト

`src/index.js` は外部ライブラリなしで動く。KV と obsidian-rag をダミーにしたテストで、順番どおりの挿入・同じ日の上書き・Mac が止まっていたときの持ち越しを確認している。
