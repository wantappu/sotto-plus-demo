// Webサイト（01-website）の表示と動作を、実際の Chrome で確認する
// 実行: node check-website.js   （先に npm install が必要。パソコンに Chrome が入っていること）
const { chromium } = require("playwright-core");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

// ふだんは手元のファイルを開く。公開したサイトを確かめるときは、SITE_URL にそのURLを入れて実行する
// 例: SITE_URL=https://example.github.io/demo/01-website/ node check-website.js
const BASE = process.env.SITE_URL || pathToFileURL(path.join(__dirname, "..", "01-website")).href + "/";
const OUT = path.join(__dirname, "shots"); // 確認用のスクリーンショットの保存先
fs.mkdirSync(OUT, { recursive: true });
const pages = ["index.html", "products.html", "about.html", "contact.html"];

let failed = 0;
function check(label, ok) {
  console.log((ok ? "OK   " : "NG   ") + label);
  if (!ok) failed++;
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });

  for (const [name, viewport] of [["pc", { width: 1280, height: 800 }], ["sp", { width: 390, height: 780 }]]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems = [];
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("requestfailed", (r) => problems.push("読み込み失敗: " + r.url()));
    page.on("response", (r) => { if (r.status() >= 400) problems.push(r.status() + " " + r.url()); });

    for (const file of pages) {
      await page.goto(BASE + file, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      // 遅延読み込みの画像も読み込ませるため、下まで少しずつスクロールしてから撮る
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 60));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForLoadState("networkidle");
      const broken = await page.evaluate(() => [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src));
      check(`[${name}] ${file} 画像すべて表示 ${JSON.stringify(broken)}`, broken.length === 0);
      await page.screenshot({ path: path.join(OUT, `${name}-${file.replace(".html", "")}.png`), fullPage: true });
      // 横スクロールが出ていないか
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`[${name}] ${file} 横はみ出しなし (${overflow}px)`, overflow <= 0);
      if (file === "products.html") {
        // 写真は、どの商品も同じ側にあること（パソコンでは左、スマホでは上）
        const sides = await page.evaluate(() => [...document.querySelectorAll(".product")].map((product) => {
          const image = product.querySelector(".product-image").getBoundingClientRect();
          const text = product.querySelector("h2").getBoundingClientRect();
          return image.right <= text.left ? "左" : image.bottom <= text.top ? "上" : "ほか";
        }));
        check(`[${name}] 商品の写真の位置が3つともそろっている ${JSON.stringify(sides)}`, sides.length === 3 && sides.every((side) => side === (name === "pc" ? "左" : "上")));
      }
      const current = await page.locator('.site-nav a[aria-current="page"]').getAttribute("href");
      check(`[${name}] ${file} メニューの現在地 = ${current}`, current === file);
      const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', "content");
      check(`[${name}] ${file} フォームの送信先を禁止する指定がある`, csp.includes("form-action 'none'") && csp.includes("script-src 'self'"));
    }
    check(`[${name}] エラーなし ${JSON.stringify(problems)}`, problems.length === 0);

    if (name === "sp") {
      // スマホ用メニュー
      await page.goto(BASE + "index.html");
      check("[sp] メニューは最初閉じている", !(await page.locator("#site-nav").isVisible()));
      await page.click(".menu-button");
      check("[sp] ボタンで開く", await page.locator("#site-nav").isVisible());
      await page.screenshot({ path: path.join(OUT, "sp-menu-open.png") });
      await page.keyboard.press("Escape");
      check("[sp] Esc で閉じる", !(await page.locator("#site-nav").isVisible()));
      await page.click(".menu-button");
      const cross = await page.locator(".menu-button span >> nth=0").evaluate((el) => new Promise((done) => setTimeout(() => done(getComputedStyle(el).transform), 400)));
      check("[sp] 開いているあいだ、ボタンは × になる", (await page.getAttribute(".menu-button", "aria-expanded")) === "true" && cross !== "none");
      await page.mouse.click(195, 740); // メニューの外（画面の下のほう）を押す
      check("[sp] メニューの外を押すと閉じる", !(await page.locator("#site-nav").isVisible()));

      // スマホでは、表の見出しと中身を縦に積む
      await page.goto(BASE + "products.html");
      check("[sp] 商品の表は縦に積む", (await page.locator(".spec th >> nth=0").evaluate((el) => getComputedStyle(el).display)) === "block");
      const amountBox = await page.locator("#multivitamin .nutrients li >> nth=0").boundingBox();
      check("[sp] 成分の一覧が横幅を使えている (" + Math.round(amountBox.width) + "px)", amountBox.width > 200);
    }

    if (name === "pc") {
      // トップの FAQ
      await page.goto(BASE + "index.html");
      await page.click(".faq summary >> nth=0");
      check("[pc] FAQ が開く", await page.locator(".faq details >> nth=0").evaluate((d) => d.open));
      // 商品カードから商品ページの該当箇所へ
      await page.click('.product-card a[href="products.html#mineral"]');
      await page.waitForURL("**/products.html#mineral");
      // ここまで来れば成功（移動できなかったときは、上の waitForURL が時間切れで止まる）
      check("[pc] 商品カード → 商品ページ", true);

      // キーボードで選んでいる場所の枠が、背景と同じ色になっていないこと（フッターは背景が濃い緑）
      await page.goto(BASE + "index.html");
      const focusColors = await page.evaluate(() => {
        const link = document.querySelector(".site-footer a");
        link.focus({ focusVisible: true });
        return { outline: getComputedStyle(link).outlineColor, background: getComputedStyle(document.querySelector(".site-footer")).backgroundColor, focused: link.matches(":focus-visible") };
      });
      check("[pc] フッターのリンクの枠が背景と同じ色でない " + JSON.stringify(focusColors), focusColors.focused && focusColors.outline !== focusColors.background);

      // トップ: 見出しの文と、商品カードの価格の色
      await page.goto(BASE + "index.html");
      check("[pc] 見出しの文", (await page.textContent("h1")).includes("そっと プラス。"));
      const priceStyle = await page.locator(".product-card .price >> nth=0").evaluate((el) => {
        const text = getComputedStyle(el.parentElement.querySelector("p:not(.price)"));
        const price = getComputedStyle(el);
        return { priceColor: price.color, textColor: text.color, size: price.fontSize };
      });
      check("[pc] 商品カードの価格は緑で、説明文より大きい " + JSON.stringify(priceStyle), priceStyle.priceColor !== priceStyle.textColor && priceStyle.size === "17px");

      // フォーム: 空のまま送信
      await page.goto(BASE + "contact.html");
      const borderOf = (id) => page.locator(id).evaluate((el) => getComputedStyle(el).borderTopColor);
      const normalBorder = await borderOf("#name");
      await page.click('button[type="submit"]');
      await page.locator("#topic").focus(); // 枠の色を見るため、最初の項目からカーソルを外す
      const borders = [await borderOf("#name"), await borderOf("#email"), await borderOf("#topic"), await borderOf("#message")];
      check("[pc] エラーの4項目すべてに赤い枠 " + JSON.stringify(borders), borders.every((c) => c === borders[2] && c !== normalBorder));
      await page.locator("#name").pressSequentially("あ");
      check("[pc] 直している途中で、エラーが消える", (await page.textContent("#name-error")) === "" && (await borderOf("#name")) === normalBorder);
      await page.fill("#name", "");
      await page.fill("#message", "  あいう  \n");
      check("[pc] 文字数は前後の空白を数えない", (await page.textContent("#message-counter")).startsWith("3 "));
      await page.goto(BASE + "contact.html");
      await page.click('button[type="submit"]');
      const errors = await page.locator(".error-text").allTextContents();
      check("[pc] 空送信で5項目すべてエラー: " + JSON.stringify(errors), errors.filter((t) => t).length === 5);
      check("[pc] 確認画面は出ない", !(await page.locator("#result").isVisible()));
      await page.screenshot({ path: path.join(OUT, "pc-contact-errors.png"), fullPage: true });

      // フォーム: 形のおかしいメール、短い本文
      await page.fill("#name", "テスト 太郎");
      await page.fill("#email", "abc@");
      await page.selectOption("#topic", "商品について");
      await page.fill("#message", "短い");
      await page.check("#agree");
      await page.click('button[type="submit"]');
      check("[pc] メールの形エラー", (await page.textContent("#email-error")).includes("正しくありません"));
      check("[pc] 本文10文字未満エラー", (await page.textContent("#message-error")).includes("10文字"));
      check("[pc] 直した項目のエラーは消える", (await page.textContent("#name-error")) === "");

      // フォーム: 正しい入力（HTML タグ入り）
      await page.fill("#email", "sotto@example.com");
      await page.fill("#message", "<b>太字</b>のテストです。\n2行目です。");
      check("[pc] 文字数カウンター", (await page.textContent("#message-counter")).startsWith("23 "));
      await page.click('button[type="submit"]');
      check("[pc] 確認画面が出る", await page.locator("#result").isVisible());
      check("[pc] 確認画面はページの先頭から表示する", (await page.evaluate(() => window.scrollY)) === 0);
      check("[pc] フォームは隠れる", !(await page.locator("#contact-form").isVisible()));
      check("[pc] タグは文字として表示", (await page.locator("#result-message").innerHTML()).includes("&lt;b&gt;"));
      await page.screenshot({ path: path.join(OUT, "pc-contact-result.png"), fullPage: true });
      await page.click("#back-button");
      check("[pc] 戻るとフォームが出る（入力は残る）", (await page.inputValue("#name")) === "テスト 太郎");
    }
    await context.close();
  }
  await browser.close();
  console.log(failed === 0 ? "すべて成功" : failed + " 件 NG");
  process.exitCode = failed === 0 ? 0 : 1;
})();
