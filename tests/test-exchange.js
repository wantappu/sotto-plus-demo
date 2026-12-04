// CSVの取り込み・書き出し（02-inventory/js/exchange.js）と、注文まわりのテスト
// 実行: node test-exchange.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "02-inventory");

const s = require(path.join(dir, "js/store.js"));
Object.assign(globalThis, s); // ブラウザと同じように、store.js の関数をどこからでも使えるようにする
const x = require(path.join(dir, "js/exchange.js"));

let count = 0;
function test(name, fn) { fn(); count++; console.log("OK   " + name); }

test("CSVの読み取り", () => {
  assert.deepStrictEqual(x.parseCsv('a,b\r\n1,"x,y"\n"改\n行","q""q"\n\n,\n'), [["a", "b"], ["1", "x,y"], ["改\n行", 'q"q']]);
  assert.deepStrictEqual(x.parseCsv("﻿a,b\n1,2"), [["a", "b"], ["1", "2"]]);
  assert.deepStrictEqual(x.parseCsv("a,,c\r\n"), [["a", "", "c"]]);
  assert.deepStrictEqual(x.parseCsv(""), []);
  // 自分で書き出した CSV を読み戻せる
  const rows = [["名前", "メモ"], ['a,"b"', "改\n行"], ["x", ""]];
  assert.deepStrictEqual(x.parseCsv(s.toCsv(rows)), rows);
});

test("文字コード: UTF-8 でも Shift_JIS でも読める", () => {
  const text = "Name,Shipping Name\n#1,見本 太郎（株）\n";
  assert.strictEqual(x.decodeCsvBytes(new TextEncoder().encode(text)), text);
  const sjis = x.encodeShiftJis(text);
  assert.deepStrictEqual(sjis.bad, []);
  assert.strictEqual(x.decodeCsvBytes(sjis.bytes), text);   // Excel で保存し直したファイル
  assert.strictEqual(x.decodeCsvBytes(new TextEncoder().encode("a,b\n1,2")), "a,b\n1,2"); // 英数字だけ
  assert.strictEqual(x.decodeCsvBytes(new Uint8Array([0x81, 0xff, 0x00, 0xfd])), null);     // どちらでもない
});

test("都道府県・電話番号", () => {
  assert.strictEqual(x.PREFECTURES.length, 47);
  assert.strictEqual(x.prefectureFromCode("JP-01", ""), "北海道");
  assert.strictEqual(x.prefectureFromCode("JP-13", "Tokyo"), "東京都");
  assert.strictEqual(x.prefectureFromCode("JP-22", ""), "静岡県");
  assert.strictEqual(x.prefectureFromCode("JP-27", ""), "大阪府");
  assert.strictEqual(x.prefectureFromCode("JP-47", ""), "沖縄県");
  assert.strictEqual(x.prefectureFromCode("", "静岡県"), "静岡県");
  assert.strictEqual(x.prefectureFromCode("JP-48", "Shizuoka"), "");
  assert.strictEqual(x.normalizePhone("'+81 90-0000-0004"), "090-0000-0004");
  assert.strictEqual(x.normalizePhone("+81 090 0000 5678"), "090-0000-5678");
  assert.strictEqual(x.normalizePhone("03-0000-0005"), "03-0000-0005");
  assert.strictEqual(x.normalizePhone("(03) 0000 0005"), "03-0000-0005");
  assert.strictEqual(x.normalizePhone(""), "");
});

const sample = fs.readFileSync(path.join(dir, "sample/shopify-orders-sample.csv"), "utf8");

test("Shopify 注文CSVの取り込み（見本ファイル）", () => {
  const r = x.parseShopifyOrders(sample);
  assert.ok(r.ok);
  // #1006 はキャンセル、#1007 は オンラインストアで出荷済み
  assert.deepStrictEqual(r.excluded.map((e) => [e.orderNo, e.kind]), [["#1006", "cancelled"], ["#1007", "fulfilled"]]);
  assert.ok(r.excluded[1].reason.includes("出荷済み"));
  assert.deepStrictEqual(r.orders.map((o) => o.orderNo), ["#1004", "#1005"]);
  assert.deepStrictEqual(r.orders[0], {
    orderNo: "#1004", orderedAt: "2026-12-03", orderedTime: "09:12:45", hold: "", cod: false,
    customer: { name: "見本 さくら", zip: "420-0000", address: "静岡県静岡市葵区サンプル町4-4-4", building: "サンプルハイツ202", phone: "090-0000-0004" },
    items: [{ code: "SP-001", name: "そっと+ ビタミンC", quantity: 1 }, { code: "SP-003", name: "そっと+ マルチビタミン", quantity: 2 }],
  });
  assert.strictEqual(r.orders[1].customer.address, "東京都千代田区サンプル町5-5-5");
  assert.strictEqual(r.orders[1].items[0].quantity, 3);
  // BOM 付き・CRLF でも同じ結果
  const r2 = x.parseShopifyOrders("﻿" + sample.replace(/\n/g, "\r\n"));
  assert.deepStrictEqual(r2.orders, r.orders);
});

test("Shopify 取り込みのエラー・揺れ", () => {
  assert.ok(x.parseShopifyOrders("").error.includes("データがありません"));
  assert.ok(x.parseShopifyOrders("商品コード,商品名\nA,B").error.includes("Shopify の注文CSVではない"));
  // キャンセルだけ
  const onlyCancelled = x.parseShopifyOrders("Name,Lineitem quantity,Lineitem name,Cancelled at\n#1,1,a,2026-01-01");
  assert.ok(onlyCancelled.ok && onlyCancelled.orders.length === 0 && onlyCancelled.excluded[0].kind === "cancelled");
  // 列の順番がちがう・必要最小限の列だけ・都道府県入りの市区町村
  const r = x.parseShopifyOrders('Lineitem name,Shipping City,Name,Lineitem quantity,Shipping Province,Created at,Fulfillment Status,Financial Status\n"a, b",静岡県浜松市,#9,2,JP-22,bad-date,unfulfilled,paid\n');
  assert.ok(r.ok);
  assert.strictEqual(r.orders[0].customer.address, "静岡県浜松市");
  assert.strictEqual(r.orders[0].customer.name, "（名前なし）");
  assert.strictEqual(r.orders[0].items[0].name, "a, b");
  // 読めない注文日は "" のまま返し、取り込むときにその日の日付を入れる
  assert.strictEqual(r.orders[0].orderedAt, "");
  const stDate = s.createEmptyState();
  s.addOrders(stDate, r.orders, true);
  assert.strictEqual(stDate.orders[0].orderedAt, s.today());
  // あとで正しい日付のCSVを取り込むと、注文日が直る（在庫を割り当てる順番に使うため）
  const fixed = x.parseShopifyOrders('Lineitem name,Shipping City,Name,Lineitem quantity,Shipping Province,Created at,Fulfillment Status,Financial Status\n"a, b",静岡県浜松市,#9,2,JP-22,2026/11/1 9:00,unfulfilled,paid\n');
  s.addOrders(stDate, fixed.orders, true);
  assert.deepStrictEqual([stDate.orders[0].orderedAt, stDate.orders[0].orderedTime], ["2026-11-01", "09:00:00"]);
  // 読めない日付で取り込み直しても、正しい日付は消えない
  s.addOrders(stDate, r.orders, true);
  assert.strictEqual(stDate.orders[0].orderedAt, "2026-11-01");
  // 出荷の状態・支払いの状態の列がないCSVは、未出荷・支払い済みとは言い切れない
  const bare = x.parseShopifyOrders("Name,Lineitem quantity,Lineitem name\n#1,1,a\n");
  assert.ok(bare.ok && bare.orders.length === 0 && bare.excluded[0].reason.includes("出荷の状態（Fulfillment Status）が空"));
});

