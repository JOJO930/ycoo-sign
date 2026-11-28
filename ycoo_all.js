/**
 * 源论坛 (ycoo.net) 自动签到脚本 — Quantumult X（整合版）
 *
 * 双模式自动运行：
 *   A. 定时签到（[task_local]）
 *   B. Cookie 自动获取（[rewrite_local]，浏览器登录后自动抓取并续期）
 *
 * 签到机制：k_misign 插件
 *   1) GET https://ycoo.net/k_misign-sign.html 提取 formhash
 *   2) GET plugin.php?id=k_misign:sign&operation=qiandao&formhash=xxx&format=empty&inajax=1
 *
 * Cookie 存储：优先读取本地持久化（rewrite 自动写入），
 *              无则回退到下方手动填写的 COOKIE 常量。
 *
 * 配置：
 *   1. 开启 HTTPS 解密，hostname 添加 ycoo.net
 *   2. [rewrite_local] 添加：
 *        ^https?://ycoo\.net/ url script-request-header ycoo_all.js
 *   3. [task_local] 添加（每日 09:00）：
 *        0 9 * * * https://你的托管地址/ycoo_all.js, tag=源论坛签到, enabled=true
 *
 * 首次：浏览器登录 ycoo.net → 刷新页面 → 自动抓 Cookie → 之后每日自动签到。
 */

const COOKIE_KEY = "ycoo_cookie";        // $prefs 持久化 key
const MANUAL_COOKIE = "";                 // 可选：手动填写的兜底 Cookie

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function log(msg) {
  console.log(`[ycoo] ${msg}`);
}

function notify(title, subtitle, body) {
  $notify(title, subtitle, body);
}

// ============ 模式 A：Cookie 获取（rewrite） ============
function captureCookie() {
  const c = ($request && $request.headers)
    ? ($request.headers["Cookie"] || $request.headers["cookie"] || "")
    : "";
  if (!c) {
    notify("源论坛", "获取 Cookie 失败", "未在请求头中找到");
    $done();
    return;
  }
  $prefs.setValueForKey(c, COOKIE_KEY);
  const preview = c.length > 80 ? c.slice(0, 80) + "..." : c;
  notify("源论坛", "Cookie 已更新", preview);
  log("Cookie 已保存");
  $done();
}

// ============ 模式 B：自动签到（task） ============
async function sign() {
  const cookie = ($prefs.valueForKey(COOKIE_KEY) || MANUAL_COOKIE || "").trim();
  if (!cookie) {
    notify("源论坛签到", "失败", "无 Cookie，请先浏览器登录一次");
    $done();
    return;
  }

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

  const fetch = (cfg) => new Promise((res) => {
    $task.fetch(cfg).then((r) => res(r), (e) => res({ error: e }));
  });

  // 1. 提取 formhash
  let resp;
  try {
    resp = await fetch(opt("https://ycoo.net/k_misign-sign.html"));
  } catch (e) {
    resp = { error: e };
  }

  if (!resp || resp.error || resp.statusCode !== 200) {
    notify("源论坛签到", "失败", `获取签到页失败: ${resp ? resp.statusCode : "网络错误"}`);
    $done();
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
    $done();
    return;
  }
  const formhash = m[1];
  log(`formhash = ${formhash}`);

  // 2. 提交签到
  const signUrl = `https://ycoo.net/plugin.php?id=k_misign%3Asign&operation=qiandao&formhash=${encodeURIComponent(formhash)}&format=empty&inajax=1&ajaxtarget=`;

  let r2;
  try {
    r2 = await fetch(opt(signUrl, {
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }));
  } catch (e) {
    r2 = { error: e };
  }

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

  $done();
}

// ============ 入口：按触发类型分发 ============
if (typeof $request !== "undefined" && $request && $request.headers) {
  captureCookie();   // rewrite 触发
} else {
  sign();            // task 触发
}
