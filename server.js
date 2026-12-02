#!/usr/bin/env node
/**
 * Bili Fav Wall · 本地代理服务
 * ------------------------------------------------------------
 * 纯 Node.js 内置模块，无任何第三方依赖。
 * 作用：
 *   1) 静态托管前端页面；
 *   2) 绕过 B 站接口的 CORS 限制（浏览器直连会失败）；
 *   3) 保存本地登录态（仅 SESSDATA，明文存在本机 data/session.json，不上传）；
 *   4) 封面图代理 + 磁盘缓存，解决防盗链与 http/https 混用问题。
 *
 * 默认端口 4310，被占用时自动 +1 重试。
 */

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const IMG_DIR = path.join(DATA_DIR, 'imgs');
const SESSION_FILE = path.join(DATA_DIR, 'session.json');
const START_PORT = Number(process.env.PORT || 4310);

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function ensureDirs() {
  for (const d of [DATA_DIR, IMG_DIR]) fs.mkdirSync(d, { recursive: true });
}

function readSession() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeSession(s) {
  ensureDirs();
  if (!s) {
    try { fs.unlinkSync(SESSION_FILE); } catch {}
    return;
  }
  fs.writeFileSync(SESSION_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
}

function biliHeaders(extra) {
  const h = {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  const s = readSession();
  if (s && s.sessdata) h.Cookie = 'SESSDATA=' + s.sessdata;
  return Object.assign(h, extra || {});
}

/** 通用 GET，返回 { status, headers, body(Buffer) } */
function rawGet(url, headers, redirectLeft) {
  const left = redirectLeft === undefined ? 4 : redirectLeft;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(u, { headers: headers || {} }, (res) => {
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc && left > 0) {
        res.resume();
        return rawGet(new URL(loc, url).href, headers, left - 1).then(resolve, reject);
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 24 * 1024 * 1024) { req.destroy(new Error('响应超过 24MB')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(15000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

async function getJson(url, headers) {
  const r = await rawGet(url, headers || biliHeaders());
  const text = r.body.toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('接口返回非 JSON：' + text.slice(0, 80));
  }
}

/* ------------------------------------------------------------------ */
/* WBI 签名（B 站新版接口的风控参数）                                   */
/* ------------------------------------------------------------------ */

const MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];

let wbiKeys = { at: 0, img: '', sub: '' };

async function getWbiKeys() {
  if (wbiKeys.img && Date.now() - wbiKeys.at < 30 * 60 * 1000) return wbiKeys;
  const nav = await getJson('https://api.bilibili.com/x/web-interface/nav', {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
  });
  const wi = nav && nav.data && nav.data.wbi_img;
  if (!wi) throw new Error('无法获取 WBI 密钥');
  wbiKeys = {
    at: Date.now(),
    img: wi.img_url.split('/').pop().split('.')[0],
    sub: wi.sub_url.split('/').pop().split('.')[0],
  };
  return wbiKeys;
}

async function signedUrl(base, params) {
  const k = await getWbiKeys();
  const orig = k.img + k.sub;
  const mixin = MIXIN_TAB.map((i) => orig[i]).join('').slice(0, 32);
  const p = Object.assign({}, params, { wts: Math.round(Date.now() / 1000) });
  const query = Object.keys(p)
    .sort()
    .map((key) => {
      const v = String(p[key]).replace(/[!'()*]/g, '');
      return encodeURIComponent(key) + '=' + encodeURIComponent(v);
    })
    .join('&');
  const w_rid = crypto.createHash('md5').update(query + mixin).digest('hex');
  return base + '?' + query + '&w_rid=' + w_rid;
}

/* ------------------------------------------------------------------ */
/* 业务：收藏夹列表                                                     */
/* ------------------------------------------------------------------ */

async function fetchFolders() {
  const s = readSession();
  if (!s || !s.mid) return { needLogin: true };

  const base = 'https://api.bilibili.com/x/v3/fav/folder/created/list-all';
  let out = null;

  try {
    out = await getJson(await signedUrl(base, { up_mid: s.mid, web_location: '333.1387' }));
  } catch (e) {
    out = null;
  }
  if (!out || out.code !== 0 || !out.data) {
    try {
      out = await getJson(base + '?up_mid=' + s.mid + '&web_location=333.1387');
    } catch (e) { /* keep previous */ }
  }

  if (out && out.code === 0 && out.data) {
    const list = Array.isArray(out.data.list) ? out.data.list : Array.isArray(out.data) ? out.data : [];
    return {
      code: 0,
      folders: list.map((f) => ({
        id: f.id,
        fid: f.fid,
        title: f.title,
        media_count: f.media_count,
        attr: f.attr,
        ctime: f.ctime,
      })),
    };
  }
  return { error: (out && (out.code + ': ' + (out.message || '未知错误'))) || '读取收藏夹失败' };
}

/* ------------------------------------------------------------------ */
/* 业务：收藏夹内容（带内存缓存）                                       */
/* ------------------------------------------------------------------ */

const favCache = new Map(); // key -> { at, payload }
const FAV_TTL = 10 * 60 * 1000;

async function fetchFavPage(mediaId, pn, ps) {
  const key = mediaId + ':' + pn + ':' + ps;
  const hit = favCache.get(key);
  if (hit && Date.now() - hit.at < FAV_TTL) return hit.payload;

  const url =
    'https://api.bilibili.com/x/v3/fav/resource/list?media_id=' + mediaId +
    '&pn=' + pn + '&ps=' + ps + '&platform=web&order=mtime&type=0&tid=0';
  const payload = await getJson(url);
  favCache.set(key, { at: Date.now(), payload });
  if (favCache.size > 400) {
    const oldest = [...favCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    favCache.delete(oldest[0]);
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* 业务：封面图代理                                                     */
/* ------------------------------------------------------------------ */

const IMG_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

async function serveImage(u, res) {
  const cacheBase = path.join(IMG_DIR, crypto.createHash('sha1').update(u).digest('hex'));
  // 命中缓存
  for (const ext of Object.values(IMG_TYPES)) {
    const f = cacheBase + '.' + ext;
    if (fs.existsSync(f)) {
      res.writeHead(200, {
        'Content-Type': 'image/' + (ext === 'jpg' ? 'jpeg' : ext),
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(fs.readFileSync(f));
    }
  }

  const target = u.replace(/^http:/, 'https:');
  const r = await rawGet(target, {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
    Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
  });
  if (r.status !== 200 || !r.body.length) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('image fetch failed');
  }
  const ext = IMG_TYPES[r.headers['content-type']] || 'jpg';
  try {
    ensureDirs();
    fs.writeFileSync(cacheBase + '.' + ext, r.body);
  } catch {}
  res.writeHead(200, {
    'Content-Type': r.headers['content-type'] || 'image/jpeg',
    'Cache-Control': 'public, max-age=86400',
  });
  res.end(r.body);
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(pathname, res) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(ROOT, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(ROOT) || file.startsWith(DATA_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  });
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;

  try {
    /* ---------------- 状态 ---------------- */
    if (p === '/api/health') return json(res, 200, { ok: true, ts: Date.now() });

    if (p === '/api/session') {
      const s = readSession();
      if (!s || !s.sessdata) return json(res, 200, { login: false });
      return json(res, 200, { login: true, mid: s.mid, uname: s.uname, face: s.face });
    }

    /* ---------------- 登录 / 退出 ---------------- */
    if (p === '/api/login' && req.method === 'POST') {
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch {}
      const cookieText = String(body.cookie || '');
      const m = cookieText.match(/SESSDATA\s*=\s*([^;,\s]+)/i);
      const sess = m ? m[1] : cookieText.trim().replace(/^SESSDATA=/, '');
      if (!sess || sess.length < 12) return json(res, 400, { error: '没有识别到有效的 SESSDATA' });

      const nav = await getJson('https://api.bilibili.com/x/web-interface/nav', biliHeaders({
        Cookie: 'SESSDATA=' + sess,
      }));
      if (!nav || nav.code !== 0 || !nav.data || !nav.data.isLogin) {
        return json(res, 401, { error: 'Cookie 无效或已过期，请重新获取 SESSDATA' });
      }
      const s = {
        sessdata: sess,
        mid: nav.data.mid,
        uname: nav.data.uname,
        face: (nav.data.face || '').replace(/^http:/, 'https:'),
        savedAt: Date.now(),
      };
      writeSession(s);
      return json(res, 200, { login: true, mid: s.mid, uname: s.uname, face: s.face });
    }

    if (p === '/api/logout' && req.method === 'POST') {
      writeSession(null);
      return json(res, 200, { login: false });
    }

    /* ---------------- 收藏夹列表 ---------------- */
    if (p === '/api/folders') {
      const r = await fetchFolders();
      return json(res, 200, r);
    }

    /* ---------------- 收藏夹内容 ---------------- */
    if (p === '/api/fav') {
      const mediaId = (u.searchParams.get('media_id') || '').replace(/\D/g, '');
      const pn = Math.max(1, Number(u.searchParams.get('pn') || 1));
      const ps = Math.min(40, Math.max(1, Number(u.searchParams.get('ps') || 40)));
      if (!mediaId) return json(res, 400, { error: '缺少 media_id' });
      const payload = await fetchFavPage(mediaId, pn, ps);
      if (payload.code !== 0) return json(res, 200, { code: payload.code, message: payload.message });
      return json(res, 200, payload);
    }

    /* ---------------- 封面图代理 ---------------- */
    if (p === '/api/img') {
      const target = u.searchParams.get('u') || '';
      let host = '';
      try { host = new URL(target.replace(/^http:/, 'https:')).hostname; } catch {}
      if (!host || !/^[a-z0-9-]+\.hdslb\.com$/i.test(host)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('host not allowed');
      }
      return await serveImage(target, res);
    }

    /* ---------------- 静态资源 ---------------- */
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(p, res);

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (e) {
    json(res, 502, { error: '上游请求失败：' + (e && e.message ? e.message : String(e)) });
  }
});

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

function listen(port, tries) {
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && tries > 0) {
      console.log('端口 ' + port + ' 被占用，尝试 ' + (port + 1) + ' …');
      setTimeout(() => listen(port + 1, tries - 1), 200);
    } else {
      console.error('启动失败：', e.message);
      process.exit(1);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    ensureDirs();
    const url = 'http://127.0.0.1:' + port;
    console.log('');
    console.log('  ▣  Bili Fav Wall 已启动');
    console.log('  →  ' + url);
    console.log('  按 Ctrl+C 退出。数据（登录态 / 图片缓存）保存在 ./data 目录。');
    console.log('');
    if (process.platform === 'win32' && !process.env.NO_OPEN) {
      exec('start "" "' + url + '"', () => {});
    }
  });
}

listen(START_PORT, 12);