test("注文の追加・重複・出荷・取消", () => {
  const st = s.createSampleState();
  assert.strictEqual(st.orders.length, 3);
  const parsed = x.parseShopifyOrders(sample).orders;
  assert.deepStrictEqual(s.addOrders(st, parsed), { added: 2, skipped: 0, updated: [], changedShipped: [], released: [], heldForPayment: [], codChanged: [] });
  assert.deepStrictEqual(s.addOrders(st, parsed), { added: 0, skipped: 2, updated: [], changedShipped: [], released: [], heldForPayment: [], codChanged: [] }); // 二重取り込みしない
  const [p1, p2, p3] = st.products;
  assert.deepStrictEqual([p1, p2, p3].map((p) => s.getReserved(st, p.id)), [4, 4, 3]);

  const o1004 = st.orders.find((o) => o.orderNo === "#1004");
  // マルチビタミンは在庫 0 → 出荷できない
  assert.ok(s.checkOrder(st, o1004)[0].includes("在庫が足りません。（必要 2 / 在庫 0）"));
  const fail = s.shipOrder(st, o1004.id);
  assert.ok(!fail.ok && o1004.status === "pending");
  assert.strictEqual(s.getTotals(st, p1.id).stock, 55); // 失敗したら何も減らない

  s.addMovement(st, { productId: p3.id, type: "in", quantity: "10", date: s.today(), note: "" });
  const before = st.movements.length;
  assert.ok(s.shipOrder(st, o1004.id).ok);
  assert.strictEqual(o1004.status, "shipped");
  assert.strictEqual(o1004.shippedAt, s.today());
  assert.strictEqual(st.movements.length, before + 2);
  assert.deepStrictEqual([s.getTotals(st, p1.id).stock, s.getTotals(st, p3.id).stock], [54, 8]);
  assert.ok(!s.shipOrder(st, o1004.id).ok); // 二重に出荷できない
  assert.ok(!s.removeOrder(st, o1004.id).ok); // 出荷済みは消せない
  const shipMove = st.movements.find((m) => m.orderId === o1004.id);
  assert.ok(s.removeMovement(st, shipMove.id).error.includes("注文の出荷"));

  assert.ok(s.unshipOrder(st, o1004.id).ok);
  assert.deepStrictEqual([s.getTotals(st, p1.id).stock, s.getTotals(st, p3.id).stock], [55, 10]);
  assert.strictEqual(st.movements.length, before);
  assert.ok(s.removeOrder(st, o1004.id).ok);
  assert.strictEqual(st.orders.length, 4);

  // 登録のない商品コード、同じ商品が2行に分かれた注文
  s.addOrders(st, [{ orderNo: "#X", orderedAt: s.today(), customer: {}, items: [{ code: "ZZ", name: "なぞ", quantity: 1 }, { code: "", name: "コードなし", quantity: 1 }] }]);
  const probs = s.checkOrder(st, st.orders.find((o) => o.orderNo === "#X"));
  assert.ok(probs.length === 2 && probs[0].includes("登録されていません") && probs[1].includes("コード: なし"));
  s.addOrders(st, [{ orderNo: "#Y", orderedAt: s.today(), customer: {}, items: [{ code: "sp-002", name: "m", quantity: 10 }, { code: "SP-002", name: "m", quantity: 6 }] }]);
  assert.ok(s.checkOrder(st, st.orders.find((o) => o.orderNo === "#Y"))[0].includes("必要 16 / 在庫 15"));
});

test("出荷済み・読めない行のある注文は、理由を付けて対象外にする", () => {
  const head = "Name,Fulfillment Status,Fulfilled at,Lineitem quantity,Lineitem name,Lineitem sku,Lineitem fulfillment status,Cancelled at\n";
  const r = x.parseShopifyOrders(head +
    "#1,unfulfilled,,1,a,SP-001,pending,\n" +
    "#2,fulfilled,2026-12-01 10:00:00 +0900,1,a,SP-001,fulfilled,\n" +
    "#3,partial,,1,a,SP-001,fulfilled,\n#3,,,1,b,SP-002,pending,\n" +
    "#4,unfulfilled,,1,a,SP-001,pending,\n#4,,,abc,b,SP-002,pending,\n" +   // 2商品のうち片方の数量が読めない
    "#5,unfulfilled,,0,a,SP-001,pending,\n" +
    "#6,unfulfilled,,1000000,a,SP-001,pending,\n" +
    "#7,unfulfilled,,2,,SP-001,pending,\n" +
    "#8,なぞの状態,,1,a,SP-001,pending,\n" +
    "#9,unfulfilled,,1,a,SP-001,fulfilled,\n" +   // 注文は未出荷なのに、行は出荷済み
    "#10,,,1,a,SP-001,,\n" +
    "#11,pending,,1,a,SP-001,pending,\n");
  assert.ok(r.ok);
  assert.deepStrictEqual(r.orders.map((o) => o.orderNo), ["#1", "#11"]);
  const why = Object.fromEntries(r.excluded.map((e) => [e.orderNo, e]));
  assert.deepStrictEqual(Object.keys(why), ["#2", "#3", "#4", "#5", "#6", "#7", "#8", "#9", "#10"]);
  assert.ok(why["#10"].kind === "fulfilled" && why["#10"].reason.includes("空で、未出荷かどうかを判断できません")); // 出荷の状態が空
  assert.ok(why["#2"].kind === "fulfilled" && why["#2"].reason.includes("出荷済み"));
  assert.ok(why["#3"].kind === "fulfilled" && why["#3"].reason.includes("一部だけ"));
  // 片方の商品だけ取り込むことはしない。どの商品のどの値が読めないかを伝える
  assert.ok(why["#4"].kind === "invalid" && why["#4"].reason.includes("「b」") && why["#4"].reason.includes("「abc」"));
  assert.ok(why["#5"].kind === "invalid" && why["#6"].kind === "invalid" && why["#7"].reason.includes("商品名"));
  assert.ok(why["#8"].kind === "fulfilled" && why["#8"].reason.includes("判断できません"));
  assert.ok(why["#9"].reason.includes("一部だけ"));
});

