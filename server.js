// 外贸市场调研 / 出海建议平台 —— 零依赖 Node 服务
// 功能：静态前端 + 平台对比库读取 + 中性打分排名 + 通义千问(联网)出海建议 + 后台编辑(密码保护)
// 运行：node server.js  （需设置环境变量 ADMIN_PWD 与 DASHSCOPE_API_KEY）

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'data.json');
const PUBLIC_DIR = path.join(ROOT, 'public');

const PORT = process.env.PORT || 3000;
// 后台密码：部署时必须通过环境变量设置；本地未设置时给一个弱默认值并警告
const ADMIN_PWD = process.env.ADMIN_PWD || (console.warn('[警告] 未设置 ADMIN_PWD，后台使用弱密码 admin888，部署前务必修改！'), 'admin888');
const QWEN_KEY = process.env.DASHSCOPE_API_KEY || '';

const IDENTITIES = ['纯新手', '线下转型', '电商经验型'];

// 中性打分权重：仅在“可评估维度”上加权，分类维度(score=null)不计入。
// 权重>1 表示该身份更看重的维度；未列出的维度权重=1。
const WEIGHTS = {
  '纯新手': { beginner: 1.6, cn_support: 1.6, support_policy: 1.6, entry_barrier: 1.6, need_team: 1.4, payback: 1.4, service: 1.2, account_safety: 1.2, competition: 0.8, traffic_cost: 0.8, content_play: 0.8 },
  '线下转型': { entry_barrier: 1.6, payback: 1.6, customs: 1.6, logistics: 1.6, cn_support: 1.4, support_policy: 1.4, compliance: 1.4, competition: 0.8, content_play: 0.8 },
  '电商经验型': { traffic_cost: 1.6, competition: 1.6, momentum: 1.6, commission: 1.6, hidden_fee: 1.6, fit_product: 1.6, long_term: 1.4, beginner: 0.8, cn_support: 0.8, need_team: 0.8 }
};

function readData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    return { version: '1.0', updated: '', dimensions: [], platforms: [] };
  }
}

function writeData(obj) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(obj, null, 2), 'utf8');
}

// 计算中性综合分（0-100）。基于各维度 score(1-5) 按身份权重加权平均。
function computeScores(platforms, identity) {
  const wmap = WEIGHTS[identity] || {};
  const result = {};
  for (const p of platforms) {
    let sum = 0, wsum = 0;
    for (const k of Object.keys(p.dims || {})) {
      const d = p.dims[k];
      if (d && typeof d.score === 'number') {
        const w = wmap[k] || 1;
        sum += d.score * w;
        wsum += w;
      }
    }
    result[p.id] = wsum ? Math.round((sum / wsum) / 5 * 1000) / 10 : 0;
  }
  return result;
}

function methodology(identity) {
  const wmap = WEIGHTS[identity] || {};
  const boosted = Object.keys(wmap).filter(k => wmap[k] > 1);
  return {
    identity,
    scale: '各维度 1-5 分（5=对中国中小跨境卖家最有利），按身份权重加权平均后换算为 0-100 综合分。',
    boostedDims: boosted,
    note: '评分基于内置对比库的客观数据，不收任何平台费用、不偏向任何一方；分类维度（出口赛道/买家类型/内容玩法）不参与打分，仅作展示。'
  };
}

// 组装给大模型的“客观数据库”上下文（防止编造平台事实）
function buildContext(data) {
  const lines = [];
  for (const p of data.platforms) {
    lines.push(`【${p.name}】(${p.track})`);
    for (const dim of data.dimensions) {
      const d = p.dims && p.dims[dim.key];
      if (d && d.text) lines.push(`  - ${dim.label}：${d.text}`);
    }
  }
  return lines.join('\n');
}

