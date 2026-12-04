// 在庫管理アプリの計算部分（02-inventory/js/store.js）のテスト
// 実行: node test-store.js
const assert = require("assert");
const path = require("path");
const s = require(path.join(__dirname, "..", "02-inventory", "js", "store.js"));

let count = 0;
function test(name, fn) { fn(); count++; console.log("OK   " + name); }

function fakeStorage(initial) {
  const data = Object.assign({}, initial);
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v; }, data };
}

test("数字の読み取り", () => {
  assert.strictEqual(s.parseWholeNumber("12"), 12);
  assert.strictEqual(s.parseWholeNumber(" 0 "), 0);
  for (const bad of ["", "1.5", "-3", "abc", "１２", "1e3", " "]) assert.strictEqual(s.parseWholeNumber(bad), null, bad);
});

test("日付チェック", () => {
  assert.ok(s.isRealDate("2026-12-03"));
  assert.ok(s.isRealDate("2028-02-29"));
  for (const bad of ["2026-02-30", "2026-13-01", "2026/12/03", "", "20261203"]) assert.ok(!s.isRealDate(bad), bad);
});

test("商品登録と初期在庫", () => {
  const st = s.createEmptyState();
  const r = s.addProduct(st, { code: " SP-001 ", name: " テスト ", alertLevel: "5", initialStock: "30" });
  assert.ok(r.ok);
  assert.strictEqual(r.product.code, "SP-001");
  assert.strictEqual(r.product.name, "テスト");
  assert.deepStrictEqual(s.getTotals(st, r.product.id), { inTotal: 30, outTotal: 0, stock: 30 });
  assert.strictEqual(st.movements[0].note, "初期在庫");
  // 初期在庫 0 なら記録は作らない
  const r2 = s.addProduct(st, { code: "SP-002", name: "テスト2", alertLevel: "0", initialStock: "0" });
  assert.ok(r2.ok);
  assert.strictEqual(st.movements.length, 1);
});

test("商品登録のエラー", () => {
  const st = s.createEmptyState();
  s.addProduct(st, { code: "SP-001", name: "テスト", alertLevel: "5", initialStock: "0" });
  let r = s.addProduct(st, { code: "", name: "", alertLevel: "", initialStock: "-1" });
  assert.deepStrictEqual(Object.keys(r.errors).sort(), ["alertLevel", "code", "initialStock", "name"]);
  r = s.addProduct(st, { code: "sp-001", name: "テスト", alertLevel: "1", initialStock: "1" });
  assert.ok(r.errors.code.includes("すでに") && r.errors.name.includes("すでに"));
  r = s.addProduct(st, { code: "x".repeat(21), name: "y".repeat(41), alertLevel: "1000000", initialStock: "1.5" });
  assert.strictEqual(Object.keys(r.errors).length, 4);
  assert.strictEqual(st.products.length, 1); // 失敗したら何も追加されない
});

test("入庫・出庫と在庫計算", () => {
  const st = s.createEmptyState();
  const p = s.addProduct(st, { code: "A", name: "A", alertLevel: "10", initialStock: "0" }).product;
  const d = s.today();
  assert.ok(s.addMovement(st, { productId: String(p.id), type: "in", quantity: "50", date: d, note: "" }).ok);
  assert.ok(s.addMovement(st, { productId: String(p.id), type: "out", quantity: "20", date: d, note: "x" }).ok);
  assert.deepStrictEqual(s.getTotals(st, p.id), { inTotal: 50, outTotal: 20, stock: 30 });
  // 在庫ちょうどの出庫はできる、超える出庫はできない
  let r = s.addMovement(st, { productId: p.id, type: "out", quantity: "31", date: d, note: "" });
  assert.ok(!r.ok && r.errors.quantity.includes("在庫が足りません") && r.errors.quantity.includes("30"));
  assert.ok(s.addMovement(st, { productId: p.id, type: "out", quantity: "30", date: d, note: "" }).ok);
  assert.strictEqual(s.getTotals(st, p.id).stock, 0);
});

