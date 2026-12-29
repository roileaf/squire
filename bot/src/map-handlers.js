// /map: the active scene as a private image for whoever opens it (a player sees what their tokens see, the GM
// everything), with buttons to move tokens (walls, creatures and the scene's diagonal rule respected). Moves are queued for Foundry.
import { cellLabel, cellToXY, findPath, parseCell, stepMove, tokenCell, diagonalsIn, bumpInto, DIRECTIONS } from './map-geometry.js';
import { partyVision, mergeExplored } from './map-vision.js';
import { renderMap } from './map-render.js';
import { movementText } from './map-turn.js';

const NO_MAP = 'No map yet for this campaign. The GM needs **Share scenes with Discord** on in Foundry, then opens the world.';
const ERRORS = {
  wall: 'A wall is in the way.',
  occupied: 'Someone is already there.',
  outside: "That's off the map.",
  unreachable: 'No way to get there: walls or enemies block every path.',
  'no-diagonals': "This scene doesn't allow diagonal moves.",
  'no-token': "That token isn't on the map anymore. Press 🔄 to refresh.",
  bumped: "Something you couldn't see is in the way.",
};
const ARROWS = { nw: '↖️', n: '⬆️', ne: '↗️', w: '⬅️', e: '➡️', sw: '↙️', s: '⬇️', se: '↘️' };
const PF2E = new Set(['pf2e', 'sf2e']);
const NOT_YOURS = "You don't own a token on this map. The GM gives you ownership of a token in Foundry.";
export const GM_TOKEN_MENU = 'dr:mapgm:token:';
export const GM_SCENE_MENU = 'dr:mapgm:scene:';
export const MY_TOKEN_MENU = 'dr:mapmine:';

const btn = (custom_id, { emoji, label, style = 2, disabled = false } = {}) => ({ type: 2, style, custom_id, disabled, ...(label ? { label } : {}), ...(emoji ? { emoji: { name: emoji } } : {}) });
const row = (...components) => ({ type: 1, components });

function ago(iso) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min) || min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

/** The streak's movement in the system's terms: "This turn: 30 ft = 2 Strides (2 actions), 20 ft left in this Stride." */
function turnText(map, system) {
  const s = map.streak;
  const t = map.tokens?.find((tok) => tok.tokenId === s?.tokenId);
  if (!s || !t) return '';
  return movementText(system, { feet: s.feet, speed: t.speed, grid: map.grid });
}

const kindOf = (t) => (t.pc ? 'Player character' : t.disposition === -1 ? 'Hostile' : t.disposition === 1 ? 'Friendly' : 'Neutral');
const cellOf = (map, t) => {
  const c = tokenCell(map, t);
  return cellLabel(c.col, c.row);
};

/**
 * The map's controls. The map is private to whoever opened it, so its menus can name tokens: the GM's lists every
 * token by its real name and the shared scenes; a player's lists the tokens they own (when there's more than one).
 */
export function mapComponents(map, view, { gm = false, owned = [], scenes = [], picked = null } = {}) {
  const rows = [
    row(btn('dr:map:nw', { emoji: ARROWS.nw }), btn('dr:map:n', { emoji: ARROWS.n }), btn('dr:map:ne', { emoji: ARROWS.ne }), btn('dr:map:goto', { emoji: '📍', label: 'Go to…', style: 1 })),
    row(btn('dr:map:w', { emoji: ARROWS.w }), btn('dr:map:refresh', { emoji: '🔄' }), btn('dr:map:e', { emoji: ARROWS.e }), btn('dr:map:undo', { emoji: '↩️', label: 'Undo' })),
    row(btn('dr:map:sw', { emoji: ARROWS.sw }), btn('dr:map:s', { emoji: ARROWS.s }), btn('dr:map:se', { emoji: ARROWS.se }), btn('dr:map:zoom', { emoji: '🔍', label: view.zoom === 'all' ? 'Close up' : 'Whole map' })),
  ];
  if (gm) {
    const options = (map.tokens ?? []).slice(0, 25).map((t) => {
      const real = t.gmName || t.name;
      const masked = real !== t.name ? ` · players see "${t.name}"` : '';
      return { label: `${real} (${cellOf(map, t)})`.slice(0, 100), value: t.tokenId, description: `${kindOf(t)}${masked}`.slice(0, 100), ...(t.tokenId === picked ? { default: true } : {}) };
    });
    if (options.length) rows.push(row({ type: 3, custom_id: `${GM_TOKEN_MENU}map`, placeholder: 'Token to move', options }));
    if (scenes.length > 1) {
      const sceneOptions = scenes.slice(0, 25).map((sc) => ({ label: sc.name.slice(0, 100), value: sc.sceneId, ...(sc.sceneId === map.sceneId ? { default: true } : {}) }));
      rows.push(row({ type: 3, custom_id: `${GM_SCENE_MENU}map`, placeholder: 'Switch scene', options: sceneOptions }));
    }
  } else if (owned.length > 1) {
    const options = owned.slice(0, 25).map((t) => ({ label: `${t.name} (${cellOf(map, t)})`.slice(0, 100), value: t.tokenId, description: kindOf(t), ...(t.tokenId === picked ? { default: true } : {}) }));
    rows.push(row({ type: 3, custom_id: `${MY_TOKEN_MENU}map`, placeholder: 'Your token', options }));
  }
  return rows;
}

