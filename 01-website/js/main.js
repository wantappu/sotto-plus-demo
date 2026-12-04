// ==========================================================
// そっと+ デモサイト 共通の JavaScript
//  1. スマホ用メニューの開閉
//  2. いま開いているページのメニューに印を付ける
//  3. フッターの年を自動で入れる
//  4. お問い合わせフォームの入力チェック（contact.html だけ）
// ==========================================================

// ---------- 1. スマホ用メニューの開閉 ----------
const menuButton = document.querySelector(".menu-button");
const siteNav = document.querySelector("#site-nav");

function setMenu(open) {
  siteNav.classList.toggle("is-open", open);
  // 読み上げソフトにも開閉の状態が伝わるようにする
  menuButton.setAttribute("aria-expanded", String(open));
  menuButton.setAttribute("aria-label", open ? "メニューを閉じる" : "メニューを開く");
}

menuButton.addEventListener("click", function () {
  setMenu(!siteNav.classList.contains("is-open"));
});

// メニューの外を押したときも閉じる
document.addEventListener("click", function (event) {
  if (!siteNav.classList.contains("is-open")) return;
  if (siteNav.contains(event.target) || menuButton.contains(event.target)) return;
  setMenu(false);
});

// Esc キーでも閉じられるようにする
document.addEventListener("keydown", function (event) {
  if (event.key === "Escape" && siteNav.classList.contains("is-open")) {
    setMenu(false);
    menuButton.focus();
  }
});

// ---------- 2. いま開いているページのメニューに印を付ける ----------
// URL の最後の部分（例: products.html）を取り出す。空ならトップページ。
const currentFile = location.pathname.split("/").pop() || "index.html";

document.querySelectorAll(".site-nav a").forEach(function (link) {
  if (link.getAttribute("href") === currentFile) {
    link.setAttribute("aria-current", "page"); // CSS がこの属性を見て色を変える
  }
});

// ---------- 3. フッターの年 ----------
document.querySelector("#year").textContent = new Date().getFullYear();

// ---------- 4. お問い合わせフォームの入力チェック ----------
const form = document.querySelector("#contact-form");

// フォームがあるページ（contact.html）でだけ動かす
if (form) {
  const result = document.querySelector("#result");
  const message = form.elements.message;
  const counter = document.querySelector("#message-counter");

  // 項目ごとのチェック内容。問題があればメッセージ、なければ空文字を返す。
  const rules = {
    name: function (value) {
      return value.trim() === "" ? "お名前を入力してください。" : "";
    },
    email: function (value) {
      if (value.trim() === "") return "メールアドレスを入力してください。";
      // 「@ の前後に文字があり、後ろにドットがある」という簡単な形のチェック
      const pattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      return pattern.test(value.trim()) ? "" : "メールアドレスの形が正しくありません。（例: sotto@example.com）";
    },
    topic: function (value) {
      return value === "" ? "お問い合わせの種類を選んでください。" : "";
    },
    message: function (value) {
      // 前後の空白や改行は数えない（下の文字数カウンターと同じ数え方）
      const length = value.trim().length;
      if (length === 0) return "お問い合わせ内容を入力してください。";
      if (length < 10) return "10文字以上で入力してください。";
      return length > 500 ? "500文字以内で入力してください。" : "";
    },
    agree: function (value, field) {
      return field.checked ? "" : "確認のチェックを入れてください。";
    },
  };

  // 1つの項目をチェックして、エラー表示を更新する。問題なければ true を返す。
  function checkField(fieldName) {
    const field = form.elements[fieldName];
    const errorMessage = rules[fieldName](field.value, field);
    document.querySelector("#" + fieldName + "-error").textContent = errorMessage;
    field.setAttribute("aria-invalid", String(errorMessage !== ""));
    return errorMessage === "";
  }

  Object.keys(rules).forEach(function (fieldName) {
    const field = form.elements[fieldName];
    // 入力し終わって別の項目に移ったときに、その項目だけチェックする
    field.addEventListener("change", function () {
      checkField(fieldName);
    });
    // エラーが出ている項目は、直している途中でもチェックし直す（直ったらすぐ赤い表示が消える）
    field.addEventListener("input", function () {
      if (field.getAttribute("aria-invalid") === "true") checkField(fieldName);
    });
  });

  // 文字数カウンター。入力チェックと同じく、前後の空白や改行は数えない。
  function updateCounter() {
    counter.textContent = message.value.trim().length + " / 500文字";
  }
  message.addEventListener("input", updateCounter);
  // ブラウザの「戻る」などで入力が残った状態で開いたときも、正しい数を出す
  updateCounter();
  window.addEventListener("pageshow", updateCounter);

  // 「確認する」ボタンを押したとき
  form.addEventListener("submit", function (event) {
    event.preventDefault(); // ページの再読み込み（本来の送信）を止める

    // 全項目をチェックし、問題のあった項目名を集める
    const invalidFields = Object.keys(rules).filter(function (fieldName) {
      return !checkField(fieldName);
    });

    if (invalidFields.length > 0) {
      form.elements[invalidFields[0]].focus(); // 最初のエラー項目に移動
      return;
    }

    // 入力内容を確認画面に表示する。
    // innerHTML ではなく textContent を使うので、入力に HTML タグが
    // 含まれていても、ただの文字として表示される（安全対策）。
    document.querySelector("#result-name").textContent = form.elements.name.value.trim();
    document.querySelector("#result-email").textContent = form.elements.email.value.trim();
    document.querySelector("#result-topic").textContent = form.elements.topic.value;
    document.querySelector("#result-message").textContent = message.value.trim();

    form.hidden = true;
    result.hidden = false;
    // フォームの下のほうでボタンを押すので、そのままだと確認画面の途中が表示されてしまう。
    // ページの先頭に戻してから、確認画面に移動する。
    window.scrollTo({ top: 0, behavior: "instant" }); // "instant" … なめらかに動かさず、すぐ移動する
    result.focus({ preventScroll: true });
  });

  // 「入力画面に戻る」ボタン
  document.querySelector("#back-button").addEventListener("click", function () {
    result.hidden = true;
    form.hidden = false;
    form.elements.name.focus();
  });
}