test("取り込み済みの注文の内容が変わっていたとき", () => {
  const st = s.createEmptyState();
  s.addProduct(st, { code: "SP-001", name: "a", alertLevel: "0", initialStock: "10" });
  const order = (qty, zip) => ({ orderNo: "#1", orderedAt: "2026-12-01", customer: { name: "n", zip: zip }, items: [{ code: "SP-001", name: "a", quantity: qty }] });
  s.addOrders(st, [order(1, "100-0000")]);
  st.orders[0].labelExportedAt = "2026-12-02";
  // 未出荷 → 新しい内容に直し、伝票用データ作成済みの印を消す
  // サンプルの注文を入れるとき（上書きなし）は、中身がちがっていても触らない
  assert.deepStrictEqual(s.addOrders(st, [order(3, "200-0000")], false), { added: 0, skipped: 1, updated: [], changedShipped: [], released: [], heldForPayment: [], codChanged: [] });
  assert.deepStrictEqual(s.addOrders(st, [order(3, "200-0000")]), { added: 0, skipped: 1, updated: [], changedShipped: [], released: [], heldForPayment: [], codChanged: [] });
  assert.ok(st.orders[0].items[0].quantity === 1 && st.orders[0].labelExportedAt === "2026-12-02");
  // CSVの取り込み（上書きあり）
  assert.deepStrictEqual(s.addOrders(st, [order(3, "200-0000")], true), { added: 0, skipped: 0, updated: ["#1"], changedShipped: [], released: [], heldForPayment: [], codChanged: [] });
  assert.strictEqual(st.orders.length, 1);
  assert.strictEqual(st.orders[0].items[0].quantity, 3);
  assert.strictEqual(st.orders[0].customer.zip, "200-0000");
  assert.strictEqual(st.orders[0].labelExportedAt, "");
  // 出荷済み → 直さずに知らせる
  assert.ok(s.shipOrder(st, st.orders[0].id).ok);
  assert.deepStrictEqual(s.addOrders(st, [order(5, "200-0000")], true), { added: 0, skipped: 0, updated: [], changedShipped: ["#1"], released: [], heldForPayment: [], codChanged: [] });
  assert.strictEqual(st.orders[0].items[0].quantity, 3);
  assert.strictEqual(s.getTotals(st, st.products[0].id).stock, 7);
});

test("出荷済みの注文のお客様情報を消す", () => {
  const st = s.createSampleState();
  const o = st.orders.find((order) => order.orderNo === "#1001");
  assert.ok(!s.eraseCustomer(st, o.id).ok);            // 未出荷では消せない（まだ伝票に必要）
  assert.strictEqual(o.customer.name, "見本 花子");
  assert.ok(s.shipOrder(st, o.id).ok);
  const moves = st.movements.length;
  assert.ok(s.eraseCustomer(st, o.id).ok);
  assert.deepStrictEqual(o.customer, { name: "", zip: "", address: "", building: "", phone: "" });
  assert.ok(o.customerErased && o.status === "shipped" && o.items.length === 1 && o.shippedAt === s.today());
  assert.strictEqual(st.movements.length, moves);       // 出庫の記録は残る
  assert.ok(!JSON.stringify(st).includes("見本 花子") && !JSON.stringify(st).includes("03-0000-0001"));
  assert.ok(s.unshipOrder(st, o.id).error.includes("出荷を取り消せません"));
  assert.strictEqual(o.status, "shipped");
  // 同じ注文をもう一度取り込んでも、「内容が変わった」とは言わない
  assert.deepStrictEqual(s.addOrders(st, [s.createSampleOrders()[0]], true), { added: 0, skipped: 1, updated: [], changedShipped: [], released: [], heldForPayment: [], codChanged: [] });
});

test("取り込んだあとでキャンセル・出荷済みと分かった注文は、出荷を止める", () => {
  const st = s.createSampleState(); // #1001: ビタミンC×2、#1002: ビタミンC×1 + ミネラル×1、#1003: マルチビタミン×1
  const [p1, p2] = st.products;
  const byNo = (no) => st.orders.find((o) => o.orderNo === no);
  byNo("#1001").labelExportedAt = "2026-12-03";
  assert.deepStrictEqual([s.getReserved(st, p1.id), s.getReserved(st, p2.id)], [3, 1]);

  const held = s.holdExcludedOrders(st, [
    { orderNo: "#1001", kind: "cancelled", reason: "オンラインストアでキャンセルされています。" },
    { orderNo: "#1002", kind: "fulfilled", reason: "オンラインストアで出荷済みになっています。" },
    { orderNo: "#1003", kind: "invalid", reason: "数量が読めません。" },   // 読めない行は、止める理由にしない
    { orderNo: "#9999", kind: "cancelled", reason: "x" },                 // このアプリにない注文
  ]);
  assert.deepStrictEqual(held, ["#1001", "#1002"]);
  assert.ok(byNo("#1001").hold.includes("キャンセル") && byNo("#1001").labelExportedAt === "" && !byNo("#1003").hold);

  // 止めた注文は、出荷できず、伝票の対象にならず、出荷待ちにも数えない
  const checked = s.checkPendingOrders(st);
  assert.ok(checked[byNo("#1001").id][0].startsWith("出荷を停止しています。オンラインストアでキャンセル"));
  assert.ok(!s.shipOrder(st, byNo("#1001").id).ok && byNo("#1001").status === "pending");
  assert.strictEqual(s.getTotals(st, p1.id).stock, 55);
  assert.deepStrictEqual([s.getReserved(st, p1.id), s.getReserved(st, p2.id)], [0, 0]);

  // もう一度同じCSVを取り込んでも、止めたまま
  s.addOrders(st, [], true);
  assert.ok(byNo("#1001").hold !== "");

  // 人が確かめて解除すれば、出荷できる
  assert.ok(!s.releaseHold(st, byNo("#1003").id).ok);
  assert.ok(s.releaseHold(st, byNo("#1002").id).ok);
  assert.ok(s.shipOrder(st, byNo("#1002").id).ok);
  // 出荷済みの注文は、あとからキャンセルと分かっても止めない（知らせるだけ）
  assert.deepStrictEqual(s.holdExcludedOrders(st, [{ orderNo: "#1002", kind: "cancelled", reason: "x" }]), []);
});

