// ==========================================================
// そっと+ 在庫管理：ほかのシステムとのデータのやり取り（CSV）
//
//   ECサイト（Shopify）の注文CSV  →  このアプリ  →  ヤマト運輸 B2クラウド用CSV
//
// 画面には触らない。文字のデータを受け取って、変換した結果を返すだけ。
// （parseWholeNumber / isRealDate / today / textWidth / isValidPhone / startsLikeFormula / MAX_QUANTITY は store.js のもの）
// ==========================================================

// ---------- CSV を読む ----------

// ファイルの中身（バイトの並び）を文字にする。
// Shopify が書き出すCSVは UTF-8 だが、Excel で開いて保存し直すと Shift_JIS になることがある。
// そのまま UTF-8 として読むと、見出し（英語）は読めるのに名前や住所だけ文字化けした注文が
// 取り込まれてしまう。そこで、UTF-8 として正しく読めなければ Shift_JIS として読む。
// どちらでも読めなければ null を返す。
function decodeCsvBytes(bytes) {
  for (const encoding of ["utf-8", "shift_jis"]) {
    try {
      // fatal: true … 読めないバイトがあったら、化けた文字にせずエラーにする
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch (error) {
      // 次の文字コードをためす
    }
  }
  return null;
}

// CSV の文字を読んで { rows, unclosedQuote } を返す。
//   rows          … 行の配列（各行は列の配列）
//   unclosedQuote … " が閉じないまま終わっていたら true
// "..." で囲まれた中のカンマや改行、"" （" そのもの）にも対応している。
function readCsv(text) {
  // 先頭に BOM（文字コードの印）が付いていたら取りのぞく
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const rows = [];
  let row = [];
  let value = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"'; // "" は " 1文字のこと
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        value += char;
      }
      continue;
    }

    if (char === '"' && value === "") {
      // " で囲む書き方は、項目の先頭から始まる。
      // 項目の途中に出てくる "（例: 10"袋）は、ただの文字として扱う。
      inQuotes = true;
    } else if (char === ",") {
      row.push(value);
      value = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++; // \r\n は1つの改行として扱う
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else {
      value += char;
    }
  }

  // 最後の行（改行で終わっていない場合）
  if (value !== "" || row.length > 0) {
    row.push(value);
    rows.push(row);
  }

  return {
    // 空行は捨てる
    rows: rows.filter(function (cells) {
      return cells.some(function (cell) { return cell.trim() !== ""; });
    }),
    // " が閉じないまま終わったファイルは、途中から後ろが1つの項目に飲みこまれている
    unclosedQuote: inQuotes,
  };
}

// CSV の文字を「行の配列」にする（行だけほしいとき用）
function parseCsv(text) {
  return readCsv(text).rows;
}

// ---------- Shopify の注文CSV を読む ----------
//
// Shopify の注文CSV の決まり（公式ヘルプ「注文をエクスポートする」より）
//   ・1行目は英語の見出し（Name, Lineitem quantity, Shipping Name ...）。管理画面が日本語でも英語。
//   ・商品が複数ある注文は、商品の数だけ行に分かれる。2行目以降は多くの列が空になる。
//     → 注文番号（Name）でまとめ、お届け先などは「最初に値が入っていた行」から取る。
//   ・都道府県は Shipping Province に「JP-13」のようなコードで入る。
//
// このアプリが取り込むのは「未出荷で、キャンセルされていない注文」だけ。
// それ以外や、読めない行がある注文は、理由を付けて対象外にする（黙って捨てない）。

// 都道府県コード（JP-01 〜 JP-47）の順番
const PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県",
  "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
  "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県",
  "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

// 注文1件につき1つだけ必要な列（最初に値が入っていた行から取る）
const SHOPIFY_ORDER_FIELDS = [
  "Created at", "Cancelled at", "Fulfillment Status", "Fulfilled at", "Financial Status", "Payment Method", "Shipping Name", "Shipping Zip", "Shipping Province",
  "Shipping Province Name", "Shipping City", "Shipping Address1", "Shipping Address2",
  "Shipping Phone", "Billing Name", "Phone",
];

