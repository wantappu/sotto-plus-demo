// ==========================================================
// そっと+ 在庫管理：データと計算の部分（画面には触らない）
//
// データの持ち方（state という1つのまとまりに、全部入っている）
//
//   products … 商品の一覧
//     { id, code（商品コード）, name（商品名）, alertLevel（発注の目安） }
//
//   movements … 入庫・出庫の記録（画面では「入出庫履歴」）
//     { id, productId, type（"in" = 入庫 / "out" = 出庫）, quantity（数量）, date（日付）, note（メモ）,
//       orderId … 注文の出荷で自動的に作った記録だけに付く（どの注文の出庫か） }
//
//   orders … オンラインストア（Shopify）の注文
//     { id, orderNo（注文番号）, orderedAt（注文日）, orderedTime（注文の時刻。同じ日の注文の順番に使う）,
//       status … "pending" = 未出荷 / "shipped" = 出荷済み
//       shippedAt … 出荷済みにした日（未出荷なら ""）
//       customer: { name, zip, address, building, phone } … お届け先
//       items: [{ code, name, quantity }] … 注文された商品
//       labelExportedAt … 伝票用データを作った日（まだなら ""）
//       hold … 出荷を止めている理由の文（止めていなければ ""）。画面では「要確認」と出る
//       holdKind … 止めた理由の種類。"payment" = 支払いの確認待ち
//                  / "store" = オンラインストアで確かめる必要があるもの（キャンセル、出荷の取り消しなど）
//       holdConfirmed … 人が確かめて解除した「支払いの確認待ち」の理由。同じ理由では、もう一度止めない
//       cod … 代金引換（代引き）の注文なら true。伝票の種類がちがうので、伝票用データには入れない
//       customerErased … お客様情報を消したら true }
//
//   sender … 発送元（伝票の「ご依頼主」） { name, zip, address, building, phone, billingCode, fareNo }
//   nextId … 次に使う番号（商品・記録・注文で共通の通し番号）
//
// コードの名前と、画面の言葉
//   alertLevel = 発注の目安 / reserved = 出荷待ち（未出荷の注文に入っている数） / movement = 入出庫の記録
//
// 大事な考え方
//   「今の在庫数」はどこにも保存しない。
//   毎回、入庫の合計 − 出庫の合計 で計算する。
//   こうすると、記録と在庫数が食い違うことが起きない。
// ==========================================================

const STORAGE_KEY = "sotto-inventory-v1"; // ブラウザに保存するときの名前
const MAX_QUANTITY = 999999;              // 1回に入力できる数量の上限
// 「発注の目安」「初期在庫数」が正しくないときのエラー文
const COUNT_ERROR = "0 以上 " + MAX_QUANTITY.toLocaleString("ja-JP") + " 以下の整数で入力してください。";

// ---------- 日付の道具 ----------

// Date を "2026-12-03" の形の文字にする
function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}

function today() {
  return formatDate(new Date());
}

// n 日前の日付（サンプルデータ用）
function daysAgo(n) {
  const date = new Date();
  date.setDate(date.getDate() - n);
  return formatDate(date);
}

// "2026-02-30" のような存在しない日付をはじく
function isRealDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parts = text.split("-").map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return formatDate(date) === text;
}

// ---------- 入力値の道具 ----------

// "12" → 12。小数・マイナス・文字・空欄は null を返す
function parseWholeNumber(value) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  return Number(text);
}

// 文字の幅を数える。半角は1、全角は2。
// ヤマトの伝票は「全角16文字（半角32文字）まで」のように幅で上限が決まっているため。
function textWidth(text) {
  let width = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    // 半角の英数字・記号（〜0x7e）と、半角カタカナ（0xff61〜0xff9f）は幅1
    width += code <= 0x7e || (code >= 0xff61 && code <= 0xff9f) ? 1 : 2;
  }
  return width;
}

// 電話番号として正しい形か。
//   ・半角の数字とハイフンだけ
//   ・全部で15文字まで
//   ・ハイフンを取った数字が 10桁（固定電話）か 11桁（携帯電話）
// 発送元の保存（updateSender）と、伝票用データを作るとき（exchange.js）の両方で使う。
function isValidPhone(phone) {
  if (!/^[0-9-]+$/.test(phone)) return false;
  if (phone.length > 15) return false;           // 伝票の電話番号の欄は15文字まで
  const digits = phone.replace(/-/g, "");
  return digits.length === 10 || digits.length === 11;
}

// ---------- 状態（データ全体）----------

// 伝票の「ご依頼主」に入れる発送元の初期値（架空の住所）
function defaultSender() {
  return {
    name: "そっと+ 出荷センター",
    zip: "420-0000",
    address: "静岡県静岡市葵区サンプル町1-2-3",
    building: "",
    phone: "054-000-0000",
    billingCode: "",  // ヤマトと契約すると決まる「ご請求先顧客コード」
    fareNo: "",       // 同じく「運賃管理番号」
  };
}

function createEmptyState() {
  return { products: [], movements: [], orders: [], sender: defaultSender(), nextId: 1 };
}

function findProduct(state, productId) {
  return state.products.find(function (product) {
    return product.id === productId;
  });
}

