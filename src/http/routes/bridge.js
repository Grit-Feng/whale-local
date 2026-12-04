'use strict';

const { json, readBody } = require('../util');
const { isLoopbackRequest } = require('../security');

module.exports = function register(router) {
  router.post('/api/bridge/dispatch-lanes', async (runtime, req, res) => {
    const gateway = runtime.gateways.get('wechat');
    if (!isLoopbackRequest(req) || !gateway?.verifyToken(req, null))
      return json(res, 403, {ok:false,code:'bridge_only'});
    const {texts} = await readBody(req) || {};
    if (!Array.isArray(texts) || texts.length > 128 || texts.some(text => typeof text !== 'string' || text.length > 2048))
      return json(res, 400, {ok:false,code:'invalid_messages'});
    const {isSkillStatus} = require('../../core/skillStatus');
    return json(res, 200, {ok:true,lanes:texts.map(text => isSkillStatus(text) ? 'independent' : 'ordered')});
  });
  router.post('/api/bridge/reply-outcome', async (runtime, req, res) => {
    const gw = runtime.gateways.get('wechat');
    if (!isLoopbackRequest(req) || !gw?.verifyToken(req, null))
      return json(res, 403, {ok:false,code:'bridge_only'});
    const receipt = await readBody(req);
    const bridge = gw.bridgeStatus();
    if (!bridge.accountOk || !bridge.account || bridge.account !== receipt?.accountId)
      return json(res, 409, {ok:false,code:'bridge_account_mismatch'});
    try {
      const status = gw.sendStatus.recordLocalOutcome(receipt, gw.dispatchScope());
      return json(res, 200, {ok:true,status});
    } catch (error) {
      if (!['UNKNOWN_SEND_ID','INVALID_LOCAL_RECEIPT'].includes(error.code)) throw error;
      return json(res, 409, {ok:false,code:error.code});
    }
  });
  // 桥接心跳：让状态接口知道「桥接在不在、UIA 通不通」。没这个，服务端只能看到
  // 「我收到了消息」，根本不知道回复有没有可能发出去。
  router.post('/api/bridge/heartbeat', async (runtime, req, res) => {
    const hb = await readBody(req);
    const platform = String((hb && hb.platform) || 'wechat').toLowerCase();
    const gw = runtime.gateways.get(platform);
    if (!gw) return json(res, 404, { ok: false, error: `未知平台 ${platform}` });
    if (!gw.verifyToken(req, hb)) return json(res, 403, { ok: false, error: 'token 不对' });
    return json(res, 200, gw.heartbeat(hb));
  });

  // 网关入口：POST /webhook/{platform}（当前只有 wechat）
  router.pattern(/^\/webhook\/([a-zA-Z]+)$/, async (runtime, req, res, info) => {
    const { params, method, url } = info;
    const platform = params[0].toLowerCase();
    const gateway = runtime.gateways.get(platform);
    if (!gateway) return json(res, 404, { ok: false, error: `未知平台 ${platform}` });

    if (method === 'GET') {
      if (!gateway.verifyToken(req, null)) return json(res, 403, { ok: false, error: 'token 不对' });
      const challenge = url.searchParams.get('challenge') || url.searchParams.get('echostr');
      if (challenge) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(challenge);
      }
      return json(res, 200, gateway.status());
    }
    if (method !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' });

    const body = await readBody(req);
    if (!gateway.verifyToken(req, body)) {
      runtime.logger.warn(`[${platform}] webhook token 校验失败`);
      return json(res, 403, { ok: false, error: 'token 不对' });
    }
    if (!gateway.options.enabled) {
      return json(res, 200, { ok: true, skipped: 'adapter_disabled' });
    }
    // 本地桥接会带 x-whale-bridge: 1（或 body.local=true）。它靠 HTTP 响应拿回复，
    // 所以「没配 outboundUrl」对它是正常的，不该按「发不出去」报警。
    const isLocalBridge = String(req.headers['x-whale-bridge'] || '') === '1' || Boolean(body && body.local);
    const controller = new AbortController();
    const aborted = () => controller.abort();
    // IncomingMessage.close also fires after a normally consumed body. Only the
    // aborted request or an unfinished response losing its socket cancels work.
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', aborted);
    res.once('close', closed);
    if (req.aborted || res.destroyed) controller.abort();
    const streaming = platform === 'wechat' && isLocalBridge && req.headers.accept === 'application/x-ndjson';
    const onProgress = streaming ? frame => {
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return false;
      if (!res.headersSent) res.writeHead(200, {'Content-Type':'application/x-ndjson; charset=utf-8', 'Cache-Control':'no-store'});
      res.write(JSON.stringify(frame)+'\n');
      return true;
    } : undefined;
    try {
      const result = await gateway.handleInbound(body, { local: isLocalBridge, signal: controller.signal, onProgress });
      if (!controller.signal.aborted && !res.destroyed) {
        if (res.headersSent) return res.end(JSON.stringify({type:'final',result})+'\n');
        return json(res, 200, result);
      }
    } catch (error) {
      if (!res.headersSent) throw error;
      if (!res.destroyed && !res.writableEnded) res.end(JSON.stringify({type:'final',result:{ok:false,errorCode:'processing_failed'}})+'\n');
    } finally {
      req.removeListener('aborted', aborted);
      res.removeListener('close', closed);
    }
  });
};
