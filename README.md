# 経路くらべ

ルーターやPCの設定変更前後で、どの宛先が増えたか、消えたか、どの経路が変わったかを確認できる無料のツールです。経路の表示順や経過時間が違っていても、宛先をそろえて比較できます。

**[v1.0.0 のZIPをダウンロード](https://github.com/oki710/keiro-kurabe/releases/download/v1.0.0/KeiroKurabe-1.0.0.zip)**　｜　[配布ページ・更新履歴](https://github.com/oki710/keiro-kurabe/releases)

ZIPを展開し、**KeiroKurabe.html** をブラウザーで開きます。インストールや管理者権限は不要です。ブラウザー内で処理し、入力データを外部に送信しません。

![経路くらべの画面例。7つの宛先のうち追加1件、削除1件、ネクストホップとメトリックの変更が各1件](preview.png)

## 使い方

1. 変更前と変更後の出力を左右に貼り付けます。ファイルの選択やドラッグ＆ドロップでも読み込めます。
2. **比較する** を押すと、追加・削除・変更のあった宛先がIPアドレス順に並びます。行を開くと変更前後の原文を確認できます。
3. 一致した宛先も見るには **すべて** を選びます。判定やキーワードで絞り込み、結果をCSVに保存できます。

手元にデータがないときは **サンプルで試す** を押してください。画面例と同じ架空の経路を比較できます。

## 入力できる主な形式

| 環境 | 出力例 |
| --- | --- |
| Cisco IOS / ASA | `show ip route`、`show ipv6 route`、`show route` |
| Cisco NX-OS | `show ip route` の ubest/mbest 形式 |
| FortiGate | `get router info routing-table all` |
| Junos | `show route` の標準形式 |
| Windows | 日本語・英語の `route print`、`Get-NetRoute` のCSV |
| Linux | `ip route`、`ip -6 route`、`route -n` |
| AWS CLI | VPC の `describe-route-tables`、Transit Gateway の `search-transit-gateway-routes` のJSON |
| 汎用 | 1行1宛先のCIDRリスト、空白区切りの経路、CSV、TSV |

テキストファイルはUTF-8、Shift_JIS、BOM付きUTF-16に対応します。CSVの例や詳細は画面右上の **使い方** にあります。

## 比較するときの注意

- IPv4・IPv6の宛先とテーブル名（VRFなど）ごとに比較します。機器間でテーブル名が異なると別の宛先として扱うため、比較前に表記をそろえてください。
- 同じ宛先に複数の経路がある場合は、重複と並び順を無視します。経路の一部が増減した場合は「変更」と判定します。
- ネクストホップ、インターフェース、プロトコル、AD・メトリック、状態を選択できます。宛先の増減だけを調べるには、比較項目のチェックをすべて外します。
- 機種やバージョンによって読み取れない行や未対応の属性があります。警告、経路数、原文を確認してください。比較結果だけで通信の到達性は判断できません。
- CSVには絞り込み後の全ページが含まれます。比較から外した項目も保存されます。機器名や実際の経路情報を公開の場に貼り付けないでください。

## 動作確認

Windows上のMicrosoft EdgeとGoogle Chromeで比較・ファイル読込・CSV保存を、Firefoxでサンプル比較・絞り込み・原文表示を確認しています。各機器の出力形式は主にサンプルデータで検証しています。

ソースから単一HTMLと配布用ZIPを作るには `python build.py`、比較処理のテストには `node --test test/engine.test.js` を実行します。配布版の利用にはPythonもNode.jsも不要です。

作者　oki710　｜　フリーソフト