// "JP-22" → "静岡県"。コードで分からなければ、都道府県名の列が日本語のときだけ使う。
function prefectureFromCode(code, name) {
  const match = /^JP-(\d{2})$/.exec(code);
  if (match && PREFECTURES[Number(match[1]) - 1]) {
    return PREFECTURES[Number(match[1]) - 1];
  }
  return PREFECTURES.includes(name) ? name : "";
}

// Excel 向けに先頭へ付けられる ' を取る（郵便番号や電話番号の先頭の 0 を守るための印）
function stripApostrophe(text) {
  return text.startsWith("'") ? text.slice(1).trim() : text;
}

// 全角の英数字・記号（０〜９、Ａ〜Ｚ、－ など）を半角にする。全角の空白も半角にする。
// お客様が注文画面で全角で入力することがあるため。
// 全角の「！」〜「～」と、半角の「!」〜「~」は、文字の番号がちょうど 0xFEE0 ずれている。
// 番号からこの数を引くと、全角を半角にできる。
const FULLWIDTH_OFFSET = 0xfee0;

function toHalfWidth(text) {
  return String(text)
    .replace(/[！-～]/g, function (char) { return String.fromCharCode(char.charCodeAt(0) - FULLWIDTH_OFFSET); })
    .replace(/　/g, " ");
}

// ハイフンに見える文字（ー − ‐ ― – — ｰ）を、半角のハイフンにそろえる
function unifyHyphens(text) {
  return text.replace(/[ー−‐‑–—―ｰ]/g, "-");
}

// 郵便番号を「123-4567」の形にそろえる。 〒４２０ー００００ → 420-0000
// そろえられないもの（桁が足りないなど）は、分かる範囲で直したものを返す（伝票を作るときにエラーになる）。
function normalizeZip(text) {
  let zip = unifyHyphens(toHalfWidth(stripApostrophe(String(text).trim())));
  zip = zip.replace(/[〒\s]/g, "");
  if (/^\d{7}$/.test(zip)) zip = zip.slice(0, 3) + "-" + zip.slice(3);
  return zip;
}

// 電話番号を「半角の数字とハイフン」にそろえる。 '+81 90-0000-0000 → 090-0000-0000
function normalizePhone(text) {
  let phone = unifyHyphens(toHalfWidth(stripApostrophe(String(text).trim())));
  phone = phone.replace(/^\+81[\s-]*(\(0\)|0)?/, "0"); // 国番号 +81 を 0 に置きかえる（+81 (0)90… の形にも対応）
  phone = phone.replace(/[\s()]+/g, "-");        // 空白やカッコはハイフンにする
  phone = phone.replace(/[^0-9-]/g, "");         // 数字とハイフン以外は捨てる
  phone = phone.replace(/-+/g, "-");             // 続いたハイフンは1つにする
  return phone.replace(/^-|-$/g, "");            // 先頭と末尾のハイフンは取る
}

// 注文日を "2026-12-03" の形にする。読めなければ ""。
//   Shopify のまま      … "2026-12-03 09:12:45 +0900"
//   Excel で保存し直すと … "2026/12/3 9:12"（区切りが / になり、0 が取れる）
function parseOrderDate(text) {
  const match = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/.exec(String(text).trim());
  if (!match) return "";
  const date = match[1] + "-" + match[2].padStart(2, "0") + "-" + match[3].padStart(2, "0");
  return isRealDate(date) ? date : "";
}

// 注文の時刻を "09:12:45" の形にする。読めなければ ""。
// 同じ日に入った注文を、早い順に並べるために使う（Excel で保存し直すと秒がなくなるので、秒は 00 にする）。
function parseOrderTime(text) {
  const match = /^\S+\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(text).trim());
  if (!match) return "";
  return match[1].padStart(2, "0") + ":" + match[2] + ":" + (match[3] || "00");
}

const PARTLY_SHIPPED = "オンラインストアで一部だけ出荷済みになっています。（このアプリは、注文の一部だけの出荷には対応していません）";