function findOrder(state, orderId) {
  return state.orders.find(function (order) { return order.id === orderId; });
}

// 商品コードが同じかどうか（前後の空白と、大文字・小文字のちがいは無視する）
// オンラインストアの SKU は "sp-001" のように小文字で入っていることがあるため。
function isSameCode(a, b) {
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

// 商品コードから商品を探す（注文の商品と結び付けるときに使う）
function findProductByCode(state, code) {
  if (String(code).trim() === "") return undefined;
  return state.products.find(function (product) {
    return isSameCode(product.code, code);
  });
}

// ---------- 在庫の計算 ----------

// 商品1つについて、入庫合計・出庫合計・現在の在庫を計算する
function getTotals(state, productId) {
  let inTotal = 0;
  let outTotal = 0;
  for (const movement of state.movements) {
    if (movement.productId !== productId) continue;
    if (movement.type === "in") {
      inTotal += movement.quantity;
    } else {
      outTotal += movement.quantity;
    }
  }
  return { inTotal: inTotal, outTotal: outTotal, stock: inTotal - outTotal };
}

// 在庫の状態: "none"（在庫なし）/ "low"（残りわずか）/ "ok"（在庫あり）
// 「残りわずか」は、出荷待ち（reserved）を引いた残りで決める。
// 例: 在庫21・出荷待ち15・発注の目安20 → 今は21個あっても、出荷すると6個しか残らないので「残りわずか」。
function getStatus(stock, alertLevel, reserved) {
  if (stock <= 0) return "none";
  if (stock - reserved <= alertLevel) return "low";
  return "ok";
}

// ---------- 商品の登録・削除 ----------

// 成功: { ok: true, product }  失敗: { ok: false, errors: { 項目名: メッセージ } }
function addProduct(state, input) {
  const errors = {};
  const code = String(input.code).trim();
  const name = String(input.name).trim();
  const alertLevel = parseWholeNumber(input.alertLevel);
  const initialStock = parseWholeNumber(input.initialStock);

  if (code === "") {
    errors.code = "商品コードを入力してください。";
  } else if (code.length > 20) {
    errors.code = "商品コードは20文字以内で入力してください。";
  } else if (state.products.some(function (p) { return isSameCode(p.code, code); })) {
    errors.code = "この商品コードはすでに登録されています。";
  }

  if (name === "") {
    errors.name = "商品名を入力してください。";
  } else if (name.length > 40) {
    errors.name = "商品名は40文字以内で入力してください。";
  } else if (state.products.some(function (p) { return p.name === name; })) {
    errors.name = "この商品名はすでに登録されています。";
  }

  if (alertLevel === null || alertLevel > MAX_QUANTITY) {
    errors.alertLevel = COUNT_ERROR;
  }

  if (initialStock === null || initialStock > MAX_QUANTITY) {
    errors.initialStock = COUNT_ERROR;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors: errors };
  }

  const product = { id: state.nextId++, code: code, name: name, alertLevel: alertLevel };
  state.products.push(product);

  // 最初の在庫も「入庫の記録」として残す（在庫数を直接は持たないため）
  if (initialStock > 0) {
    state.movements.push({
      id: state.nextId++,
      productId: product.id,
      type: "in",
      quantity: initialStock,
      date: today(),
      note: "初期在庫",
    });
  }

  return { ok: true, product: product };
}

// 商品名と「発注の目安」を変える。
// 商品コードは変えられない（オンラインストアの SKU と結び付けるための番号なので）。
function updateProduct(state, productId, input) {
  const product = findProduct(state, productId);
  if (!product) {
    return { ok: false, errors: { name: "商品が見つかりません。" } };
  }
  const errors = {};
  const name = String(input.name).trim();
  const alertLevel = parseWholeNumber(input.alertLevel);

  if (name === "") {
    errors.name = "商品名を入力してください。";
  } else if (name.length > 40) {
    errors.name = "商品名は40文字以内で入力してください。";
  } else if (state.products.some(function (p) { return p.id !== productId && p.name === name; })) {
    errors.name = "この商品名はすでに登録されています。";
  }

  if (alertLevel === null || alertLevel > MAX_QUANTITY) {
    errors.alertLevel = COUNT_ERROR;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors: errors };
  }
  product.name = name;
  product.alertLevel = alertLevel;
  return { ok: true, product: product };
}

// この商品が入っている注文（未出荷・出荷済みのどちらも）を返す
function ordersUsingProduct(state, product) {
  return state.orders.filter(function (order) {
    return order.items.some(function (item) {
      return isSameCode(item.code, product.code);
    });
  });
}

// 商品と、その商品の入出庫の記録をまとめて消す。
// 注文（未出荷・出荷済みのどちらも）に入っている商品は消せない。
// 消してしまうと「出荷済みなのに出庫の記録がない注文」ができて、あとから確かめられなくなるため。
function removeProduct(state, productId) {
  const product = findProduct(state, productId);
  if (!product) {
    return { ok: false, error: "商品が見つかりません。" };
  }
  const used = ordersUsingProduct(state, product);
  if (used.length > 0) {
    const numbers = used.slice(0, 5).map(function (order) { return order.orderNo; }).join("、");
    return {
      ok: false,
      error: "「" + product.name + "」は注文（" + numbers + (used.length > 5 ? " ほか" : "") + "）に入っているため、削除できません。",
    };
  }
  state.products = state.products.filter(function (p) { return p.id !== productId; });
  state.movements = state.movements.filter(function (m) { return m.productId !== productId; });
  return { ok: true };
}

