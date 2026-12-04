// ==========================================================
// そっと+ 在庫管理：画面の部分
//
// 流れはいつも同じ
//   1. ユーザーが操作する（登録・記録・取消など）
//   2. store.js の関数で state（データ）を書き換える
//   3. commit() で保存して、画面を描き直す
//      保存できなかったときは、state を保存済みの内容に戻す（その操作は、なかったことにする）
//
// こうしておくと「画面に出ている内容」と「保存されている内容」がいつも同じになる。
// ==========================================================

const loaded = loadStateDetailed(localStorage);
let state = loaded.state;

// 保存データがあるのに読めなかったとき true。
// true のあいだは保存しない（読めなかった元のデータを、上書きして消さないため）。
let loadBroken = loaded.status === "broken";

// storedText … ブラウザに保存されている文字（最後に自分が読んだ・書いたときのもの）
//              保存する直前に今の保存内容とくらべて、別のタブが先に書きかえていないかを確かめる
// snapshot   … そのときの state を文字にしたもの。保存できなかったときに、ここへ戻す
let storedText = loaded.raw;
let snapshot = JSON.stringify(state);

// 商品のフォームで編集している商品の id。新しく登録するとき（編集していないとき）は null。
let editingProductId = null;

const STATUS_LABELS = { ok: "在庫あり", low: "残りわずか", none: "在庫なし" };
const TYPE_LABELS = { in: "入庫", out: "出庫" };
const VIEWS = ["stock", "in", "orders", "history", "products"];

// 入庫のフォーム（入庫登録の画面）と、出庫のフォーム（注文・出荷の画面）。
// 入力する項目は同じなので、同じ処理を使い回す。ちがうのは「入庫か出庫か」だけ。
// type（"in" / "out"）は、HTML の id の先頭（in-quantity、out-quantity など）にも使っている。
const inForm = document.querySelector("#in-form");
const outForm = document.querySelector("#out-form");
const MOVEMENT_FORMS = [
  { form: inForm, type: "in" },
  { form: outForm, type: "out" },
];
const productForm = document.querySelector("#product-form");
const senderForm = document.querySelector("#sender-form");
const filterProduct = document.querySelector("#filter-product");
const filterType = document.querySelector("#filter-type");
const orderFilter = document.querySelector("#order-filter");
const importFile = document.querySelector("#import-file");
const toast = document.querySelector("#toast");

// ---------- 小さな道具 ----------

// 文字のデータをファイルとして保存させる
function downloadBlob(filename, blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  // すぐに片づけると、ブラウザによっては保存が始まる前に消えて失敗することがあるので、少し待つ
  setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
}

function formatNumber(value) {
  return value.toLocaleString("ja-JP"); // 1234 → "1,234"
}

// 要素を作る。textContent を使うので、商品名などに HTML タグが
// 入力されていても、ただの文字として表示される（安全対策）。
function createElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function createBadge(text, kind) {
  return createElement("span", text, "badge badge-" + kind);
}

// ボタンを作る。data-action と data-id で「何を・どれに」を持たせる。
function createButton(label, action, id, className) {
  const button = createElement("button", label, className || "small-button");
  button.type = "button";
  button.dataset.action = action;
  button.dataset.id = id;
  return button;
}

let toastTimer;
function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    toast.hidden = true;
  }, 4000);
}

// フォームのエラー表示を更新する。errors にない項目のエラーは消す。
function showErrors(form, prefix, errors) {
  let firstInvalid = null;
  form.querySelectorAll(".error-text").forEach(function (errorElement) {
    // id は「in-quantity-error」の形。前の「in-」と後ろの「-error」を取ると、項目名「quantity」になる。
    const fieldName = errorElement.id.replace(prefix + "-", "").replace("-error", "");
    const message = errors[fieldName] || "";
    errorElement.textContent = message;

    const input = form.elements[fieldName];
    input.setAttribute("aria-invalid", String(message !== ""));
    if (message !== "" && firstInvalid === null) firstInvalid = input;
  });
  if (firstInvalid) firstInvalid.focus();
}

// ---------- 画面の切り替え ----------
// URL の最後の「#orders」などを見て、その画面だけを表示する。
// リンクを押すと # の部分が変わり、hashchange というイベントが起きる。

function showView() {
  let name = location.hash.slice(1); // "#orders" → "orders"
  if (!VIEWS.includes(name)) name = "stock";

  for (const view of VIEWS) {
    document.querySelector("#view-" + view).hidden = view !== name;
  }
  document.querySelectorAll(".tab").forEach(function (tab) {
    if (tab.getAttribute("href") === "#" + name) {
      tab.setAttribute("aria-current", "page");
    } else {
      tab.removeAttribute("aria-current");
    }
  });
  refreshDateLimits();
  window.scrollTo(0, 0);
}

// 日付の欄で選べる上限（今日）を更新する。
// ブラウザを開いたまま日付が変わっても、新しい「今日」を選べるようにするため、
// 画面を切り替えたときと、このタブ・ウィンドウに戻ってきたときに呼ぶ。
function refreshDateLimits() {
  for (const entry of MOVEMENT_FORMS) {
    const date = entry.form.elements.date;
    if (date.max === today()) continue;
    if (date.value === date.max) date.value = today(); // きのうの「今日」のままなら、今日に直す
    date.max = today();
  }
}

window.addEventListener("hashchange", showView);
// ほかのウィンドウやタブから戻ってきたとき（朝、きのうから開いたままの画面に戻ったときなど）
window.addEventListener("focus", refreshDateLimits);
document.addEventListener("visibilitychange", refreshDateLimits);

// ---------- 保存して描き直す ----------