// Shopify 側の出荷の状態を見て、取り込めない理由を返す（取り込めるなら ""）。
// 公式ヘルプには値の一覧が載っていないので、「未出荷」と分かる値だけを通し、
// 知らない値は取り込まずに知らせる（出荷済みの注文をもう一度発送してしまわないため）。
function shopifyShippingProblem(status, fulfilledAt) {
  const value = status.toLowerCase();
  if (value === "fulfilled" || (fulfilledAt !== "" && value !== "partial")) {
    return "オンラインストアで出荷済みになっています。";
  }
  if (value === "partial") {
    return PARTLY_SHIPPED;
  }
  if (value === "unfulfilled" || value === "pending") {
    return "";
  }
  if (value === "") {
    // Shopify が書き出したCSVなら、必ず値が入っている列。空なら、未出荷だとは言い切れない
    return "出荷の状態（Fulfillment Status）が空で、未出荷かどうかを判断できません。";
  }
  return "出荷の状態が「" + status + "」で、未出荷かどうかを判断できません。";
}

// 支払い方法（Payment Method）が代金引換かどうか。
// 本物のCSVでは "Cash on Delivery (COD)" と入っていた。日本語で設定された場合の書き方にも対応する。
function isCashOnDelivery(paymentMethod) {
  return /cash on delivery|\(cod\)|代金引換|代引/i.test(String(paymentMethod));
}

// Shopify 側の支払いの状態（Financial Status）を見る。
//   返す値 { exclude: 取り込まない理由, hold: 取り込むが出荷を止める理由 }（どちらもなければ ""）
// 出荷の状態が「未出荷」でも、返金済みや入金待ちの注文がある。そのまま出荷すると事故になる。
// 公式ヘルプには値の一覧がない（例として paid, authorized, refunded が挙がっているだけ）ので、
// 「支払い済みと確かめられる値だけを、そのまま通す」という決まりにした。
//   ・paid（支払い済み）                 → そのまま取り込む
//   ・refunded / voided（返金済み・無効） → 取り込まない
//   ・それ以外                           → 取り込むが出荷を止めて、人が確かめる
//       authorized … カードの枠を確保しただけで、請求はまだ確定していない
//       空          … 支払いの状態が分からない（この列がないCSVもふくむ）
//       そのほか    … 入金待ち（pending）、一部返金、知らない値など
// 取り込まずに捨てるのではなく「止めて取り込む」のは、代金引換のように、
// 未入金でも出荷してよい注文があるため。人が確かめて解除すれば出荷できる。
//
// 代金引換（cod が true）だけは別。荷物を届けたときに支払ってもらう方法なので、
// 発送する時点では「未入金（pending）」なのが正しい。支払いの確認待ちとしては止めない。
// 反対に、代金引換なのに発送前から「支払い済み」になっている注文は、つじつまが合わない
// （管理画面で、まちがって支払い済みにした可能性がある）。止めて、人に確かめてもらう。
function shopifyPaymentProblem(status, cod) {
  const value = status.toLowerCase();
  if (cod && value === "paid") {
    return {
      exclude: "",
      hold: "代金引換の注文ですが、発送前に「支払い済み」になっています。代金引換は届けたときに集金するため、入金の記録が正しいか確認してから出荷してください。",
    };
  }
  if (value === "paid") {
    return { exclude: "", hold: "" };
  }
  if (cod && (value === "pending" || value === "")) {
    return { exclude: "", hold: "" };
  }
  if (value === "refunded" || value === "voided") {
    return { exclude: "オンラインストアで" + (value === "refunded" ? "返金済み" : "支払いが無効") + "になっています。", hold: "" };
  }
  let what = "支払いの状態が「" + status + "」です。";
  if (value === "") what = "支払いの状態（Financial Status）が空で、支払い済みか確認できません。";
  if (value === "authorized") what = "支払いの状態が「authorized」（与信枠の確保のみで、請求はまだ確定していない）です。";
  return {
    exclude: "",
    hold: what + "入金状況や支払い方法（代金引換など）を確認してから出荷してください。",
  };
}