// ---------- 入庫・出庫の記録・取り消し ----------

function addMovement(state, input) {
  const errors = {};
  const product = findProduct(state, Number(input.productId));
  const quantity = parseWholeNumber(input.quantity);
  const date = String(input.date);
  const note = String(input.note || "").trim();

  if (!product) {
    errors.productId = "商品を選択してください。";
  }

  if (input.type !== "in" && input.type !== "out") {
    errors.type = "入庫か出庫を選択してください。";
  }

  if (quantity === null || quantity < 1) {
    errors.quantity = "1 以上の整数で入力してください。";
  } else if (quantity > MAX_QUANTITY) {
    errors.quantity = MAX_QUANTITY.toLocaleString("ja-JP") + " 以下で入力してください。";
  } else if (product && input.type === "out") {
    // 出庫は、今ある在庫までしか記録できない
    const stock = getTotals(state, product.id).stock;
    if (quantity > stock) {
      errors.quantity = "在庫が足りません。（現在の在庫: " + stock + "）";
    }
  }

  if (!isRealDate(date)) {
    errors.date = "日付を入力してください。";
  } else if (date > today()) {
    errors.date = "未来の日付は指定できません。";
  }

  if (note.length > 100) {
    errors.note = "メモは100文字以内で入力してください。";
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors: errors };
  }

  const movement = {
    id: state.nextId++,
    productId: product.id,
    type: input.type,
    quantity: quantity,
    date: date,
    note: note,
  };
  state.movements.push(movement);
  return { ok: true, movement: movement };
}

// 記録を1件取り消す。入庫を取り消すと在庫がマイナスになる場合は断る。
function removeMovement(state, movementId) {
  const movement = state.movements.find(function (m) { return m.id === movementId; });
  if (!movement) {
    return { ok: false, error: "履歴が見つかりません。" };
  }
  if (movement.orderId) {
    return { ok: false, error: "注文の出荷で登録された履歴です。「注文・出荷」で出荷を取り消してください。" };
  }
  if (movement.type === "in") {
    const stock = getTotals(state, movement.productId).stock;
    if (stock - movement.quantity < 0) {
      return { ok: false, error: "この入庫を取り消すと在庫がマイナスになるため、取り消せません。" };
    }
  }
  state.movements = state.movements.filter(function (m) { return m.id !== movementId; });
  return { ok: true };
}

// 履歴を新しい順に並べる（同じ日付なら、あとから記録したものが上）
function sortNewestFirst(movements) {
  return movements.slice().sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return b.id - a.id;
  });
}

// ---------- サンプルデータ ----------

// 初めて開いたときに入れておくデータ。3つの状態（あり・わずか・なし）が見えるようにしている。
function createSampleState() {
  const state = createEmptyState();
  const samples = [
    { code: "SP-001", name: "そっと+ ビタミンC", alertLevel: 20, moves: [
      ["in", 100, 14, "初回入荷"], ["out", 30, 10, "オンライン注文分"], ["out", 25, 5, "オンライン注文分"],
      ["in", 50, 3, "追加入荷"], ["out", 40, 1, "店舗向け出荷"],
    ] },
    { code: "SP-002", name: "そっと+ ミネラル", alertLevel: 20, moves: [
      ["in", 60, 14, "初回入荷"], ["out", 25, 8, "オンライン注文分"], ["out", 20, 2, "店舗向け出荷"],
    ] },
    { code: "SP-003", name: "そっと+ マルチビタミン", alertLevel: 20, moves: [
      ["in", 40, 14, "初回入荷"], ["out", 40, 4, "オンライン注文分"],
    ] },
  ];

  for (const sample of samples) {
    const product = { id: state.nextId++, code: sample.code, name: sample.name, alertLevel: sample.alertLevel };
    state.products.push(product);
    for (const move of sample.moves) {
      state.movements.push({
        id: state.nextId++,
        productId: product.id,
        type: move[0],
        quantity: move[1],
        date: daysAgo(move[2]),
        note: move[3],
      });
    }
  }
  addOrders(state, createSampleOrders(), false);
  return state;
}

// サンプルの注文（お客様の情報はすべて架空）。3件目は在庫が足りない例。
function createSampleOrders() {
  return [
    {
      orderNo: "#1001", orderedAt: daysAgo(1),
      customer: { name: "見本 花子", zip: "100-0000", address: "東京都千代田区サンプル町1-1-1", building: "サンプルマンション101", phone: "03-0000-0001" },
      items: [{ code: "SP-001", name: "そっと+ ビタミンC", quantity: 2 }],
    },
    {
      orderNo: "#1002", orderedAt: daysAgo(1),
      customer: { name: "見本 太郎", zip: "530-0000", address: "大阪府大阪市北区サンプル町2-2-2", building: "", phone: "06-0000-0002" },
      items: [{ code: "SP-001", name: "そっと+ ビタミンC", quantity: 1 }, { code: "SP-002", name: "そっと+ ミネラル", quantity: 1 }],
    },
    {
      orderNo: "#1003", orderedAt: today(),
      customer: { name: "見本 みどり", zip: "420-0000", address: "静岡県静岡市葵区サンプル町3-3-3", building: "", phone: "054-000-0003" },
      items: [{ code: "SP-003", name: "そっと+ マルチビタミン", quantity: 1 }],
    },
  ];
}