async function callQwen(product, identity, data) {
  if (!QWEN_KEY) {
    const err = new Error('NO_KEY');
    err.code = 'NO_KEY';
    throw err;
  }
  const context = buildContext(data);
  const system = `你是外贸出海顾问。下面是一份各外贸平台的客观对比数据库（已核实维度数据），是你回答的唯一事实依据。
规则：
1) 基于【数据库】给出出海平台建议，不得编造数据库中不存在的平台、费用或政策数字。
2) 如需补充最新动态，可基于联网搜索，但必须标注“（联网补充）”并说明来源年份，且与数据库一致时以数据库为准。
3) 保持中立，不偏向任何平台，明确列出每个推荐的利弊。
4) 用中文、口语化短句输出。
输出结构：
① 一句话结论（这个产品/行业更适合哪类赛道）
② 按匹配度排序的 3 个推荐平台及每家的 2-3 句理由
③ 主要风险与坑（费用/合规/竞争）
④ 下一步行动建议（先做什么）`;
  const user = `产品/行业：${product}\n卖家身份：${identity}\n\n【客观数据库】\n${context}\n\n请基于以上数据库给出出海建议。`;

  const body = {
    model: process.env.QWEN_MODEL || 'qwen-plus',
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    enable_search: true,
    temperature: 0.3
  };

  const resp = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + QWEN_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!resp.ok) {
    const t = await resp.text();
    const err = new Error('QWEN_HTTP_' + resp.status);
    err.code = 'QWEN_ERR';
    err.detail = t.slice(0, 500);
    throw err;
  }
  const j = await resp.json();
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
}

function sendJSON(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}

function sendFile(res, file, type) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
    res.end(buf);
  });
}

function getBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', c => data += c);
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve({}); } });
  });
}

function checkPwd(req) {
  const auth = req.headers['x-admin-pwd'] || '';
  return auth && auth === ADMIN_PWD;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  try {
    // 静态页面
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html');
    }
    if (req.method === 'GET' && (p === '/admin' || p === '/admin.html')) {
      return sendFile(res, path.join(PUBLIC_DIR, 'admin.html'), 'text/html');
    }

    // 公开数据（含打分排名）
    if (req.method === 'GET' && p === '/api/data') {
      const identity = u.searchParams.get('identity') || '纯新手';
      const data = readData();
      const scores = computeScores(data.platforms, identity);
      const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
      const top3 = ranked.slice(0, 3).map(([id, s]) => ({ id, score: s }));
      return sendJSON(res, 200, {
        dimensions: data.dimensions,
        platforms: data.platforms.map(pl => ({ ...pl, composite: scores[pl.id] || 0 })),
        identities: IDENTITIES,
        top3,
        methodology: methodology(identity)
      });
    }

    // 出海建议（千问联网）
    if (req.method === 'POST' && p === '/api/analyze') {
      const b = await getBody(req);
      const product = (b.product || '').toString().trim();
      const identity = IDENTITIES.includes(b.identity) ? b.identity : '纯新手';
      if (!product) return sendJSON(res, 400, { error: '请填写产品/行业' });
      const data = readData();
      try {
        const suggestion = await callQwen(product, identity, data);
        return sendJSON(res, 200, { suggestion });
      } catch (e) {
        if (e.code === 'NO_KEY') return sendJSON(res, 200, { suggestion: '', notice: '未配置 DASHSCOPE_API_KEY，AI 建议暂不可用。请在部署环境变量中填入通义千问 API Key 后重试。' });
        return sendJSON(res, 502, { error: 'AI 调用失败：' + (e.code || e.message), detail: e.detail || '' });
      }
    }

    // 后台读取（需密码）
    if (req.method === 'GET' && p === '/api/admin') {
      if (!checkPwd(req)) return sendJSON(res, 401, { error: '密码错误' });
      return sendJSON(res, 200, readData());
    }

    // 后台保存（需密码）
    if (req.method === 'PUT' && p === '/api/admin') {
      if (!checkPwd(req)) return sendJSON(res, 401, { error: '密码错误' });
      const b = await getBody(req);
      if (!b.platforms || !b.dimensions) return sendJSON(res, 400, { error: '数据格式不正确' });
      b.updated = new Date().toISOString().slice(0, 7);
      writeData(b);
      return sendJSON(res, 200, { ok: true });
    }

    res.writeHead(404); res.end('not found');
  } catch (e) {
    sendJSON(res, 500, { error: String(e && e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log('外贸调研平台已启动: http://localhost:' + PORT);
  console.log('前台: /   后台: /admin  (密码来自 ADMIN_PWD)');
});