// 成功: { ok: true, orders: [取り込める注文], excluded: [{ orderNo, kind, reason }] }
//   kind … "cancelled"（キャンセル）/ "fulfilled"（オンラインストアで出荷済み）/ "payment"（返金済みなど）
//          / "invalid"（読めない行がある）
//   orders の注文に hold が入っているときは、取り込むが出荷を止める（支払いの確認待ち）
// 失敗: { ok: false, error: メッセージ }（Shopify の注文CSVではないとき）
function parseShopifyOrders(text) {
  const csv = readCsv(text);
  const rows = csv.rows;
  if (csv.unclosedQuote) {
    return { ok: false, error: "CSVファイルの形式が崩れています。（\" が閉じていません）\nShopify から書き出したCSVファイルを、そのまま指定してください。" };
  }
  if (rows.length < 2) {
    return { ok: false, error: "ファイルに注文のデータがありません。" };
  }

  // 列の位置は決め打ちにせず、見出しの名前で探す（ストアの設定で列が増減するため）
  const header = rows[0].map(function (name) { return name.trim(); });
  const missing = ["Name", "Lineitem quantity", "Lineitem name"].filter(function (name) {
    return !header.includes(name);
  });
  if (missing.length > 0) {
    return {
      ok: false,
      error: "Shopify の注文CSVではないようです。（見つからない列: " + missing.join(", ") + "）\n" +
        "Shopify 管理画面の「注文管理」→「エクスポート」で書き出したファイルを指定してください。",
    };
  }

  // 2段階で進める。 1. 行を注文番号ごとにまとめる → 2. 1件ずつ、取り込めるかを決めて注文の形に直す
  const orders = [];
  const excluded = [];
  for (const draft of groupRowsByOrder(rows.slice(1), header)) {
    const result = draftToOrder(draft);
    if (result.excluded) {
      excluded.push(result.excluded);
    } else {
      orders.push(result.order);
    }
  }

  if (orders.length === 0 && excluded.length === 0) {
    return { ok: false, error: "ファイルに注文のデータがありません。" };
  }
  return { ok: true, orders: orders, excluded: excluded };
}

// 段階1: CSVの行を、注文番号ごとにまとめる。
// 返す値は「下書き」の配列。下書き1つ = 注文1件ぶん。
//   { orderNo, fields: 注文に1つだけの項目, items: 商品, errors: 読めなかった行の説明,
//     partlyShipped: 出荷済みの商品の行があるか, unknownLineStatus: 商品の行の、知らない出荷の状態 }
function groupRowsByOrder(rows, header) {
  // 行から、見出しの名前で値を取り出す
  function get(row, name) {
    const index = header.indexOf(name);
    return index === -1 || row[index] === undefined ? "" : row[index].trim();
  }

  const drafts = [];
  const draftByOrderNo = new Map(); // 注文番号 → 下書き。件数が多くても、すぐに探せるようにする
  for (const row of rows) {
    const orderNo = get(row, "Name");
    if (orderNo === "") continue;

    let draft = draftByOrderNo.get(orderNo);
    if (!draft) {
      draft = { orderNo: orderNo, fields: {}, items: [], errors: [], partlyShipped: false, unknownLineStatus: "" };
      draftByOrderNo.set(orderNo, draft);
      drafts.push(draft);
    }

    // 注文に1つだけの項目は、最初に値が入っていた行から取る
    for (const name of SHOPIFY_ORDER_FIELDS) {
      if (!draft.fields[name]) draft.fields[name] = get(row, name);
    }

    // 商品の行。数量や商品名が読めないときは、その行だけを捨てずに、注文ごと対象外にする。
    // （1商品だけ抜けたまま取り込むと、発送もれにつながるため）
    const quantityText = get(row, "Lineitem quantity");
    const itemName = get(row, "Lineitem name");
    if (quantityText === "" && itemName === "") continue; // 商品の情報がない行

    const quantity = parseWholeNumber(quantityText);
    if (itemName === "") {
      draft.errors.push("商品名（Lineitem name）が空の行があります。");
    } else if (quantity === null || quantity < 1 || quantity > MAX_QUANTITY) {
      draft.errors.push("「" + itemName + "」の数量（Lineitem quantity）が「" + quantityText + "」で、1 以上の整数として読み取れません。");
    } else {
      draft.items.push({ code: get(row, "Lineitem sku"), name: itemName, quantity: quantity });
    }
    // 商品の行ごとの出荷の状態。未出荷と分かる値だけを通す（注文全体の出荷の状態と同じ考え方）
    const lineStatus = get(row, "Lineitem fulfillment status");
    const lineValue = lineStatus.toLowerCase();
    if (lineValue === "fulfilled") {
      draft.partlyShipped = true;
    } else if (lineValue !== "" && lineValue !== "pending" && lineValue !== "unfulfilled") {
      draft.unknownLineStatus = lineStatus;
    }
  }
  return drafts;
}