// ---------- 保存と読み込み ----------

// 保存してあるデータが、想定している形かどうかを確かめる。
// 配列があるかだけでなく、中の1件ずつ（商品・記録・注文）も見る。
// ここを通ったデータは、ほかの関数が安心して計算に使える。
function isValidState(data) {
  function isCount(value) { return Number.isInteger(value) && value >= 0; }
  function isText(value) { return typeof value === "string"; }

  if (!data || typeof data !== "object") return false;
  if (!Array.isArray(data.products) || !Array.isArray(data.movements)) return false;
  if (!Number.isInteger(data.nextId) || data.nextId < 1) return false;
  // 注文と発送元は、あとから足した項目。古い保存データにはなくてもよい。
  if (data.orders !== undefined && !Array.isArray(data.orders)) return false;
  if (data.sender !== undefined && (data.sender === null || typeof data.sender !== "object")) return false;

  // 中身（各項目）が、どれも文字になっているか。数字や null がまざっていると、伝票を作るときに止まってしまう。
  function allText(object) {
    return Object.keys(object).every(function (key) { return isText(object[key]); });
  }
  if (data.sender !== undefined && !allText(data.sender)) return false;

  const productsOk = data.products.every(function (p) {
    return p && Number.isInteger(p.id) && isText(p.code) && isText(p.name) && isCount(p.alertLevel);
  });
  const movementsOk = data.movements.every(function (m) {
    return m && Number.isInteger(m.id) && Number.isInteger(m.productId) &&
      (m.type === "in" || m.type === "out") && isCount(m.quantity) && m.quantity > 0 &&
      isText(m.date) && isText(m.note);
  });
  const ordersOk = (data.orders || []).every(function (o) {
    return o && Number.isInteger(o.id) && isText(o.orderNo) && isText(o.orderedAt) &&
      (o.status === "pending" || o.status === "shipped") &&
      o.customer !== null && typeof o.customer === "object" && allText(o.customer) &&
      Array.isArray(o.items) && o.items.every(function (item) {
        return item && isText(item.code) && isText(item.name) && isCount(item.quantity) && item.quantity > 0;
      });
  });
  if (!productsOk || !movementsOk || !ordersOk) return false;

  // 番号（id）は、商品・記録・注文の全部で重ならず、nextId より小さいこと。
  // ここがくずれていると、新しく作ったものに、すでにある番号が付いてしまう。
  const ids = data.products.concat(data.movements, data.orders || []).map(function (item) { return item.id; });
  const noDuplicate = new Set(ids).size === ids.length;
  const belowNext = ids.every(function (id) { return id >= 1 && id < data.nextId; });
  return noDuplicate && belowNext;
}

// ブラウザに保存してある文字をそのまま読む。何もなければ null。
// （シークレットモードなどで読めない場合も null）
function readStoredText(storage) {
  try {
    return storage.getItem(STORAGE_KEY);
  } catch (error) {
    return null;
  }
}

// 保存データを読んで、どういう状況だったかも一緒に返す。
//   status "first"  … 何も保存されていない（初めて開いた）→ サンプルデータで始める
//   status "ok"     … 読み込めた
//   status "broken" … 保存はあるのに読めない → 空のデータを返す。元の文字（raw）はそのまま残す
// 「初めて」と「読めない」を分けるのが大事。同じ扱いにすると、読めなかっただけの
// 大事なデータを、サンプルデータで上書きして消してしまう。
function loadStateDetailed(storage) {
  const raw = readStoredText(storage);
  if (raw === null) {
    return { status: "first", state: createSampleState(), raw: null };
  }
  try {
    const data = JSON.parse(raw);
    if (isValidState(data)) {
      // 注文機能を足す前に保存されたデータにも対応する
      if (!Array.isArray(data.orders)) data.orders = [];
      data.sender = Object.assign(defaultSender(), data.sender);
      return { status: "ok", state: data, raw: raw };
    }
  } catch (error) {
    // JSON として読めなかった
  }
  return { status: "broken", state: createEmptyState(), raw: raw };
}

// 保存データを読む。なければサンプルデータ、読めなければ空のデータを返す。
// （アプリ本体は loadStateDetailed を使う。これは、データだけほしいテスト用）
function loadState(storage) {
  return loadStateDetailed(storage).state;
}

// 保存できたら true。（シークレットモードなどで保存できない場合は false）
function saveState(storage, state) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (error) {
    return false;
  }
}

// ---------- 発送元の設定 ----------

