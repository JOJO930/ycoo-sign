/**
 * 源论坛 (ycoo.net) 全能脚本 — Quantumult X
 * 功能：Cookie 自动抓取 / 每日签到 / 自动发帖（灌水区打卡）
 *
 * ─────────────────────────────────────────────
 * 配置：改脚本顶部「配置区」常量（改完重新上传）
 *   ENABLE_SIGN   : 是否每日签到（true/false）
 *   ENABLE_POST   : 是否自动发帖（true/false，慎开）
 *   POST_TITLE    : 发帖标题
 *   POST_CONTENT  : 发帖正文
 *   POST_FID      : 版块 fid（96=休闲专区）
 *   POST_TYPEID   : 分类 id（36=日常打卡）
 * ─────────────────────────────────────────────
 *
 * 触发分发（单文件两用）：
 *   [rewrite_local]  ^https?://ycoo\.net/ url script-request-header ycoo.js
 *       → 抓 Cookie 写入本地存储
 *   [task_local]  0 8 * * * .../ycoo.js, tag=源论坛任务
 *       → 执行签到 + 发帖
 *
 * Cookie 存储：$persistentStore / $prefs 本地持久化，与 BoxJs 无关。
 */

// ============ 全局 ============
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

// ===== 配置区（改这里，改完重新上传脚本）=====
const ENABLE_SIGN = true;       // 是否每日签到
const ENABLE_POST = false;      // 是否自动发帖（灌水有封号风险，慎开）
const POST_TITLE = "每日打卡";   // 发帖标题
const POST_CONTENT = "打卡，签到。"; // 发帖正文
const POST_FID = "96";          // 版块：96=休闲专区(灌水区/打卡区)
const POST_TYPEID = "36";       // 分类：36=日常打卡
// ==============================================

function log(msg) { console.log(`[ycoo] ${msg}`); }
function notify(t, s, b) { $notify(t, s, b); }

// ============ 存储层 ============
// 读：优先 $persistentStore，回退 $prefs
function readStore(key) {
  try {
    if (typeof $persistentStore !== "undefined") {
      const v = $persistentStore.read(key);
      if (v !== undefined && v !== null) return String(v);
    }
  } catch (e) {}
  try {
    const v = $prefs.valueForKey(key);
    if (v !== undefined && v !== null) return String(v);
  } catch (e) {}
  return "";
}

function writeStore(key, value) {
  const v = String(value);
  // 两层全部写入，确保至少一层持久化成功
  try {
    if (typeof $persistentStore !== "undefined") { $persistentStore.write(v, key); }
  } catch (e) {}
  try { $prefs.setValueForKey(v, key); } catch (e) {}
}

// ============ 模式 A：抓 Cookie（rewrite） ============
function captureCookie() {
  const c = ($request && $request.headers)
    ? ($request.headers["Cookie"] || $request.headers["cookie"] || "")
    : "";
  if (!c) {
    notify("源论坛", "获取 Cookie 失败", "未在请求头中找到");
    $done();
    return;
  }
  writeStore("ycoo_cookie", c);
  const preview = c.length > 80 ? c.slice(0, 80) + "..." : c;
  notify("源论坛", "Cookie 已更新", preview);
  log("Cookie 已保存");
  $done();
}

// ============ 通用请求 ============
function fetch(cfg) {
  return new Promise((res) => {
    $task.fetch(cfg).then((r) => res(r), (e) => res({ error: e }));
  });
}

// ============ 签到 ============
async function doSign(cookie) {
  const opt = (url, extra = {}) => ({
    url,
    headers: {
      "Cookie": cookie,
      "User-Agent": UA,
      "X-Requested-With": "XMLHttpRequest",
      "Referer": "https://ycoo.net/k_misign-sign.html",
      "Accept": "*/*",
      ...extra,
    },
    timeout: 15,
  });

  let resp;
  try { resp = await fetch(opt("https://ycoo.net/k_misign-sign.html")); }
  catch (e) { resp = { error: e }; }

  if (!resp || resp.error || resp.statusCode !== 200) {
    notify("源论坛签到", "失败", `获取签到页失败: ${resp ? resp.statusCode : "网络错误"}`);
    return;
  }

  const body = resp.body || "";
  const m = body.match(/formhash=([0-9a-zA-Z]+)/);
  if (!m) {
    if (/login|登录|安全提问/.test(body)) {
      notify("源论坛签到", "失败", "Cookie 失效，请重新登录获取");
    } else {
      notify("源论坛签到", "失败", "未提取到 formhash");
    }
    return;
  }
  const formhash = m[1];

  const signUrl = `https://ycoo.net/plugin.php?id=k_misign%3Asign&operation=qiandao&formhash=${encodeURIComponent(formhash)}&format=empty&inajax=1&ajaxtarget=`;

  let r2;
  try { r2 = await fetch(opt(signUrl)); }
  catch (e) { r2 = { error: e }; }

  const b2 = r2 && r2.body ? r2.body : "";
  if (r2 && r2.error) {
    notify("源论坛签到", "失败", "签到请求网络错误");
  } else if (/已经签到|已签到|今日已|重复签到/.test(b2)) {
    notify("源论坛签到", "今日已签到", "无需重复操作");
  } else if (/签到成功|成功|恭喜|获得/.test(b2)) {
    const reward = b2.match(/(\d+)\s*(星币|积分|金币)/);
    notify("源论坛签到", "成功", reward ? `获得 ${reward[0]}` : "签到成功");
  } else {
    notify("源论坛签到", "签到完成", "已提交签到请求");
  }
}