// 段階2: 下書き1件を見て、取り込むかどうかを決める。
//   取り込む   → { order: このアプリの注文の形 }
//   取り込まない → { excluded: { orderNo, kind, reason } }
function draftToOrder(draft) {
  const fields = draft.fields;
  function exclude(kind, reason) {
    return { excluded: { orderNo: draft.orderNo, kind: kind, reason: reason } };
  }

  if (fields["Cancelled at"] !== "") {
    return exclude("cancelled", "オンラインストアでキャンセルされています。");
  }

  let shippingProblem = shopifyShippingProblem(fields["Fulfillment Status"], fields["Fulfilled at"]);
  if (shippingProblem === "" && draft.partlyShipped) {
    shippingProblem = PARTLY_SHIPPED; // 注文は未出荷なのに、出荷済みの商品の行がある
  }
  if (shippingProblem === "" && draft.unknownLineStatus !== "") {
    shippingProblem = "商品の行の出荷の状態が「" + draft.unknownLineStatus + "」で、未出荷かどうかを判断できません。";
  }
  if (shippingProblem !== "") {
    return exclude("fulfilled", shippingProblem);
  }

  const cod = isCashOnDelivery(fields["Payment Method"]);
  const payment = shopifyPaymentProblem(fields["Financial Status"], cod);
  if (payment.exclude !== "") {
    return exclude("payment", payment.exclude);
  }

  if (draft.errors.length > 0) {
    return exclude("invalid", draft.errors.join(" "));
  }
  if (draft.items.length === 0) {
    return exclude("invalid", "商品の行がありません。");
  }

  const prefecture = prefectureFromCode(fields["Shipping Province"], fields["Shipping Province Name"]);
  const city = fields["Shipping City"];
  return {
    order: {
      orderNo: draft.orderNo,
      orderedAt: parseOrderDate(fields["Created at"]), // 読めなければ ""（取り込むときに、その日の日付を入れる）
      orderedTime: parseOrderTime(fields["Created at"]),
      hold: payment.hold,
      cod: cod, // 代金引換なら true
      customer: {
        name: fields["Shipping Name"] || fields["Billing Name"] || "（名前なし）",
        zip: normalizeZip(fields["Shipping Zip"]),
        // 市区町村の欄にすでに都道府県が入っている場合は、二重にしない
        address: (city.startsWith(prefecture) ? "" : prefecture) + city + fields["Shipping Address1"],
        building: fields["Shipping Address2"],
        phone: normalizePhone(fields["Shipping Phone"] || fields["Phone"]),
      },
      items: draft.items,
    },
  };
}

// ---------- Shift_JIS（ヤマトの伝票で使える文字）----------
//
// ヤマト B2クラウドで使える文字は「JIS第一水準・第二水準」まで（①や㈱などは使えない）。
// ブラウザは Shift_JIS を「読む」ことはできるが「書く」機能がないので、
// 読む機能（TextDecoder）で全部の2バイト文字を1回ずつ読み、
// 「文字 → Shift_JIS のバイト」の対応表を自分で作っている。

let sjisTable = null;

function getSjisTable() {
  if (sjisTable) return sjisTable; // 2回目からは作ってある表を使う

  const decoder = new TextDecoder("shift_jis", { fatal: true });
  const table = new Map();

  function addRange(firstLead, lastLead) {
    for (let lead = firstLead; lead <= lastLead; lead++) {
      for (let trail = 0x40; trail <= 0xfc; trail++) {
        try {
          const char = decoder.decode(new Uint8Array([lead, trail]));
          if (char.length === 1 && !table.has(char)) table.set(char, [lead, trail]);
        } catch (error) {
          // 文字が割り当てられていない番号は飛ばす
        }
      }
    }
  }

  addRange(0x81, 0x84); // 記号・ひらがな・カタカナなど
  addRange(0x88, 0x9f); // 漢字（第一水準〜）
  addRange(0xe0, 0xea); // 漢字（〜第二水準）
  // 0x85〜0x87（①や㈱などの機種依存文字）と 0xed 以降（拡張漢字）は、わざと入れない

  // 半角カタカナ（1バイト）
  for (let byte = 0xa1; byte <= 0xdf; byte++) {
    table.set(decoder.decode(new Uint8Array([byte])), [byte]);
  }

  // 見た目が同じで番号だけ違う文字（Mac で入力した「〜」など）は、同じ文字として扱う
  table.set("\u301C", [0x81, 0x60]); // 波ダッシュ「〜」（Mac で入力したもの。Windows の「～」とは番号がちがう）
  table.set("\u2212", [0x81, 0x7c]); // マイナス記号「−」
  table.set("\u2014", [0x81, 0x5c]); // ダッシュ「—」

  sjisTable = table;
  return table;
}