// 発送元（伝票の「ご依頼主」）を保存する。文字数の上限はヤマト B2クラウドの仕様に合わせている。
function updateSender(state, input) {
  const errors = {};
  const sender = {};
  for (const key of Object.keys(defaultSender())) {
    sender[key] = String(input[key] || "").trim();
  }

  if (sender.name === "") {
    errors.name = "名前を入力してください。";
  } else if (textWidth(sender.name) > 32) {
    errors.name = "全角16文字（半角32文字）以内で入力してください。";
  }

  if (!/^\d{3}-?\d{4}$/.test(sender.zip)) {
    errors.zip = "半角数字で「123-4567」の形で入力してください。";
  }

  if (!isValidPhone(sender.phone)) {
    errors.phone = "半角の数字とハイフンで入力してください。（例: 054-000-0000）";
  }

  if (sender.address === "") {
    errors.address = "住所を入力してください。";
  } else if (textWidth(sender.address) > 64) {
    errors.address = "全角32文字（半角64文字）以内で入力してください。";
  }

  if (textWidth(sender.building) > 32) {
    errors.building = "全角16文字（半角32文字）以内で入力してください。";
  }

  if (sender.billingCode !== "" && !/^\d{9,12}$/.test(sender.billingCode)) {
    errors.billingCode = "半角数字 9〜12桁で入力してください。（ハイフンなし）";
  }

  if (sender.fareNo !== "" && !/^\d{2}$/.test(sender.fareNo)) {
    errors.fareNo = "半角数字 2桁で入力してください。（例: 01）";
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors: errors };
  }
  state.sender = sender;
  return { ok: true };
}

// ---------- 注文と出荷 ----------

// 注文をまとめて追加する。
//   ・初めての注文番号               → 追加する（added）
//   ・同じ注文番号で、中身も同じ     → 何もしない（skipped。二重取り込みの防止）
//   ・同じ注文番号で、中身がちがう
//       未出荷なら  → 新しい内容に直す（updated）。作ってあった伝票用データは古いので、印を消す
//       出荷済みなら → 直さずに知らせる（changedShipped）。もう発送してしまっているため
//
// updateExisting が true のときだけ、取り込み済みの注文を直す（オンラインストアのCSVの取り込み用）。
// サンプルの注文を入れるときは false。「ないものを足すだけ」で、今ある注文には触らない。
function addOrders(state, orders, updateExisting) {
  // heldForPayment … 取り込み済みだった注文のうち、支払いの状態が変わって出荷を止めたもの
  // codChanged     … 未出荷の注文のうち、支払い方法が「代金引換」に変わった・代金引換ではなくなったもの
  const result = { added: 0, skipped: 0, updated: [], changedShipped: [], released: [], heldForPayment: [], codChanged: [] };

  for (const order of orders) {
    const existing = state.orders.find(function (o) { return o.orderNo === order.orderNo; });

    if (!existing) {
      state.orders.push({
        id: state.nextId++,
        orderNo: order.orderNo,
        orderedAt: order.orderedAt || today(), // 注文日が読めなかった注文は、取り込んだ日にしておく
        orderedTime: order.orderedTime || "",
        cod: Boolean(order.cod), // 代金引換かどうか
        customer: order.customer,
        items: order.items,
        status: "pending",     // "pending" = 未出荷 / "shipped" = 出荷済み
        shippedAt: "",
        labelExportedAt: "",   // ヤマト伝票用のCSVを作った日
        hold: order.hold || "",                 // 出荷を止めている理由（止めていなければ空）
        holdKind: order.hold ? "payment" : "",  // 止めた理由の種類。"payment" = 支払いの確認待ち / "store" = キャンセルなど
        holdConfirmed: "",                      // 人が確かめて解除した、支払いの確認待ちの理由
      });
      result.added++;
      continue;
    }
    if (!updateExisting) {
      result.skipped++;
      continue;
    }

    // 注文日が読めていて、前とちがうなら直す（最初の取り込みで読めなかった日付を、あとで訂正した場合）。
    // 在庫を割り当てる順番に使うので、未出荷の注文だけ。
    if (existing.status === "pending" && order.orderedAt) {
      existing.orderedAt = order.orderedAt;
      existing.orderedTime = order.orderedTime || "";
    }
    // 支払い方法（代金引換かどうか）も、未出荷のあいだは新しい内容に合わせる。
    // 変わったときは、作ってあった伝票用データはもう使えない（発払いとコレクトは別の種類の伝票）。
    // 「作成済み」の印を消して、取り込みの結果で知らせる。
    let codChanged = false;
    if (existing.status === "pending" && Boolean(existing.cod) !== Boolean(order.cod)) {
      existing.cod = Boolean(order.cod);
      existing.labelExportedAt = "";
      codChanged = true;
      result.codChanged.push(order.orderNo);
    }

    // 支払いの状態が変わっていたら、出荷を止めたり、止めるのをやめたりする
    const paymentChange = updatePaymentHold(existing, order.hold || "");
    if (paymentChange === "released") result.released.push(order.orderNo);
    if (paymentChange === "held") result.heldForPayment.push(order.orderNo);

    // 中身を文字にして見くらべる。お客様情報を消した注文は、商品だけをくらべる。
    const before = JSON.stringify(existing.customerErased ? existing.items : [existing.customer, existing.items]);
    const after = JSON.stringify(existing.customerErased ? order.items : [order.customer, order.items]);
    if (before === after) {
      // 何も変わっていないときだけ「取り込み済み」に数える
      if (paymentChange === "" && !codChanged) result.skipped++;
    } else if (existing.status === "pending") {
      existing.customer = order.customer;
      existing.items = order.items;
      existing.labelExportedAt = "";
      result.updated.push(order.orderNo);
    } else {
      result.changedShipped.push(order.orderNo);
    }
  }
  return result;
}

