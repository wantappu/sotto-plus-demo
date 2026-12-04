// 在庫管理アプリ（02-inventory）の画面を、実際の Chrome で操作して確認する
// 実行: node check-inventory.js   （先に npm install が必要。パソコンに Chrome が入っていること）
const { chromium } = require("playwright-core");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

const APP = path.join(__dirname, "..", "02-inventory", "index.html");
// ふだんは手元のファイルを開く。公開したサイトを確かめるときは、APP_URL にそのURLを入れて実行する
// 例: APP_URL=https://example.github.io/demo/02-inventory/index.html node check-inventory.js
const APP_URL = process.env.APP_URL || pathToFileURL(APP).href;
const OUT = path.join(__dirname, "shots"); // 確認用のスクリーンショットの保存先
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
function check(label, ok) {
  console.log((ok ? "OK   " : "NG   ") + label);
  if (!ok) failed++;
}

async function openTab(page, view) {
  await page.click(`.tab[href="#${view}"]`);
  await page.waitForFunction((v) => !document.querySelector("#view-" + v).hidden, view);
}

async function stockOf(page, name) {
  return page.locator("#stock-body tr", { hasText: name }).locator("td.stock").textContent();
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  const dialogs = [];
  // 確認の画面（「よろしいですか？」）や警告は、出た文を覚えておいて、すべて「OK」を押す。
  // このあとの流れは、確認にいつも「OK」と答える前提で書いてある。
  page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });

  await page.goto(APP_URL, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);

  // --- 最初の表示（サンプルデータ） ---
  check("最初は在庫の画面", await page.locator("#view-stock").isVisible() && !(await page.locator("#view-in").isVisible()));
  check("サンプル在庫 55 / 15 / 0", (await stockOf(page, "ビタミンC")) === "55" && (await stockOf(page, "ミネラル")) === "15" && (await stockOf(page, "マルチビタミン")) === "0");
  const badges = await page.locator("#stock-body .badge").allTextContents();
  check("状態 " + badges.join("/"), badges.join("/") === "在庫あり/残りわずか/在庫なし");
  check("まとめ 3種類 / 70個 / 2種類", (await page.textContent("#summary-products")) === "3" && (await page.textContent("#summary-stock")) === "70" && (await page.textContent("#summary-alert")) === "2");
  const reserved = await page.locator("#stock-body tr td:nth-child(3)").allTextContents();
  check("出荷待ち " + reserved.join("/"), reserved.join("/") === "3/1/1");
  const leftAfter = await page.locator("#stock-body tr td:nth-child(4)").allTextContents();
  check("出荷後の残り " + leftAfter.join("/"), leftAfter.join("/") === "52/14/不足 1");
  check("在庫0で出荷待ち1は赤字", (await page.locator("#stock-body td.is-short").count()) === 1);
  check("タブの未出荷件数 = 3", (await page.textContent("#tab-orders-count")) === "3");
  check("お知らせは下のボタンのじゃまをしない", (await page.locator("#toast").evaluate((el) => getComputedStyle(el).pointerEvents)) === "none");
  await page.screenshot({ path: path.join(OUT, "inv-pc-stock.png"), fullPage: true });

  // --- タブ ---
  const tabNames = await page.locator(".tab").evaluateAll((els) => els.map((e) => e.firstChild.textContent));
  check("タブの名前 " + tabNames.join("｜"), tabNames.join("｜") === "在庫一覧｜入庫登録｜注文・出荷｜入出庫履歴｜商品管理");
  for (const view of ["in", "orders", "history", "products", "stock"]) {
    await openTab(page, view);
    const visible = await page.locator(".view:visible").evaluateAll((els) => els.map((e) => e.id));
    check(`タブ ${view} → ${visible}`, visible.length === 1 && visible[0] === "view-" + view);
  }
  await openTab(page, "history");
  await page.reload();
  check("再読み込みしても同じ画面", await page.locator("#view-history").isVisible());
  check("今いるタブに印", (await page.locator('.tab[aria-current="page"]').getAttribute("href")) === "#history");

  // --- 在庫一覧のボタン → 入庫登録 ---
  await openTab(page, "stock");
  check("在庫一覧の行に出庫ボタンはない", (await page.locator("#stock-body button").count()) === 3 && (await page.locator("#stock-body").getByRole("button", { name: "出庫" }).count()) === 0);
  await page.locator("#stock-body tr", { hasText: "マルチビタミン" }).getByRole("button", { name: "入庫を登録" }).click();
  check("入庫ボタン → 入庫登録の画面へ", await page.locator("#view-in").isVisible());
  check("商品が入っている", (await page.locator("#in-product option:checked").textContent()).includes("マルチビタミン"));
  check("現在の在庫ヒント", (await page.textContent("#in-stock-hint")) === "現在の在庫: 0 個");
  check("数量にカーソル", await page.evaluate(() => document.activeElement.id === "in-quantity"));
  check("入庫の画面に種類の選択はない", (await page.locator('#view-in input[type="radio"]').count()) === 0);

  // --- 入庫のエラー ---
  await page.click('#in-form button[type="submit"]');
  check("数量が空 → エラー", (await page.textContent("#in-quantity-error")).includes("1 以上"));
  await page.fill("#in-quantity", "1.5");
  await page.click('#in-form button[type="submit"]');
  check("小数 → エラー", (await page.textContent("#in-quantity-error")).includes("整数"));
  await page.screenshot({ path: path.join(OUT, "inv-pc-in-error.png"), fullPage: true });

  // --- 入庫を登録 ---
  await page.fill("#in-quantity", "30");
  await page.fill("#in-note", "テスト入庫");
  await page.click('#in-form button[type="submit"]');
  check("エラーが消える", (await page.textContent("#in-quantity-error")) === "");
  check("お知らせ: " + (await page.textContent("#toast")), (await page.textContent("#toast")).includes("マルチビタミン の入庫を 30 個"));
  check("ヒントが更新 30", (await page.textContent("#in-stock-hint")) === "現在の在庫: 30 個");
  const recentTop = await page.locator("#recent-body tr >> nth=0").textContent();
  check("さっきの入庫の先頭: " + recentTop, recentTop.includes("+30") && recentTop.includes("テスト入庫"));
  const recentTypes = await page.locator("#recent-body .badge").allTextContents();
  check("さっきの入庫は入庫だけ・5件まで (" + recentTypes.length + ")", recentTypes.length >= 1 && recentTypes.length <= 5 && recentTypes.every((t) => t === "入庫"));
  await page.reload();
  await openTab(page, "stock");
  check("入庫後・再読み込み後も 30（保存されている）", (await stockOf(page, "マルチビタミン")) === "30");
  check("状態が在庫ありに", (await page.locator("#stock-body tr", { hasText: "マルチビタミン" }).locator(".badge").textContent()) === "在庫あり");

  // --- 注文以外の出庫（注文・出荷の画面） ---
  await openTab(page, "orders");
  await page.selectOption("#out-product", { label: "そっと+ ミネラル（SP-002）" });
  check("出庫の在庫ヒント", (await page.textContent("#out-stock-hint")) === "現在の在庫: 15 個");
  await page.fill("#out-quantity", "16");
  await page.click('#out-form button[type="submit"]');
  check("在庫より多い出庫 → エラー", (await page.textContent("#out-quantity-error")).includes("在庫が足りません。（現在の在庫: 15）"));
  await page.fill("#out-quantity", "5");
  await page.fill("#out-note", "テスト出庫");
  await page.click('#out-form button[type="submit"]');
  check("出庫のお知らせ: " + (await page.textContent("#toast")), (await page.textContent("#toast")).includes("ミネラル の出庫を 5 個"));
  check("出庫のヒントが更新 10", (await page.textContent("#out-stock-hint")) === "現在の在庫: 10 個");
  await openTab(page, "stock");
  check("在庫 15 → 10", (await stockOf(page, "ミネラル")) === "10");

  // --- 取消（入出庫履歴の画面） ---
  await openTab(page, "history");
  await page.locator("#history-body tr", { hasText: "テスト出庫" }).getByRole("button", { name: "取消" }).click();
  check("取消の確認が出る", dialogs[dialogs.length - 1].includes("取り消します"));
  await openTab(page, "stock");
  check("取消で 10 → 15", (await stockOf(page, "ミネラル")) === "15");

  // --- 注文 ---
  await openTab(page, "orders");
  check("未出荷の注文 3件", (await page.locator(".order").count()) === 3);
  const orderNos = await page.locator(".order h3").allTextContents();
  check("未出荷は出荷する順（注文日の古い順）に並ぶ " + orderNos.join(" "), orderNos.join(" ") === "注文 #1001 注文 #1002 注文 #1003");
  await page.screenshot({ path: path.join(OUT, "inv-pc-orders.png"), fullPage: true });
  const o1 = page.locator(".order", { hasText: "#1001" });
  await o1.getByRole("button", { name: "出荷済みにする" }).click();
  check("出荷 → 未出荷一覧から消える", (await page.locator(".order").count()) === 2);
  check("タブの件数 2", (await page.textContent("#tab-orders-count")) === "2");
  await openTab(page, "stock");
  check("出荷で ビタミンC 55 → 53", (await stockOf(page, "ビタミンC")) === "53");
  await openTab(page, "history");
  const shipRow = page.locator("#history-body tr", { hasText: "注文 #1001 の出荷" });
  check("履歴に出荷の出庫が1件", (await shipRow.count()) === 1 && (await shipRow.textContent()).includes("−2"));
  check("出荷の記録に取消ボタンはない", (await shipRow.getByRole("button").count()) === 0);
  await openTab(page, "orders");
  await page.selectOption("#order-filter", "shipped");
  await page.locator(".order", { hasText: "#1001" }).locator(".order-more summary").click();
  await page.locator(".order", { hasText: "#1001" }).getByRole("button", { name: "出荷を取り消す" }).click();
  await page.selectOption("#order-filter", "pending");
  check("出荷取消 → 未出荷 3件", (await page.locator(".order").count()) === 3);
  // 出荷を取り消した注文は、必ず「要確認」になる（オンラインストアで確かめるまで、出荷し直せない）
  const unshipped = page.locator(".order", { hasText: "#1001" });
  check("取り消す前に、要確認になることを知らせる", dialogs[dialogs.length - 1].includes("要確認・出荷停止中"));
  check("出荷を取り消した注文は「要確認」になる", (await unshipped.locator(".badge", { hasText: "要確認・出荷停止中" }).count()) === 1 && (await unshipped.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await unshipped.locator(".order-problems").textContent()).includes("出荷を取り消した注文です"));
  check("止めている注文には、どこで解除するかが書いてある", (await unshipped.locator(".order-problems").textContent()).includes("「その他の操作」の「確認済みにして出荷可能に戻す」で解除できます") && dialogs[dialogs.length - 1].includes("確認済みにして出荷可能に戻す"));
  await unshipped.locator(".order-more summary").click();
  await unshipped.getByRole("button", { name: "確認済みにして出荷可能に戻す" }).click();
  check("確かめて解除すれば、出荷できる状態に戻る", await unshipped.getByRole("button", { name: "出荷済みにする" }).isEnabled());
  await openTab(page, "stock");
  check("在庫が 55 に戻る", (await stockOf(page, "ビタミンC")) === "55");

  // 在庫不足の注文
  await openTab(page, "orders");
  await page.selectOption("#out-product", { label: "そっと+ マルチビタミン（SP-003）" });
  await page.fill("#out-quantity", "30");
  await page.click('#out-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("出庫を 30 個"));
  const o3 = page.locator(".order", { hasText: "#1003" });
  check("在庫不足の理由が出る", (await o3.locator(".order-problems").textContent()).includes("在庫が足りません。（必要 1 / 在庫 0）"));
  check("出荷ボタンは押せない", await o3.getByRole("button", { name: "出荷済みにする" }).isDisabled());
  check("伝票ヒント: " + (await page.textContent("#export-yamato-hint")), (await page.textContent("#export-yamato-hint")).includes("2 件") && (await page.textContent("#export-yamato-hint")).includes("1 件は対象外"));
  await page.click("#sample-orders");
  check("サンプル注文の二重追加なし", (await page.textContent("#toast")).includes("すでに") && (await page.locator(".order").count()) === 3);
  check("「この注文を削除」は、開くまで見えない", !(await o3.getByRole("button", { name: "この注文を削除" }).isVisible()));
  await o3.locator(".order-more summary").click();
  await o3.getByRole("button", { name: "この注文を削除" }).click();
  check("注文を消せる", (await page.locator(".order").count()) === 2);

  // --- 注文CSVの取り込み ---
  const SAMPLE = path.join(__dirname, "..", "02-inventory", "sample", "shopify-orders-sample.csv");
  check("見本CSVへのリンク", (await page.locator('a[href="sample/shopify-orders-sample.csv"]').count()) === 1 && fs.existsSync(SAMPLE));
  await page.setInputFiles("#import-file", SAMPLE);
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 4);
  check("取り込み: " + (await page.textContent("#toast")), (await page.textContent("#toast")).includes("2 件の注文を取り込みました") && (await page.textContent("#toast")).includes("お知らせが 2 件あります"));
  const importResult = await page.textContent("#order-notice");
  check("取り込みの結果に、対象外の理由が出る", (await page.locator("#order-notice").isVisible()) && importResult.includes("追加 2 件") && importResult.includes("対象外 2 件") && importResult.includes("注文 #1006: 取り込みませんでした。オンラインストアでキャンセル") && importResult.includes("注文 #1007: 取り込みませんでした。オンラインストアで出荷済み"));
  const o4 = page.locator(".order", { hasText: "#1004" });
  check("お届け先の表示", (await o4.locator(".order-address").textContent()).includes("〒420-0000　静岡県静岡市葵区サンプル町4-4-4") && (await o4.locator(".order-address span").allTextContents()).includes("サンプルハイツ202") && (await o4.locator(".order-address").textContent()).includes("電話 090-0000-0004"));
  check("商品2行の注文", (await o4.locator(".order-items li").count()) === 2);
  check("在庫不足の注文は出荷不可", await o4.getByRole("button", { name: "出荷済みにする" }).isDisabled());
  await page.setInputFiles("#import-file", SAMPLE);
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("0 件"));
  check("二重取り込みしない: " + (await page.textContent("#toast")), (await page.textContent("#toast")).includes("取り込み済みの 2 件はスキップしました") && (await page.locator(".order").count()) === 4);
  const before = dialogs.length;
  await page.setInputFiles("#import-file", { name: "other.csv", mimeType: "text/csv", buffer: Buffer.from("商品コード,商品名\nA,B\n") });
  await page.waitForTimeout(300);
  check("別のCSVは断る", dialogs.length === before + 1 && dialogs[dialogs.length - 1].includes("Shopify の注文CSVではない"));

  // --- ヤマト伝票用データ ---
  check("伝票ヒント 3件 / 1件除外", (await page.textContent("#export-yamato-hint")).includes("3 件") && (await page.textContent("#export-yamato-hint")).includes("1 件は対象外"));
  const [dy] = await Promise.all([page.waitForEvent("download"), page.click("#export-yamato")]);
  const yBytes = fs.readFileSync(await dy.path());
  const yText = new TextDecoder("shift_jis", { fatal: true }).decode(yBytes);
  const yLines = yText.split("\r\n");
  check("伝票CSV: " + dy.suggestedFilename() + " / 見出し+3件", /^yamato-b2-\d{4}-\d{2}-\d{2}\.csv$/.test(dy.suggestedFilename()) && yLines.length === 5 && yLines[4] === "");
  check("全行 97 列", yLines.slice(0, 4).every((l) => l.split(",").length === 97));
  check("Shift_JIS で保存（UTF-8 ではない）", yBytes[0] === 0x82 && yBytes[1] === 0xa8); // 「お」
  const y1005 = yLines.find((l) => l.startsWith("1005,")).split(",");
  check("1005 の行: " + [y1005[8], y1005[10], y1005[11], y1005[15], y1005[17], y1005[27]].join(" | "),
    y1005[1] === "0" && /^\d{4}\/\d{2}\/\d{2}$/.test(y1005[4]) && y1005[8] === "03-0000-0005" && y1005[10] === "100-0000" && y1005[11] === "東京都千代田区サンプル町5-5-5" && y1005[15] === "見本 一郎" && y1005[17] === "様" && y1005[24] === "そっと+ 出荷センター" && y1005[27] === "健康食品（サプリメント）" && y1005[32] === "注文#1005");
  check("在庫不足の #1004 は含まれない", !yLines.some((l) => l.startsWith("1004,")));
  check("作成済みの印が付く", (await page.locator(".order .badge", { hasText: "伝票用データ作成済み" }).count()) === 3 && (await page.locator(".order .badge", { hasText: "伝票用データ未作成" }).count()) === 1);
  check("お知らせに契約番号の案内", (await page.textContent("#toast")).includes("3 件分") && (await page.textContent("#toast")).includes("ご請求先顧客コード") && (await page.textContent("#toast")).includes("発送元の設定"));

  // --- 発送元（注文・出荷の画面の下。ふだんは閉じている） ---
  check("発送元は最初は閉じている", !(await page.locator("#sender-form").isVisible()));
  await page.click("#sender-box > summary");
  check("見出しを押すと開く", await page.locator("#sender-form").isVisible());
  check("発送元の初期値", (await page.inputValue("#sender-name")) === "そっと+ 出荷センター");
  await page.fill("#sender-zip", "12345");
  await page.fill("#sender-phone", "でんわ");
  await page.fill("#sender-billing", "12-34");
  await page.click('#sender-form button[type="submit"]');
  check("発送元のエラー", (await page.textContent("#sender-zip-error")) !== "" && (await page.textContent("#sender-phone-error")) !== "" && (await page.textContent("#sender-billingCode-error")).includes("9〜12桁"));
  await page.fill("#sender-zip", "430-0000");
  await page.fill("#sender-phone", "053-000-0000");
  await page.fill("#sender-billing", "012345678901");
  await page.fill("#sender-fare", "01");
  await page.click('#sender-form button[type="submit"]');
  check("発送元を保存", (await page.textContent("#toast")).includes("発送元を保存しました"));
  await page.reload();
  await openTab(page, "orders");
  check("再読み込み後も残る", (await page.inputValue("#sender-zip")) === "430-0000" && (await page.inputValue("#sender-billing")) === "012345678901");
  // 同じ伝票を2回作らない: 作成済みの注文は対象にならない
  check("作成済みの注文は、もう対象にならない", (await page.locator("#export-yamato").isDisabled()) && (await page.textContent("#export-yamato-hint")).includes("伝票用データの作成対象: 0 件") && (await page.textContent("#export-yamato-hint")).includes("作成済み 3 件"));
  const o1005 = page.locator(".order", { hasText: "注文 #1005" });
  await o1005.locator(".order-more summary").click();
  await o1005.getByRole("button", { name: "伝票用データを作り直す" }).click();
  check("作り直すと、その注文だけ対象に戻る", (await page.textContent("#export-yamato-hint")).includes("伝票用データの作成対象: 1 件") && (await o1005.locator(".badge", { hasText: "伝票用データ未作成" }).count()) === 1);
  const [dy2] = await Promise.all([page.waitForEvent("download"), page.click("#export-yamato")]);
  const y2Lines = new TextDecoder("shift_jis").decode(fs.readFileSync(await dy2.path())).split("\r\n");
  check("作り直した1件だけが入る", y2Lines.length === 3 && y2Lines[1].startsWith("1005,"));
  const y2 = y2Lines[1].split(",");
  check("契約番号と新しい発送元が入る", y2[39] === "012345678901" && y2[41] === "01" && y2[21] === "430-0000" && y2[19] === "053-000-0000");

  // --- 商品管理：商品登録 ---
  await openTab(page, "products");
  await page.click('#product-form button[type="submit"]');
  check("空 → コードと名前にエラー", (await page.textContent("#product-code-error")) !== "" && (await page.textContent("#product-name-error")) !== "");
  await page.fill("#product-code", "sp-001");
  await page.fill("#product-name", "そっと+ ビタミンC");
  await page.click('#product-form button[type="submit"]');
  check("重複エラー", (await page.textContent("#product-code-error")).includes("すでに") && (await page.textContent("#product-name-error")).includes("すでに"));
  await page.fill("#product-code", "SP-004");
  await page.fill("#product-name", "<img src=x onerror=alert(1)>鉄");
  await page.fill("#product-initial", "12");
  await page.fill("#product-alert", "20");
  await page.click('#product-form button[type="submit"]');
  check("登録できた（商品一覧 4件）", (await page.locator("#product-body tr").count()) === 4);
  check("タグは文字のまま", (await page.locator("#product-body img").count()) === 0 && (await page.locator("#product-body").textContent()).includes("<img src=x"));
  check("フォームが初期値に戻る", (await page.inputValue("#product-code")) === "" && (await page.inputValue("#product-alert")) === "10");
  await openTab(page, "stock");
  check("初期在庫 12・残りわずか", (await stockOf(page, "鉄")) === "12" && (await page.locator("#stock-body tr", { hasText: "鉄" }).locator(".badge").textContent()) === "残りわずか");
  await openTab(page, "products");
  await page.locator("#product-body tr", { hasText: "鉄" }).getByRole("button", { name: "削除" }).click();
  check("商品を削除できる", (await page.locator("#product-body tr").count()) === 3);
  check("注文に入っている商品には削除ボタンを出さない", (await page.locator("#product-body").getByRole("button", { name: "削除" }).count()) === 0 && (await page.locator("#product-body tr", { hasText: "注文で使用中" }).count()) === 3);

  // --- CSV ---
  await openTab(page, "stock");
  const [d1] = await Promise.all([page.waitForEvent("download"), page.click("#csv-stock")]);
  const csv1 = fs.readFileSync(await d1.path(), "utf8");
  check("在庫CSV: " + d1.suggestedFilename(), /^zaiko-\d{4}-\d{2}-\d{2}\.csv$/.test(d1.suggestedFilename()) && csv1.charCodeAt(0) === 0xfeff && csv1.includes('"SP-001","そっと+ ビタミンC","150","95","55"'));
  await openTab(page, "history");
  const [d2] = await Promise.all([page.waitForEvent("download"), page.click("#csv-history")]);
  const csv2 = fs.readFileSync(await d2.path(), "utf8");
  check("履歴CSV", csv2.includes('"日付","種類","商品コード","商品名","数量","メモ"') && csv2.split("\r\n").length === 1 + (await page.evaluate(() => state.movements.length)));

  // --- リセット ---
  await openTab(page, "products");
  await page.click("#clear-all");
  await openTab(page, "stock");
  check("全消去 → 空の案内", (await page.locator("#stock-empty").isVisible()) && (await page.locator("#stock-body tr").count()) === 0);
  await page.screenshot({ path: path.join(OUT, "inv-pc-empty.png"), fullPage: true });
  await openTab(page, "products");
  await page.click("#reset-sample");
  await openTab(page, "stock");
  check("サンプルに戻る", (await stockOf(page, "ビタミンC")) === "55" && (await page.textContent("#tab-orders-count")) === "3");

  // ================= 使いやすさの見直しで足したもの =================

  // --- 手順のくわしい説明は、ふだんは閉じている ---
  await openTab(page, "orders");
  check("使い方は最初は閉じている", !(await page.locator('a[href="sample/shopify-orders-sample.csv"]').isVisible()) && (await page.locator("#import-button").isVisible()) && (await page.locator("#export-yamato").isVisible()));
  await page.click(".steps-help > summary");
  check("押すと開く", await page.locator('a[href="sample/shopify-orders-sample.csv"]').isVisible());
  await page.click(".steps-help > summary");

  // --- 商品の編集 ---
  await openTab(page, "products");
  await page.locator("#product-body tr", { hasText: "ミネラル" }).getByRole("button", { name: "編集" }).click();
  check("編集: フォームに今の値が入り、コードは変えられない", (await page.textContent("#product-form-title")) === "商品を編集する" && (await page.inputValue("#product-code")) === "SP-002" && (await page.locator("#product-code").isDisabled()) && (await page.inputValue("#product-name")) === "そっと+ ミネラル" && (await page.inputValue("#product-alert")) === "20" && !(await page.locator("#product-initial").isVisible()));
  await page.fill("#product-name", "そっと+ ビタミンC");
  await page.click("#product-submit");
  check("編集: ほかの商品と同じ名前はエラー", (await page.textContent("#product-name-error")).includes("すでに"));
  await page.fill("#product-name", "そっと+ ミネラル プラス");
  await page.fill("#product-alert", "10");
  await page.click("#product-submit");
  check("編集: 保存できる", (await page.textContent("#toast")).includes("そっと+ ミネラル プラス の変更を保存しました") && (await page.textContent("#product-form-title")) === "商品を登録する" && !(await page.locator("#product-code").isDisabled()) && (await page.locator("#product-initial").isVisible()));
  await openTab(page, "stock");
  const edited = page.locator("#stock-body tr", { hasText: "SP-002" });
  check("編集: 名前と発注の目安が在庫一覧に反映（在庫15 > 目安10 → 在庫あり）", (await edited.textContent()).includes("そっと+ ミネラル プラス") && (await edited.locator(".badge").textContent()) === "在庫あり" && (await stockOf(page, "SP-002")) === "15");
  await openTab(page, "products");
  await page.locator("#product-body tr", { hasText: "ビタミンC" }).getByRole("button", { name: "編集" }).click();
  await page.click("#product-cancel");
  check("編集: やめると登録用に戻る", (await page.textContent("#product-form-title")) === "商品を登録する" && (await page.inputValue("#product-code")) === "" && !(await page.locator("#product-cancel").isVisible()));

  // --- 出荷済みの注文のお客様情報を消す ---
  await openTab(page, "orders");
  await page.locator(".order", { hasText: "#1001" }).getByRole("button", { name: "出荷済みにする" }).click();
  await page.selectOption("#order-filter", "shipped");
  const shipped = page.locator(".order", { hasText: "#1001" });
  check("出荷済みの行に名前と住所がある", (await shipped.locator(".order-address").textContent()).includes("見本 花子"));
  await shipped.locator(".order-more summary").click();
  await shipped.getByRole("button", { name: "顧客情報を削除" }).click();
  check("消す前に確認が出る", dialogs[dialogs.length - 1].includes("顧客情報（氏名・住所・電話番号）を削除します"));
  check("消したあとは「消去済み」と出て、名前・住所は残らない", (await shipped.locator(".order-address").textContent()) === "（顧客情報は削除済み）" && (await shipped.getByRole("button").count()) === 0);
  const leftover = await page.evaluate(() => localStorage.getItem(STORAGE_KEY));
  check("保存データからも消えている", !leftover.includes("見本 花子") && !leftover.includes("03-0000-0001") && leftover.includes("#1001"));
  await openTab(page, "history");
  check("出庫の記録は残っている", (await page.locator("#history-body tr", { hasText: "注文 #1001 の出荷" }).count()) === 1);
  await openTab(page, "orders");
  await page.selectOption("#order-filter", "pending");
  await openTab(page, "products");
  await page.click("#reset-sample");

  // ================= データの整合性（見直しで追加した確認） =================

  // --- 保存できなかった操作は記録しない（画面を保存済みの内容に戻す） ---
  const breakSave = (p) => p.evaluate(() => {
    window.__setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { throw new Error("保存できない状態のまね"); };
    document.querySelector("#toast").textContent = "";
  });
  const fixSave = (p) => p.evaluate(() => { Storage.prototype.setItem = window.__setItem; });
  const savedStockOf = (p, index) => p.evaluate((i) => { const d = loadState(localStorage); return getTotals(d, d.products[i].id).stock; }, index);
  const submitIn = (p) => p.click('#in-form button[type="submit"]');

  await openTab(page, "in");
  await page.selectOption("#in-product", { label: "そっと+ ビタミンC（SP-001）" });
  await breakSave(page);
  await page.fill("#in-quantity", "1");
  await submitIn(page);
  check("保存失敗 → 理由が出たままになる", (await page.locator("#save-warning").isVisible()) && (await page.textContent("#save-warning-text")).includes("保存できなかったため、今の操作は保存されていません"));
  check("保存失敗 → 「記録しました」と出さない", !(await page.textContent("#toast")).includes("登録しました"));
  check("保存失敗 → 画面も保存済みも 55 のまま", (await page.textContent("#in-stock-hint")) === "現在の在庫: 55 個" && (await savedStockOf(page, 0)) === 55);
  check("保存失敗 → 入力した数量は残る", (await page.inputValue("#in-quantity")) === "1");

  // --- 保存できないあいだに、別のタブが入庫する（見直しで指摘された組み合わせ） ---
  const page2 = await context.newPage();
  page2.on("pageerror", (e) => problems.push("page2: " + String(e)));
  await page2.goto(APP_URL + "#in", { waitUntil: "networkidle" });
  await page2.selectOption("#in-product", { label: "そっと+ ビタミンC（SP-001）" });
  await page2.fill("#in-quantity", "2");
  await submitIn(page2);
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("別のタブ"), null, { timeout: 5000 });
  check("別のタブの入庫 2 個が、開いたままのタブに反映される（57）", (await page.textContent("#in-stock-hint")) === "現在の在庫: 57 個");
  await fixSave(page);
  await submitIn(page);
  check("もう一度押すと記録できて、両方の入庫が残る（58）", (await page.textContent("#in-stock-hint")) === "現在の在庫: 58 個" && (await savedStockOf(page, 0)) === 58 && !(await page.locator("#save-warning").isVisible()) && (await page.textContent("#toast")).includes("入庫を 1 個"));
  await page2.waitForFunction(() => document.querySelector("#toast").textContent.includes("別のタブ"), null, { timeout: 5000 });
  await page2.click('.tab[href="#stock"]');
  check("もう一方のタブも 58 になる", (await stockOf(page2, "ビタミンC")) === "58");
  await page2.close();

  // --- 別のタブの保存に気づく前に操作した場合（知らせが届く前のまね） ---
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
    data.movements.push({ id: data.nextId++, productId: data.products[1].id, type: "in", quantity: 7, date: today(), note: "別のタブのまね" });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); // 同じタブからの保存では、知らせ（storage）は届かない
  });
  await page.fill("#in-quantity", "1");
  await submitIn(page);
  check("先に保存されていたら記録せず、最新の内容を読み込む", (await page.textContent("#save-warning-text")).includes("別のタブで先に変更された") && (await page.textContent("#in-stock-hint")) === "現在の在庫: 58 個" && (await savedStockOf(page, 1)) === 22);
  await submitIn(page);
  check("もう一度押せば記録できる（59 / 22）", (await savedStockOf(page, 0)) === 59 && (await savedStockOf(page, 1)) === 22 && !(await page.locator("#save-warning").isVisible()));

  // --- 在庫は古い注文から割り当てる（在庫5個に、4個の注文が2件） ---
  await openTab(page, "products");
  await page.click("#clear-all");
  await page.fill("#product-code", "T-1");
  await page.fill("#product-name", "テスト品");
  await page.fill("#product-initial", "5");
  await page.fill("#product-alert", "0");
  await page.click('#product-form button[type="submit"]');
  const csvHead = "Name,Created at,Financial Status,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const csvRow = (no, date, qty) => `${no},${date} 10:00:00 +0900,paid,unfulfilled,${qty},テスト品,T-1,見本 太郎,100-0000,JP-13,千代田区,サンプル町1-1-1,03-0000-0000\n`;
  const upload = (text) => page.setInputFiles("#import-file", { name: "orders.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
  await openTab(page, "orders");
  await upload(csvHead + csvRow("#B", "2026-12-02", 4) + csvRow("#A", "2026-12-01", 4));
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 2);
  const rowA = page.locator(".order", { hasText: "注文 #A" });
  const rowB = page.locator(".order", { hasText: "注文 #B" });
  check("古い注文 #A は出荷できる", await rowA.getByRole("button", { name: "出荷済みにする" }).isEnabled());
  check("新しい注文 #B は在庫の取り合いで出荷できない", (await rowB.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await rowB.locator(".order-problems").textContent()).includes("必要 4 / 在庫 5 のうち、先の注文への引当分を除いた残り 1"));
  check("伝票の対象は 1 件だけ", (await page.textContent("#export-yamato-hint")).includes("伝票用データの作成対象: 1 件") && (await page.textContent("#export-yamato-hint")).includes("1 件は対象外"));
  const [dy3] = await Promise.all([page.waitForEvent("download"), page.click("#export-yamato")]);
  const y3 = new TextDecoder("shift_jis").decode(fs.readFileSync(await dy3.path())).split("\r\n");
  check("伝票CSVに入るのは #A だけ", y3.length === 3 && y3[1].startsWith("A,") && y3[2] === "");
  check("#A に作成済みの印", (await rowA.locator(".badge", { hasText: "伝票用データ作成済み" }).count()) === 1);

  // --- 内容が変わった注文、読めない行のある注文 ---
  await upload(csvHead + csvRow("#A", "2026-12-01", 2) + csvRow("#C", "2026-12-03", "abc") + csvRow("#D", "2026-12-03", 1) + csvRow("#D", "2026-12-03", "1.5"));
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  const result2 = await page.textContent("#order-notice");
  check("変わった注文は更新して知らせる", result2.includes("内容を更新 1 件") && result2.includes("注文 #A: 取り込み済みの内容と異なっていた") && (await rowA.locator(".order-items").textContent()).includes("× 2"));
  check("更新した注文は、伝票用データ未作成に戻る", (await rowA.locator(".badge", { hasText: "伝票用データ未作成" }).count()) === 1);
  check("数量が読めない注文は取り込まず、理由を出す", result2.includes("注文 #C: 取り込みませんでした。") && result2.includes("「abc」") && (await page.locator(".order", { hasText: "注文 #C" }).count()) === 0);
  check("2商品のうち1行が読めない注文は、注文ごと取り込まない", result2.includes("注文 #D: 取り込みませんでした。") && result2.includes("「1.5」") && (await page.locator(".order").count()) === 2);
  await page.screenshot({ path: path.join(OUT, "inv-pc-import-result.png"), fullPage: true });
  await page.click("#order-notice-close");
  check("結果は「閉じる」で消える", !(await page.locator("#order-notice").isVisible()));

  // --- Excel で保存し直した（Shift_JIS の）CSVも、文字化けせずに読める ---
  const sjisCsv = await page.evaluate((text) => Array.from(encodeShiftJis(text).bytes), csvHead + csvRow("#S", "2026-12-03", 1));
  await page.setInputFiles("#import-file", { name: "excel.csv", mimeType: "text/csv", buffer: Buffer.from(sjisCsv) });
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 3);
  check("Shift_JIS のCSVも文字化けしない", (await page.locator(".order", { hasText: "注文 #S" }).locator(".order-address").textContent()).includes("見本 太郎 様〒100-0000　東京都千代田区サンプル町1-1-1"));

  // --- 注文に入っている商品は削除できない ---
  await openTab(page, "products");
  check("注文に入っている商品は削除できない", (await page.locator("#product-body").getByRole("button", { name: "削除" }).count()) === 0 && (await page.locator("#product-body").textContent()).includes("注文で使用中"));
  await page.click("#reset-sample");
  await openTab(page, "stock");
  check("最後にサンプルへ戻す", (await stockOf(page, "ビタミンC")) === "55");

  // ================= 2回目の見直しで追加した確認 =================
  const head2 = "Name,Created at,Financial Status,Fulfillment Status,Fulfilled at,Cancelled at,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const row2 = (no, qty, name, sku, status, fulfilledAt, cancelledAt) => `${no},2026-12-02 10:00:00 +0900,paid,${status},${fulfilledAt},${cancelledAt},${qty},${name},${sku},見本 太郎,100-0000,JP-13,千代田区,サンプル町1-1-1,03-0000-0000\n`;
  const waitResult = () => page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  const order1001 = page.locator(".order", { hasText: "注文 #1001" });
  const order1002 = page.locator(".order", { hasText: "注文 #1002" });

  // --- 「サンプルの注文を入れる」は、今ある注文を上書きしない ---
  await openTab(page, "orders");
  await upload(head2 + row2("#1001", 10, "そっと+ ビタミンC", "SP-001", "unfulfilled", "", ""));
  await waitResult();
  check("CSVの再取り込みでは数量が 10 に変わる", (await order1001.locator(".order-items").textContent()).includes("× 10"));
  await page.click("#order-notice-close");
  await page.click("#sample-orders");
  check("サンプルを入れても 10 のまま（上書きしない）", (await page.textContent("#toast")).includes("すでに追加されています") && (await order1001.locator(".order-items").textContent()).includes("× 10"));

  // --- 取り込んだあとでキャンセル・出荷済みになった注文は、出荷を止める ---
  await upload(head2 + row2("#1001", 10, "そっと+ ビタミンC", "SP-001", "unfulfilled", "", "2026-12-03 09:00:00 +0900") + row2("#1002", 1, "そっと+ ビタミンC", "SP-001", "fulfilled", "2026-12-03 09:00:00 +0900", ""));
  await waitResult();
  const result3 = await page.textContent("#order-notice");
  check("結果に「出荷を停止しました」と出る", result3.includes("注文 #1001: 取り込みませんでした。オンラインストアでキャンセル") && result3.includes("出荷を停止しました") && result3.includes("注文 #1002"));
  check("キャンセルされた注文は「要確認」になり、出荷できない", (await order1001.locator(".badge", { hasText: "要確認" }).count()) === 1 && (await order1001.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await order1001.locator(".order-problems").textContent()).includes("出荷を停止しています。オンラインストアでキャンセル"));
  check("出荷済みと分かった注文も止まる", await order1002.getByRole("button", { name: "出荷済みにする" }).isDisabled());
  check("伝票の対象にも入らない", (await page.locator("#export-yamato").isDisabled()) && (await page.textContent("#export-yamato-hint")).includes("伝票用データの作成対象: 0 件"));
  await page.click("#order-notice-close");
  await page.reload();
  await openTab(page, "orders");
  check("お知らせを閉じて再読み込みしても、止めたまま", (await order1001.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await order1002.locator(".badge", { hasText: "要確認" }).count()) === 1);
  await page.screenshot({ path: path.join(OUT, "inv-pc-hold.png"), fullPage: true });
  await openTab(page, "stock");
  const reservedHeld = await page.locator("#stock-body tr td:nth-child(3)").allTextContents();
  check("止めた注文は出荷待ちに数えない " + reservedHeld.join("/"), reservedHeld.join("/") === "0/0/1");
  await openTab(page, "orders");
  await order1002.locator(".order-more summary").click();
  await order1002.getByRole("button", { name: "確認済みにして出荷可能に戻す" }).click();
  check("解除の前に理由を見せて確認する", dialogs[dialogs.length - 1].includes("オンラインストアで出荷済みになっています"));
  check("人が確かめて解除すれば、出荷できる", (await order1002.getByRole("button", { name: "出荷済みにする" }).isEnabled()) && (await order1002.locator(".badge", { hasText: "要確認" }).count()) === 0);

  // --- 保存データを読めないとき、サンプルで上書きしない ---
  await page.evaluate(() => localStorage.setItem(STORAGE_KEY, "{こわれたデータ"));
  await page.reload();
  await openTab(page, "stock");
  const rawAfterLoad = await page.evaluate(() => localStorage.getItem(STORAGE_KEY));
  check("読めないときは案内を出し、元のデータを残す", (await page.locator("#load-error").isVisible()) && rawAfterLoad === "{こわれたデータ" && (await page.locator("#stock-body tr").count()) === 0);
  await openTab(page, "products");
  await page.fill("#product-code", "X-1");
  await page.fill("#product-name", "読めないあいだの登録");
  await page.click("#product-submit");
  check("選ぶまでは何も保存しない", (await page.textContent("#save-warning-text")).includes("読み込めていないため") && (await page.evaluate(() => localStorage.getItem(STORAGE_KEY))) === "{こわれたデータ" && (await page.locator("#product-body tr").count()) === 0);
  const [dBroken] = await Promise.all([page.waitForEvent("download"), page.click("#load-error-download")]);
  check("読めなかったデータをファイルに残せる: " + dBroken.suggestedFilename(), fs.readFileSync(await dBroken.path(), "utf8") === "{こわれたデータ");
  await page.screenshot({ path: path.join(OUT, "inv-pc-load-error.png"), fullPage: true });
  // 始め直そうとしたが保存できなかった場合: 守りを外さない（元のデータを、次の操作で上書きさせない）
  await breakSave(page);
  await page.click("#load-error-reset");
  check("始め直しの保存に失敗したら、案内を出したままにする", (await page.locator("#load-error").isVisible()) && (await page.locator("#save-warning").isVisible()) && (await page.evaluate(() => localStorage.getItem(STORAGE_KEY))) === "{こわれたデータ");
  await fixSave(page);
  await page.fill("#product-code", "X-2");
  await page.fill("#product-name", "守りが残っているかの確認");
  await page.click("#product-submit");
  check("そのあと保存できるようになっても、元のデータは上書きされない", (await page.evaluate(() => localStorage.getItem(STORAGE_KEY))) === "{こわれたデータ" && (await page.locator("#product-body tr").count()) === 0);
  await page.click("#load-error-reset");
  await openTab(page, "stock");
  check("自分で選んだときだけ、サンプルで始め直す", !(await page.locator("#load-error").isVisible()) && (await stockOf(page, "ビタミンC")) === "55" && (await page.evaluate(() => loadStateDetailed(localStorage).status)) === "ok");

  // ================= 3つ目のAIの見直しで追加した確認 =================
  // 状態は sample（#1001・#1002 は出荷できる、#1003 は在庫なし）
  const head3 = "Name,Created at,Financial Status,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const row3 = (no, pay, zip, address, phone) => `${no},2026/12/1 9:05,${pay},unfulfilled,1,そっと+ ビタミンC,SP-001,見本 三郎,${zip},JP-13,千代田区,${address},${phone}\n`;
  await openTab(page, "orders");
  await upload(head3 +
    row3("#G1", "paid", "〒１００ー００００", "サンプル町1-1-1", "０３ー００００ー０００１") +   // 全角の郵便番号・電話番号
    row3("#G2", "paid", "100-0002", "あ".repeat(40), "03-0000-0002") +                         // 住所が長すぎる
    row3("#G3", "pending", "100-0003", "サンプル町3-3-3", "03-0000-0003") +                    // 入金待ち
    row3("#G4", "refunded", "100-0004", "サンプル町4-4-4", "03-0000-0004"));                   // 返金済み
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 6);
  const g1 = page.locator(".order", { hasText: "注文 #G1" });
  const g3 = page.locator(".order", { hasText: "注文 #G3" });
  const g1Text = await g1.textContent();
  check("全角の郵便番号・電話番号は半角にそろう", g1Text.includes("〒100-0000") && g1Text.includes("電話 03-0000-0001"));
  check("Excel の形の注文日（2026/12/1）も読める", g1Text.includes("注文日 2026-12-01") && (await page.locator(".order h3 >> nth=0").textContent()) === "注文 #G1");
  const result4 = await page.textContent("#order-notice");
  check("返金済みは取り込まない", result4.includes("注文 #G4: 取り込みませんでした。オンラインストアで返金済み") && (await page.locator(".order", { hasText: "注文 #G4" }).count()) === 0);
  check("入金待ちは、取り込むが出荷を止める", result4.includes("注文 #G3: 出荷を停止しています。支払いの状態が「pending」") && (await g3.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await g3.locator(".badge", { hasText: "要確認" }).count()) === 1);
  await page.click("#order-notice-close");

  // 伝票: 住所が長すぎる注文だけを外して、ほかは作る
  check("伝票の対象は 4 件（#1001 #1002 #G1 #G2）", (await page.textContent("#export-yamato-hint")).includes("伝票用データの作成対象: 4 件"));
  const [dy4] = await Promise.all([page.waitForEvent("download"), page.click("#export-yamato")]);
  const y4 = new TextDecoder("shift_jis", { fatal: true }).decode(fs.readFileSync(await dy4.path())).split("\r\n");
  check("問題のある1件を外して、3件を保存", y4.length === 5 && y4.slice(1, 4).map((l) => l.split(",")[0]).join(" ") === "G1 1001 1002" && y4[1].split(",")[10] === "100-0000" && y4[1].split(",")[8] === "03-0000-0001");
  const result5 = await page.textContent("#order-notice");
  check("外した注文と理由を知らせる", result5.includes("3 件を保存 / 1 件は作成できませんでした") && result5.includes("注文 #G2: お届け先の住所が長すぎます"));
  check("外した注文は未作成のまま残る", (await page.locator(".order", { hasText: "注文 #G2" }).locator(".badge", { hasText: "伝票用データ未作成" }).count()) === 1 && (await g1.locator(".badge", { hasText: "伝票用データ作成済み" }).count()) === 1);
  await page.click("#order-notice-close");

  // 支払い済みになったCSVを取り込むと、出荷できるようになる
  await upload(head3 + row3("#G3", "paid", "100-0003", "サンプル町3-3-3", "03-0000-0003"));
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  check("支払い済みになったら、止めるのをやめる", (await page.textContent("#order-notice")).includes("注文 #G3: 支払いの状態を確認できたため、出荷できる状態に戻しました") && (await g3.getByRole("button", { name: "出荷済みにする" }).isEnabled()));
  await page.click("#order-notice-close");

  // 取り込み済みの注文の支払いの状態が、あとから「入金待ち」などに変わったら、出荷を止める
  const head4 = "Name,Created at,Financial Status,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const sample1002 = (pay) => head4 +
    `#1002,2026-12-03 09:00:00 +0900,${pay},unfulfilled,1,そっと+ ビタミンC,SP-001,見本 太郎,530-0000,JP-27,大阪市北区,サンプル町2-2-2,06-0000-0002\n` +
    `#1002,,,,1,そっと+ ミネラル,SP-002,,,,,,\n`;
  await upload(sample1002("partially_refunded"));
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  check("支払いの状態が変わった注文は、中身が同じでも止める", (await page.textContent("#order-notice")).includes("注文 #1002: 出荷を停止しています。支払いの状態が「partially_refunded」") && (await order1002.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await order1002.locator(".badge", { hasText: "要確認" }).count()) === 1);
  check("「取り込み済みで飛ばした」とは言わない", !(await page.textContent("#toast")).includes("スキップしました"));
  await page.click("#order-notice-close");
  await order1002.locator(".order-more summary").click();
  await order1002.getByRole("button", { name: "確認済みにして出荷可能に戻す" }).click();
  await upload(sample1002("partially_refunded"));
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("スキップしました"));
  check("人が確かめて解除したあとは、同じ状態のCSVで止め直さない", (await order1002.getByRole("button", { name: "出荷済みにする" }).isEnabled()) && !(await page.locator("#order-notice").isVisible()));

  // 出荷済みの注文が、あとからキャンセルと分かったとき
  await order1002.getByRole("button", { name: "出荷済みにする" }).click();
  await upload(head4 + `#1002,2026-12-03 09:00:00 +0900,refunded,unfulfilled,1,そっと+ ビタミンC,SP-001,見本 太郎,530-0000,JP-27,大阪市北区,サンプル町2-2-2,06-0000-0002\n`);
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  check("返金済みと分かったら「出荷済みです。確認してください」と知らせる", (await page.textContent("#order-notice")).includes("注文 #1002: 取り込みませんでした。オンラインストアで返金済み") && (await page.textContent("#order-notice")).includes("このアプリでは出荷済みになっています"));
  await page.click("#order-notice-close");
  await page.selectOption("#order-filter", "shipped");
  check("出荷済みの行にも、分かったことを出す", (await order1002.locator(".order-problems").textContent()).includes("出荷後に判明: オンラインストアで返金済み"));
  await order1002.locator(".order-more summary").click();
  await order1002.getByRole("button", { name: "出荷を取り消す" }).click();
  await page.selectOption("#order-filter", "pending");
  check("出荷を取り消すと、止めた状態に戻る（そのまま出荷し直せない）", (await order1002.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await order1002.locator(".order-problems").textContent()).includes("出荷を停止しています。オンラインストアで返金済み"));

  // 発送元: 伝票で使えない文字は、保存の前に分かる
  await page.click("#sender-box > summary");
  await page.fill("#sender-name", "そっと+ 髙橋倉庫");
  await page.click('#sender-form button[type="submit"]');
  check("発送元に伝票で使えない文字があれば、保存しない", (await page.textContent("#sender-name-error")).includes("伝票で使えない文字があります。（髙）") && (await page.evaluate(() => loadState(localStorage).sender.name)) === "そっと+ 出荷センター");
  await page.fill("#sender-name", "そっと+ 出荷センター");
  await page.fill("#sender-phone", "----------");
  await page.click('#sender-form button[type="submit"]');
  check("発送元の電話番号は、伝票と同じ基準で確かめる", (await page.textContent("#sender-phone-error")) !== "" && (await page.textContent("#sender-name-error")) === "");
  await page.fill("#sender-phone", "054-000-0000");
  await page.click('#sender-form button[type="submit"]');
  await page.click("#sender-box > summary");

  // 支払いの状態が authorized（枠を確保しただけ）・空のときも、そのままは出荷させない
  await upload(head3 + row3("#G5", "authorized", "100-0005", "サンプル町5-5-5", "03-0000-0005") + row3("#G6", "", "100-0006", "サンプル町6-6-6", "03-0000-0006"));
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  const g5 = page.locator(".order", { hasText: "注文 #G5" });
  const g6 = page.locator(".order", { hasText: "注文 #G6" });
  check("authorized は、取り込むが出荷を止める", (await g5.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await g5.locator(".order-problems").textContent()).includes("請求はまだ確定していない"));
  check("支払いの状態が空のときも止める", (await g6.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await g6.locator(".order-problems").textContent()).includes("支払い済みか確認できません"));
  await page.click("#order-notice-close");
  for (const row of [g5, g6]) { // あとの件数の確認に影響しないよう、消しておく
    await row.locator(".order-more summary").click();
    await row.getByRole("button", { name: "この注文を削除" }).click();
  }

  // 代金引換の注文: 未入金でも出荷できる。伝票用データ（発払い）には入らない
  const headCod = "Name,Created at,Financial Status,Fulfillment Status,Payment Method,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  await upload(headCod + "#G7,2026-12-01 08:00:00 +0900,pending,unfulfilled,Cash on Delivery (COD),1,そっと+ ビタミンC,SP-001,見本 四郎,100-0007,JP-13,千代田区,サンプル町7-7-7,03-0000-0007\n");
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 7);
  const g7 = page.locator(".order", { hasText: "注文 #G7" });
  check("代金引換は、未入金でも止めない", (await g7.getByRole("button", { name: "出荷済みにする" }).isEnabled()) && (await g7.locator(".badge", { hasText: "代金引換" }).count()) === 1 && (await g7.locator(".badge", { hasText: "要確認" }).count()) === 0);
  check("代金引換は伝票用データに入らないと知らせる", (await g7.locator(".order-note").textContent()).includes("コレクト") && (await page.textContent("#export-yamato-hint")).includes("代金引換 1 件"));
  const labelTargets = await page.evaluate(() => ordersReadyForLabel(state).map((o) => o.orderNo));
  check("伝票用データの対象に代金引換は入っていない " + JSON.stringify(labelTargets), !labelTargets.includes("#G7"));
  await g7.locator(".order-more summary").click();
  await g7.getByRole("button", { name: "この注文を削除" }).click();
  // 代金引換なのに、発送前に「支払い済み」になっている注文は、止めて確かめてもらう
  await upload(headCod + "#G8,2026-12-01 08:30:00 +0900,paid,unfulfilled,Cash on Delivery (COD),1,そっと+ ビタミンC,SP-001,見本 五郎,100-0008,JP-13,千代田区,サンプル町8-8-8,03-0000-0008\n");
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  const g8 = page.locator(".order", { hasText: "注文 #G8" });
  check("代金引換で発送前に支払い済みの注文は「要確認」で止める", (await g8.getByRole("button", { name: "出荷済みにする" }).isDisabled()) && (await g8.locator(".order-problems").textContent()).includes("発送前に「支払い済み」"));
  await page.click("#order-notice-close");
  await g8.locator(".order-more summary").click();
  await g8.getByRole("button", { name: "この注文を削除" }).click();

  // 別のタブが保存しても、書きかけの入力は消えない（商品の編集・発送元）
  await openTab(page, "products");
  await page.locator("#product-body tr", { hasText: "マルチビタミン" }).getByRole("button", { name: "編集" }).click();
  await page.fill("#product-name", "書きかけの商品名");
  await openTab(page, "orders");
  await page.click("#sender-box > summary");
  await page.fill("#sender-building", "書きかけの建物名");
  const page3 = await context.newPage();
  page3.on("pageerror", (e) => problems.push("page3: " + String(e)));
  await page3.goto(APP_URL + "#in", { waitUntil: "networkidle" });
  await page3.selectOption("#in-product", { label: "そっと+ ミネラル（SP-002）" });
  await page3.fill("#in-quantity", "1");
  await page3.click('#in-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("別のタブ"), null, { timeout: 5000 });
  await page3.close();
  check("別のタブが保存しても、発送元の書きかけは残る", (await page.inputValue("#sender-building")) === "書きかけの建物名");
  await page.fill("#sender-building", "");
  await page.click("#sender-box > summary");
  await openTab(page, "products");
  check("別のタブが保存しても、商品の編集の書きかけは残る", (await page.inputValue("#product-name")) === "書きかけの商品名" && (await page.textContent("#product-form-title")) === "商品を編集する" && (await page.inputValue("#product-code")) === "SP-003");
  await page.click("#product-cancel");
  await openTab(page, "orders");

  // 項目の途中に " があるCSV・" が閉じていないCSV
  const beforeAlerts = dialogs.length;
  await upload(head3 + row3("#Q1", "paid", "100-0005", 'サンプル町5-5-5 10"ビル', "03-0000-0005") + row3("#Q2", "paid", "100-0006", "サンプル町6-6-6", "03-0000-0006"));
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 8);
  check("項目の途中の \" で、後ろの行がこわれない", (await page.locator(".order", { hasText: "注文 #Q2" }).textContent()).includes("サンプル町6-6-6") && dialogs.length === beforeAlerts);
  await upload(head3 + '#Q3,2026/12/1 9:05,paid,unfulfilled,1,"そっと+ ビタミンC,SP-001\n' + row3("#Q4", "paid", "100-0007", "サンプル町7-7-7", "03-0000-0007"));
  await page.waitForTimeout(300);
  check("\" が閉じていないCSVは断る", dialogs.length === beforeAlerts + 1 && dialogs[dialogs.length - 1].includes("形式が崩れています") && (await page.locator(".order").count()) === 8);

  // 商品の編集中は、関係のない説明を出さない
  await openTab(page, "products");
  await page.locator("#product-body tr", { hasText: "ミネラル" }).getByRole("button", { name: "編集" }).click();
  check("編集中は「最初の在庫数」の説明を出さない", !(await page.locator("#product-initial-hint").isVisible()));
  await page.click("#product-cancel");
  check("登録に戻ると説明が出る", await page.locator("#product-initial-hint").isVisible());

  // 日付が変わったあと（開きっぱなし）でも、今日の日付を選べる
  await page.evaluate(() => {
    for (const id of ["#in-date", "#out-date"]) {
      const el = document.querySelector(id);
      el.max = "2026-01-01";   // きのうまでの「今日」のまま、というまね
      el.value = "2026-01-01";
    }
  });
  await openTab(page, "in");
  const todayText = await page.evaluate(() => today());
  check("画面を切り替えると、日付の上限が今日になる", (await page.getAttribute("#in-date", "max")) === todayText && (await page.inputValue("#in-date")) === todayText && (await page.getAttribute("#out-date", "max")) === todayText);

  await openTab(page, "products");
  await page.click("#reset-sample");

  // --- 提出前の最後の見直し（12/4）で見つかった点 ---
  await openTab(page, "orders");
  const headF = "Name,Created at,Financial Status,Fulfillment Status,Payment Method,Cancelled at,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const rowF = (pay, method, cancelled) => `#F1,2026-12-02 09:00:00 +0900,${pay},unfulfilled,${method},${cancelled},1,そっと+ ミネラル,SP-002,見本 六郎,100-0009,JP-13,千代田区,サンプル町9-9-9 901,03-0000-0009\n`;
  const f1 = page.locator(".order", { hasText: "注文 #F1" });
  const f1Data = () => page.evaluate(() => state.orders.find((o) => o.orderNo === "#F1"));
  const waitNotice = () => page.waitForFunction(() => !document.querySelector("#order-notice").hidden);

  // 住所の番地と部屋番号のあいだの空白を取って、つなげてしまわない
  await upload(headF + rowF("paid", "Credit Card", ""));
  await page.waitForFunction(() => document.querySelectorAll(".order").length === 4);
  const labelAddress = await page.evaluate(() => buildYamatoRows(state.orders.filter((o) => o.orderNo === "#F1"), state.sender, today()).rows[1][11]);
  check("伝票用データで、番地と部屋番号をつなげない (" + labelAddress + ")", labelAddress === "東京都千代田区サンプル町9-9-9-901");

  // 伝票用データを作ったあとで、支払い方法が代金引換に変わった注文
  page.once("download", () => {});
  await page.click("#export-yamato");
  await page.waitForFunction(() => state.orders.find((o) => o.orderNo === "#F1").labelExportedAt !== "");
  await page.click("#order-notice-close").catch(() => {});
  await upload(headF + rowF("pending", "Cash on Delivery (COD)", ""));
  await waitNotice();
  const noticeCod = await page.textContent("#order-notice");
  check("代金引換に変わったら、前の伝票用データを使わないよう知らせる", noticeCod.includes("注文 #F1: 支払い方法が代金引換に変わりました") && noticeCod.includes("使用しないでください") && !(await page.textContent("#toast")).includes("スキップしました"));
  check("代金引換に変わったら、作成済みの印を消す", (await f1Data()).labelExportedAt === "" && (await f1.locator(".badge", { hasText: "代金引換" }).count()) === 1);
  await page.click("#order-notice-close");

  // 代金引換で「支払い済み」になっていて止まった注文が、未入金に直ったとき
  await upload(headF + rowF("paid", "Cash on Delivery (COD)", ""));
  await page.waitForFunction(() => state.orders.find((o) => o.orderNo === "#F1").hold !== "");
  await page.click("#order-notice-close");
  await upload(headF + rowF("pending", "Cash on Delivery (COD)", ""));
  await page.waitForFunction(() => state.orders.find((o) => o.orderNo === "#F1").hold === "");
  const noticeBack = await page.textContent("#order-notice");
  check("止めるのをやめたときに「支払い済みになった」とは書かない", noticeBack.includes("注文 #F1: 支払いの状態を確認できたため、出荷できる状態に戻しました") && !noticeBack.includes("支払い済みになったため"));
  await page.click("#order-notice-close");

  // 代金引換ではなくなったが、未入金で止まる注文には、「伝票用データの対象になります」と言い切らない
  await upload(headF + rowF("pending", "Credit Card", ""));
  await page.waitForFunction(() => state.orders.find((o) => o.orderNo === "#F1").hold !== "");
  const noticePay = await page.textContent("#order-notice");
  check("支払いだけが変わった注文も、取り込みの結果に数える", noticePay.includes("支払いのみ変更 1 件"));
  check("止まっている注文には「解除したあとで対象になる」と知らせる", noticePay.includes("支払い方法が代金引換ではなくなりました。出荷を停止しているため、解除したあとで"));
  await page.click("#order-notice-close");
  await upload(headF + rowF("pending", "Cash on Delivery (COD)", ""));
  await page.waitForFunction(() => state.orders.find((o) => o.orderNo === "#F1").hold === "");
  await page.click("#order-notice-close");

  // 顧客情報を削除した出荷済みの注文が、あとでキャンセルと分かったとき
  await f1.getByRole("button", { name: "出荷済みにする" }).click();
  await page.selectOption("#order-filter", "shipped");
  await f1.locator(".order-more summary").click();
  await f1.getByRole("button", { name: "顧客情報を削除" }).click();
  await upload(headF + rowF("pending", "Cash on Delivery (COD)", "2026-12-03 10:00:00 +0900"));
  await waitNotice();
  await page.click("#order-notice-close");
  await page.selectOption("#order-filter", "shipped");
  check("顧客情報を削除した注文にも「出荷後に判明」を出す", (await f1.locator(".order-problems").textContent()).includes("出荷後に判明: オンラインストアでキャンセルされています") && (await f1.getByRole("button", { name: "出荷を取り消す" }).count()) === 0);

  // このアプリでもオンラインストアでも出荷済みの注文は、取り込むたびに知らせない
  await page.selectOption("#order-filter", "pending");
  await page.locator(".order", { hasText: "注文 #1001" }).getByRole("button", { name: "出荷済みにする" }).click();
  await upload("Name,Created at,Financial Status,Fulfillment Status,Fulfilled at,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name\n#1001,2026-12-03 09:00:00 +0900,paid,fulfilled,2026-12-04 10:00:00 +0900,2,そっと+ ビタミンC,SP-001,見本 花子\n");
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("0 件の注文を取り込みました"));
  check("どちらも出荷済みの注文は、お知らせに出さない", !(await page.textContent("#toast")).includes("お知らせが") && !(await page.locator("#order-notice").isVisible()));

  // 建物名は、住所と行を分けて出す
  await page.selectOption("#order-filter", "shipped");
  const addressLines = await page.locator(".order", { hasText: "注文 #1001" }).locator(".order-address span").allTextContents();
  check("建物名は住所と別の行 " + JSON.stringify(addressLines), addressLines.includes("サンプルマンション101") && addressLines.some((line) => line.endsWith("サンプル町1-1-1")));

  // 入庫でエラーを出したあと、在庫一覧の「入庫を登録」から入り直すと、前のエラー表示は消えている
  await openTab(page, "in");
  await page.fill("#in-quantity", "");
  await page.click('#in-form button[type="submit"]');
  const errorBefore = await page.textContent("#in-quantity-error");
  await openTab(page, "stock");
  await page.locator("#stock-body tr", { hasText: "ミネラル" }).getByRole("button", { name: "入庫を登録" }).click();
  check("「入庫を登録」から入り直すと、前のエラー表示が消えている", errorBefore !== "" && (await page.textContent("#in-quantity-error")) === "" && (await page.getAttribute("#in-quantity", "aria-invalid")) === "false");

  // こわれた保存データ（お届け先の項目が欠けている）でも、伝票用データの作成で止まらない
  await openTab(page, "orders");
  await page.selectOption("#order-filter", "pending");
  await page.evaluate(() => {
    const order = state.orders.find((o) => o.orderNo === "#1002");
    delete order.customer.phone;
    delete order.customer.name;
    order.labelExportedAt = ""; // 上の確認で「作成済み」になっているので、もう一度対象にする
    commit();
  });
  check("項目が欠けていても「undefined」と出さない", !(await page.locator(".order", { hasText: "注文 #1002" }).textContent()).includes("undefined"));
  await page.click("#export-yamato");
  await page.waitForFunction(() => !document.querySelector("#order-notice").hidden);
  const noticeBroken = await page.textContent("#order-notice");
  check("欠けた項目は「空です」と理由を出して、その注文だけ外す", noticeBroken.includes("注文 #1002: お届け先の電話番号が空です") && noticeBroken.includes("お届け先の名前が空です") && !noticeBroken.includes("undefined"));
  await page.click("#order-notice-close");

  await openTab(page, "products");
  await page.click("#reset-sample");


  // --- スマホ幅 ---
  await page.setViewportSize({ width: 390, height: 780 });
  for (const view of ["stock", "in", "orders", "history", "products"]) {
    await openTab(page, view);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`[sp] ${view} 横はみ出しなし (${overflow}px)`, overflow <= 0);
    if (view === "orders") check("[sp] 「注文の一覧へ進む」が出る", await page.locator("#jump-orders").isVisible());
    if (view === "history") {
      // スマホでも、数量と取消ボタンが画面の中に見える（横スクロールの先に隠れない）
      const qty = await page.locator("#history-body td.num >> nth=0").boundingBox();
      const cancel = await page.locator("#history-body").getByRole("button", { name: "取消" }).first().boundingBox();
      check("[sp] 履歴の数量と取消が画面の中にある", qty.x >= 0 && qty.x + qty.width <= 390 && cancel.x >= 0 && cancel.x + cancel.width <= 390);
      check("[sp] 履歴は商品名が先頭に出る", (await page.locator("#history-body tr >> nth=0").locator("td.movement-product").evaluate((el) => getComputedStyle(el).order)) === "-1");
    }
    await page.screenshot({ path: path.join(OUT, `inv-sp-${view}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const view of ["stock", "in", "orders", "history", "products"]) {
    await openTab(page, view);
    await page.screenshot({ path: path.join(OUT, `inv-pc-${view}.png`), fullPage: true });
  }

  // 読み込んでよいもの・送ってよい先の指定（CSP）が入っていること。
  // 指定に反する読み込みがあれば、ブラウザがエラーを出すので、下の「画面のエラーなし」で分かる。
  const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', "content");
  check("外部への送信を禁止する指定がある", csp.includes("connect-src 'none'") && csp.includes("form-action 'none'") && csp.includes("script-src 'self'"));

  // 最初から最後まで（スマホ幅の確認もふくめて）、画面でエラーが出ていないこと
  check("画面のエラーなし " + JSON.stringify(problems), problems.length === 0);

  await browser.close();
  console.log(failed === 0 ? "すべて成功" : failed + " 件 NG");
  process.exitCode = failed === 0 ? 0 : 1;
})();