// 文字を Shift_JIS のバイトにする。変換できなかった文字は bad に入る。
function encodeShiftJis(text) {
  const table = getSjisTable();
  const bytes = [];
  const bad = [];
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code < 0x80) {
      bytes.push(code); // 半角の英数字・記号・改行はそのまま
    } else if (table.has(char)) {
      for (const byte of table.get(char)) bytes.push(byte);
    } else if (!bad.includes(char)) {
      bad.push(char);
    }
  }
  return { bytes: new Uint8Array(bytes), bad: bad };
}

// ---------- ヤマト B2クラウド用のデータを作る ----------
//
// 公式資料「B2クラウド 送り状発行データレイアウト（基本レイアウト）」の項目を、順番どおりに並べる。
// 使わない項目も、列を消したり並べかえたりしてはいけない決まりなので、空のまま出力する。

const YAMATO_COLUMNS = [
  "お客様管理番号", "送り状種類", "クール区分", "伝票番号", "出荷予定日",
  "お届け予定（指定）日", "配達時間帯", "お届け先コード", "お届け先電話番号", "お届け先電話番号枝番",
  "お届け先郵便番号", "お届け先住所", "お届け先住所（アパートマンション名）", "お届け先会社・部門名１", "お届け先会社・部門名２",
  "お届け先名", "お届け先名略称カナ", "敬称", "ご依頼主コード", "ご依頼主電話番号",
  "ご依頼主電話番号枝番", "ご依頼主郵便番号", "ご依頼主住所", "ご依頼主住所（アパートマンション名）", "ご依頼主名",
  "ご依頼主略称カナ", "品名コード１", "品名１", "品名コード２", "品名２",
  "荷扱い１", "荷扱い２", "記事", "コレクト代金引換額（税込）", "コレクト内消費税額等",
  "営業所止置き", "営業所コード", "発行枚数", "個数口枠の印字", "ご請求先顧客コード",
  "ご請求先分類コード", "運賃管理番号", "クロネコwebコレクトデータ登録", "クロネコwebコレクト加盟店番号", "クロネコwebコレクト申込受付番号１",
  "クロネコwebコレクト申込受付番号２", "クロネコwebコレクト申込受付番号３", "お届け予定ｅメール利用区分", "お届け予定ｅメールe-mailアドレス", "入力機種",
  "お届け予定eメールメッセージ", "お届け完了ｅメール利用区分", "お届け完了ｅメールe-mailアドレス", "お届け完了eメールメッセージ", "クロネコ収納代行利用区分",
  "予備", "収納代行請求金額(税込)", "収納代行内消費税額等", "収納代行請求先郵便番号", "収納代行請求先住所",
  "収納代行請求先住所（アパートマンション名）", "収納代行請求先会社・部門名１", "収納代行請求先会社・部門名２", "収納代行請求先名(漢字)", "収納代行請求先名(カナ)",
  "収納代行問合せ先名(漢字)", "収納代行問合せ先郵便番号", "収納代行問合せ先住所", "収納代行問合せ先住所（アパートマンション名）", "収納代行問合せ先電話番号",
  "収納代行管理番号", "収納代行品名", "収納代行備考", "複数口くくりキー", "検索キータイトル1",
  "検索キー1", "検索キータイトル2", "検索キー2", "検索キータイトル3", "検索キー3",
  "検索キータイトル4", "検索キー4", "検索キータイトル5", "検索キー5", "予備",
  "予備", "投函予定メール利用区分", "投函予定メールe-mailアドレス", "投函予定メールメッセージ", "投函完了メール（お届け先宛）利用区分",
  "投函完了メール（お届け先宛）e-mailアドレス", "投函完了メール（お届け先宛）メールメッセージ", "投函完了メール（ご依頼主宛）利用区分", "投函完了メール（ご依頼主宛）e-mailアドレス", "投函完了メール（ご依頼主宛）メールメッセージ",
  "連携管理番号", "通知メールアドレス",
];