// 保存して、画面を描き直す。保存できたら true を返す。
// message（「〜を登録しました」などのお知らせ）は、保存できたときだけ出す。
//
// 保存できなかったときは、state を保存済みの内容に戻して、画面の上に理由を出す。
// 「画面には記録されたように見えるのに、保存はされていない」という状態を作らないため。
function commit(message) {
  let problem = "";            // 保存できなかった理由（保存できたら空のまま）
  let otherTabChanged = false; // 別のタブが先に保存していたら true

  if (loadBroken) {
    problem = "保存データを読み込めていないため、今の操作は保存されていません。先に、画面上部の案内から対応を選んでください。";
  } else if (readStoredText(localStorage) !== storedText) {
    // 別のタブが先に保存していた。古い内容のまま保存すると、相手の変更を消してしまう。
    problem = "別のタブで先に変更されたため、今の操作は保存されていません。最新の内容を読み込みました。もう一度操作してください。";
    otherTabChanged = true;
  } else if (!saveState(localStorage, state)) {
    problem = "ブラウザに保存できなかったため、今の操作は保存されていません。画面は保存済みの内容に戻しました。もう一度操作してください。";
  }

  if (problem !== "") {
    if (otherTabChanged) {
      syncFromStorage();             // 別のタブが保存した最新の内容にする
    } else {
      state = JSON.parse(snapshot);  // 操作する前の内容に戻す
    }
    render();
    showSaveWarning(problem);
    return false;
  }

  storedText = readStoredText(localStorage);
  snapshot = JSON.stringify(state);
  render();
  document.querySelector("#save-warning").hidden = true;
  if (message) showToast(message);
  return true;
}

function showSaveWarning(message) {
  document.querySelector("#save-warning-text").textContent = message;
  document.querySelector("#save-warning").hidden = false;
}

document.querySelector("#save-warning-close").addEventListener("click", function () {
  document.querySelector("#save-warning").hidden = true;
});

// 発送元のフォームが、保存されている内容のまま（まだ何も書きかえていない）かどうか
function senderFormIsUntouched() {
  return Object.keys(defaultSender()).every(function (key) {
    return senderForm.elements[key].value === state.sender[key];
  });
}

// ブラウザに保存されている内容を読み直して、state を入れかえる。
// 入力している途中のフォームは、できるだけそのまま残す（別のタブの保存で、書きかけが消えないように）。
function syncFromStorage() {
  const senderUntouched = senderFormIsUntouched(); // 入れかえる前に調べておく

  const latest = loadStateDetailed(localStorage);
  state = latest.state;
  storedText = latest.raw;
  snapshot = JSON.stringify(state);
  loadBroken = latest.status === "broken";
  document.querySelector("#load-error").hidden = !loadBroken;
  // 保存データが消されていたとき（別のタブでサイトのデータを消したなど）は、サンプルデータになる。
  // 画面と保存の内容をそろえるため、その場で保存しておく（初めて開いたときと同じ）。
  if (latest.status === "first" && saveState(localStorage, state)) {
    storedText = readStoredText(localStorage);
  }

  // 商品の編集中: 編集している商品が、相手のタブで消されていたときだけ、登録用に戻す
  if (editingProductId !== null && !findProduct(state, editingProductId)) {
    setProductFormMode(null);
  }
  // 発送元: 書きかえている途中でなければ、新しい内容を入れる
  if (senderUntouched) {
    fillSenderForm();
    showErrors(senderForm, "sender", {});
  }
}

// 同じアプリを別のタブでも開いている場合の対策。
// 別のタブが保存すると、このタブに storage というイベントが届くので、すぐに最新の内容を読み直す。
// このタブに「まだ保存していない変更」が残ることはない（保存できなかった操作は元に戻すため）ので、
// 読み直しても、このタブの変更が消えることはない。
window.addEventListener("storage", function (event) {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  syncFromStorage();
  render();
  document.querySelector("#save-warning").hidden = true; // 前の警告は、もう今の内容の話ではない
  showToast("別のタブで変更があったので、最新のデータを読み込みました。");
});

// ---------- 保存データを読めなかったとき ----------

// 読めなかった元のデータを、そのままファイルに保存する（あとで調べたり、直したりできるように）
document.querySelector("#load-error-download").addEventListener("click", function () {
  downloadBlob("zaiko-yomenai-data-" + today() + ".txt", new Blob([storedText], { type: "text/plain;charset=utf-8" }));
});

// 読めなかったデータをあきらめて、サンプルデータで初期化（押した人が自分で決める）
document.querySelector("#load-error-reset").addEventListener("click", function () {
  if (!confirm("読み込めなかったデータを削除し、サンプルデータで初期化します。元に戻せません。\n（先に「読み込めなかったデータをファイルに保存」を押すと、内容を残せます）\n\nよろしいですか？")) return;
  loadBroken = false; // いったん守りを外さないと、保存できない
  state = createSampleState();
  const saved = commit("サンプルデータで初期化しました。");
  // 保存できなかったときは、守りを元に戻す（読めなかった元のデータを、次の操作で上書きさせない）。
  // 案内も出したままにして、「読み込めなかったデータをファイルに保存」を押せるようにしておく。
  loadBroken = !saved;
  document.querySelector("#load-error").hidden = saved;
  fillSenderForm();
});

function render() {
  renderSummary();
  renderStockTable();
  renderProductOptions();
  renderStockHints();
  renderRecentIn();
  renderHistory();
  renderOrders();
  renderProductList();
}

// ---------- 描画：在庫 ----------

function renderSummary() {
  let totalStock = 0;
  let alertCount = 0;
  for (const product of state.products) {
    const info = getStockInfo(state, product);
    totalStock += info.stock;
    if (info.status !== "ok") alertCount++;
  }
  document.querySelector("#summary-products").textContent = formatNumber(state.products.length);
  document.querySelector("#summary-stock").textContent = formatNumber(totalStock);
  document.querySelector("#summary-alert").textContent = formatNumber(alertCount);
}