test("入出庫のエラー", () => {
  const st = s.createEmptyState();
  const p = s.addProduct(st, { code: "A", name: "A", alertLevel: "10", initialStock: "5" }).product;
  let r = s.addMovement(st, { productId: "", type: "", quantity: "", date: "", note: "" });
  assert.deepStrictEqual(Object.keys(r.errors).sort(), ["date", "productId", "quantity", "type"]);
  for (const q of ["0", "-1", "1.5", "abc"]) {
    r = s.addMovement(st, { productId: p.id, type: "in", quantity: q, date: s.today(), note: "" });
    assert.ok(r.errors.quantity, q);
  }
  r = s.addMovement(st, { productId: p.id, type: "in", quantity: "1000000", date: s.today(), note: "" });
  assert.ok(r.errors.quantity.includes("以下"));
  r = s.addMovement(st, { productId: p.id, type: "in", quantity: "1", date: s.daysAgo(-1), note: "" });
  assert.ok(r.errors.date.includes("未来"));
  r = s.addMovement(st, { productId: p.id, type: "in", quantity: "1", date: s.today(), note: "n".repeat(101) });
  assert.ok(r.errors.note);
  r = s.addMovement(st, { productId: 999, type: "in", quantity: "1", date: s.today(), note: "" });
  assert.ok(r.errors.productId);
  assert.strictEqual(st.movements.length, 1);
});

test("記録の取消", () => {
  const st = s.createEmptyState();
  const p = s.addProduct(st, { code: "A", name: "A", alertLevel: "10", initialStock: "10" }).product;
  const out = s.addMovement(st, { productId: p.id, type: "out", quantity: "8", date: s.today(), note: "" }).movement;
  const inId = st.movements[0].id;
  // 入庫を消すと 10-8-10 = -8 になるので断る
  let r = s.removeMovement(st, inId);
  assert.ok(!r.ok && r.error.includes("マイナス"));
  assert.strictEqual(s.getTotals(st, p.id).stock, 2);
  assert.ok(s.removeMovement(st, out.id).ok);
  assert.strictEqual(s.getTotals(st, p.id).stock, 10);
  assert.ok(s.removeMovement(st, inId).ok);
  assert.strictEqual(s.getTotals(st, p.id).stock, 0);
  assert.ok(!s.removeMovement(st, 12345).ok);
});

test("商品の削除は記録も消す。注文に入っている商品は消せない", () => {
  const st = s.createSampleState();
  const id = st.products[0].id;
  const before = st.movements.length;
  // サンプルの注文 #1001・#1002 にビタミンC が入っている
  const refused = s.removeProduct(st, id);
  assert.ok(!refused.ok && refused.error.includes("#1001、#1002") && refused.error.includes("削除できません"));
  assert.strictEqual(st.products.length, 3);
  assert.strictEqual(st.movements.length, before);
  // 出荷済みになっても消せない（出荷の記録を残すため）
  const o1001 = st.orders.find((o) => o.orderNo === "#1001");
  assert.ok(s.shipOrder(st, o1001.id).ok);
  assert.ok(!s.removeProduct(st, id).ok);
  assert.ok(st.movements.some((m) => m.orderId === o1001.id));
  // 注文がなくなれば消せる
  st.orders = [];
  assert.ok(s.removeProduct(st, id).ok);
  assert.strictEqual(st.products.length, 2);
  assert.ok(st.movements.every((m) => m.productId !== id));
  assert.ok(!s.removeProduct(st, 99999).ok);
});

test("商品の編集", () => {
  const st = s.createSampleState();
  const [p1, p2] = st.products;
  const stockBefore = s.getTotals(st, p2.id).stock;
  const r = s.updateProduct(st, p2.id, { name: "  新しい名前  ", alertLevel: "5" });
  assert.ok(r.ok);
  assert.deepStrictEqual([p2.name, p2.alertLevel, p2.code], ["新しい名前", 5, "SP-002"]); // コードは変わらない
  assert.strictEqual(s.getTotals(st, p2.id).stock, stockBefore);
  assert.ok(s.updateProduct(st, p2.id, { name: "新しい名前", alertLevel: "5" }).ok); // 自分と同じ名前は重複にしない
  assert.ok(s.updateProduct(st, p2.id, { name: p1.name, alertLevel: "5" }).errors.name.includes("すでに"));
  assert.ok(s.updateProduct(st, p2.id, { name: "", alertLevel: "-1" }).errors.alertLevel);
  assert.ok(s.updateProduct(st, p2.id, { name: "あ".repeat(41), alertLevel: "1.5" }).errors.name.includes("40文字"));
  assert.strictEqual(p2.name, "新しい名前"); // エラーのときは変わらない
  assert.ok(!s.updateProduct(st, 99999, { name: "x", alertLevel: "1" }).ok);
});

