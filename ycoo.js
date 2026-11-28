/**
 * 源论坛 (ycoo.net) 全能脚本 — Quantumult X + BoxJs
 * 功能：Cookie 自动抓取 / 每日签到 / 自动发帖（灌水区打卡）
 *
 * ─────────────────────────────────────────────
 * BoxJs 数据（key = 值）：
 *   ycoo_cookie  : 登录 Cookie（rewrite 自动写入，可手动改）
 *   ycoo_sign    : 是否签到  1/0（默认 1）
 *   ycoo_post    : 是否发帖  1/0（默认 0，慎开）
 *   ycoo_post_title  : 发帖标题（默认「每日打卡」）
 *   ycoo_post_content: 发帖正文
 *   ycoo_post_fid    : 发帖版块 fid（默认 96 休闲专区）
 *   ycoo_post_typeid : 分类 id（默认 36 日常打卡）
 * ─────────────────────────────────────────────
 *
 * 触发分发（单文件三用）：
 *   [rewrite_local]  ^https?://ycoo\.net/ url script-request-header ycoo.js
 *       → 抓 Cookie 写入 BoxJs
 *   [task_local]  0 8 * * * .../ycoo.js, tag=源论坛任务
 *       → 按 BoxJs 开关执行签到 + 发帖
 *
 * 依赖：BoxJs（需装 BoxJs 重写），否则退回 $prefs 本地存储。
 */

// ============ 全局 ============
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const BOXJS_API = "http://boxjs.com"; // 本机 BoxJs 地址，按实际改

const DEFAULT_DATA = {
  ycoo_cookie: "",
  ycoo_sign: "1",
  ycoo_post: "0",
  ycoo_post_title: "每日打卡",
  ycoo_post_content: "打卡，签到。",
  ycoo_post_fid: "96",
  ycoo_post_typeid: "36",
};

// 缓存数据
let DATA = { ...DEFAULT_DATA };

function log(msg) { console.log(`[ycoo] ${msg}`); }
function notify(t, s, b) { $notify(t, s, b); }

// ============ BoxJs 数据层 ============
// 读：优先 BoxJs 全局 boxjs.get / $persistentStore，回退 $prefs
function readStore(key) {
  try {
    if (typeof boxjs !== "undefined" && boxjs.get) {
      const v = boxjs.get(key);
      if (v !== undefined && v !== null) return String(v);
    }
  } catch (e) {}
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
  // 三层全部写入，确保至少一层持久化成功（不提前 return）
  try {
    if (typeof boxjs !== "undefined" && boxjs.set) { boxjs.set(key, v); }
  } catch (e) {}
  try {
    if (typeof $persistentStore !== "undefined") { $persistentStore.write(v, key); }
  } catch (e) {}
  try { $prefs.setValueForKey(v, key); } catch (e) {}
}

// 从 BoxJs API 拉取数据（task 模式用）
function loadDataFromBoxJs() {
  return new Promise((resolve) => {
    const url = `${BOXJS_API}/api/data?keys=${Object.keys(DEFAULT_DATA).join(",")}`;
    $task.fetch({ url, timeout: 5 }).then(
      (r) => {
        try {
          const j = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
          const map = (j && j.data) || j || {};
          Object.keys(DEFAULT_DATA).forEach((k) => {
            if (map[k] !== undefined && map[k] !== null) DATA[k] = String(map[k]);
          });
        } catch (e) {}
        resolve();
      },
      () => resolve()
    );
  });
}

// 同步 boxjs 对象到 BoxJs（供 BoxJs 面板初始化显示）
function syncToBoxJs() {
  try {
    if (typeof boxjs !== "undefined" && boxjs.set) {
      Object.keys(DEFAULT_DATA).forEach((k) => boxjs.set(k, DATA[k]));
    }
  } catch (e) {}
}

// ============ 模式 A：抓 Cookie（rewrite） ============
function captureCookie() {
  log(`[DEBUG] 触发抓取，URL=${$request ? $request.url : "无"}`);
  log(`[DEBUG] 头部键=${$request && $request.headers ? Object.keys($request.headers).join(",") : "无"}`);
  const c = ($request && $request.headers)
    ? ($request.headers["Cookie"] || $request.headers["cookie"] || "")
    : "";
  if (!c) {
    notify("源论坛", "获取 Cookie 失败", "未在请求头中找到");
    $done();
    return;
  }
  DATA.ycoo_cookie = c;
  writeStore("ycoo_cookie", c);
  syncToBoxJs();
  const preview = c.length > 80 ? c.slice(0, 80) + "..." : c;
  notify("源论坛", "Cookie 已更新", preview);
  log("Cookie 已保存到 BoxJs");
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
  const fid = DATA.ycoo_post_fid || "96";
  const typeid = DATA.ycoo_post_typeid || "36";
  const title = DATA.ycoo_post_title || "每日打卡";
  const content = DATA.ycoo_post_content || "打卡，签到。";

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
  // 优先读本地持久化（与抓取写入同一层），BoxJs API 仅作补充
  Object.keys(DEFAULT_DATA).forEach((k) => {
    const v = readStore(k);
    if (v !== "") DATA[k] = v;
  });
  await loadDataFromBoxJs(); // BoxJs API 有值则覆盖

  const cookie = (DATA.ycoo_cookie || "").trim();
  if (!cookie) {
    notify("源论坛", "失败", "无 Cookie，请先浏览器登录一次");
    $done();
    return;
  }

  if (DATA.ycoo_sign !== "0") {
    await doSign(cookie);
  } else {
    log("签到已关闭");
  }

  if (DATA.ycoo_post === "1") {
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