function renderStockTable() {
  const body = document.querySelector("#stock-body");
  body.replaceChildren(); // いったん空にして作り直す

  for (const product of state.products) {
    const info = getStockInfo(state, product); // 在庫・出荷待ち・出荷後の残り・状態（store.js）

    const nameCell = createElement("td");
    nameCell.append(createElement("strong", product.name), createElement("small", product.code, "code"));

    const statusCell = createElement("td");
    statusCell.append(createBadge(STATUS_LABELS[info.status], info.status));

    const actionCell = createElement("td");
    const actions = createElement("div", undefined, "actions");
    actions.append(createButton("入庫を登録", "start-in", product.id));
    actionCell.append(actions);

    const stockCell = createElement("td", formatNumber(info.stock), "num stock");
    const reservedCell = createElement("td", formatNumber(info.reserved), "num");
    // 出荷後の残り = 現在の在庫 − 出荷待ち。出荷待ちを全部出したあとに残る数。
    // マイナスになるときは、足りない数を赤い字で出す。
    let leftCell;
    if (info.left < 0) {
      leftCell = createElement("td", "不足 " + formatNumber(-info.left), "num is-short");
    } else {
      leftCell = createElement("td", formatNumber(info.left), "num");
    }
    // スマホでは表の見出しを隠してカード表示にするので、数字の前に出す名前を持たせておく
    stockCell.dataset.label = "現在の在庫";
    reservedCell.dataset.label = "出荷待ち";
    leftCell.dataset.label = "出荷後の残り";

    const row = createElement("tr");
    row.append(nameCell, stockCell, reservedCell, leftCell, statusCell, actionCell);
    body.append(row);
  }

  document.querySelector("#stock-empty").hidden = state.products.length > 0;
}

// ---------- 描画：商品の選択肢（入庫・出庫のフォームと、履歴の絞り込み） ----------

function fillProductSelect(select, firstLabel) {
  const selected = select.value; // 描き直しても、選んでいた商品はそのままにする
  select.replaceChildren(new Option(firstLabel, ""));
  for (const product of state.products) {
    select.append(new Option(product.name + "（" + product.code + "）", product.id));
  }
  select.value = selected;
  if (select.selectedIndex === -1) select.value = ""; // 選んでいた商品が削除された場合
}

function renderProductOptions() {
  for (const entry of MOVEMENT_FORMS) {
    fillProductSelect(entry.form.elements.productId, "選択してください");
  }
  fillProductSelect(filterProduct, "すべての商品");
}

// 入庫・出庫のフォームで選んでいる商品の、現在の在庫を表示する
function renderStockHints() {
  for (const entry of MOVEMENT_FORMS) {
    const product = findProduct(state, Number(entry.form.elements.productId.value));
    const hint = document.querySelector("#" + entry.type + "-stock-hint");
    hint.textContent = product ? "現在の在庫: " + formatNumber(getTotals(state, product.id).stock) + " 個" : "";
  }
}

// 入庫登録の画面の「入庫履歴（最新5件）」
function renderRecentIn() {
  const recent = sortNewestFirst(state.movements)
    .filter(function (movement) { return movement.type === "in"; })
    .slice(0, 5);
  renderMovementRows(document.querySelector("#recent-body"), recent);
  document.querySelector("#recent-empty").hidden = recent.length > 0;
}

// ---------- 描画：入庫・出庫の記録の行（「入庫履歴（最新5件）」と「入出庫履歴」で共通） ----------

function renderMovementRows(body, movements) {
  body.replaceChildren();
  for (const movement of movements) {
    const product = findProduct(state, movement.productId);

    const typeCell = createElement("td");
    typeCell.append(createBadge(TYPE_LABELS[movement.type], movement.type));

    const actionCell = createElement("td");
    if (movement.orderId) {
      // 注文の出荷で自動的に作られた記録は、注文の画面から取り消す
      actionCell.append(createElement("small", "注文の出荷", "code"));
    } else {
      actionCell.append(createButton("取消", "remove-movement", movement.id, "small-button is-danger"));
    }

    const sign = movement.type === "in" ? "+" : "−";
    const dateCell = createElement("td", movement.date);
    const quantityCell = createElement("td", sign + formatNumber(movement.quantity), "num");
    // スマホでは表の見出しを隠すので、数字の前に出す名前を持たせておく（在庫一覧と同じやり方）
    dateCell.dataset.label = "日付";
    typeCell.dataset.label = "種類";
    quantityCell.dataset.label = "数量";

    const row = createElement("tr");
    row.append(
      dateCell,
      typeCell,
      createElement("td", product ? product.name : "（削除された商品）", "movement-product"),
      quantityCell,
      createElement("td", movement.note),
      actionCell
    );
    body.append(row);
  }
}

function renderHistory() {
  const productId = Number(filterProduct.value);
  const type = filterType.value;
  const movements = sortNewestFirst(state.movements).filter(function (movement) {
    if (filterProduct.value !== "" && movement.productId !== productId) return false;
    if (type !== "" && movement.type !== type) return false;
    return true;
  });

  renderMovementRows(document.querySelector("#history-body"), movements);
  document.querySelector("#history-empty").hidden = movements.length > 0;
  document.querySelector("#history-count").textContent =
    movements.length + " 件を表示（全 " + state.movements.length + " 件）";
}

// ---------- 描画：注文 ----------

// 注文・出荷の画面を描き直す。3つの部分に分かれている。
function renderOrders() {
  renderOrderTabCount();
  renderExportHint();
  renderOrderList();
}

// タブに、未出荷の注文の件数を出す（出荷を止めている注文も数える）
function renderOrderTabCount() {
  const count = pendingOldestFirst(state).length;
  const tabCount = document.querySelector("#tab-orders-count");
  tabCount.textContent = count;
  tabCount.hidden = count === 0;
}

// 「伝票用データを保存」ボタンと、その下の案内文
function renderExportHint() {
  const pending = pendingOldestFirst(state);
  const problemsById = checkPendingOrders(state);
  const shippable = pending.filter(function (order) { return problemsById[order.id].length === 0; });
  const readyCount = ordersReadyForLabel(state).length; // 出荷できて、伝票用データが未作成で、代金引換ではない注文

  // 対象に入らない注文があれば、理由ごとに件数を出す
  const codCount = shippable.filter(function (order) { return order.cod; }).length;
  const createdCount = shippable.filter(function (order) { return !order.cod && order.labelExportedAt; }).length;
  const notes = [];
  if (createdCount > 0) notes.push("作成済み " + createdCount + " 件");
  if (codCount > 0) notes.push("代金引換 " + codCount + " 件");
  if (pending.length > shippable.length) notes.push("在庫不足などで出荷できない " + (pending.length - shippable.length) + " 件");

  document.querySelector("#export-yamato").disabled = readyCount === 0;
  document.querySelector("#export-yamato-hint").textContent =
    "伝票用データの作成対象: " + readyCount + " 件" +
    (notes.length > 0 ? "（" + notes.join("、") + "は対象外）" : "");
}