// 取り込み済みの未出荷の注文について、支払いの状態の変化を反映する。
//   newHold … 今回のCSVから分かった「出荷を止める理由」（支払い済みなら ""）
// 返す値: "held"（新しく止めた）/ "released"（止めるのをやめた）/ ""（変化なし）
function updatePaymentHold(order, newHold) {
  if (order.status !== "pending") return "";
  if (order.holdKind === "store") return ""; // キャンセルなどで止めている注文は、人が確かめるまでそのまま

  if (newHold === "") {
    // 支払いの状態に問題がなくなった（ふつうの注文は支払い済みに、代金引換は未入金に直った）
    order.holdConfirmed = "";
    if (order.holdKind !== "payment") return "";
    order.hold = "";
    order.holdKind = "";
    return "released";
  }

  // 支払い済みと確かめられない。
  // すでに同じ理由で止めている・人が同じ理由を確かめて解除した、のどちらかなら何もしない
  // （取り込むたびに止め直すと、代金引換の注文を毎回解除することになるため）。
  if (newHold === order.hold || newHold === order.holdConfirmed) return "";
  order.hold = newHold;
  order.holdKind = "payment";
  order.holdConfirmed = "";
  order.labelExportedAt = "";
  return "held";
}

// オンラインストア側でキャンセル・出荷済み・返金済みになっていた注文が、このアプリに未出荷のまま
// 残っていたら、出荷を止める（画面では「要確認」）。理由を注文に書いておくので、
// 取り込みの結果のお知らせを閉じても、出荷や伝票作成はできないままになる。
// excluded は parseShopifyOrders が返す「対象外の注文」の一覧。止めた未出荷の注文番号を返す。
function holdExcludedOrders(state, excluded) {
  const held = [];
  for (const item of excluded) {
    if (item.kind === "invalid") continue; // 行が読めなかっただけの注文は、止める理由にしない
    const order = state.orders.find(function (o) { return o.orderNo === item.orderNo; });
    if (!order) continue;
    // このアプリでも出荷済み、オンラインストアでも出荷済み、なら食い違いはない
    if (order.status === "shipped" && item.kind === "fulfilled") continue;
    // 出荷済みの注文にも理由を書いておく。あとで「出荷を取り消す」と、止めた状態の未出荷に戻る
    // （キャンセルされた注文を、取り消したあとでまちがって出荷し直さないため）。
    order.hold = item.reason;
    order.holdKind = "store";
    if (order.status === "pending") {
      order.labelExportedAt = "";
      held.push(order.orderNo);
    }
  }
  return held;
}

// 「伝票用データ作成済み」の印を消す（伝票を作り直したいとき）。
// 伝票用データは、印のない注文だけを対象に作る。同じ注文の伝票を2回作らないため。
function resetLabel(state, orderId) {
  const order = findOrder(state, orderId);
  if (!order || order.status !== "pending" || !order.labelExportedAt) {
    return { ok: false };
  }
  order.labelExportedAt = "";
  return { ok: true, order: order };
}

// 人が確かめたうえで、出荷を止めるのをやめる（ふつうの未出荷の注文に戻す）
function releaseHold(state, orderId) {
  const order = findOrder(state, orderId);
  if (!order || order.status !== "pending" || !order.hold) {
    return { ok: false };
  }
  // 支払いの確認待ちを解除したときは、その理由を覚えておく。
  // 同じ状態のCSVをもう一度取り込んでも、止め直さないようにするため。
  order.holdConfirmed = order.holdKind === "payment" ? order.hold : "";
  order.hold = "";
  order.holdKind = "";
  return { ok: true, order: order };
}

// 注文の中身を商品コードごとに合計する（同じ商品が2行に分かれていても1つにまとめる）。
// 商品コードが空の行どうしは、別の商品かもしれないので、まとめない。
function sumOrderItems(order) {
  const list = [];
  for (const item of order.items) {
    const hasCode = String(item.code).trim() !== "";
    const found = list.find(function (entry) { return hasCode && isSameCode(entry.code, item.code); });
    if (found) {
      found.quantity += item.quantity;
    } else {
      list.push({ code: item.code, name: item.name, quantity: item.quantity });
    }
  }
  return list;
}

// 未出荷の注文に入っている数量（これから出ていく予定の数）
function getReserved(state, productId) {
  const product = findProduct(state, productId);
  if (!product) return 0;
  let reserved = 0;
  for (const order of state.orders) {
    if (order.status !== "pending" || order.hold) continue; // 出荷を止めている注文は数えない
    for (const item of order.items) {
      if (isSameCode(item.code, product.code)) reserved += item.quantity;
    }
  }
  return reserved;
}