test("在庫は古い注文から順に割り当てる", () => {
  const st = s.createEmptyState();
  s.addProduct(st, { code: "A", name: "a", alertLevel: "0", initialStock: "5" });
  s.addProduct(st, { code: "B", name: "b", alertLevel: "0", initialStock: "1" });
  const order = (no, date, items) => ({ orderNo: no, orderedAt: date, customer: {}, items: items.map(([code, quantity]) => ({ code, name: code.toLowerCase(), quantity })) });
  // 在庫5個に、4個の注文が2件。取り込んだ順ではなく、注文日の古い順に割り当てる
  s.addOrders(st, [order("#new", "2026-12-02", [["A", 4]]), order("#old", "2026-12-01", [["A", 4]])]);
  const byNo = (no) => st.orders.find((o) => o.orderNo === no);
  let checked = s.checkPendingOrders(st);
  assert.deepStrictEqual(checked[byNo("#old").id], []);
  assert.ok(checked[byNo("#new").id][0].includes("必要 4 / 在庫 5 のうち、先の注文への引当分を除いた残り 1"));
  assert.deepStrictEqual(s.checkOrder(st, byNo("#old")), []);
  assert.ok(!s.shipOrder(st, byNo("#new").id).ok);   // 割り当てのない注文は出荷できない
  assert.strictEqual(s.getTotals(st, st.products[0].id).stock, 5);

  // 商品が1つでも足りない注文には在庫を割り当てない → あとの注文が使える
  s.addOrders(st, [order("#mid", "2026-12-01", [["A", 1], ["B", 2]]), order("#last", "2026-12-03", [["A", 1]])]);
  checked = s.checkPendingOrders(st);
  assert.ok(checked[byNo("#mid").id].length === 1 && checked[byNo("#mid").id][0].includes("必要 2 / 在庫 1）"));
  assert.deepStrictEqual(checked[byNo("#last").id], []);

  // 古い注文を出荷すると、残りで次の注文を判定し直す
  assert.ok(s.shipOrder(st, byNo("#old").id).ok);
  checked = s.checkPendingOrders(st);
  assert.ok(checked[byNo("#new").id][0].includes("必要 4 / 在庫 1）"));
  assert.deepStrictEqual(checked[byNo("#last").id], []);
  assert.strictEqual(checked[byNo("#old").id], undefined); // 出荷済みは対象外
});

test("Shift_JIS への変換", () => {
  const dec = new TextDecoder("shift_jis");
  const text = "注文#1001,静岡県静岡市葵区サンプル町1-2-3 ﾔﾏﾄ ＡＢＣ（株）〒ー～\r\n";
  const r = x.encodeShiftJis(text);
  assert.deepStrictEqual(r.bad, []);
  assert.strictEqual(dec.decode(r.bytes), text);
  assert.deepStrictEqual(Array.from(x.encodeShiftJis("あA").bytes), [0x82, 0xa0, 0x41]);
  // 見た目が同じ別の文字
  assert.deepStrictEqual(Array.from(x.encodeShiftJis("〜").bytes), [0x81, 0x60]);
  // 伝票で使えない文字（機種依存文字・絵文字・拡張漢字）
  assert.deepStrictEqual(x.encodeShiftJis("①㈱Ⅳ㎜髙😀①").bad, ["①", "㈱", "Ⅳ", "㎜", "髙", "😀"]);
  // 見出しはすべて変換できる
  assert.deepStrictEqual(x.encodeShiftJis(x.YAMATO_COLUMNS.join(",")).bad, []);
  assert.ok(x.getSjisTable().size > 6800 && x.getSjisTable().size < 7200, String(x.getSjisTable().size));
});