// 注文の一覧
function renderOrderList() {
  // 未出荷は、出荷する順（注文日の古い順）。在庫を割り当てる順番と同じにしてある。
  const pendingList = pendingOldestFirst(state);
  // 出荷済みは、新しく取り込んだものが上。
  const shippedList = state.orders
    .filter(function (order) { return order.status === "shipped"; })
    .sort(function (a, b) { return b.id - a.id; });

  let orders;
  if (orderFilter.value === "pending") {
    orders = pendingList;
  } else if (orderFilter.value === "shipped") {
    orders = shippedList;
  } else {
    orders = pendingList.concat(shippedList); // すべて: 未出荷を先に
  }

  // 出荷できない理由（在庫は古い注文から順に割り当てる。store.js の checkPendingOrders）
  const problemsById = checkPendingOrders(state);
  const list = document.querySelector("#order-list");
  list.replaceChildren();
  for (const order of orders) {
    list.append(createOrderRow(order, problemsById[order.id] || []));
  }

  document.querySelector("#order-empty").hidden = orders.length > 0;
  document.querySelector("#order-columns").hidden = orders.length === 0;
  document.querySelector("#order-count").textContent = orders.length + " 件を表示（全 " + state.orders.length + " 件）";
}

// 注文1件ぶんの行を作る。左から「注文・お届け先・商品・操作」の順に並ぶ。
function createOrderRow(order, problems) {
  const row = createElement("article", undefined, "order");

  // 注文番号と状態
  const head = createElement("div", undefined, "order-head");
  head.append(createElement("h3", "注文 " + order.orderNo), createElement("span", "注文日 " + order.orderedAt, "code"));
  if (order.status === "shipped") {
    head.append(createBadge("出荷済み " + order.shippedAt, "ok"));
  } else {
    if (order.hold) {
      head.append(createBadge("要確認・出荷停止中", "none"));
    } else {
      head.append(createBadge("未出荷", "low"));
      if (order.cod) {
        head.append(createBadge("代金引換", "out"));
      } else {
        head.append(order.labelExportedAt ? createBadge("伝票用データ作成済み", "in") : createBadge("伝票用データ未作成", "plain"));
      }
    }
  }

  // お届け先
  const customer = order.customer;
  const address = createElement("p", undefined, "order-address");
  if (order.customerErased) {
    address.append(createElement("span", "（顧客情報は削除済み）", "code"));
  } else {
    // 保存データを書きかえられて項目が欠けていても、「undefined」とは出さない
    address.append(
      createElement("strong", (customer.name || "（名前なし）") + " 様"),
      createElement("span", "〒" + (customer.zip || "") + "　" + (customer.address || ""))
    );
    // 建物名は行を分ける（住所と同じ行に入れると、名前の途中で折り返されて読みにくいため）
    if (customer.building) address.append(createElement("span", customer.building));
    address.append(createElement("span", "電話 " + (customer.phone || "（なし）")));
  }

  // 商品（出荷できない理由があれば、この下に出す）
  const contents = createElement("div", undefined, "order-contents");
  const items = createElement("ul", undefined, "order-items");
  for (const item of order.items) {
    const line = createElement("li");
    line.append(createElement("span", item.name), createElement("strong", "× " + item.quantity));
    items.append(line);
  }

  contents.append(items);
  if (order.cod && order.status === "pending") {
    // 代金引換は、伝票の種類がちがう（コレクト）。このアプリの伝票用データには入らないことを知らせる
    contents.append(createElement("p", "代金引換の注文です。伝票は「コレクト」で発行する必要があるため、このアプリの伝票用データ（発払い）には含まれません。B2クラウドで個別に発行してください。", "order-note"));
  }

  // 出荷できない理由と、操作ボタン
  const actions = createElement("div", undefined, "order-actions");
  if (order.status === "pending") {
    if (problems.length > 0) {
      const box = createElement("ul", undefined, "order-problems");
      for (const problem of problems) box.append(createElement("li", problem));
      // 止めている注文は、どこで解除できるかも書く（解除のボタンは「その他の操作」の中にあって、見つけにくいため）
      if (order.hold) {
        box.append(createElement("li", "確認して問題がなければ、「その他の操作」の「確認済みにして出荷可能に戻す」で解除できます。"));
      }
      contents.append(box);
    }
    const shipButton = createButton("出荷済みにする", "ship-order", order.id, "button");
    shipButton.disabled = problems.length > 0;
    // 「消す」は、毎日使う「出荷済みにする」の隣に置かない。押しまちがいを防ぐため、開かないと出ない場所に入れる。
    const more = [createButton("この注文を削除", "remove-order", order.id, "small-button is-danger")];
    if (order.labelExportedAt) {
      more.push(createButton("伝票用データを作り直す", "reset-label", order.id));
    }
    if (order.hold) {
      // 人が確かめて「出荷してよい」と分かったときだけ、止めているのをやめられる
      more.push(createButton("確認済みにして出荷可能に戻す", "release-hold", order.id));
    }
    actions.append(shipButton, createMoreActions(more));
  } else {
    if (order.hold) {
      // 出荷したあとで、オンラインストア側のキャンセル・返金が分かった注文。
      // 顧客情報を削除した注文にも出す（削除したあとで分かることもあるため）。
      const box = createElement("ul", undefined, "order-problems");
      box.append(createElement("li", "出荷後に判明: " + order.hold + " 確認してください。" +
        (order.customerErased ? "" : "出荷を取り消すと、出荷停止中の未出荷に戻ります。")));
      contents.append(box);
    }
    // 顧客情報を削除した注文は、お届け先が残っていないので、出荷の取り消しはできない
    if (!order.customerErased) {
      actions.append(createMoreActions([
        createButton("出荷を取り消す", "unship-order", order.id, "small-button is-danger"),
        createButton("顧客情報を削除", "erase-customer", order.id, "small-button is-danger"),
      ]));
    }
  }
  row.append(head, address, contents, actions);
  return row;
}