// 未出荷の注文を、古い順に並べる。
// 注文日 → 注文の時刻 → 取り込んだ順、の順番でくらべる。
// （CSVの中の並びは、新しい注文が先のこともあるので、取り込んだ順だけには頼らない）
function pendingOldestFirst(state) {
  return state.orders
    .filter(function (order) { return order.status === "pending"; })
    .sort(function (a, b) {
      if (a.orderedAt !== b.orderedAt) return a.orderedAt < b.orderedAt ? -1 : 1;
      const timeA = a.orderedTime || ""; // 時刻が分からない注文（古いデータなど）は ""
      const timeB = b.orderedTime || "";
      if (timeA !== timeB) return timeA < timeB ? -1 : 1;
      return a.id - b.id;
    });
}

// 未出荷の注文すべてについて、出荷できない理由を調べる。
// 返す値は { 注文のid: 理由の配列 }。理由が空なら出荷できる。
//
// 在庫は、古い注文から順に割り当てていく。
// 例: 在庫5個に「4個の注文」が2件あるとき、1件ずつ見るとどちらも出荷できそうに見えるが、
//     両方は出荷できない。古いほうに4個を割り当て、新しいほうは「足りない」とする。
// 商品が1つでも足りない注文には在庫を割り当てない（あとの注文が使えるように残す）。
function checkPendingOrders(state) {
  const remaining = {}; // 商品のid → まだ割り当てていない在庫
  const result = {};

  for (const order of pendingOldestFirst(state)) {
    if (order.hold) {
      // 出荷を止めている注文には、在庫を割り当てない
      result[order.id] = ["出荷を停止しています。" + order.hold];
      continue;
    }
    const problems = [];
    const needs = [];

    // 商品が1つも入っていない注文（保存データを書きかえられたときだけ起きる）は、出荷させない。
    // 出荷済みにしても出庫が1件も記録されず、「出荷したのに在庫が減っていない」注文になってしまうため。
    if (order.items.length === 0) problems.push("注文に商品が入っていません。");

    for (const entry of sumOrderItems(order)) {
      const product = findProductByCode(state, entry.code);
      if (!product) {
        problems.push("「" + entry.name + "」（コード: " + (entry.code || "なし") + "）が商品として登録されていません。");
        continue;
      }
      const stock = getTotals(state, product.id).stock;
      if (remaining[product.id] === undefined) remaining[product.id] = stock; // この商品を初めて見た
      const left = remaining[product.id];

      if (stock < entry.quantity) {
        problems.push("「" + product.name + "」の在庫が足りません。（必要 " + entry.quantity + " / 在庫 " + stock + "）");
      } else if (left < entry.quantity) {
        problems.push("「" + product.name + "」の在庫が足りません。（必要 " + entry.quantity + " / 在庫 " + stock + " のうち、先の注文への引当分を除いた残り " + left + "）");
      } else {
        needs.push({ productId: product.id, quantity: entry.quantity });
      }
    }

    if (problems.length === 0) {
      for (const need of needs) remaining[need.productId] -= need.quantity;
    }
    result[order.id] = problems;
  }
  return result;
}

// 伝票用データを作る対象の注文を、古い順に返す。
// 条件: 出荷できる（在庫を割り当てられた）こと、まだ伝票用データを作っていないこと、
//       代金引換ではないこと。
// 代金引換を外す理由: このアプリが作る伝票用データは「発払い」（送り主が運賃を払うふつうの伝票）。
// 代金引換は「コレクト」という別の種類の伝票で、集める金額も入れる必要がある。
// 発払いの伝票で送ってしまうと、代金を受け取れない。
// 画面の「これから作る件数」の表示と、実際にデータを作るときの両方で、この関数を使う。
function ordersReadyForLabel(state) {
  const problemsById = checkPendingOrders(state);
  return pendingOldestFirst(state).filter(function (order) {
    return problemsById[order.id].length === 0 && !order.labelExportedAt && !order.cod;
  });
}

// 商品1つぶんの在庫の数字を、まとめて返す（在庫一覧・まとめの数字・在庫のCSVで共通）
//   stock = 現在の在庫 / reserved = 出荷待ち / left = 出荷後の残り / status = 状態
function getStockInfo(state, product) {
  const totals = getTotals(state, product.id);
  const reserved = getReserved(state, product.id);
  return {
    inTotal: totals.inTotal,
    outTotal: totals.outTotal,
    stock: totals.stock,
    reserved: reserved,
    left: totals.stock - reserved,
    status: getStatus(totals.stock, product.alertLevel, reserved),
  };
}

// 注文1件について、出荷できない理由を返す（問題がなければ空の配列）
function checkOrder(state, order) {
  return checkPendingOrders(state)[order.id] || [];
}

// 注文を出荷済みにする。中身の数量ぶんの「出庫」を自動で記録する。
function shipOrder(state, orderId) {
  const order = findOrder(state, orderId);
  if (!order || order.status !== "pending") {
    return { ok: false, problems: ["未出荷の注文が見つかりません。"] };
  }
  const problems = checkOrder(state, order);
  if (problems.length > 0) {
    return { ok: false, problems: problems };
  }
  for (const entry of sumOrderItems(order)) {
    state.movements.push({
      id: state.nextId++,
      productId: findProductByCode(state, entry.code).id,
      type: "out",
      quantity: entry.quantity,
      date: today(),
      note: "注文 " + order.orderNo + " の出荷",
      orderId: order.id,   // どの注文の出庫かを覚えておく（出荷の取り消しで使う）
    });
  }
  order.status = "shipped";
  order.shippedAt = today();
  return { ok: true, order: order };
}