test("状態の判定（残りわずかは、出荷待ちを引いた残りで決める）", () => {
  assert.strictEqual(s.getStatus(0, 10, 0), "none");
  assert.strictEqual(s.getStatus(10, 10, 0), "low");
  assert.strictEqual(s.getStatus(11, 10, 0), "ok");
  assert.strictEqual(s.getStatus(1, 0, 0), "ok");
  assert.strictEqual(s.getStatus(21, 20, 0), "ok");
  assert.strictEqual(s.getStatus(21, 20, 15), "low");   // 出荷すると 6 個しか残らない
  assert.strictEqual(s.getStatus(21, 20, 1), "low");
  assert.strictEqual(s.getStatus(5, 0, 5), "low");      // 全部出荷待ち
  assert.strictEqual(s.getStatus(0, 0, 0), "none");
  assert.strictEqual(s.getReserved(s.createSampleState(), 99999), 0); // ない商品でも落ちない
});

test("在庫の数字をまとめて返す", () => {
  const st = s.createSampleState();
  // ビタミンC: 入庫150・出庫95・在庫55、出荷待ち3（#1001 が2個、#1002 が1個）
  assert.deepStrictEqual(s.getStockInfo(st, st.products[0]), { inTotal: 150, outTotal: 95, stock: 55, reserved: 3, left: 52, status: "ok" });
  assert.deepStrictEqual(s.getStockInfo(st, st.products[2]), { inTotal: 40, outTotal: 40, stock: 0, reserved: 1, left: -1, status: "none" });
});

test("商品コードの比べ方・数の上限のエラー文", () => {
  assert.ok(s.isSameCode(" sp-001 ", "SP-001") && !s.isSameCode("SP-001", "SP-002"));
  const st = s.createSampleState();
  assert.strictEqual(s.findProductByCode(st, " sp-002").name, "そっと+ ミネラル");
  assert.strictEqual(s.findProductByCode(st, "  "), undefined);
  // 同じ商品コードはまとめる。コードが空の行どうしは、まとめない
  assert.deepStrictEqual(
    s.sumOrderItems({ items: [{ code: "a", name: "x", quantity: 1 }, { code: "A ", name: "x", quantity: 2 }, { code: "", name: "y", quantity: 1 }, { code: "", name: "z", quantity: 1 }] }).map((e) => e.quantity),
    [3, 1, 1]
  );
  // 上限をこえたときも、何を直せばよいか分かる文にする
  const r = s.addProduct(st, { code: "N", name: "N", alertLevel: "1000000", initialStock: "1000000" });
  assert.ok(r.errors.alertLevel.includes("999,999 以下") && r.errors.initialStock.includes("999,999 以下"));
});

test("保存データ: 発送元・お届け先の中身が文字でないものは読まない", () => {
  const good = JSON.parse(JSON.stringify(s.createSampleState()));
  const status = (fn) => { const copy = JSON.parse(JSON.stringify(good)); fn(copy); return s.loadStateDetailed(fakeStorage({ [s.STORAGE_KEY]: JSON.stringify(copy) })).status; };
  assert.strictEqual(status(() => {}), "ok");
  assert.strictEqual(status((d) => { d.sender.phone = 123; }), "broken");
  assert.strictEqual(status((d) => { d.sender.billingCode = null; }), "broken");
  assert.strictEqual(status((d) => { d.orders[0].customer.phone = 123; }), "broken");
  assert.strictEqual(status((d) => { d.orders[0].customer = { name: "" }; }), "ok"); // 項目が少ないだけなら読める
});

test("電話番号の形・数式に見える値", () => {
  for (const ok of ["03-0000-0000", "0300000000", "090-0000-0000", "09000000000"]) assert.ok(s.isValidPhone(ok), ok);
  for (const bad of ["", "----------", "1", "03-0000-000", "090-0000-00000", "03-0000-000a", "０３-0000-0000", "0-9-0-0-0-0-0-0-0-0-0"]) assert.ok(!s.isValidPhone(bad), bad);
  for (const bad of ["=1+1", "+1", "-1", "@a", "\t=1", "\r=1", "\n=1", "＝1+1", "＋1", "－1", "＠a"]) assert.ok(s.startsLikeFormula(bad), JSON.stringify(bad));
  for (const ok of ["", "abc", "1+1", "あ=1", " =1"]) assert.ok(!s.startsLikeFormula(ok), JSON.stringify(ok));
  // 自分で書き出すCSVでは、' を付けて数式にならないようにする（数字はそのまま）
  assert.strictEqual(s.toCsv([["＝1+1", "\t=2", -3]]), "\"'＝1+1\",\"'\t=2\",\"-3\"");
  // 発送元の電話番号は、伝票を作るときと同じ基準で確かめる
  const st = s.createEmptyState();
  const sender = Object.assign(s.defaultSender(), { phone: "----------" });
  assert.ok(s.updateSender(st, sender).errors.phone);
});