const YAMATO_ITEM_NAME = "健康食品（サプリメント）"; // 伝票の「品名１」

// 取り込みに失敗する原因になる文字（カンマ・"・改行・タブなどの制御文字）を、空白に置きかえる。
// 値がない（保存データを書きかえられて項目が欠けている）ときは、空の文字として扱う。
function cleanForYamato(text) {
  if (text === undefined || text === null) return "";
  return String(text).replace(/[,"\u0000-\u001f\u007f]/g, " ").trim();
}

// 住所は、途中の空白も取る（空白があると項目がずれる原因になる、と公式FAQにあるため）。
// ただし、数字と数字のあいだの空白だけは、ハイフンに置きかえる。
// そのまま取ると「1-2-3 101」（番地と部屋番号）が「1-2-3101」につながって、別の住所になってしまうため。
function cleanAddressForYamato(text) {
  return cleanForYamato(text)
    .replace(/([0-9０-９])[\s　]+(?=[0-9０-９])/g, "$1-")
    .replace(/[\s　]+/g, "");
}

// 1つの項目をチェックして、問題があれば errors に足す
function checkYamatoField(errors, who, label, value, rule) {
  if (rule.required && value === "") {
    errors.push(who + ": " + label + "が空です。");
    return;
  }
  const wrongPattern = rule.pattern && !rule.pattern.test(value);
  const wrongCheck = rule.check && !rule.check(value);
  if (value !== "" && (wrongPattern || wrongCheck)) {
    errors.push(who + ": " + label + "の形が正しくありません。（" + value + "）");
  }
  // 「=」などで始まる値は、このCSVを Excel で開いたときに数式として動いてしまうおそれがある。
  // 伝票に印字される値なので、勝手に書きかえず、エラーにして直してもらう。
  if (startsLikeFormula(value)) {
    errors.push(who + ": " + label + "が「" + value.slice(0, 1) + "」で始まっています。表計算ソフトで数式として実行されるおそれがあるため、伝票用データに含められません。");
  }
  if (rule.maxWidth && textWidth(value) > rule.maxWidth) {
    errors.push(who + ": " + label + "が長すぎます。（全角" + rule.maxWidth / 2 + "文字まで）");
  }
  const bad = encodeShiftJis(value).bad;
  if (bad.length > 0) {
    errors.push(who + ": " + label + "に、伝票で使えない文字があります。（" + bad.join(" ") + "）");
  }
}

// チェックのルール。required = 空ではいけない / pattern・check = 形 / maxWidth = 長さ（半角1・全角2で数える）
const YAMATO_RULES = {
  phone: { required: true, check: isValidPhone }, // store.js。発送元の保存のときと同じチェック
  zip: { required: true, pattern: /^\d{3}-?\d{4}$/ },
  address: { required: true, maxWidth: 64 },
  building: { maxWidth: 32 },
  name: { required: true, maxWidth: 32 },
};
// エラーの文に出す項目の名前
const SENDER_LABELS = { phone: "電話番号", zip: "郵便番号", address: "住所", building: "建物名", name: "名前" };
const CUSTOMER_LABELS = { phone: "お届け先の電話番号", zip: "お届け先の郵便番号", address: "お届け先の住所", building: "お届け先の建物名", name: "お届け先の名前" };

// 名前・住所などを、伝票に入れられる形に整える（発送元とお届け先で共通）
function cleanPersonForYamato(person) {
  return {
    phone: cleanForYamato(person.phone),
    zip: cleanForYamato(person.zip),
    address: cleanAddressForYamato(person.address),
    building: cleanForYamato(person.building),
    name: cleanForYamato(person.name),
  };
}

// 発送元を保存する前に、伝票に入れられる値かを確かめる（伝票で使えない文字、数式に見える値など）。
// 返す値は { 項目名: エラーの文 }。問題がなければ空。
// ここで確かめておかないと、保存はできたのに、伝票を作るときに初めて断られることになる。
function checkSenderForYamato(sender) {
  const person = cleanPersonForYamato(sender);
  const errors = {};
  for (const key of ["name", "address", "building"]) {
    const found = [];
    checkYamatoField(found, "", SENDER_LABELS[key], String(person[key]).trim(), YAMATO_RULES[key]);
    // checkYamatoField の文は「（だれの）: 名前が…」の形なので、先頭の「: 」を取る
    if (found.length > 0) errors[key] = found[0].replace(/^: /, "");
  }
  return errors;
}

// 伝票用のデータを作る。
//   成功: { ok: true, rows（1行目は見出し）, exported: [データに入れた注文], skipped: [{ orderNo, errors }] }
//   失敗: { ok: false, errors }（発送元の設定に問題があって、1件も作れないとき）
// 住所が長すぎるなど、問題のある注文は skipped に入れて、その注文だけを外す。
// （1件のせいで全部の伝票が作れなくなると、その日の出荷が止まってしまうため）
function buildYamatoRows(orders, sender, shipDate) {
  const from = cleanPersonForYamato(sender);
  const senderErrors = [];
  for (const key of Object.keys(YAMATO_RULES)) {
    checkYamatoField(senderErrors, "発送元の設定", SENDER_LABELS[key], from[key], YAMATO_RULES[key]);
  }
  // 契約で決まる2つの番号（空でもよい）。保存データを書きかえられても、列がずれた伝票を作らないようにする
  checkYamatoField(senderErrors, "発送元の設定", "ご請求先顧客コード", sender.billingCode, { pattern: /^(\d{9,12})?$/ });
  checkYamatoField(senderErrors, "発送元の設定", "運賃管理番号", sender.fareNo, { pattern: /^(\d{2})?$/ });
  if (senderErrors.length > 0) {
    return { ok: false, errors: senderErrors };
  }

  const rows = [YAMATO_COLUMNS.slice()];
  const exported = [];
  const skipped = [];

  for (const order of orders) {
    const errors = [];
    const who = "注文 " + order.orderNo;
    const to = cleanPersonForYamato(order.customer);
    for (const key of Object.keys(YAMATO_RULES)) {
      checkYamatoField(errors, who, CUSTOMER_LABELS[key], to[key], YAMATO_RULES[key]);
    }

    // 注文番号から作る2つの項目も、ほかの項目と同じようにチェックする
    const controlNo = order.orderNo.replace(/[^0-9A-Za-z]/g, ""); // お客様管理番号（半角英数字のみ）
    const note = cleanForYamato("注文" + order.orderNo);            // 記事（荷物と注文を照らし合わせるため）
    if (controlNo.length > 50) {
      errors.push(who + ": 注文番号が長すぎます。（半角英数字50文字まで）");
    }
    checkYamatoField(errors, who, "記事（注文番号）", note, { maxWidth: 44 });

    if (errors.length > 0) {
      skipped.push({ orderNo: order.orderNo, errors: errors });
      continue;
    }

    // 項目番号（公式資料の No.）→ 値。書いていない番号は空になる。
    const fields = {
      1: controlNo,
      2: "0",                                        // 送り状種類 0 = 発払い
      3: "0",                                        // クール区分 0 = 通常
      5: shipDate.replace(/-/g, "/"),                // 出荷予定日 YYYY/MM/DD
      9: to.phone,
      11: to.zip,
      12: to.address,
      13: to.building,
      16: to.name,
      18: "様",
      20: from.phone,
      22: from.zip,
      23: from.address,
      24: from.building,
      25: from.name,
      28: YAMATO_ITEM_NAME,
      33: note,
      38: "1",                                       // 発行枚数
      40: sender.billingCode,
      42: sender.fareNo,
    };
    rows.push(YAMATO_COLUMNS.map(function (name, index) {
      return fields[index + 1] || "";
    }));
    exported.push(order);
  }

  return { ok: true, rows: rows, exported: exported, skipped: skipped };
}

// Node.js でテストするときだけ使う（ブラウザでは何もしない）
if (typeof module !== "undefined") {
  module.exports = {
    decodeCsvBytes, readCsv, parseCsv, PREFECTURES, prefectureFromCode, stripApostrophe, toHalfWidth, normalizeZip, normalizePhone, parseOrderDate, parseOrderTime, isCashOnDelivery, shopifyPaymentProblem, parseShopifyOrders,
    getSjisTable, encodeShiftJis, YAMATO_COLUMNS, cleanForYamato, cleanAddressForYamato, checkSenderForYamato, buildYamatoRows,
  };
}