// ============ 发帖 ============
async function doPost(cookie) {
  const fid = POST_FID || "96";
  const typeid = POST_TYPEID || "36";
  const title = POST_TITLE || "每日打卡";
  const content = POST_CONTENT || "打卡，签到。";

  const base = "https://ycoo.net/forum.php?mod=post&action=newthread";
  const getUrl = `${base}&fid=${fid}`;

  let resp;
  try {
    resp = await fetch({
      url: getUrl,
      headers: { "Cookie": cookie, "User-Agent": UA },
      timeout: 15,
    });
  } catch (e) { resp = { error: e }; }

  if (!resp || resp.error || resp.statusCode !== 200) {
    notify("源论坛发帖", "失败", `打开发帖页失败: ${resp ? resp.statusCode : "网络错误"}`);
    return;
  }

  const body = resp.body || "";
  const m = body.match(/formhash" value="([0-9a-zA-Z]+)"/) || body.match(/name="formhash" value="([0-9a-zA-Z]+)"/);
  if (!m) {
    if (/login|登录|安全提问/.test(body)) {
      notify("源论坛发帖", "失败", "Cookie 失效或无权发帖");
    } else {
      notify("源论坛发帖", "失败", "未提取到 formhash");
    }
    return;
  }
  const formhash = m[1];

  const bodyData =
    `formhash=${encodeURIComponent(formhash)}` +
    `&posttime=${Math.floor(Date.now() / 1000)}` +
    `&fid=${fid}` +
    `&subject=${encodeURIComponent(title)}` +
    `&message=${encodeURIComponent(content)}` +
    `&typeid=${typeid}` +
    `&allownoticeauthor=1` +
    `&usesig=1` +
    `&topicsubmit=yes`;

  let r2;
  try {
    r2 = await fetch({
      url: `${base}&fid=${fid}&extra=&topicsubmit=yes`,
      method: "POST",
      headers: {
        "Cookie": cookie,
        "User-Agent": UA,
        "Content-Type": "application/x-www-form-urlencoded",
        "Referer": getUrl,
        "Origin": "https://ycoo.net",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: bodyData,
      timeout: 20,
    });
  } catch (e) { r2 = { error: e }; }

  const b2 = r2 && r2.body ? r2.body : "";
  if (r2 && r2.error) {
    notify("源论坛发帖", "失败", "提交请求网络错误");
  } else if (/thread-\d+/.test(b2) || /发表于|主题已发布/.test(b2)) {
    notify("源论坛发帖", "成功", `已发布「${title}」`);
  } else if (/验证码|验证问答|captcha|seccode/.test(b2)) {
    notify("源论坛发帖", "失败", "需要验证码，请手动发帖");
  } else if (/间隔|稍后|频繁|过快|限制/.test(b2)) {
    notify("源论坛发帖", "失败", "触发发帖频率限制");
  } else {
    notify("源论坛发帖", "待确认", "已提交，请到论坛确认");
  }
}

// ============ 模式 B：定时任务（签到 + 发帖） ============
async function runTask() {
  // Cookie 从本地持久化读取（rewrite 抓取时写入）
  const cookie = (readStore("ycoo_cookie") || "").trim();
  if (!cookie) {
    notify("源论坛", "失败", "无 Cookie，请先浏览器登录一次");
    $done();
    return;
  }

  if (ENABLE_SIGN) {
    await doSign(cookie);
  } else {
    log("签到已关闭");
  }

  if (ENABLE_POST) {
    await doPost(cookie);
  } else {
    log("发帖已关闭");
  }

  $done();
}

// ============ 入口 ============
if (typeof $request !== "undefined" && $request && $request.headers) {
  captureCookie();
} else {
  runTask();
}