test("サンプルデータ", () => {
  const st = s.createSampleState();
  const stocks = st.products.map((p) => s.getTotals(st, p.id).stock);
  assert.deepStrictEqual(stocks, [55, 15, 0]);
  assert.deepStrictEqual(st.products.map((p) => s.getStockInfo(st, p).status), ["ok", "low", "none"]);
  const ids = [...st.products, ...st.movements].map((x) => x.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.ok(st.nextId > Math.max(...ids));
  assert.ok(st.movements.every((m) => s.isRealDate(m.date) && m.date <= s.today()));
});

test("並び順", () => {
  const sorted = s.sortNewestFirst([{ id: 1, date: "2026-01-01" }, { id: 2, date: "2026-01-03" }, { id: 3, date: "2026-01-03" }, { id: 4, date: "2026-01-02" }]);
  assert.deepStrictEqual(sorted.map((m) => m.id), [3, 2, 4, 1]);
});

test("保存と読み込み", () => {
  const storage = fakeStorage();
  const first = s.loadState(storage); // 何もなければサンプル
  assert.strictEqual(first.products.length, 3);
  const st = s.createEmptyState();
  s.addProduct(st, { code: "A", name: "A", alertLevel: "1", initialStock: "7" });
  assert.ok(s.saveState(storage, st));
  assert.deepStrictEqual(s.loadState(storage), st);
  // 「初めて」と「読めない」を区別する
  assert.strictEqual(s.loadStateDetailed(fakeStorage()).status, "first");
  const ok = s.loadStateDetailed(storage);
  assert.ok(ok.status === "ok" && ok.raw === storage.data[s.STORAGE_KEY]);
  // こわれたデータ → サンプルで上書きせず、空のデータを返す。元の文字は raw に残す
  const good = JSON.parse(JSON.stringify(s.createSampleState()));
  const change = (fn) => { const copy = JSON.parse(JSON.stringify(good)); fn(copy); return JSON.stringify(copy); };
  const brokenList = [
    "{oops", "null", '{"products":1}', '"text"', "[]",
    change((d) => { d.nextId = "5"; }),
    change((d) => { delete d.products[0].name; }),                 // 商品の1件が欠けている
    change((d) => { d.products[1].alertLevel = -1; }),
    change((d) => { d.movements[0].quantity = "10"; }),            // 数量が文字
    change((d) => { d.movements[2].type = "move"; }),
    change((d) => { d.movements[1].quantity = 1.5; }),
    change((d) => { d.orders[0].items[0].quantity = 0; }),
    change((d) => { d.orders[1].status = "done"; }),
    change((d) => { d.orders = {}; }),
    change((d) => { d.nextId = 1; }),                               // 次の番号が、すでに使った番号より小さい
    change((d) => { d.movements[1].id = d.movements[0].id; }),      // 同じ番号が2つある
    change((d) => { d.orders[0].id = d.products[0].id; }),
  ];
  for (const broken of brokenList) {
    const storageB = fakeStorage({ [s.STORAGE_KEY]: broken });
    const r = s.loadStateDetailed(storageB);
    assert.strictEqual(r.status, "broken", broken.slice(0, 40));
    assert.strictEqual(r.raw, broken);
    assert.deepStrictEqual(r.state, s.createEmptyState());
    assert.strictEqual(storageB.data[s.STORAGE_KEY], broken);     // 読んだだけでは何も書きかえない
  }
  // 正しいデータは通る。注文と発送元がない古いデータも通る
  assert.strictEqual(s.loadStateDetailed(fakeStorage({ [s.STORAGE_KEY]: JSON.stringify(good) })).status, "ok");
  const old = s.loadStateDetailed(fakeStorage({ [s.STORAGE_KEY]: change((d) => { delete d.orders; delete d.sender; }) }));
  assert.ok(old.status === "ok" && old.state.orders.length === 0 && old.state.sender.name !== "");
  // 保存に失敗しても落ちない
  assert.strictEqual(s.saveState({ setItem() { throw new Error("full"); } }, st), false);
  assert.strictEqual(s.loadState({ getItem() { throw new Error("denied"); } }).products.length, 3);
});

test("CSV", () => {
  const csv = s.toCsv([["名前", "数"], ['a,"b"', 5], ["=SUM(A1)", -3], ["改\n行", 0]]);
  assert.strictEqual(csv, '"名前","数"\r\n"a,""b""","5"\r\n"\'=SUM(A1)","-3"\r\n"改\n行","0"');
});

console.log(count + " 件すべて成功");