// 「その他の操作」を押すと開く、小さなメニューを作る（めったに使わない操作・取り消しにくい操作を入れる）
function createMoreActions(buttons) {
  const more = createElement("details", undefined, "order-more");
  more.append(createElement("summary", "その他の操作"));
  for (const button of buttons) more.append(button);
  return more;
}

// ---------- 描画：商品管理の商品一覧 ----------

function renderProductList() {
  const body = document.querySelector("#product-body");
  body.replaceChildren();
  for (const product of state.products) {
    const nameCell = createElement("td");
    nameCell.append(createElement("strong", product.name), createElement("small", product.code, "code"));

    const alertCell = createElement("td", formatNumber(product.alertLevel), "num");
    alertCell.dataset.label = "発注の目安";

    const actions = createElement("div", undefined, "actions");
    actions.append(createButton("編集", "edit-product", product.id));
    if (ordersUsingProduct(state, product).length > 0) {
      // 注文に入っている商品は、出荷の記録を残すために削除できない
      actions.append(createElement("small", "注文で使用中（削除不可）", "code"));
    } else {
      actions.append(createButton("削除", "remove-product", product.id, "small-button is-danger"));
    }
    const actionCell = createElement("td");
    actionCell.append(actions);

    const row = createElement("tr");
    row.append(nameCell, alertCell, actionCell);
    body.append(row);
  }
  document.querySelector("#product-empty").hidden = state.products.length > 0;
}

function fillSenderForm() {
  for (const key of Object.keys(defaultSender())) {
    senderForm.elements[key].value = state.sender[key];
  }
}

// ---------- 操作：入庫・出庫を登録する ----------

// 入庫のフォームと出庫のフォームに、同じ処理を付ける
for (const entry of MOVEMENT_FORMS) {
  const form = entry.form;

  form.addEventListener("submit", function (event) {
    event.preventDefault(); // ページの再読み込みを止める

    const result = addMovement(state, {
      productId: form.elements.productId.value,
      type: entry.type,
      quantity: form.elements.quantity.value,
      date: form.elements.date.value,
      note: form.elements.note.value,
    });

    showErrors(form, entry.type, result.ok ? {} : result.errors);
    if (!result.ok) return;

    const product = findProduct(state, result.movement.productId);
    // 保存できなかったときは、入力した内容を残しておく（もう一度押せるように）
    if (!commit(product.name + " の" + TYPE_LABELS[entry.type] + "を " + result.movement.quantity + " 個、登録しました。")) return;

    // 続けて入力しやすいよう、数量とメモだけ空にする（商品と日付は残す）
    form.elements.quantity.value = "";
    form.elements.note.value = "";
    form.elements.quantity.focus();
  });

  form.elements.productId.addEventListener("change", renderStockHints);
  form.elements.date.value = today();
  form.elements.date.max = today(); // 未来の日付は選べないようにする
}

// 在庫一覧の「入庫を登録」ボタン → 入庫登録の画面に、商品を選んだ状態で移動する
document.querySelector("#stock-body").addEventListener("click", function (event) {
  const button = event.target.closest("button[data-action='start-in']");
  if (!button) return;

  inForm.elements.productId.value = button.dataset.id;
  showErrors(inForm, "in", {}); // 前に出したエラーの表示が残っていたら消す（別の商品を登録し直す場面なので）
  renderStockHints();
  location.hash = "in";
  // hashchange は少し遅れて起きる。隠れている入力欄にはカーソルを置けないので、
  // 先に自分で画面を切り替えてから、数量の入力欄に移動する。
  showView();
  inForm.elements.quantity.focus();
});

// 記録の取消（「入庫履歴（最新5件）」と「入出庫履歴」の両方の表で使う）
// 行ごとにイベントを付けず、表全体でクリックを受けて、押されたボタンを調べる（イベントの委任）。
document.querySelectorAll(".movement-rows").forEach(function (body) {
  body.addEventListener("click", function (event) {
    const button = event.target.closest("button[data-action='remove-movement']");
    if (!button) return;
    if (!confirm("この履歴を取り消します。よろしいですか？")) return;

    const result = removeMovement(state, Number(button.dataset.id));
    if (!result.ok) {
      showToast(result.error);
      return;
    }
    commit("履歴を取り消しました。");
  });
});

filterProduct.addEventListener("change", renderHistory);
filterType.addEventListener("change", renderHistory);

// ---------- 操作：注文 ----------

// 「注文のCSVを選ぶ」ボタン → 隠してあるファイル選択を開く
document.querySelector("#import-button").addEventListener("click", function () {
  importFile.click();
});

// 取り込めるファイルの大きさの上限（10MB。注文のCSVは、数千件でも数MBにおさまる）
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