// 出荷を取り消した注文に書く「出荷を止める理由」
const UNSHIP_HOLD = "出荷を取り消した注文です。オンラインストアで、キャンセル・返金・支払いの状態を確認してから出荷してください。";

// 出荷を取り消す。自動で記録した出庫を消して、未出荷に戻す。
//
// 戻した注文は、必ず「出荷を止めた状態」（画面では「要確認」）にする。
// 出荷済みのあいだは、オンラインストア側の変化（返金、支払いの状態など）を全部は追いかけていない。
// 「どの組み合わせなら止めるか」を1つずつ決める代わりに、
// 「出荷を取り消したら、人がオンラインストアを見て確かめるまで出荷し直せない」という決まり1つにしている。
// 出荷の取り消しは、めったにしない操作なので、ふだんの作業は増えない。
function unshipOrder(state, orderId) {
  const order = findOrder(state, orderId);
  if (!order || order.status !== "shipped") {
    return { ok: false, error: "出荷済みの注文が見つかりません。" };
  }
  if (order.customerErased) {
    return { ok: false, error: "顧客情報を削除した注文は、出荷を取り消せません。（お届け先が残っていないため）" };
  }
  state.movements = state.movements.filter(function (m) { return m.orderId !== orderId; });
  order.status = "pending";
  order.shippedAt = "";
  // 出荷済みのあいだにキャンセルなどが分かっていた注文は、その理由をそのまま残す（より具体的なので）
  if (!order.hold) order.hold = UNSHIP_HOLD;
  order.holdKind = "store"; // 人が確かめて解除するまで、止めたままにする
  return { ok: true, order: order };
}

// 出荷済みの注文から、お客様の名前・住所・電話番号を消す。
// 出荷が終われば、このアプリでお届け先を持っている必要はない。
// 個人情報は「必要なあいだだけ持つ」ようにして、もれたときの被害を小さくする。
// 注文番号・商品・数量・出荷日は、在庫の記録と照らし合わせるために残す。
function eraseCustomer(state, orderId) {
  const order = findOrder(state, orderId);
  if (!order || order.status !== "shipped") {
    return { ok: false, error: "顧客情報を削除できるのは、出荷済みの注文のみです。" };
  }
  order.customer = { name: "", zip: "", address: "", building: "", phone: "" };
  order.customerErased = true;
  return { ok: true, order: order };
}

// 注文を一覧から消す（未出荷のものだけ。出荷済みは先に出荷を取り消す）
function removeOrder(state, orderId) {
  const order = findOrder(state, orderId);
  if (!order || order.status !== "pending") {
    return { ok: false };
  }
  state.orders = state.orders.filter(function (o) { return o.id !== orderId; });
  return { ok: true };
}

// ---------- CSV ----------

// 表計算ソフト（Excel など）が「数式」として動かしてしまう始まり方かどうか。
// 名前やメモに "=..." のような値を入れられると、CSVを開いた人のパソコンで数式が動くおそれがある
// （CSVインジェクション）。= + - @ のほか、タブ・改行で始まるもの、全角の ＝＋－＠ も対象にする。
function startsLikeFormula(text) {
  return /^[=+\-@\t\r\n＝＋－＠]/.test(String(text));
}

// 行の配列を CSV の文字にする
function toCsv(rows) {
  return rows.map(function (row) {
    return row.map(function (value) {
      let text = String(value);
      // Excel で数式として実行されないように、数式の始まりになる文字で始まる値には ' を付ける
      if (typeof value !== "number" && startsLikeFormula(text)) {
        text = "'" + text;
      }
      // カンマ・改行・" を含んでいても崩れないように、" で囲む
      return '"' + text.replace(/"/g, '""') + '"';
    }).join(",");
  }).join("\r\n");
}

// Node.js でテストするときだけ使う（ブラウザでは何もしない）
if (typeof module !== "undefined") {
  module.exports = {
    STORAGE_KEY, MAX_QUANTITY, formatDate, today, daysAgo, isRealDate, parseWholeNumber,
    textWidth, isValidPhone, isSameCode, startsLikeFormula, updateSender,
    defaultSender, createEmptyState, findProduct, findProductByCode, getTotals, getStatus,
    addProduct, updateProduct, ordersUsingProduct, removeProduct, addMovement, removeMovement, sortNewestFirst,
    createSampleState, createSampleOrders, isValidState, readStoredText, loadStateDetailed, loadState, saveState,
    addOrders, holdExcludedOrders, resetLabel, releaseHold, findOrder, sumOrderItems, getReserved, pendingOldestFirst, checkPendingOrders, ordersReadyForLabel, getStockInfo, checkOrder, shipOrder, unshipOrder, eraseCustomer, removeOrder,
    toCsv,
  };
}