test("ヤマト B2クラウド用データ", () => {
  assert.strictEqual(x.YAMATO_COLUMNS.length, 97);
  assert.strictEqual(x.YAMATO_COLUMNS[11], "お届け先住所");
  assert.strictEqual(x.YAMATO_COLUMNS[39], "ご請求先顧客コード");
  assert.strictEqual(x.YAMATO_COLUMNS[41], "運賃管理番号");
  assert.strictEqual(x.YAMATO_COLUMNS[96], "通知メールアドレス");

  const st = s.createSampleState();
  const sender = Object.assign(s.defaultSender(), { billingCode: "012345678901", fareNo: "01" });
  const built = x.buildYamatoRows(st.orders, sender, "2026-12-03");
  assert.ok(built.ok, JSON.stringify(built.errors));
  assert.strictEqual(built.rows.length, 4);
  assert.ok(built.rows.every((r) => r.length === 97));
  const row = built.rows[1];
  const at = (no) => row[no - 1];
  assert.deepStrictEqual([at(1), at(2), at(3), at(4), at(5)], ["1001", "0", "0", "", "2026/12/03"]);
  assert.deepStrictEqual([at(9), at(11), at(12), at(13), at(16), at(18)], ["03-0000-0001", "100-0000", "東京都千代田区サンプル町1-1-1", "サンプルマンション101", "見本 花子", "様"]);
  assert.deepStrictEqual([at(20), at(22), at(23), at(24), at(25)], ["054-000-0000", "420-0000", "静岡県静岡市葵区サンプル町1-2-3", "", "そっと+ 出荷センター"]);
  assert.deepStrictEqual([at(28), at(33), at(38), at(40), at(41), at(42)], ["健康食品（サプリメント）", "注文#1001", "1", "012345678901", "", "01"]);
  // 値を入れていない列はすべて空
  const filled = [1, 2, 3, 5, 9, 11, 12, 13, 16, 18, 20, 22, 23, 25, 28, 33, 38, 40, 42];
  assert.ok(row.every((v, i) => filled.includes(i + 1) ? v !== "" : v === ""));
  // カンマ・改行・" が入らない（そのままカンマでつなげる）
  assert.ok(built.rows.flat().every((v) => !/[,"\r\n]/.test(v)));
  // 公式の文字数制限におさまっている
  assert.ok(s.textWidth(at(28)) <= 50 && s.textWidth(at(33)) <= 44);
});

test("ヤマト用データのエラー", () => {
  const good = { orderNo: "#8", customer: { name: "見本 太郎", zip: "100-0000", address: "東京都千代田区サンプル町1-1-1", building: "", phone: "03-0000-0000" }, items: [] };
  const bad = { orderNo: "#9", customer: { name: "髙橋 ①", zip: "1234", address: "あ".repeat(33), building: 'a,b"c\nd', phone: "" }, items: [] };

  // 発送元に問題があるときは、1件も作れない
  const noSender = x.buildYamatoRows([good], Object.assign(s.defaultSender(), { name: "" }), "2026-12-03");
  assert.ok(!noSender.ok && noSender.errors.join("\n").includes("発送元の設定: 名前が空"));

  // 問題のある注文だけを外して、ほかの注文は作る
  const r = x.buildYamatoRows([bad, good], s.defaultSender(), "2026-12-03");
  assert.ok(r.ok);
  assert.deepStrictEqual(r.exported.map((o) => o.orderNo), ["#8"]);
  assert.strictEqual(r.rows.length, 2);
  assert.strictEqual(r.rows[1][0], "8");
  assert.strictEqual(r.skipped.length, 1);
  const all = r.skipped[0].errors.join("\n");
  for (const part of ["注文 #9: お届け先の電話番号が空", "郵便番号の形が正しくありません", "住所が長すぎます。（全角32文字まで）", "使えない文字があります。（髙 ①）"]) {
    assert.ok(all.includes(part), part + "\n" + all);
  }
  assert.strictEqual(x.cleanForYamato('a,b"c\nd'), "a b c d");
  assert.strictEqual(x.cleanAddressForYamato("東京都 千代田区　1-1"), "東京都千代田区1-1");
  // 数字と数字のあいだの空白は、取るとちがう住所になるので、ハイフンにする（番地と部屋番号をつなげない）
  assert.strictEqual(x.cleanAddressForYamato("サンプル町1-2-3 101"), "サンプル町1-2-3-101");
  assert.strictEqual(x.cleanAddressForYamato("サンプル町１丁目２　３ サンプルビル 5階"), "サンプル町１丁目２-３サンプルビル5階");

  // 注文番号から作る項目（お客様管理番号・記事）も、ほかの項目と同じようにチェックする
  const odd = (orderNo) => x.buildYamatoRows([Object.assign({}, good, { orderNo })], s.defaultSender(), "2026-12-03");
  const comma = odd('#1,2"3\n4');                       // カンマ・改行・" は列がずれる原因になる
  assert.ok(comma.ok && comma.rows[1].length === 97 && comma.rows[1][32] === "注文#1 2 3 4" && comma.rows[1][0] === "1234");
  assert.ok(odd("#①").skipped[0].errors[0].includes("記事（注文番号）に、伝票で使えない文字があります。（①）"));
  assert.ok(odd("#" + "あ".repeat(21)).skipped[0].errors.join("").includes("記事（注文番号）が長すぎます"));
  assert.ok(odd("#" + "9".repeat(51)).skipped[0].errors.join("").includes("半角英数字50文字まで"));

  // 電話番号: ハイフンだけ、桁が足りないものは通さない
  const phone = (value) => x.buildYamatoRows([Object.assign({}, good, { customer: Object.assign({}, good.customer, { phone: value }) })], s.defaultSender(), "2026-12-03").skipped.length;
  assert.deepStrictEqual(["---", "1", "03-0000-000", "03-0000-0000", "0300000000", "090-0000-0000", "090-0000-00000"].map(phone), [1, 1, 1, 0, 0, 0, 1]);
});

test("伝票用データ: 数式に見える値と、書きかえられた契約番号を入れない", () => {
  const order = (customer) => ({ orderNo: "#7", customer: Object.assign({ name: "見本 太郎", zip: "100-0000", address: "東京都千代田区サンプル町1-1-1", building: "", phone: "03-0000-0000" }, customer), items: [] });
  const build = (customer, sender) => x.buildYamatoRows([order(customer)], Object.assign(s.defaultSender(), sender), "2026-12-03");
  // お客様が名前や住所に入れた「=...」は、伝票用データに入れない（その注文だけ外す）
  for (const customer of [{ name: "=cmd|' /C calc'!A0" }, { address: "@SUM(1+1)" }, { building: "+HYPERLINK(1)" }, { name: "＝１＋１" }, { name: "-太郎" }]) {
    const r = build(customer, {});
    assert.ok(r.ok && r.exported.length === 0 && r.skipped[0].errors.join("").includes("数式として実行されるおそれ"), JSON.stringify(customer));
  }
  assert.strictEqual(build({ name: "山田 = 太郎" }, {}).exported.length, 1); // 途中にあるだけなら問題ない
  // 契約番号（保存データを書きかえられた場合）。形がおかしければ、1件も作らない
  assert.ok(!build({}, { billingCode: "1,=cmd\r\nX" }).ok);
  assert.ok(build({}, { billingCode: "1,=cmd\r\nX" }).errors.join("").includes("ご請求先顧客コード"));
  assert.ok(!build({}, { fareNo: "1,2" }).ok);
  const fine = build({}, { billingCode: "012345678901", fareNo: "01" });
  assert.ok(fine.ok && fine.rows[1].length === 97 && fine.rows[1][39] === "012345678901" && fine.rows[1][41] === "01");
});

test("伝票用データを作る対象を決める", () => {
  const st = s.createSampleState(); // #1001・#1002 は出荷できる。#1003 は在庫なし
  assert.deepStrictEqual(s.ordersReadyForLabel(st).map((o) => o.orderNo), ["#1001", "#1002"]);
  st.orders[0].labelExportedAt = "2026-12-03";                 // 作成済みは外す
  assert.deepStrictEqual(s.ordersReadyForLabel(st).map((o) => o.orderNo), ["#1002"]);
  st.orders[1].hold = "確認中";                                  // 止めている注文も外す
  assert.deepStrictEqual(s.ordersReadyForLabel(st), []);
});

test("全角の郵便番号・電話番号、Excel の日付をそろえる", () => {
  assert.strictEqual(x.toHalfWidth("ＡＢＣ１２３－（）　ｘ"), "ABC123-() x");
  assert.strictEqual(x.normalizeZip("〒４２０ー００００"), "420-0000");
  assert.strictEqual(x.normalizeZip("'420-0000"), "420-0000");
  assert.strictEqual(x.normalizeZip("420 0000"), "420-0000");
  assert.strictEqual(x.normalizeZip("４２０−００００"), "420-0000");
  assert.strictEqual(x.normalizeZip("4200000"), "420-0000");
  assert.strictEqual(x.normalizeZip("1234"), "1234");          // 直せないものはそのまま（伝票を作るときにエラーになる）
  assert.strictEqual(x.normalizePhone("０９０ー００００ー５６７８"), "090-0000-5678"); // 全角でも消えない
  assert.strictEqual(x.normalizePhone("０３（００００）５６７８"), "03-0000-5678");
  assert.strictEqual(x.parseOrderDate("2026-12-03 09:12:45 +0900"), "2026-12-03");
  assert.strictEqual(x.parseOrderDate("2026/12/3 9:12"), "2026-12-03");   // Excel で保存し直した形
  assert.strictEqual(x.parseOrderDate("2026/1/15"), "2026-01-15");
  assert.strictEqual(x.parseOrderDate("2026-02-30 10:00"), "");
  assert.strictEqual(x.parseOrderDate("bad-date"), "");
  // 取り込みでも使われている（注文日が今日に書きかわると、在庫を割り当てる順番がくずれる）
  const r = x.parseShopifyOrders("Name,Created at,Fulfillment Status,Lineitem quantity,Lineitem name,Shipping Zip,Shipping Phone\n#1,2026/1/5 9:12,unfulfilled,1,a,〒１００ー００００,０３ー００００ー０００１\n");
  assert.deepStrictEqual([r.orders[0].orderedAt, r.orders[0].customer.zip, r.orders[0].customer.phone], ["2026-01-05", "100-0000", "03-0000-0001"]);
});

test("CSV: 項目の途中の \" と、閉じていない \"", () => {
  // 項目の途中の " は、ただの文字。後ろの行を巻きこまない
  assert.deepStrictEqual(x.parseCsv('a,サイズ10"袋,c\n1,2,3\n'), [["a", 'サイズ10"袋', "c"], ["1", "2", "3"]]);
  assert.deepStrictEqual(x.parseCsv('a,"b,""c""",d\n'), [["a", 'b,"c"', "d"]]);
  assert.strictEqual(x.readCsv("a,b\n1,2\n").unclosedQuote, false);
  assert.strictEqual(x.readCsv('a,b\n"1,2\n3,4\n').unclosedQuote, true);
  const r = x.parseShopifyOrders('Name,Lineitem quantity,Lineitem name\n#1,1,"a\n#2,1,b\n');
  assert.ok(!r.ok && r.error.includes("形式が崩れています"));
});

test("支払いの状態: 返金済みは取り込まない、入金待ちは止めて取り込む", () => {
  const head = "Name,Financial Status,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku\n";
  const r = x.parseShopifyOrders(head +
    "#1,paid,unfulfilled,1,a,SP-001\n#2,refunded,unfulfilled,1,a,SP-001\n#3,voided,unfulfilled,1,a,SP-001\n" +
    "#4,pending,unfulfilled,1,a,SP-001\n#5,authorized,unfulfilled,1,a,SP-001\n#6,partially_refunded,unfulfilled,1,a,SP-001\n#7,,unfulfilled,1,a,SP-001\n");
  // そのまま出荷できるのは paid だけ。authorized・空・入金待ち・一部返金は、取り込むが出荷を止める
  assert.deepStrictEqual(r.orders.map((o) => [o.orderNo, o.hold !== ""]), [["#1", false], ["#4", true], ["#5", true], ["#6", true], ["#7", true]]);
  assert.ok(r.orders[2].hold.includes("「authorized」") && r.orders[2].hold.includes("請求はまだ確定していない"));
  assert.ok(r.orders[4].hold.includes("（Financial Status）が空"));
  assert.deepStrictEqual(r.excluded.map((e) => [e.orderNo, e.kind]), [["#2", "payment"], ["#3", "payment"]]);
  assert.ok(r.orders[1].hold.includes("「pending」") && r.excluded[0].reason.includes("返金済み"));

  // 入金待ちの注文は、取り込むが出荷できない。支払い済みになったCSVを取り込むと、出荷できるようになる
  const st = s.createSampleState();
  const order = (hold) => [{ orderNo: "#P", orderedAt: "2026-12-01", customer: { name: "n" }, items: [{ code: "SP-001", name: "a", quantity: 1 }], hold }];
  s.addOrders(st, order("支払いの状態が「pending」です。"), true);
  const o = st.orders.find((v) => v.orderNo === "#P");
  assert.ok(o.hold !== "" && o.holdKind === "payment" && !s.shipOrder(st, o.id).ok);
  assert.deepStrictEqual(s.addOrders(st, order("支払いの状態が「pending」です。"), true).released, []);
  assert.deepStrictEqual(s.addOrders(st, order(""), true).released, ["#P"]);
  assert.ok(o.hold === "" && s.shipOrder(st, o.id).ok);
  // キャンセルなどで止めた注文は、支払い済みのCSVを取り込んでも、勝手には解除しない
  const o1 = st.orders.find((v) => v.orderNo === "#1001");
  s.holdExcludedOrders(st, [{ orderNo: "#1001", kind: "payment", reason: "オンラインストアで返金済みになっています。" }]);
  assert.ok(o1.hold.includes("返金済み") && o1.holdKind === "store");
  assert.deepStrictEqual(s.addOrders(st, [s.createSampleOrders()[0]], true).released, []);
  assert.ok(o1.hold !== "");
});

test("取り込み済みの注文の支払いの状態が、あとから変わったとき", () => {
  const st = s.createSampleState();
  const order = (hold) => [{ orderNo: "#9001", orderedAt: "2026-12-01", orderedTime: "10:00:00", customer: { name: "n" }, items: [{ code: "SP-001", name: "a", quantity: 1 }], hold }];
  const pending = "支払いの状態が「pending」です。";
  const refunded = "支払いの状態が「partially_refunded」です。";
  s.addOrders(st, order(""), true);
  const o = st.orders.find((v) => v.orderNo === "#9001");
  assert.ok(o.hold === "" && s.checkOrder(st, o).length === 0);

  // 支払い済みだった注文が、確かめられない状態に変わった → 中身が同じでも、出荷を止める
  let r = s.addOrders(st, order(refunded), true);
  assert.deepStrictEqual([r.heldForPayment, r.skipped, r.updated], [["#9001"], 0, []]);
  assert.ok(o.hold === refunded && o.holdKind === "payment" && !s.shipOrder(st, o.id).ok);
  // 同じ状態でもう一度取り込んでも、変化なし
  r = s.addOrders(st, order(refunded), true);
  assert.deepStrictEqual([r.heldForPayment, r.skipped], [[], 1]);
  // 別の理由に変わったら、理由を新しくする
  assert.deepStrictEqual(s.addOrders(st, order(pending), true).heldForPayment, ["#9001"]);
  assert.strictEqual(o.hold, pending);

  // 人が確かめて解除（代金引換など）→ 同じ状態のCSVでは止め直さない。別の状態に変わったら、また止める
  assert.ok(s.releaseHold(st, o.id).ok && o.hold === "" && o.holdConfirmed === pending);
  assert.deepStrictEqual(s.addOrders(st, order(pending), true).heldForPayment, []);
  assert.strictEqual(o.hold, "");
  assert.deepStrictEqual(s.addOrders(st, order(refunded), true).heldForPayment, ["#9001"]);

  // 支払い済みになった → 止めるのをやめる。「取り込み済みで飛ばした」には数えない
  r = s.addOrders(st, order(""), true);
  assert.deepStrictEqual([r.released, r.skipped], [["#9001"], 0]);
  assert.ok(o.hold === "" && o.holdConfirmed === "" && s.shipOrder(st, o.id).ok);
  // 出荷済みの注文は、支払いの状態が変わっても止めない
  assert.deepStrictEqual(s.addOrders(st, order(pending), true).heldForPayment, []);
});

test("出荷済みの注文が、あとからキャンセル・返金済みと分かったとき", () => {
  const st = s.createSampleState();
  const o = st.orders.find((v) => v.orderNo === "#1001");
  s.shipOrder(st, o.id);
  // 出荷済みの注文は「止めた注文」には数えないが、理由は書いておく
  assert.deepStrictEqual(s.holdExcludedOrders(st, [{ orderNo: "#1001", kind: "cancelled", reason: "オンラインストアでキャンセルされています。" }]), []);
  assert.ok(o.status === "shipped" && o.hold.includes("キャンセル"));
  // 出荷を取り消すと、止めた状態の未出荷に戻る（そのまま出荷し直せない）
  assert.ok(s.unshipOrder(st, o.id).ok);
  assert.ok(o.status === "pending" && !s.shipOrder(st, o.id).ok);
  assert.ok(s.checkOrder(st, o)[0].includes("出荷を停止しています。オンラインストアでキャンセル"));
  // どちらも出荷済み、のときは何も書かない
  const o2 = st.orders.find((v) => v.orderNo === "#1002");
  s.shipOrder(st, o2.id);
  s.holdExcludedOrders(st, [{ orderNo: "#1002", kind: "fulfilled", reason: "オンラインストアで出荷済みになっています。" }]);
  assert.strictEqual(o2.hold, "");
});

test("同じ日の注文は、時刻の早い順に在庫を割り当てる", () => {
  assert.strictEqual(x.parseOrderTime("2026-12-03 09:12:45 +0900"), "09:12:45");
  assert.strictEqual(x.parseOrderTime("2026/12/3 9:12"), "09:12:00");
  assert.strictEqual(x.parseOrderTime("2026-12-03"), "");
  // 新しい注文が先に書かれたCSV（在庫5個に、4個の注文が2件）
  const st = s.createEmptyState();
  s.addProduct(st, { code: "A", name: "a", alertLevel: "0", initialStock: "5" });
  const r = x.parseShopifyOrders("Name,Created at,Financial Status,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku\n#1002,2026-12-03 15:00:00 +0900,paid,unfulfilled,4,a,A\n#1001,2026-12-03 09:00:00 +0900,paid,unfulfilled,4,a,A\n");
  s.addOrders(st, r.orders, true);
  assert.deepStrictEqual(s.pendingOldestFirst(st).map((o) => o.orderNo), ["#1001", "#1002"]);
  const checked = s.checkPendingOrders(st);
  assert.deepStrictEqual(checked[st.orders.find((o) => o.orderNo === "#1001").id], []);
  assert.strictEqual(checked[st.orders.find((o) => o.orderNo === "#1002").id].length, 1);
});

test("商品の行の出荷の状態・国際表記の電話番号・発送元の確認", () => {
  const head = "Name,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku,Lineitem fulfillment status\n";
  const r = x.parseShopifyOrders(head + "#1,unfulfilled,1,a,SP-001,pending\n#2,unfulfilled,1,a,SP-001,restocked\n#3,unfulfilled,1,a,SP-001,partial\n#4,unfulfilled,1,a,SP-001,\n");
  assert.deepStrictEqual(r.orders.map((o) => o.orderNo), ["#1", "#4"]);
  assert.ok(r.excluded[0].reason.includes("「restocked」") && r.excluded[0].reason.includes("判断できません") && r.excluded[1].reason.includes("「partial」"));
  assert.strictEqual(x.normalizePhone("+81 (0)90-0000-5678"), "090-0000-5678");
  assert.strictEqual(x.normalizePhone("+81 90 0000 5678"), "090-0000-5678");
  // 発送元: 伝票で使えない文字・数式に見える値・整えると空になる値は、保存の前に分かる
  const base = s.defaultSender();
  assert.deepStrictEqual(x.checkSenderForYamato(base), {});
  assert.ok(x.checkSenderForYamato(Object.assign({}, base, { name: "そっと+ 髙橋倉庫" })).name.includes("使えない文字"));
  assert.ok(x.checkSenderForYamato(Object.assign({}, base, { name: ",,," })).name.includes("空"));
  assert.ok(x.checkSenderForYamato(Object.assign({}, base, { address: "=1+1" })).address.includes("数式"));
  assert.deepStrictEqual(Object.keys(x.checkSenderForYamato(Object.assign({}, base, { building: "①ビル" }))), ["building"]);
});

test("代金引換の注文: 未入金でも止めない。伝票用データ（発払い）には入れない", () => {
  for (const method of ["Cash on Delivery (COD)", "cash on delivery", "代金引換", "代引き (COD)"]) assert.ok(x.isCashOnDelivery(method), method);
  for (const method of ["", "bogus", "Bank Deposit", "shopify_payments"]) assert.ok(!x.isCashOnDelivery(method), method);

  const head = "Name,Created at,Financial Status,Fulfillment Status,Payment Method,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const row = (no, pay, method) => `${no},2026-12-01 10:00:00 +0900,${pay},unfulfilled,${method},1,そっと+ ビタミンC,SP-001,見本 太郎,100-0000,JP-13,千代田区,サンプル町1-1-1,03-0000-0000\n`;
  const r = x.parseShopifyOrders(head + row("#C1", "pending", "Cash on Delivery (COD)") + row("#C2", "pending", "Bank Deposit") + row("#C3", "paid", "bogus") + row("#C4", "refunded", "Cash on Delivery (COD)"));
  // 代金引換なのに、発送前から「支払い済み」になっている注文は、つじつまが合わないので止める
  const oddPaid = x.parseShopifyOrders(head + row("#C5", "paid", "Cash on Delivery (COD)")).orders[0];
  assert.ok(oddPaid.cod && oddPaid.hold.includes("発送前に「支払い済み」"));
  // 代金引換の pending は止めない。銀行振込の pending は止める。返金済みは、代金引換でも取り込まない
  assert.deepStrictEqual(r.orders.map((o) => [o.orderNo, o.cod, o.hold !== ""]), [["#C1", true, false], ["#C2", false, true], ["#C3", false, false]]);
  assert.deepStrictEqual(r.excluded.map((e) => e.orderNo), ["#C4"]);

  const st = s.createSampleState();
  st.orders = [];
  s.addOrders(st, r.orders, true);
  const byNo = (no) => st.orders.find((o) => o.orderNo === no);
  assert.deepStrictEqual(s.checkOrder(st, byNo("#C1")), []);                                   // 出荷はできる
  assert.deepStrictEqual(s.ordersReadyForLabel(st).map((o) => o.orderNo), ["#C3"]);          // 伝票用データに入るのは、発払いで送れる注文だけ
  assert.ok(s.shipOrder(st, byNo("#C1").id).ok);
  // 前に「支払いの確認待ち」で止めていた注文が、代金引換と分かったら、止めるのをやめる
  const again = x.parseShopifyOrders(head + row("#C2", "pending", "Cash on Delivery (COD)"));
  assert.deepStrictEqual(s.addOrders(st, again.orders, true).released, ["#C2"]);
  assert.ok(byNo("#C2").cod && byNo("#C2").hold === "");
});

test("お客様情報を消した出荷済みの注文でも、商品の変更には気づく", () => {
  const st = s.createSampleState();
  const o = st.orders.find((v) => v.orderNo === "#1001");
  s.shipOrder(st, o.id);
  s.eraseCustomer(st, o.id);
  const same = s.createSampleOrders()[0];
  assert.deepStrictEqual(s.addOrders(st, [same], true).changedShipped, []);
  const changed = Object.assign({}, same, { items: [{ code: "SP-001", name: "そっと+ ビタミンC", quantity: 5 }] });
  assert.deepStrictEqual(s.addOrders(st, [changed], true).changedShipped, ["#1001"]);
  assert.ok(o.customerErased && o.customer.name === "" && o.items[0].quantity === 2); // 中身は直さない・情報も戻らない
});

test("伝票用データ作成済みの印を消す", () => {
  const st = s.createSampleState();
  const o = st.orders[0];
  assert.ok(!s.resetLabel(st, o.id).ok);          // 印がないときは何もしない
  o.labelExportedAt = "2026-12-03";
  assert.ok(s.resetLabel(st, o.id).ok && o.labelExportedAt === "");
});

test("出荷を取り消した注文は、必ず「要確認」になる", () => {
  const head = "Name,Created at,Financial Status,Fulfillment Status,Fulfilled at,Payment Method,Lineitem quantity,Lineitem name,Lineitem sku,Lineitem fulfillment status,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const row = (pay, ship, shippedAt, line) => `#U1,2026-12-01 09:00:00 +0900,${pay},${ship},${shippedAt},Credit Card,1,そっと+ ビタミンC,SP-001,${line},見本 太郎,100-0000,JP-13,千代田区,サンプル町1-1-1,03-0000-0000\n`;
  const take = (st, text) => {
    const parsed = x.parseShopifyOrders(head + text);
    s.addOrders(st, parsed.orders, true);
    s.holdExcludedOrders(st, parsed.excluded);
  };
  // 出荷済みのあいだに、オンラインストア側で起きたこと。3通りとも、同じ結果になること
  const changes = [
    null,                                                                 // 何も変わっていない
    row("refunded", "fulfilled", "2026-12-02 10:00:00 +0900", "fulfilled"), // 出荷済み・返金済みになった
    row("pending", "unfulfilled", "", "pending"),                         // 支払いが未入金に変わった
  ];
  for (const change of changes) {
    const st = s.createSampleState();
    take(st, row("paid", "unfulfilled", "", "pending"));
    const o = st.orders.find((v) => v.orderNo === "#U1");
    assert.ok(s.shipOrder(st, o.id).ok);
    if (change) take(st, change);
    assert.ok(s.unshipOrder(st, o.id).ok);
    assert.ok(o.status === "pending" && o.holdKind === "store" && o.hold.includes("出荷を取り消した注文です"));
    assert.ok(!s.shipOrder(st, o.id).ok);                               // そのままでは出荷し直せない
    assert.ok(s.checkOrder(st, o)[0].includes("出荷を停止しています"));
    assert.ok(s.releaseHold(st, o.id).ok && s.shipOrder(st, o.id).ok);  // 人が確かめて解除すれば、出荷できる
  }
});

test("未出荷の注文の支払い方法が、あとから代金引換に変わったとき", () => {
  const head = "Name,Created at,Financial Status,Fulfillment Status,Payment Method,Lineitem quantity,Lineitem name,Lineitem sku,Shipping Name,Shipping Zip,Shipping Province,Shipping City,Shipping Address1,Shipping Phone\n";
  const read = (pay, method) => x.parseShopifyOrders(head + `#K1,2026-12-01 10:00:00 +0900,${pay},unfulfilled,${method},1,そっと+ ビタミンC,SP-001,見本 太郎,100-0000,JP-13,千代田区,サンプル町1-1-1,03-0000-0000\n`).orders;
  const st = s.createSampleState();
  st.orders = [];
  s.addOrders(st, read("paid", "Credit Card"), true);
  const o = st.orders[0];
  o.labelExportedAt = "2026-12-03"; // 発払いの伝票用データを作成済み

  const changed = s.addOrders(st, read("pending", "Cash on Delivery (COD)"), true);
  assert.deepStrictEqual([changed.codChanged, changed.skipped], [["#K1"], 0]); // 「取り込み済み」とは数えない
  assert.ok(o.cod && o.labelExportedAt === "");                                // 作成済みの印は消す（前の伝票は使えない）
  assert.deepStrictEqual(s.ordersReadyForLabel(st), []);                       // 代金引換は、伝票用データ（発払い）に入らない
  // 同じ内容をもう一度取り込んだら、今度は「取り込み済み」
  const again = s.addOrders(st, read("pending", "Cash on Delivery (COD)"), true);
  assert.deepStrictEqual([again.codChanged, again.skipped], [[], 1]);
  // 代金引換ではなくなったら、伝票用データの対象に戻る
  assert.deepStrictEqual(s.addOrders(st, read("paid", "Credit Card"), true).codChanged, ["#K1"]);
  assert.deepStrictEqual(s.ordersReadyForLabel(st).map((v) => v.orderNo), ["#K1"]);
  // 出荷済みの注文は変えない
  s.shipOrder(st, o.id);
  assert.deepStrictEqual(s.addOrders(st, read("pending", "Cash on Delivery (COD)"), true).codChanged, []);
  assert.strictEqual(o.cod, false);
});

test("伝票用データ: 制御文字と、欠けた項目", () => {
  // タブなどの制御文字は、空白に置きかえる（伝票用データにそのまま出さない）
  assert.strictEqual(x.cleanForYamato("山田\u0000\u0001\t太郎"), "山田   太郎");
  assert.strictEqual(x.cleanForYamato(undefined), "");
  assert.strictEqual(x.cleanAddressForYamato("サンプル町1-2-3\t101"), "サンプル町1-2-3-101");

  // 保存データを書きかえられて、お届け先の項目が欠けている注文。止まらずに、理由を付けてその注文だけ外す
  const st = s.createSampleState();
  const broken = st.orders.find((o) => o.orderNo === "#1001");
  delete broken.customer.phone;
  delete broken.customer.name;
  const ok = st.orders.find((o) => o.orderNo === "#1002");
  const built = x.buildYamatoRows([broken, ok], st.sender, "2026-12-05");
  assert.ok(built.ok);
  assert.deepStrictEqual(built.exported.map((o) => o.orderNo), ["#1002"]);
  assert.ok(built.skipped[0].errors.join("").includes("お届け先の電話番号が空です") && built.skipped[0].errors.join("").includes("お届け先の名前が空です"));
  assert.ok(!JSON.stringify(built.rows).includes("undefined"));
  // お届け先が配列になっていても同じ
  broken.customer = [];
  assert.strictEqual(x.buildYamatoRows([broken], st.sender, "2026-12-05").exported.length, 0);

  // 商品が1つも入っていない注文は、出荷済みにできない（出庫の記録がない「出荷済み」を作らない）
  const st2 = s.createSampleState();
  const empty = st2.orders.find((o) => o.orderNo === "#1001");
  empty.items = [];
  assert.ok(!s.shipOrder(st2, empty.id).ok && s.checkOrder(st2, empty)[0].includes("商品が入っていません"));
});

test("発送元の設定・文字幅", () => {
  assert.strictEqual(s.textWidth("abcｱｲｳ"), 6);
  assert.strictEqual(s.textWidth("あい+1"), 6);
  const st = s.createEmptyState();
  let r = s.updateSender(st, { name: "", zip: "1234567", address: "", building: "あ".repeat(17), phone: "abc", billingCode: "12-3", fareNo: "1" });
  assert.deepStrictEqual(Object.keys(r.errors).sort(), ["address", "billingCode", "building", "fareNo", "name", "phone"]); // 郵便番号はハイフンなしもOK
  assert.strictEqual(st.sender.name, s.defaultSender().name); // 失敗したら変わらない
  r = s.updateSender(st, { name: " テスト倉庫 ", zip: "123-4567", address: "東京都", building: "", phone: "03-0000-5678", billingCode: "", fareNo: "" });
  assert.ok(r.ok);
  assert.strictEqual(st.sender.name, "テスト倉庫");
  // 古い保存データ（注文・発送元なし）も読める
  const old = JSON.stringify({ products: [], movements: [], nextId: 1 });
  const loaded = s.loadState({ getItem: () => old });
  assert.deepStrictEqual(loaded.orders, []);
  assert.deepStrictEqual(loaded.sender, s.defaultSender());
});

console.log(count + " 件すべて成功");