// 選ばれたファイルの中身を文字にして返す。読めなければ null。
// （アップロードはしない。このブラウザの中だけで処理する）
async function readFileAsText(file) {
  try {
    return decodeCsvBytes(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    return null; // ファイルが消された・開けないなど
  }
}

// 取り込みのあとで、人の目で確かめてほしいことを文の一覧にして返す
// （取り込まなかった注文とその理由、内容が変わっていた注文、出荷を止めた注文など）
function buildImportNotes(parsed, result, held) {
  const notes = [];
  for (const orderNo of result.updated) {
    notes.push("注文 " + orderNo + ": 取り込み済みの内容と異なっていたため、新しい内容に更新しました。伝票用データを作成済みの場合は、作り直してください。");
  }
  for (const orderNo of result.released) {
    // 「支払い済みになった」とは書かない。代金引換の注文は、未入金に直ったときに止めるのをやめるため
    notes.push("注文 " + orderNo + ": 支払いの状態を確認できたため、出荷できる状態に戻しました。");
  }
  for (const orderNo of result.codChanged) {
    const changed = state.orders.find(function (o) { return o.orderNo === orderNo; });
    if (changed.cod) {
      notes.push("注文 " + orderNo + ": 支払い方法が代金引換に変わりました。伝票は「コレクト」で発行してください。作成済みの伝票用データ（発払い）がある場合は、使用しないでください。");
    } else {
      notes.push("注文 " + orderNo + ": 支払い方法が代金引換ではなくなりました。" +
        (changed.hold ? "出荷を停止しているため、解除したあとで、伝票用データ（発払い）の作成対象になります。" : "伝票用データ（発払い）の作成対象になります。"));
    }
  }
  for (const order of parsed.orders) {
    const imported = state.orders.find(function (o) { return o.orderNo === order.orderNo; });
    if (order.hold && imported && imported.hold) {
      notes.push("注文 " + order.orderNo + ": 出荷を停止しています。" + imported.hold);
    }
  }
  for (const orderNo of result.changedShipped) {
    notes.push("注文 " + orderNo + ": 出荷済みですが、オンラインストア側の内容（お届け先・商品）が変更されています。このアプリの内容は更新していません。");
  }
  for (const item of parsed.excluded) {
    const existing = state.orders.find(function (order) { return order.orderNo === item.orderNo; });
    // このアプリでも出荷済み、オンラインストアでも出荷済みなら、食い違いはない。
    // 出荷を重ねるほど、取り込むたびに同じお知らせが増えていくので、出さない。
    if (existing && existing.status === "shipped" && item.kind === "fulfilled") continue;

    let note = "注文 " + item.orderNo + ": 取り込みませんでした。" + item.reason;
    if (held.includes(item.orderNo)) {
      note += " このアプリでは未出荷のままだったため、出荷を停止しました。一覧で確認してください。";
    }
    if (existing && existing.status === "shipped" && (item.kind === "cancelled" || item.kind === "payment")) {
      note += " このアプリでは出荷済みになっています。確認してください。";
    }
    notes.push(note);
  }
  return notes;
}

// ファイルが選ばれたとき。 読む → 解析する → 取り込む → 結果を知らせる
importFile.addEventListener("change", async function () {
  const file = importFile.files[0];
  if (!file) return;
  // まちがえて大きなファイル（動画など）を選んだときに、全部を読みこんで画面が固まるのを防ぐ
  if (file.size > MAX_IMPORT_BYTES) {
    importFile.value = "";
    alert("注文を取り込めませんでした。\n\nファイルが大きすぎます。（10MB まで）Shopify から書き出したCSVファイルを指定してください。");
    return;
  }

  const text = await readFileAsText(file);
  importFile.value = ""; // 同じファイルをもう一度選べるようにする
  if (text === null) {
    alert("注文を取り込めませんでした。\n\nファイルを読み込めないか、文字コードを判別できません。Shopify から書き出したCSVファイルを、そのまま指定してください。");
    return;
  }

  const parsed = parseShopifyOrders(text);
  if (!parsed.ok) {
    alert("注文を取り込めませんでした。\n\n" + parsed.error);
    return;
  }

  // true … 取り込み済みの未出荷の注文は、オンラインストアの新しい内容に直す
  const result = addOrders(state, parsed.orders, true);
  // 取り込んだあとでキャンセル・出荷済みになった注文は、出荷を止める
  const held = holdExcludedOrders(state, parsed.excluded);
  const notes = buildImportNotes(parsed, result, held);

  orderFilter.value = "pending";
  const saved = commit(
    result.added + " 件の注文を取り込みました。" +
    (result.skipped > 0 ? "（取り込み済みの " + result.skipped + " 件はスキップしました）" : "") +
    (notes.length > 0 ? "（お知らせが " + notes.length + " 件あります。注文一覧の上に表示しています）" : "")
  );
  if (!saved) return; // 保存できなかったときは、取り込み自体をなかったことにしている
  // お届け先と商品は同じで、支払いの状態・支払い方法だけが変わった注文。
  // 「追加」「内容を更新」「取り込み済み」のどれにも入らないので、あるときだけ別に数えて出す。
  const paymentOnly = new Set(result.released.concat(result.heldForPayment, result.codChanged).filter(function (orderNo) {
    return !result.updated.includes(orderNo);
  })).size;
  showOrderNotice(
    "取り込みの結果: 追加 " + result.added + " 件 / 内容を更新 " + result.updated.length + " 件 / 取り込み済み " + result.skipped + " 件 / 対象外 " + parsed.excluded.length + " 件" +
      (paymentOnly > 0 ? " / 支払いのみ変更 " + paymentOnly + " 件" : ""),
    notes
  );
});

// 注文の取り込みや、伝票用データの作成の結果を、注文の一覧の上に出す。
// 確認が必要なこと（notes）がなければ出さない。
// （数秒で消えるお知らせだと読み切れないので、「閉じる」を押すまで残す）
function showOrderNotice(title, notes) {
  const list = document.querySelector("#order-notice-list");
  list.replaceChildren();
  for (const note of notes) list.append(createElement("li", note));
  document.querySelector("#order-notice-title").textContent = title;
  document.querySelector("#order-notice").hidden = notes.length === 0;
}

document.querySelector("#order-notice-close").addEventListener("click", function () {
  document.querySelector("#order-notice").hidden = true;
});

document.querySelector("#sample-orders").addEventListener("click", function () {
  // false … すでにある注文には触らない（ないものだけ足す）
  const result = addOrders(state, createSampleOrders(), false);
  commit(result.added > 0 ? "サンプル注文を " + result.added + " 件追加しました。" : "サンプル注文は、すでに追加されています。");
});

document.querySelector("#export-yamato").addEventListener("click", function () {
  // 対象: 出荷できて、まだ伝票用データを作っていない注文（store.js の ordersReadyForLabel）
  // （発送できない注文の伝票を作らない。同じ注文の伝票を2回作らない）
  const targets = ordersReadyForLabel(state);
  if (targets.length === 0) return;

  const built = buildYamatoRows(targets, state.sender, today());
  if (!built.ok) {
    alert("伝票用データを作成できませんでした。\n\n" + built.errors.join("\n"));
    return;
  }
  // 住所が長すぎるなど、問題のある注文はその注文だけ外して、理由を一覧の上に出す
  const notes = [];
  for (const item of built.skipped) {
    notes.push(item.errors.join(" ") + " オンラインストアで修正してから、注文CSVを取り込み直してください。");
  }
  if (built.exported.length === 0) {
    showOrderNotice("伝票用データ: 作成できる注文がありませんでした（" + built.skipped.length + " 件に問題があります）", notes);
    return;
  }

  // 先に「作成済み」の印を保存する。保存できなかったら、ファイルも作らない
  // （印が付いていないのにファイルだけある、という食い違いを作らないため）
  for (const order of built.exported) order.labelExportedAt = today();
  const saved = commit(
    built.exported.length + " 件分の伝票用データを保存しました。" +
    (state.sender.billingCode === "" || state.sender.fareNo === "" ? "（ご請求先顧客コード・運賃管理番号が未入力です。画面下部の「発送元の設定」で入力できます）" : "")
  );
  if (!saved) return;
  downloadYamatoCsv("yamato-b2-" + today() + ".csv", built.rows);
  showOrderNotice("伝票用データ: " + built.exported.length + " 件を保存 / " + built.skipped.length + " 件は作成できませんでした", notes);
});

document.querySelector("#order-list").addEventListener("click", function (event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const orderId = Number(button.dataset.id);
  const order = findOrder(state, orderId);
  if (!order) return; // 別のタブで消された直後など
  const action = button.dataset.action;

  // どのボタンが押されたかで分ける。store.js の関数は { ok: true / false } を返すので、
  // うまくいったときだけ保存して「〜しました」と知らせる。

  if (action === "ship-order") {
    const result = shipOrder(state, orderId);
    if (!result.ok) {
      alert("出荷済みにできませんでした。\n\n" + result.problems.join("\n"));
      return;
    }
    commit("注文 " + order.orderNo + " を出荷済みにしました。在庫から出庫を登録しました。");
    return;
  }

  if (action === "reset-label") {
    if (!resetLabel(state, orderId).ok) return;
    commit("注文 " + order.orderNo + " を「伝票用データ未作成」に戻しました。次回の伝票用データ保存時に、再度対象になります。");
    return;
  }

  if (action === "release-hold") {
    if (!confirm("注文 " + order.orderNo + " は、次の理由で出荷を停止しています。\n\n" + order.hold + "\n\nオンラインストアで確認し、出荷して問題ない場合のみ進めてください。" +
      (order.labelExportedAt ? "\nこの注文は伝票用データを作成済みです。伝票を作り直す場合は、解除のあとで「伝票用データを作り直す」を押してください。" : "") +
      "\n\n出荷できる状態に戻しますか？")) return;
    if (!releaseHold(state, orderId).ok) return;
    commit("注文 " + order.orderNo + " を、出荷できる状態に戻しました。");
    return;
  }

  if (action === "erase-customer") {
    if (!confirm("注文 " + order.orderNo + " の顧客情報（氏名・住所・電話番号）を削除します。元に戻せません。\n（注文番号・商品・出荷日は残ります。削除後は、出荷の取り消しができなくなります）\n\nよろしいですか？")) return;
    const result = eraseCustomer(state, orderId);
    if (!result.ok) {
      alert(result.error);
      return;
    }
    commit("注文 " + order.orderNo + " の顧客情報を削除しました。");
    return;
  }

  if (action === "unship-order") {
    if (!confirm("注文 " + order.orderNo + " の出荷を取り消して、在庫を元に戻します。\n取り消した注文は「要確認・出荷停止中」になります。オンラインストアで注文の状態を確認してから、「その他の操作」の「確認済みにして出荷可能に戻す」で解除してください。\n\nよろしいですか？")) return;
    const result = unshipOrder(state, orderId);
    if (!result.ok) {
      alert(result.error);
      return;
    }
    commit("注文 " + order.orderNo + " を未出荷（要確認）に戻しました。");
    return;
  }

  if (action === "remove-order") {
    if (!confirm("注文 " + order.orderNo + " を削除します。よろしいですか？")) return;
    if (!removeOrder(state, orderId).ok) return;
    commit("注文 " + order.orderNo + " を削除しました。");
  }
});

orderFilter.addEventListener("change", renderOrderList);

// スマホでは手順の箱が縦に並ぶので、注文の一覧まで一気に進めるボタンを置いている
document.querySelector("#jump-orders").addEventListener("click", function () {
  orderFilter.scrollIntoView({ behavior: "smooth", block: "start" });
});

// ---------- 操作：商品管理・発送元 ----------

// 商品のフォームは「新しく登録する」と「登録済みの商品を編集する」の両方で使う。
// editingProductId（ファイルの先頭にある）に商品の id が入っているあいだは、編集中。

// フォームの見た目を、登録用（productId が null）か編集用に切り替える
function setProductFormMode(productId) {
  editingProductId = productId;
  const editing = productId !== null;
  const product = editing ? findProduct(state, productId) : null;

  productForm.reset(); // 入力欄を最初の状態に戻す
  showErrors(productForm, "product", {});
  document.querySelector("#product-form-title").textContent = editing ? "商品を編集する" : "商品を登録する";
  document.querySelector("#product-submit").textContent = editing ? "変更を保存する" : "登録する";
  document.querySelector("#product-cancel").hidden = !editing;
  // 編集では、商品コードは変えられない。初期在庫数も使わない（在庫は入庫・出庫で動かす）。
  productForm.elements.code.disabled = editing;
  document.querySelector("#product-initial-field").hidden = editing;
  document.querySelector("#product-initial-hint").hidden = editing;
  document.querySelector("#product-code-hint").textContent = editing
    ? "商品コードは変更できません。（オンラインストアの「SKU」と紐づける番号のため）"
    : "オンラインストアの商品の「SKU」と同じ値にすると、注文と自動で紐づきます。";

  if (editing) {
    productForm.elements.code.value = product.code;
    productForm.elements.name.value = product.name;
    productForm.elements.alertLevel.value = product.alertLevel;
  }
}

productForm.addEventListener("submit", function (event) {
  event.preventDefault();

  if (editingProductId !== null) {
    const result = updateProduct(state, editingProductId, {
      name: productForm.elements.name.value,
      alertLevel: productForm.elements.alertLevel.value,
    });
    showErrors(productForm, "product", result.ok ? {} : result.errors);
    if (!result.ok) return;

    if (!commit(result.product.name + " の変更を保存しました。")) return;
    setProductFormMode(null);
    return;
  }

  const result = addProduct(state, {
    code: productForm.elements.code.value,
    name: productForm.elements.name.value,
    alertLevel: productForm.elements.alertLevel.value,
    initialStock: productForm.elements.initialStock.value,
  });

  showErrors(productForm, "product", result.ok ? {} : result.errors);
  if (!result.ok) return;

  if (!commit(result.product.name + " を登録しました。")) return;
  productForm.reset();
  productForm.elements.code.focus();
});

document.querySelector("#product-cancel").addEventListener("click", function () {
  setProductFormMode(null);
});

document.querySelector("#product-body").addEventListener("click", function (event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const product = findProduct(state, Number(button.dataset.id));
  if (!product) return; // 別のタブで消された直後など

  if (button.dataset.action === "edit-product") {
    setProductFormMode(product.id);
    productForm.elements.name.focus();
    return;
  }

  // ここから下は削除
  const ok = confirm("「" + product.name + "」と、この商品の入庫・出庫の履歴をすべて削除します。よろしいですか？");
  if (!ok) return;
  const result = removeProduct(state, product.id);
  if (!result.ok) {
    alert(result.error);
    return;
  }
  if (!commit(product.name + " を削除しました。")) return;
  if (editingProductId === product.id) setProductFormMode(null); // 編集中の商品を消したら、登録用に戻す
});

senderForm.addEventListener("submit", function (event) {
  event.preventDefault();

  const input = {};
  for (const key of Object.keys(defaultSender())) {
    input[key] = senderForm.elements[key].value;
  }
  // 先に、伝票に入れられる値かを確かめる（伝票で使えない文字など。exchange.js）。
  // ここで止めないと、保存はできたのに、伝票を作るときに初めて断られる。
  const yamatoErrors = checkSenderForYamato(input);
  if (Object.keys(yamatoErrors).length > 0) {
    showErrors(senderForm, "sender", yamatoErrors);
    return;
  }

  const result = updateSender(state, input);
  showErrors(senderForm, "sender", result.ok ? {} : result.errors);
  if (!result.ok) return;

  if (!commit("発送元を保存しました。")) return;
  fillSenderForm();
});

// ---------- 操作：CSV で保存 ----------

// ヤマト B2クラウド用のCSVを保存する。文字コードは Shift_JIS にする。
// 中身にカンマや改行が入らないよう buildYamatoRows で整えてあるので、そのままカンマでつなぐ。
function downloadYamatoCsv(filename, rows) {
  const text = rows.map(function (row) { return row.join(","); }).join("\r\n") + "\r\n";
  downloadBlob(filename, new Blob([encodeShiftJis(text).bytes], { type: "text/csv" }));
}

// Excel で開いたときに日本語が文字化けしないよう、ファイルの先頭に付ける印（BOM）。目に見えない文字。
const BOM = "\uFEFF";

function downloadCsv(filename, rows) {
  downloadBlob(filename, new Blob([BOM + toCsv(rows)], { type: "text/csv;charset=utf-8" }));
}

document.querySelector("#csv-stock").addEventListener("click", function () {
  const rows = [["商品コード", "商品名", "入庫の合計", "出庫の合計", "現在の在庫", "出荷待ち", "出荷後の残り", "発注の目安", "状態"]];
  for (const product of state.products) {
    const info = getStockInfo(state, product);
    rows.push([
      product.code, product.name, info.inTotal, info.outTotal, info.stock,
      info.reserved, info.left, product.alertLevel, STATUS_LABELS[info.status],
    ]);
  }
  downloadCsv("zaiko-" + today() + ".csv", rows);
});

document.querySelector("#csv-history").addEventListener("click", function () {
  const rows = [["日付", "種類", "商品コード", "商品名", "数量", "メモ"]];
  for (const movement of sortNewestFirst(state.movements)) {
    const product = findProduct(state, movement.productId);
    rows.push([
      movement.date, TYPE_LABELS[movement.type], product ? product.code : "",
      product ? product.name : "", movement.quantity, movement.note,
    ]);
  }
  downloadCsv("rireki-" + today() + ".csv", rows);
});

// ---------- 操作：リセット ----------

document.querySelector("#reset-sample").addEventListener("click", function () {
  if (!confirm("現在のデータを削除し、サンプルデータに戻します。よろしいですか？")) return;
  state = createSampleState();
  // 保存できなかったときは、元の内容に戻っている。書きかけのフォームには触らない
  if (!commit("サンプルデータに戻しました。")) return;
  setProductFormMode(null);
  fillSenderForm();
});

document.querySelector("#clear-all").addEventListener("click", function () {
  if (!confirm("商品・履歴・注文をすべて削除します。元に戻せません。よろしいですか？")) return;
  state = createEmptyState();
  if (!commit("すべてのデータを削除しました。")) return;
  setProductFormMode(null);
  fillSenderForm();
});

// ---------- 最初の表示 ----------

fillSenderForm();
showView();
document.querySelector("#load-error").hidden = !loadBroken;
if (loaded.status === "first") {
  // 初めて開いたときだけ、サンプルデータを保存する
  if (!commit()) {
    // まだ何も操作していないので、「いまの操作は…」ではなく、この場面に合った文にする
    showSaveWarning("このブラウザではデータを保存できません。サンプルデータを表示していますが、操作しても保存されません。（シークレットモードや、サイトデータの保存を制限する設定になっていないか確認してください）");
  }
} else {
  render(); // 読み込めたとき・読めなかったときは、保存し直さない
}
