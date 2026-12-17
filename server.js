'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const port = 32123;
const host = '127.0.0.1:' + port;

function start(pageFile, dataDir) {
  const page = fs.readFileSync(pageFile);
  fs.mkdirSync(dataDir, {recursive:true});

  const tokenFile = path.join(dataDir, 'gsi-token');
  try {
    fs.writeFileSync(tokenFile, crypto.randomBytes(24).toString('hex'), {flag:'wx', mode:0o600});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  if (!/^[a-f0-9]{48}$/.test(token)) throw new Error('Invalid GSI token file');

  const cfg = [
    '"Dota Scout Local"', '{',
    '  "uri" "http://' + host + '/gsi"',
    '  "timeout" "3.0"',
    '  "buffer" "0.1"',
    '  "throttle" "0.5"',
    '  "heartbeat" "5.0"',
    '  "auth" { "token" "' + token + '" }',
    '  "data" { "provider" "1" "map" "1" "player" "1" "hero" "1" }',
    '}', ''
  ].join('\r\n');

  let live = null;
  const numeric = (value, min, max) =>
    Number.isInteger(value) && value >= min && value <= max ? value : null;
  const num = value => numeric(value, 0, 10000000);
  const asObject = value =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};

  function accept(data) {
    const packet = asObject(data);
    const supplied = asObject(packet.auth).token;
    if (typeof supplied !== 'string' || !/^[a-f0-9]{48}$/.test(supplied) ||
        !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) return false;

    const map = asObject(packet.map);
    const player = asObject(packet.player);
    const hero = asObject(packet.hero);
    const state = typeof map.game_state === 'string' &&
      /^DOTA_GAMERULES_STATE_[A-Z_]+$/.test(map.game_state) ? map.game_state : null;
    const playing = state === 'DOTA_GAMERULES_STATE_PRE_GAME' ||
      state === 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS';
    const local = player.activity === 'playing' &&
      (player.team_name === 'radiant' || player.team_name === 'dire');

    live = {at:Date.now(), state, playing:playing && local, clock:null, paused:false};
    if (live.playing) {
      Object.assign(live, {
        clock:numeric(map.clock_time, -7200, 86400),
        paused:map.paused === true,
        kills:num(player.kills),
        deaths:num(player.deaths),
        assists:num(player.assists),
        lh:num(player.last_hits),
        dn:num(player.denies),
        gpm:num(player.gpm),
        xpm:num(player.xpm),
        hp:num(hero.health),
        hpMax:num(hero.max_health),
        mana:num(hero.mana),
        manaMax:num(hero.max_mana),
        level:num(hero.level)
      });
    }
    return true;
  }

  function send(response, status, contentType, body, headers = {}) {
    response.writeHead(status, {
      'Content-Type':contentType,
      'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff',
      'X-Frame-Options':'DENY',
      ...headers
    });
    response.end(body);
  }

  const text = 'text/plain; charset=utf-8';
  const server = http.createServer({requestTimeout:10000, headersTimeout:5000}, (req, res) => {
    if (req.headers.host !== host) return send(res, 403, text, 'Forbidden');

    if (req.method === 'GET' && (req.url === '/' || req.url === '/?overlay=1')) {
      return send(res, 200, 'text/html; charset=utf-8', page, {
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' https://api.opendota.com; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"
      });
    }
    if (req.method === 'GET' && req.url === '/live') {
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(live));
    }
    if (req.method !== 'POST' || req.url !== '/gsi') return send(res, 404, text, 'Not found');
    if (req.headers.origin && req.headers.origin !== 'http://' + host) {
      return send(res, 403, text, 'Forbidden');
    }

    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', part => {
      if (tooLarge) return;
      size += part.length;
      if (size > 262144) {
        tooLarge = true;
        send(res, 413, text, 'Payload too large', {'Connection':'close'});
      } else {
        chunks.push(part);
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!accept(data)) return send(res, 403, text, 'Forbidden');
        send(res, 204, text, '');
      } catch {
        send(res, 400, text, 'Bad JSON');
      }
    });
    req.on('error', () => {});
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve({
        origin:'http://' + host,
        cfg,
        close:() => server.close()
      });
    });
  });
}

module.exports = {start};
