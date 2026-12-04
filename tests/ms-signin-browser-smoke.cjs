const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const assert = require("node:assert/strict");

const dependencyRoot = process.argv[2];
const { chromium } = require(dependencyRoot ? path.join(dependencyRoot, "playwright") : "playwright");
const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://login.microsoftonline.com").pathname;
  const filename = path.resolve(root, decodeURIComponent(pathname).replace(/^\/+/, ""));
  if (!filename.startsWith(`${root}${path.sep}`) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
    response.writeHead(404).end("not found");
    return;
  }
  response.writeHead(200, { "Content-Type": mime[path.extname(filename)] || "application/octet-stream" });
  fs.createReadStream(filename).pipe(response);
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clicks = (page) => page.evaluate(() => window.studylogClicks || []);
const store = (page) => page.evaluate(() => window.studylogTestStore);
const actions = (page) => page.evaluate(() => (window.studylogMessages || []).map((message) => message.action));

const SKIP_LABEL = "セットアップをスキップします";

async function waitFor(check, message, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return;
    await wait(100);
  }
  throw new Error(`timed out: ${message}`);
}

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await chromium.launch({
    headless: true,
    args: ["--host-resolver-rules=MAP login.microsoftonline.com 127.0.0.1, MAP mysignins.microsoft.com 127.0.0.1"]
  });
  const LOGIN_ORIGIN = `http://login.microsoftonline.com:${port}`;
  const REGISTER_ORIGIN = `http://mysignins.microsoft.com:${port}`;

  // origin は画面が置かれているホスト、referer はそこへ飛ばした元のページ。
  const load = async (page, query, { origin = LOGIN_ORIGIN, referer } = {}) => {
    await page.goto(`${origin}/tests/ms-signin.html${query}`, referer ? { referer } : undefined);
    await page.waitForSelector("body[data-ready='1']");
    return page;
  };
  const open = async (query, options) => {
    const page = await browser.newPage();
    page.on("pageerror", (error) => console.log("[pageerror]", error.message));
    return load(page, query, options);
  };
  // スタログ（SAML の要求元）からサインインに飛ばされてきた状態。
  const PORTAL = "http://portal.iwasaki.ac.jp/lms/";
  const fromPortal = { referer: PORTAL };
  const samlRequest = (issuer) => encodeURIComponent(zlib.deflateRawSync(Buffer.from(
    `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_1" Version="2.0"><saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${issuer}</saml:Issuer></samlp:AuthnRequest>`
  )).toString("base64"));
  // そのタブで、スタログの中断画面を見た後に登録画面へ来た状態。
  const fromSignin = { origin: REGISTER_ORIGIN, referer: `${LOGIN_ORIGIN}/tenant/saml2` };
  const settingsQuery = (value) => `settings=${encodeURIComponent(JSON.stringify(value))}`;

  try {
    // スタログから入り、パスワード入力を経て1枚目に着く。同じタブの印が引き継がれる。
    const flow = await open("?screen=password", fromPortal);
    await wait(800);
    assert.deepEqual(await clicks(flow), [], "パスワード入力画面では何も押さない");
    await load(flow, "", { referer: `${LOGIN_ORIGIN}/tenant/login` });
    await waitFor(async () => (await clicks(flow)).length >= 1, "スタログのサインインでは次へを押す");
    await wait(1500);
    assert.deepEqual(await clicks(flow), ["idSubmit_ProofUp_Redirect"], "押すのは ProofUp の次へだけで、しかも1回だけ");
    assert.equal((await store(flow)).studylogMsSigninV1?.lastAction?.screen, "proof-up", "押した内容を記録する");
    assert.ok((await actions(flow)).includes("set"), "同じタブの登録画面に、スタログから来たことを伝える");
    await flow.close();

    // スタログ以外（referer なし・他のアプリ）から来たサインインでは、同じ画面でも押さない。
    const bare = await open("");
    await wait(1500);
    assert.deepEqual(await clicks(bare), [], "出どころが分からないサインインには触れない");
    assert.deepEqual(await actions(bare), [], "登録画面への印も残さない");
    await bare.close();

    const outlook = await open("", { referer: "http://outlook.office.com/mail/" });
    await wait(1500);
    assert.deepEqual(await clicks(outlook), [], "他のアプリから来たサインインには触れない");
    await outlook.close();

    // 同じタブでも、後から他のアプリのサインインが始まったら印を消す。
    const switched = await open("?screen=password", fromPortal);
    await load(switched, "?screen=password&client_id=other-app");
    await load(switched, "");
    await wait(1500);
    assert.deepEqual(await clicks(switched), [], "他のアプリのサインインに切り替わったら押さない");
    await switched.close();

    // referer が無くても、SAMLRequest の要求元がスタログなら扱う。実物の要求元はスキーム無しで名乗る。
    const saml = await open(`?SAMLRequest=${samlRequest("portal.iwasaki.ac.jp/lms")}`);
    await waitFor(async () => (await clicks(saml)).length >= 1, "要求元がスタログなら次へを押す");
    assert.deepEqual(await clicks(saml), ["idSubmit_ProofUp_Redirect"]);
    await saml.close();

    const foreignSaml = await open(`?SAMLRequest=${samlRequest("https://other.example/sp")}`, fromPortal);
    await wait(1500);
    assert.deepEqual(await clicks(foreignSaml), [], "要求元が他なら referer がスタログでも押さない");
    await foreignSaml.close();

    // 2枚目。そのタブでスタログの中断画面を見ていればスキップを押し、印を消す。
    const register = await open("?screen=register&tabmark=1", fromSignin);
    await waitFor(async () => (await clicks(register)).length >= 1, "登録画面ではスキップを押す");
    await wait(1500);
    assert.deepEqual(await clicks(register), [SKIP_LABEL], "次へ・別の認証アプリ・本文へのスキップは押さない");
    assert.equal((await store(register)).studylogMsSigninV1?.lastAction?.screen, "security-info");
    assert.deepEqual(await actions(register), ["check", "clear"], "使った印は消す");
    await register.close();

    // サインインから来ても、そのタブにスタログの印が無ければ押さない。
    const foreignRegister = await open("?screen=register", fromSignin);
    await wait(1500);
    assert.deepEqual(await clicks(foreignRegister), [], "スタログ以外のサインインから来た登録画面には触れない");
    await foreignRegister.close();

    // 自分で設定しに来た場合は邪魔しない。
    const visited = await open("?screen=register", { origin: REGISTER_ORIGIN });
    await wait(1500);
    assert.deepEqual(await clicks(visited), [], "自分で開いた登録画面には触れない");
    await visited.close();

    // 後から描画される場合。
    const delayed = await open("?screen=delayed&tabmark=1", fromSignin);
    await waitFor(async () => (await clicks(delayed)).length >= 1, "後から現れるスキップも押す");
    assert.deepEqual(await clicks(delayed), [SKIP_LABEL]);
    await delayed.close();

    // 旧来の「今はスキップ」型でも動く。
    const legacy = await open("?screen=legacy", fromPortal);
    await waitFor(async () => (await clicks(legacy)).length >= 1, "今はスキップ型も押す");
    await wait(1500);
    assert.deepEqual(await clicks(legacy), ["skip"], "スキップがあれば次へは押さない");
    await legacy.close();

    const noAdvance = await open(`?${settingsQuery({ skipSecurityInfo: true, advanceProofUp: false })}`, fromPortal);
    await wait(1500);
    assert.deepEqual(await clicks(noAdvance), [], "次へだけ切ることもできる");
    await noAdvance.close();

    const disabled = await open(`?screen=register&tabmark=1&${settingsQuery({ skipSecurityInfo: false })}`, fromSignin);
    await wait(1500);
    assert.deepEqual(await clicks(disabled), [], "設定を切れば何もしない");
    await disabled.close();

    const kmsiOff = await open("?screen=kmsi", fromPortal);
    await wait(1500);
    assert.deepEqual(await clicks(kmsiOff), [], "サインイン状態の維持は既定では触らない");
    await kmsiOff.close();

    const kmsiOn = await open(`?screen=kmsi&${settingsQuery({ skipSecurityInfo: true, keepSignedIn: true })}`, fromPortal);
    await waitFor(async () => (await clicks(kmsiOn)).includes("idSIButton9"), "設定を入れれば「はい」を押す");
    assert.deepEqual(await clicks(kmsiOn), ["KmsiCheckboxField", "idSIButton9"], "次回から出さない指定をしてから「はい」を押す");
    await kmsiOn.close();

    const kmsiForeign = await open(`?screen=kmsi&${settingsQuery({ skipSecurityInfo: true, keepSignedIn: true })}`);
    await wait(1500);
    assert.deepEqual(await clicks(kmsiForeign), [], "スタログ以外のサインインでは「はい」も押さない");
    await kmsiForeign.close();

    console.log("ms-signin browser smoke ok");
  } finally {
    await browser.close();
    server.close();
  }
})();