export function gotoModal() {
  return {
    title: 'Move to a square',
    custom_id: 'dr:mapgo',
    components: [{ type: 18, label: 'Square', description: 'Letter and number from the map edges, e.g. F7', component: { type: 4, custom_id: 'cell', style: 1, required: true, max_length: 8, placeholder: 'F7' } }],
  };
}

export function createMapHandlers({ store, maps, isGm, worldFor, snapshotOf, resolveActor, UserError, ephemeral, client = null, log = console }) {
  function mapOf(worldId) {
    const map = maps?.get(worldId);
    if (!map) throw new UserError(NO_MAP);
    return map;
  }

  /** The user's linked character (actorId) in this campaign, if any. */
  function linkedActorId(i, worldId) {
    return resolveActor(snapshotOf(worldId), i.user.id).actor?.actorId ?? null;
  }

  /** Tokens the user may move: owned in Foundry, or their linked character's. */
  function ownedTokens(i, worldId, map) {
    const actorId = linkedActorId(i, worldId);
    const mine = map.tokens.filter((t) => t.owners?.includes(i.user.id) || (actorId && t.actorId === actorId));
    // Their character first.
    return mine.sort((a, b) => Number(b.actorId === actorId && b.pc) - Number(a.actorId === actorId && a.pc));
  }

  /** The user's own character's token on this map, if any. */
  function ownToken(i, worldId, map) {
    return ownedTokens(i, worldId, map)[0] ?? null;
  }

  /** Which token a button press moves: a GM's pick (or their own); a player's pick among the tokens they own. */
  function moverOf(i, worldId, map, view) {
    const picked = view.picks[i.user.id];
    if (isGm(i.user.id, worldId)) {
      const t = map.tokens.find((tok) => tok.tokenId === picked) ?? ownToken(i, worldId, map);
      if (!t) throw new UserError('Pick the token to move in the menu under your map first.');
      return t;
    }
    const owned = ownedTokens(i, worldId, map);
    const t = owned.find((tok) => tok.tokenId === picked) ?? owned[0];
    if (!t) throw new UserError(NOT_YOURS);
    return t;
  }

  /** Tokens whose eyes a player's map shows: the ones they own. */
  const eyesOf = (i, worldId, map) => new Set(ownedTokens(i, worldId, map).map((t) => t.tokenId));

  /**
   * The user's private map. A GM sees the whole scene with real names. A player sees what their own tokens see
   * (fog of war, unseen tokens left out) when the scene has token vision; the explored areas are the party's.
   */
  async function render(i, worldId, map, view, { focus = null, status = '' } = {}) {
    const gm = isGm(i.user.id, worldId);
    const owned = gm ? [] : ownedTokens(i, worldId, map);
    const vis = gm ? null : partyVision(map, { only: new Set(owned.map((t) => t.tokenId)) });
    const sight = vis && !vis.all ? vis : null;
    let explored = null;
    if (sight && map.vision?.fog) {
      explored = await mergeExplored(map, sight, await maps.explored(worldId, map.sceneId));
      await maps.setExplored(worldId, map.sceneId, explored);
    }
    const hidden = sight ? new Set((map.tokens ?? []).filter((t) => !sight.tokenSeen(t.tokenId)).map((t) => t.tokenId)) : null;
    const detected = sight ? new Set((map.tokens ?? []).filter((t) => sight.detected(t.tokenId)).map((t) => t.tokenId)) : null;
    if (focus && hidden?.has(focus)) focus = null;
    const assets = await maps.assets(worldId);
    const path = focus && map.streak?.tokenId === focus ? map.streak.path : null;
    const image = await renderMap(map, assets, { zoom: view.zoom, focusTokenId: focus, path, vision: sight, explored, hidden, detected, gmNames: gm });
    const system = snapshotOf(worldId)?.system;
    const lines = [status, focus && map.streak?.tokenId === focus ? turnText(map, system) : ''].filter(Boolean);
    const who = gm ? 'GM view: every token, real names, no fog.' : sight ? 'What your tokens see.' : '';
    const hint = !gm && !owned.length ? NOT_YOURS : 'Move with the arrows, or **Go to…** a square (e.g. F7).';
    return {
      embeds: [
        {
          title: `🗺️ ${map.name}`,
          description: lines.join('\n') || hint,
          image: { url: 'attachment://map.jpg' },
          color: 0x5865f2,
          footer: { text: `Only you see this map${who ? ` · ${who}` : ''} · Moves reach Foundry when the GM opens the world · scene synced ${ago(map.syncedAt)}` },
        },
      ],
      components: mapComponents(map, view, { gm, owned, scenes: gm ? maps.list(worldId) : [], picked: view.picks[i.user.id] ?? focus }),
      files: [{ attachment: image, name: 'map.jpg' }],
      attachments: [],
      allowedMentions: { parse: [] },
    };
  }

  /** A new private map for the user, focused on their token (or the GM's pick). */
  async function openMap(i, worldId, map, { status = '' } = {}) {
    const view = { zoom: 'near', picks: {} };
    const focus = ownToken(i, worldId, map)?.tokenId ?? null;
    await i.reply({ ...(await render(i, worldId, map, view, { focus, status })), flags: ephemeral });
    try {
      const msg = await i.fetchReply?.();
      if (msg?.id) Object.assign(maps.view(msg.id), view, { owner: i.user.id });
    } catch {
      /* the view falls back to defaults */
    }
  }

  /** Maps are private; a control pressed on a map posted in the channel by an older version opens a private one. */
  const isPrivate = (i, view) => !!i.message?.flags?.has?.(64) || view.owner === i.user.id;

  /** Redraw the user's own map. */
  async function updateWith(i, worldId, map, view, { focus, status, gmStatus }) {
    await i.update(await render(i, worldId, map, view, { focus, status: isGm(i.user.id, worldId) && gmStatus ? gmStatus : status }));
  }

  /** Tokens a player can't see: they don't steer paths, and moving into one stops the move. GMs know everything. */
  function unseenBy(i, worldId, map) {
    if (isGm(i.user.id, worldId)) return null;
    const vis = partyVision(map, { only: eyesOf(i, worldId, map) });
    if (vis.all) return null;
    return new Set((map.tokens ?? []).filter((t) => !vis.tokenSeen(t.tokenId)).map((t) => t.tokenId));
  }

  /** Move a token in the bot's copy of the scene, remember it for Undo, and queue it for Foundry. */
  async function applyMove(i, worldId, map, token, res) {
    const from = { x: token.x, y: token.y };
    const to = cellToXY(map, res.to);
    await maps.placeToken(worldId, token.tokenId, to.x, to.y);
    const continuing = map.streak?.tokenId === token.tokenId && map.streak.path?.length;
    const path = continuing ? [...map.streak.path, ...res.path.slice(1)] : res.path;
    await maps.recordMove(worldId, { tokenId: token.tokenId, userId: i.user.id, from, to, feet: res.feet, diagonals: diagonalsIn(res.path), path });
    await store.addAction({ worldId, type: 'moveToken', sceneId: map.sceneId, tokenId: token.tokenId, x: to.x, y: to.y, name: token.name });
    const where = `moved ${res.feet} ft to **${cellLabel(res.to.col, res.to.row)}**.${res.bumped ? ' Stopped: something you couldn\'t see is in the way.' : ''}`;
    return { status: `**${token.name}** ${where}`, gmStatus: `**${token.gmName || token.name}** ${where}` };
  }

  return {
    async command(i) {
      const worldId = worldFor(i);
      await openMap(i, worldId, mapOf(worldId));
    },

    async button(i, action) {
      const worldId = worldFor(i);
      const map = mapOf(worldId);
      const view = maps.view(i.message?.id ?? 'none');
      // Old public maps (and their Token… / Full map buttons): every press opens the presser's own map.
      if (!isPrivate(i, view) || action === 'token' || action === 'gmview') return openMap(i, worldId, map);
      if (action === 'goto') {
        moverOf(i, worldId, map, view); // fail early if there's nothing to move
        return i.showModal(gotoModal());
      }
      if (action === 'refresh') {
        const focus = view.picks[i.user.id] ?? ownToken(i, worldId, map)?.tokenId ?? null;
        return i.update(await render(i, worldId, map, view, { focus }));
      }
      if (action === 'zoom') {
        view.zoom = view.zoom === 'all' ? 'near' : 'all';
        const focus = view.picks[i.user.id] ?? ownToken(i, worldId, map)?.tokenId ?? map.streak?.tokenId ?? null;
        return i.update(await render(i, worldId, map, view, { focus }));
      }
      if (action === 'undo') {
        const gm = isGm(i.user.id, worldId);
        const move = await maps.popMove(worldId, (m) => gm || m.userId === i.user.id);
        if (!move) throw new UserError('Nothing of yours to undo.');
        const token = map.tokens.find((t) => t.tokenId === move.tokenId);
        if (!token) throw new UserError(ERRORS['no-token']);
        await maps.placeToken(worldId, token.tokenId, move.from.x, move.from.y);
        await store.addAction({ worldId, type: 'moveToken', sceneId: map.sceneId, tokenId: token.tokenId, x: move.from.x, y: move.from.y, name: token.name });
        return updateWith(i, worldId, map, view, { focus: token.tokenId, status: `↩️ Took back **${token.name}**'s last move.`, gmStatus: `↩️ Took back **${token.gmName || token.name}**'s last move.` });
      }
      if (!DIRECTIONS[action]) return;
      const token = moverOf(i, worldId, map, view);
      const diagonalsSoFar = map.streak?.tokenId === token.tokenId ? map.streak.diagonals : 0;
      const res = stepMove(map, token.tokenId, action, diagonalsSoFar, { ignore: unseenBy(i, worldId, map) });
      if (res.error) throw new UserError(ERRORS[res.error] ?? "Can't move there.");
      return updateWith(i, worldId, map, view, { focus: token.tokenId, ...(await applyMove(i, worldId, map, token, res)) });
    },

    async modal(i) {
      const worldId = worldFor(i);
      const map = mapOf(worldId);
      const view = maps.view(i.message?.id ?? 'none');
      if (!isPrivate(i, view)) return openMap(i, worldId, map);
      const raw = String(i.fields.getTextInputValue('cell') ?? '');
      const target = parseCell(raw);
      if (!target) throw new UserError(`"${raw.slice(0, 10)}" isn't a square. Use a letter and a number from the map edges, e.g. F7.`);
      const token = moverOf(i, worldId, map, view);
      const ignore = unseenBy(i, worldId, map);
      let res = findPath(map, token.tokenId, target, { ignore });
      if (res.error) throw new UserError(res.error === 'occupied' ? 'That square is taken.' : ERRORS[res.error] ?? "Can't move there.");
      if (!res.feet) throw new UserError(`${token.name} is already there.`);
      if (ignore?.size) res = bumpInto(map, token.tokenId, res.path);
      if (!res.feet) throw new UserError(ERRORS.bumped);
      return updateWith(i, worldId, map, view, { focus: token.tokenId, ...(await applyMove(i, worldId, map, token, res)) });
    },

    /** Menus on old public maps (dr:mapsel, dr:mapscene): open the user's own map instead. */
    async sceneSelect(i) {
      const worldId = worldFor(i);
      return openMap(i, worldId, mapOf(worldId));
    },
    async select(i) {
      const worldId = worldFor(i);
      return openMap(i, worldId, mapOf(worldId));
    },

    /** A pick in a map's menu: dr:mapgm:token:…, dr:mapgm:scene:… (GM) or dr:mapmine:… (the tokens a player owns). */
    async panelSelect(i) {
      const id = String(i.customId);
      const gmMenu = id.startsWith('dr:mapgm:');
      const worldId = worldFor(i);
      if (gmMenu && !isGm(i.user.id, worldId)) throw new UserError('Only GMs use this menu.');
      const view = maps.view(i.message?.id ?? 'none');
      const value = i.values?.[0];

      if (id.startsWith(GM_SCENE_MENU)) {
        if (!(await maps.setCurrent(worldId, value))) throw new UserError("That scene isn't shared anymore. Press 🔄 to refresh.");
        const map = mapOf(worldId);
        await store.addAction({ worldId, type: 'activateScene', sceneId: value, name: map.name });
        view.picks = {};
        return i.update(await render(i, worldId, map, view, { status: `Switched to **${map.name}**. Foundry makes it the active scene when the GM opens the world.` }));
      }

      const map = mapOf(worldId);
      const token = map.tokens.find((t) => t.tokenId === value);
      if (!token) throw new UserError(ERRORS['no-token']);
      if (!gmMenu && !ownedTokens(i, worldId, map).some((t) => t.tokenId === value)) throw new UserError(NOT_YOURS);
      view.picks[i.user.id] = token.tokenId;
      return i.update(await render(i, worldId, map, view, { focus: token.tokenId, status: `The arrows now move **${gmMenu ? token.gmName || token.name : token.name}**.` }));
    },
  };
}
