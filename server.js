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
    '  "throttle" "0.25"',
    '  "heartbeat" "5.0"',
    '  "auth" { "token" "' + token + '" }',
    '  "data" { "provider" "1" "map" "1" "player" "1" "hero" "1" "abilities" "1" "items" "1" "buildings" "1" "draft" "1" }',
    '}', ''
  ].join('\r\n');

  let live = null;
  let lastPacketAt = null;
  const numeric = (value, min, max) =>
    Number.isInteger(value) && value >= min && value <= max ? value : null;
  const num = value => numeric(value, 0, 10000000);
  const asObject = value =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const safeName = value =>
    typeof value === 'string' && /^[a-zA-Z0-9_]{1,80}$/.test(value) ? value : null;

  function collectSlots(source, prefix, fields) {
    const result = [];
    for (const [slot, raw] of Object.entries(asObject(source))) {
      if (!slot.startsWith(prefix)) continue;
      const item = asObject(raw);
      const name = safeName(item.name);
      if (!name || name === 'empty') continue;
      const entry = {slot, name};
      for (const field of fields) {
        if (field === 'can_cast' || field === 'passive') {
          if (typeof item[field] === 'boolean') entry[field] = item[field];
        } else {
          const value = num(item[field]);
          if (value !== null) entry[field] = value;
        }
      }
      result.push(entry);
    }
    return result.sort((a,b) => a.slot.localeCompare(b.slot, undefined, {numeric:true}));
  }

  function parseDraft(raw, gameState) {
    const source = asObject(raw);
    const teamName = value => {
      if (value === 2 || value === '2' || value === 'radiant') return 'Radiant';
      if (value === 3 || value === '3' || value === 'dire') return 'Dire';
      return null;
    };
    const entries = team => {
      const result = [];
      const add = (kind, hero, order) => {
        if (typeof hero !== 'string' || !/^[a-zA-Z0-9_]{1,80}$/.test(hero) || hero === 'empty') return;
        result.push({kind, hero, order});
      };
      const list = Array.isArray(team.picks) ? team.picks : [];
      for (const [index, item] of list.entries()) {
        const entry = asObject(item);
        const kind = entry.type === 'ban' ? 'ban' : entry.type === 'pick' ? 'pick' : null;
        if (kind) add(kind, entry.class || entry.hero || entry.name, Number.isInteger(entry.order) ? entry.order : index);
      }
      for (let i = 0; i < 6; i++) {
        if (typeof team['ban' + i + '_class'] === 'string') add('ban', team['ban' + i + '_class'], i);
        if (typeof team['pick' + i + '_class'] === 'string') add('pick', team['pick' + i + '_class'], i + 6);
      }
      return result.sort((a,b) => a.order - b.order);
    };
    const radiant = asObject(source.radiant || source.team2);
    const dire = asObject(source.dire || source.team3);
    const activeTeam = teamName(source.activeteam);
    const remainingValue = source.activeteam_time_remaining;
    const remaining = Number.isFinite(remainingValue) && remainingValue >= 0 && remainingValue <= 3600 ? remainingValue : null;
    const state = typeof gameState === 'string' ? gameState : null;
    const phase = ({
      DOTA_GAMERULES_STATE_HERO_SELECTION:'Выбор героев',
      DOTA_GAMERULES_STATE_STRATEGY_TIME:'Стратегическое время',
      DOTA_GAMERULES_STATE_PRE_GAME:'Подготовка к матчу',
      DOTA_GAMERULES_STATE_GAME_IN_PROGRESS:'Матч начался',
      DOTA_GAMERULES_STATE_POST_GAME:'Матч завершён'
    })[state] || (state === 'DOTA_GAMERULES_STATE_PLAYER_DRAFT' ? 'Игроки выбирают героев' : null);
    const radiantEntries = entries(radiant);
    const direEntries = entries(dire);
    const hasData = !!(activeTeam || typeof source.pick === 'boolean' || remaining !== null ||
      radiantEntries.length || direEntries.length || phase);
    if (!hasData) return null;
    return {
      phase, activeTeam,
      action:typeof source.pick === 'boolean' ? (source.pick ? 'Выбор' : 'Бан') : null,
      remaining, radiant:radiantEntries, dire:direEntries
    };
  }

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

    lastPacketAt = Date.now();
    live = {at:lastPacketAt, state, playing:playing && local, clock:null, paused:false,
      draft:parseDraft(packet.draft, state)};
    if (live.playing) {
      Object.assign(live, {
        clock:numeric(map.clock_time, -7200, 86400),
        paused:map.paused === true,
        team:player.team_name,
        heroName:safeName(hero.name),
        kills:num(player.kills),
        deaths:num(player.deaths),
        assists:num(player.assists),
        lh:num(player.last_hits),
        dn:num(player.denies),
        gold:num(player.gold),
        gpm:num(player.gpm),
        xpm:num(player.xpm),
        hp:num(hero.health),
        hpMax:num(hero.max_health),
        mana:num(hero.mana),
        manaMax:num(hero.max_mana),
        level:num(hero.level),
        alive:typeof hero.alive === 'boolean' ? hero.alive : null,
        respawn:num(hero.respawn_seconds),
        buybackCost:num(hero.buyback_cost),
        buybackCooldown:num(hero.buyback_cooldown),
        items:collectSlots(packet.items, 'slot', ['charges','cooldown']),
        abilities:collectSlots(packet.abilities, 'slot', ['level','cooldown','can_cast','passive'])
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
    if (req.method === 'GET' && req.url === '/health') {
      const age = lastPacketAt === null ? null : Date.now()-lastPacketAt;
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ok:true,gsiReceived:lastPacketAt!==null,gsiAgeMs:age,gsiPlaying:!!(live&&live.playing)}));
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
